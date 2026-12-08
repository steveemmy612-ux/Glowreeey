import 'dotenv/config';

export interface ServerConfig {
  port: number;
  appUrl: string | null;
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  supabaseServiceRoleKey: string | null;
  geminiApiKey: string | null;
  supabaseConfigured: boolean;
  geminiConfigured: boolean;
  missingConfigKeys: string[];
  configurationIssues: string[];
}

function cleanEnv(val: string | undefined): string | null {
  if (!val) return null;
  const trimmed = val.trim();
  if (!trimmed || trimmed.startsWith('MY_') || trimmed.includes('YOUR_')) {
    return null;
  }
  return trimmed;
}

export function normalizeSupabaseUrl(val: string | undefined | null): string | null {
  const cleaned = cleanEnv(val ?? undefined);
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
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

export function getServerConfig(): ServerConfig {
  const rawUrl = cleanEnv(process.env.SUPABASE_URL) ?? cleanEnv(process.env.VITE_SUPABASE_URL);
  const supabaseUrl =
    normalizeSupabaseUrl(process.env.SUPABASE_URL) ??
    normalizeSupabaseUrl(process.env.VITE_SUPABASE_URL);
  const supabaseAnonKey =
    cleanEnv(process.env.SUPABASE_ANON_KEY) ?? cleanEnv(process.env.VITE_SUPABASE_ANON_KEY);
  const supabaseServiceRoleKey = cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const geminiApiKey = cleanEnv(process.env.GEMINI_API_KEY);
  const appUrl = cleanEnv(process.env.APP_URL);

  const missingConfigKeys: string[] = [];
  const configurationIssues: string[] = [];

  if (!rawUrl) {
    missingConfigKeys.push('SUPABASE_URL');
    configurationIssues.push('SUPABASE_URL is missing in server runtime secrets.');
  } else if (!supabaseUrl) {
    configurationIssues.push('SUPABASE_URL must be a valid https:// project URL.');
  }

  if (!supabaseAnonKey) {
    missingConfigKeys.push('SUPABASE_ANON_KEY');
    configurationIssues.push('SUPABASE_ANON_KEY (publishable key) is missing in server runtime secrets.');
  }

  if (!supabaseServiceRoleKey) {
    missingConfigKeys.push('SUPABASE_SERVICE_ROLE_KEY');
    configurationIssues.push('SUPABASE_SERVICE_ROLE_KEY is missing in server runtime secrets.');
  }

  const supabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey && supabaseServiceRoleKey);

  return {
    port: Number(process.env.PORT || 3000),
    appUrl,
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    geminiApiKey,
    supabaseConfigured,
    geminiConfigured: Boolean(geminiApiKey),
    missingConfigKeys,
    configurationIssues,
  };
}
