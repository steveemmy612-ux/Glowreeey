import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { createOrgNotification } from '../lib/notificationsHelper.ts';
import { mapPgError, requireAuth, requireOrgContext, requireOrgRole } from '../middleware.ts';
import { getSupabaseAdmin, getSupabaseForUser } from '../supabase.ts';

export interface NotificationsRouterDeps {
  getUserClient: typeof getSupabaseForUser;
  getAdmin: typeof getSupabaseAdmin;
  notify: typeof createOrgNotification;
  requireAuthMiddleware?: RequestHandler;
  requireOrgContextMiddleware?: RequestHandler;
  requireOrgRoleMiddleware?: typeof requireOrgRole;
}

const uuidSchema = z.string().uuid();

export function createNotificationsRouter(
  deps: NotificationsRouterDeps = {
    getUserClient: getSupabaseForUser,
    getAdmin: getSupabaseAdmin,
    notify: createOrgNotification,
  }
) {
  const router = Router();
  const authGuard = deps.requireAuthMiddleware ?? requireAuth;
  const orgGuard = deps.requireOrgContextMiddleware ?? requireOrgContext;
  const roleGuard = deps.requireOrgRoleMiddleware ?? requireOrgRole;

  router.get('/', authGuard, orgGuard, async (req, res) => {
    const admin = deps.getAdmin()!;
    const orgId = req.org!.organizationId;
    const userId = req.auth!.userId;

    let query = admin
      .from('notifications')
      .select('*')
      .eq('organization_id', orgId)
      .or(`user_id.is.null,user_id.eq.${userId}`)
      .order('created_at', { ascending: false })
      .limit(100);

    if (req.query.unread === 'true') {
      query = query.is('read_at', null);
    }
    if (typeof req.query.category === 'string' && req.query.category !== 'all') {
      const cat = req.query.category;
      if (cat === 'audit') {
        query = query.in('category', ['audit', 'audit_completed']);
      } else if (cat === 'dispute') {
        query = query.in('category', ['dispute', 'dispute_status']);
      } else if (cat === 'recovery') {
        query = query.in('category', ['recovery', 'recovery_verified', 'recovery_rejected']);
      } else {
        query = query.eq('category', cat);
      }
    }

    const { data, error } = await query;
    if (error) {
      console.error('List notifications error:', error);
      res.status(500).json({ error: 'Unable to load notifications.' });
      return;
    }

    const rows = data ?? [];
    const unreadCount = rows.filter((n) => !n.read_at).length;
    res.json({ notifications: rows, unreadCount });
  });

  router.post(
    '/sync-reminders',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const admin = deps.getAdmin()!;
      const orgId = req.org!.organizationId;
      const now = new Date();
      const todayIso = now.toISOString().slice(0, 10);
      const twoDaysAhead = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const threeDaysAgoIso = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString();

      const [containersRes, disputesRes] = await Promise.all([
        admin
          .from('containers')
          .select('id, container_number, last_free_day, pickup_at, empty_return_deadline, empty_return_at')
          .eq('organization_id', orgId),
        admin
          .from('disputes')
          .select('id, case_number, approved_at, status')
          .eq('organization_id', orgId)
          .eq('status', 'approved')
          .lte('approved_at', threeDaysAgoIso),
      ]);

      if (containersRes.error || disputesRes.error) {
        res.status(500).json({ error: 'Unable to check operational reminder conditions.' });
        return;
      }

      let createdCount = 0;

      for (const container of containersRes.data ?? []) {
        const lfd = container.last_free_day as string | null;
        const pickupAt = container.pickup_at as string | null;
        const emptyDeadline = container.empty_return_deadline as string | null;
        const emptyReturnAt = container.empty_return_at as string | null;

        if (!pickupAt && lfd && lfd <= twoDaysAhead) {
          const isOverdue = lfd < todayIso;
          const inserted = await deps.notify(admin, {
            organizationId: orgId,
            category: 'deadline',
            title: isOverdue
              ? `Last Free Day expired for ${container.container_number}`
              : `Last Free Day approaching for ${container.container_number}`,
            body: isOverdue
              ? `Container ${container.container_number} passed its Last Free Day (${lfd}) without a recorded gate-out pickup.`
              : `Container ${container.container_number} Last Free Day (${lfd}) is within 48 hours and has no recorded pickup.`,
            dedupeHours: 24,
          });
          if (inserted) createdCount += 1;
        }

        if (pickupAt && !emptyReturnAt && emptyDeadline && emptyDeadline <= twoDaysAhead) {
          const isOverdue = emptyDeadline < todayIso;
          const inserted = await deps.notify(admin, {
            organizationId: orgId,
            category: 'deadline',
            title: isOverdue
              ? `Empty return overdue for ${container.container_number}`
              : `Empty return deadline approaching for ${container.container_number}`,
            body: isOverdue
              ? `Container ${container.container_number} passed its empty return deadline (${emptyDeadline}) without a recorded return.`
              : `Container ${container.container_number} empty return deadline (${emptyDeadline}) is within 48 hours.`,
            dedupeHours: 24,
          });
          if (inserted) createdCount += 1;
        }
      }

      for (const dispute of disputesRes.data ?? []) {
        const inserted = await deps.notify(admin, {
          organizationId: orgId,
          category: 'dispute',
          title: `Approved dispute ${dispute.case_number} awaiting submission`,
          body: `Dispute ${dispute.case_number} was approved more than 3 days ago and has not yet been submitted to the carrier.`,
          dedupeHours: 48,
        });
        if (inserted) createdCount += 1;
      }

      res.json({ createdCount, checkedAt: now.toISOString() });
    }
  );

  router.patch('/:id/read', authGuard, orgGuard, async (req, res) => {
    const { id } = req.params;
    if (!uuidSchema.safeParse(id).success) {
      res.status(400).json({ error: 'Invalid notification identifier.' });
      return;
    }

    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Supabase user client unavailable.' });
      return;
    }

    const { data, error } = await userClient
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', id)
      .eq('organization_id', req.org!.organizationId)
      .select('*')
      .maybeSingle();

    if (error) {
      const mapped = mapPgError(error, 'Unable to update notification.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    if (!data) {
      res.status(403).json({
        error: 'Notification not found or you lack permission to dismiss an organization-wide alert.',
      });
      return;
    }

    res.json({ notification: data });
  });

  router.post('/mark-all-read', authGuard, orgGuard, async (req, res) => {
    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Supabase user client unavailable.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const orgId = req.org!.organizationId;
    const isAdmin = req.org!.role === 'owner' || req.org!.role === 'admin';

    const { error: personalErr } = await userClient
      .from('notifications')
      .update({ read_at: nowIso })
      .eq('organization_id', orgId)
      .eq('user_id', req.auth!.userId)
      .is('read_at', null);

    if (personalErr) {
      const mapped = mapPgError(personalErr, 'Unable to mark personal notifications read.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    if (isAdmin) {
      const { error: orgWideErr } = await userClient
        .from('notifications')
        .update({ read_at: nowIso })
        .eq('organization_id', orgId)
        .is('user_id', null)
        .is('read_at', null);

      if (orgWideErr) {
        const mapped = mapPgError(orgWideErr, 'Unable to mark organization notifications read.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }
    }

    res.json({ markedAt: nowIso });
  });

  router.delete('/:id', authGuard, orgGuard, async (req, res) => {
    const { id } = req.params;
    if (!uuidSchema.safeParse(id).success) {
      res.status(400).json({ error: 'Invalid notification identifier.' });
      return;
    }

    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Supabase user client unavailable.' });
      return;
    }

    const { data, error } = await userClient
      .from('notifications')
      .delete()
      .eq('id', id)
      .eq('organization_id', req.org!.organizationId)
      .select('id')
      .maybeSingle();

    if (error) {
      const mapped = mapPgError(error, 'Unable to delete notification.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    if (!data) {
      res.status(403).json({
        error: 'Notification not found or you lack permission to delete an organization-wide alert.',
      });
      return;
    }

    res.json({ deletedId: id });
  });

  return router;
}

export const notificationsRouter = createNotificationsRouter();
