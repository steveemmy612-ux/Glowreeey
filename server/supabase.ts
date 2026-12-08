import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getServerConfig } from './env.ts';

let cachedAdmin: SupabaseClient | null = null;
let cachedAdminSignature: string | null = null;

export function getSupabaseAdmin(): SupabaseClient | null {
  const cfg = getServerConfig();
  if (!cfg.supabaseConfigured || !cfg.supabaseUrl || !cfg.supabaseServiceRoleKey) {
    cachedAdmin = null;
    cachedAdminSignature = null;
    return null;
  }
  const signature = `${cfg.supabaseUrl}::${cfg.supabaseServiceRoleKey.length}`;
  if (cachedAdmin && cachedAdminSignature === signature) {
    return cachedAdmin;
  }
  cachedAdmin = createClient(cfg.supabaseUrl, cfg.supabaseServiceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
  cachedAdminSignature = signature;
  return cachedAdmin;
}

export function getSupabaseForUser(accessToken: string): SupabaseClient | null {
  const cfg = getServerConfig();
  if (!cfg.supabaseConfigured || !cfg.supabaseUrl || !cfg.supabaseAnonKey || !accessToken) {
    return null;
  }
  return createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
}

export async function writeAuditLog(params: {
  organizationId: string | null;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const admin = getSupabaseAdmin();
  if (!admin) return;
  try {
    await admin.from('audit_logs').insert({
      organization_id: params.organizationId,
      actor_user_id: params.actorUserId,
      action: params.action,
      entity_type: params.entityType,
      entity_id: params.entityId ?? null,
      metadata: params.metadata ?? {},
    });
  } catch (err) {
    console.error('Failed to record audit log:', err);
  }
}
