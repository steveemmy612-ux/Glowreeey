import { getSupabaseAdmin } from '../supabase.ts';

export async function createOrgNotification(
  admin: ReturnType<typeof getSupabaseAdmin>,
  params: {
    organizationId: string;
    userId?: string | null;
    category: string;
    title: string;
    body: string;
    dedupeHours?: number;
  }
): Promise<boolean> {
  if (!admin) return false;
  try {
    const dedupeHours = params.dedupeHours ?? 0;
    if (dedupeHours > 0) {
      const sinceIso = new Date(Date.now() - dedupeHours * 60 * 60 * 1000).toISOString();
      let query = admin
        .from('notifications')
        .select('id')
        .eq('organization_id', params.organizationId)
        .eq('category', params.category)
        .eq('title', params.title)
        .gte('created_at', sinceIso)
        .limit(1);

      if (params.userId) {
        query = query.eq('user_id', params.userId);
      } else {
        query = query.is('user_id', null);
      }

      const { data: existing } = await query;
      if (existing && existing.length > 0) {
        return false;
      }
    }

    const { error } = await admin.from('notifications').insert({
      organization_id: params.organizationId,
      user_id: params.userId ?? null,
      category: params.category,
      title: params.title,
      body: params.body,
    });

    return !error;
  } catch (err) {
    console.error('Notification insert error:', err);
    return false;
  }
}
