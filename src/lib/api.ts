import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface RuntimeConfig {
  supabaseConfigured: boolean;
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  geminiConfigured: boolean;
  configurationIssues?: string[];
}

let cachedClient: SupabaseClient | null = null;
let cachedConfig: RuntimeConfig | null = null;
let inFlightConfigPromise: Promise<RuntimeConfig> | null = null;

function normalizeClientSupabaseUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('MY_') || trimmed.includes('YOUR_')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.hostname.endsWith('.supabase.co') || parsed.hostname.endsWith('.supabase.in')) {
      return parsed.origin;
    }
    const strippedPath = parsed.pathname
      .replace(/\/(?:rest|auth|storage|realtime|functions|graphql)\/v\d+(?:\/.*)?$/i, '')
      .replace(/\/+$/, '');
    return `${parsed.origin}${strippedPath}`;
  } catch {
    return null;
  }
}

export async function loadRuntimeConfig(forceRefresh = false): Promise<RuntimeConfig> {
  if (!forceRefresh && cachedConfig?.supabaseConfigured) {
    return cachedConfig;
  }
  if (!forceRefresh && inFlightConfigPromise) {
    return inFlightConfigPromise;
  }

  const viteUrl = normalizeClientSupabaseUrl(import.meta.env.VITE_SUPABASE_URL as string | undefined);
  const viteAnonRaw = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  const viteAnon =
    viteAnonRaw && !viteAnonRaw.startsWith('MY_') && !viteAnonRaw.includes('YOUR_')
      ? viteAnonRaw.trim()
      : undefined;

  inFlightConfigPromise = (async (): Promise<RuntimeConfig> => {
    let lastErrorIssue: string | null = null;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await fetch('/api/config', { cache: 'no-store' });
        if (res.ok) {
          const serverCfg = (await res.json()) as RuntimeConfig;
          const url = normalizeClientSupabaseUrl(serverCfg.supabaseUrl) || viteUrl || null;
          const anon = serverCfg.supabaseAnonKey || viteAnon || null;
          const configured = Boolean(serverCfg.supabaseConfigured && url && anon);
          const nextConfig: RuntimeConfig = {
            supabaseConfigured: configured,
            supabaseUrl: url,
            supabaseAnonKey: anon,
            geminiConfigured: Boolean(serverCfg.geminiConfigured),
            configurationIssues: serverCfg.configurationIssues ?? [],
          };
          // Only cache permanently once Supabase is confirmed configured
          if (configured) {
            cachedConfig = nextConfig;
          }
          return nextConfig;
        }
        lastErrorIssue = `Runtime config endpoint returned HTTP ${res.status}.`;
      } catch {
        lastErrorIssue = 'Unable to reach /api/config runtime configuration endpoint.';
      }
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
    }

    const fallbackConfigured = Boolean(viteUrl && viteAnon);
    const fallbackConfig: RuntimeConfig = {
      supabaseConfigured: fallbackConfigured,
      supabaseUrl: viteUrl,
      supabaseAnonKey: viteAnon || null,
      geminiConfigured: false,
      configurationIssues: fallbackConfigured
        ? []
        : [lastErrorIssue ?? 'Supabase runtime configuration unavailable.'],
    };
    if (fallbackConfigured) {
      cachedConfig = fallbackConfig;
    }
    return fallbackConfig;
  })();

  try {
    return await inFlightConfigPromise;
  } finally {
    inFlightConfigPromise = null;
  }
}

export function getSupabaseClient(url?: string | null, anonKey?: string | null): SupabaseClient | null {
  const targetUrl = normalizeClientSupabaseUrl(url ?? cachedConfig?.supabaseUrl);
  const targetKey = anonKey ?? cachedConfig?.supabaseAnonKey;
  if (!targetUrl || !targetKey) return null;
  if (cachedClient) return cachedClient;
  cachedClient = createClient(targetUrl, targetKey);
  return cachedClient;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: Record<string, string[]>;
  payload?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    code?: string,
    details?: Record<string, string[]>,
    payload?: Record<string, unknown>
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.payload = payload;
  }
}

async function resolveAccessToken(explicitToken?: string | null): Promise<string> {
  const client = getSupabaseClient();
  let token = explicitToken ?? null;

  if (!token && client) {
    const { data } = await client.auth.getSession();
    token = data.session?.access_token ?? null;
  }

  if (!token) {
    throw new ApiError('Authentication required.', 401);
  }
  return token;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { organizationId?: string | null; accessToken?: string | null } = {}
): Promise<T> {
  const token = await resolveAccessToken(options.accessToken);

  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (options.organizationId) {
    headers.set('x-organization-id', options.organizationId);
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    details?: Record<string, string[]>;
    [key: string]: unknown;
  };

  if (!res.ok) {
    throw new ApiError(
      payload.error || 'Request failed.',
      res.status,
      payload.code,
      payload.details,
      payload
    );
  }

  return payload as T;
}

export async function uploadBinaryFile<T>(
  path: string,
  file: File,
  options: { organizationId?: string | null; accessToken?: string | null } = {}
): Promise<T> {
  const token = await resolveAccessToken(options.accessToken);

  const headers = new Headers();
  headers.set('Authorization', `Bearer ${token}`);
  headers.set('Content-Type', 'application/pdf');
  headers.set('x-file-name', encodeURIComponent(file.name));
  if (options.organizationId) {
    headers.set('x-organization-id', options.organizationId);
  }

  const res = await fetch(path, {
    method: 'POST',
    headers,
    body: file,
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    details?: Record<string, string[]>;
    [key: string]: unknown;
  };

  if (!res.ok) {
    throw new ApiError(
      payload.error || 'Upload failed.',
      res.status,
      payload.code,
      payload.details,
      payload
    );
  }

  return payload as T;
}

export async function downloadAuthenticatedFile(
  path: string,
  filename: string,
  options: { organizationId?: string | null; accessToken?: string | null } = {}
): Promise<void> {
  const token = await resolveAccessToken(options.accessToken);
  const headers = new Headers();
  headers.set('Authorization', `Bearer ${token}`);
  if (options.organizationId) {
    headers.set('x-organization-id', options.organizationId);
  }

  const res = await fetch(path, { headers });
  if (!res.ok) {
    const payload = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(payload.error || 'Download failed.', res.status);
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

