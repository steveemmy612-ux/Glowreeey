import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { createOrgNotification } from '../lib/notificationsHelper.ts';
import { mapPgError, requireAuth, requireOrgContext, requireOrgRole } from '../middleware.ts';
import { getSupabaseAdmin, getSupabaseForUser, writeAuditLog } from '../supabase.ts';

const uuidSchema = z.string().uuid();

const inviteMemberSchema = z
  .object({
    email: z.string().trim().email('Valid email address is required.').max(254),
    role: z.enum(['admin', 'analyst', 'viewer']),
  })
  .strict();

const updateMemberSchema = z
  .object({
    role: z.enum(['admin', 'analyst', 'viewer']).optional(),
    status: z.enum(['active', 'suspended']).optional(),
  })
  .strict();

const respondInvitationSchema = z
  .object({
    action: z.enum(['accept', 'decline']),
  })
  .strict();

const transferOwnershipSchema = z
  .object({
    new_owner_user_id: z.string().uuid('Valid target member user_id is required.'),
  })
  .strict();

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const orgInputSchema = z.object({
  name: z.string().trim().min(2, 'Company name must be at least 2 characters.').max(160),
  business_email: z.string().trim().email('Valid business email is required.').max(254),
  country: z.string().trim().min(2, 'Country is required.').max(100).default('United States'),
  state: z.string().trim().min(2, 'State is required.').max(100),
  business_address: z.string().trim().min(5, 'Business address is required.').max(300),
  website: z
    .string()
    .trim()
    .max(255, 'Website URL must be 255 characters or fewer.')
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null))
    .refine((v) => v === null || isValidHttpUrl(v), 'Website must be a valid http:// or https:// URL.'),
  primary_contact_name: z.string().trim().min(2, 'Primary contact is required.').max(120),
  primary_contact_phone: z
    .string()
    .trim()
    .max(40)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
});

export const profileInputSchema = z.object({
  full_name: z.string().trim().min(1, 'Full name is required.').max(120),
  job_title: z.string().trim().max(120).optional().nullable().transform((v) => (v && v.length > 0 ? v : null)),
  phone: z.string().trim().max(40).optional().nullable().transform((v) => (v && v.length > 0 ? v : null)),
});

export interface OrganizationsRouterDeps {
  getAdmin: typeof getSupabaseAdmin;
  getUserClient?: typeof getSupabaseForUser;
  auditLogger: typeof writeAuditLog;
  notify?: typeof createOrgNotification;
  requireAuthMiddleware?: RequestHandler;
  requireOrgContextMiddleware?: RequestHandler;
  requireOrgRoleMiddleware?: typeof requireOrgRole;
}

export function createOrganizationsRouter(
  deps: OrganizationsRouterDeps = {
    getAdmin: getSupabaseAdmin,
    getUserClient: getSupabaseForUser,
    auditLogger: writeAuditLog,
    notify: createOrgNotification,
  }
) {
  const router = Router();
  const authGuard = deps.requireAuthMiddleware ?? requireAuth;
  const orgGuard = deps.requireOrgContextMiddleware ?? requireOrgContext;
  const roleGuard = deps.requireOrgRoleMiddleware ?? requireOrgRole;
  const getUserClient = deps.getUserClient ?? getSupabaseForUser;
  const notify = deps.notify ?? createOrgNotification;

  router.get('/mine', authGuard, async (req, res) => {
    const admin = deps.getAdmin()!;
    const { data, error } = await admin
      .from('organization_members')
      .select(`
        id,
        role,
        status,
        created_at,
        organization:organizations (
          id,
          name,
          business_email,
          country,
          state,
          business_address,
          website,
          primary_contact_name,
          primary_contact_phone,
          owner_user_id,
          created_at,
          updated_at
        )
      `)
      .eq('user_id', req.auth!.userId)
      .in('status', ['active', 'invited'])
      .order('created_at', { ascending: true });

    if (error) {
      console.error('Failed to load memberships:', error);
      res.status(500).json({ error: 'Unable to load organization memberships.' });
      return;
    }

    const rows = data ?? [];
    const memberships = rows
      .filter((r) => r.status === 'active')
      .map((r) => ({
        role: r.role,
        status: r.status,
        organization: r.organization,
      }));
    const pendingInvitations = rows
      .filter((r) => r.status === 'invited')
      .map((r) => ({
        memberId: r.id,
        role: r.role,
        status: r.status,
        created_at: r.created_at,
        organization: r.organization,
      }));

    res.json({ memberships, pendingInvitations });
  });

  router.post('/invitations/:memberId/respond', authGuard, async (req, res) => {
    const { memberId } = req.params;
    if (!uuidSchema.safeParse(memberId).success) {
      res.status(400).json({ error: 'Invalid invitation identifier.' });
      return;
    }

    const parsed = respondInvitationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid invitation response action.' });
      return;
    }

    const admin = deps.getAdmin()!;
    const { data: invite, error: lookupError } = await admin
      .from('organization_members')
      .select('id, organization_id, user_id, role, status')
      .eq('id', memberId)
      .eq('user_id', req.auth!.userId)
      .eq('status', 'invited')
      .maybeSingle();

    if (lookupError || !invite) {
      res.status(404).json({ error: 'Pending invitation not found for your account.' });
      return;
    }

    if (parsed.data.action === 'accept') {
      const { error: updateErr } = await admin
        .from('organization_members')
        .update({ status: 'active' })
        .eq('id', invite.id)
        .eq('user_id', req.auth!.userId)
        .eq('status', 'invited');

      if (updateErr) {
        const mapped = mapPgError(updateErr, 'Unable to accept invitation.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      await deps.auditLogger({
        organizationId: String(invite.organization_id),
        actorUserId: req.auth!.userId,
        action: 'member.invitation_accepted',
        entityType: 'organization_member',
        entityId: String(invite.id),
        metadata: { role: invite.role, email: req.auth!.email },
      });

      res.json({ status: 'active', organizationId: invite.organization_id });
      return;
    }

    const { error: deleteErr } = await admin
      .from('organization_members')
      .delete()
      .eq('id', invite.id)
      .eq('user_id', req.auth!.userId)
      .eq('status', 'invited');

    if (deleteErr) {
      const mapped = mapPgError(deleteErr, 'Unable to decline invitation.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    await deps.auditLogger({
      organizationId: String(invite.organization_id),
      actorUserId: req.auth!.userId,
      action: 'member.invitation_declined',
      entityType: 'organization_member',
      entityId: String(invite.id),
      metadata: { role: invite.role, email: req.auth!.email },
    });

    res.json({ status: 'declined', organizationId: invite.organization_id });
  });

  router.post('/', authGuard, async (req, res) => {
    const admin = deps.getAdmin()!;

    // Verify caller identity independently of RLS
    if (!req.auth?.userId || !req.auth.email) {
      res.status(403).json({ error: 'A verified authenticated email account is required to create an organization.' });
      return;
    }

    // Explicitly reject client attempts to specify another owner or membership role
    if (req.body && typeof req.body === 'object') {
      const rawBody = req.body as Record<string, unknown>;
      if ('owner_user_id' in rawBody && rawBody.owner_user_id !== undefined && rawBody.owner_user_id !== req.auth.userId) {
        res.status(403).json({ error: 'Organizations can only be created with the authenticated user as owner.' });
        return;
      }
      if ('role' in rawBody || 'organization_id' in rawBody) {
        res.status(400).json({ error: 'Unexpected membership parameters in organization creation request.' });
        return;
      }
    }

    const parsed = orgInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Please verify your organization details.',
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    // Ensure profile exists and email remains pinned to Supabase Auth
    const { error: profileError } = await admin.from('profiles').upsert(
      {
        id: req.auth.userId,
        email: req.auth.email,
        full_name: parsed.data.primary_contact_name,
      },
      { onConflict: 'id', ignoreDuplicates: true }
    );

    if (profileError) {
      console.error('Profile upsert error during organization create:', profileError);
      res.status(500).json({ error: 'Unable to initialize user profile for organization creation.' });
      return;
    }

    const insertPayload = {
      name: parsed.data.name,
      business_email: parsed.data.business_email,
      country: parsed.data.country,
      state: parsed.data.state,
      business_address: parsed.data.business_address,
      website: parsed.data.website,
      primary_contact_name: parsed.data.primary_contact_name,
      primary_contact_phone: parsed.data.primary_contact_phone,
      owner_user_id: req.auth.userId,
    };

    const { data: org, error: orgError } = await admin
      .from('organizations')
      .insert(insertPayload)
      .select('*')
      .single();

    if (orgError || !org) {
      console.error('Organization create error:', orgError);
      const mapped = mapPgError(orgError, 'Failed to create organization.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    if (org.owner_user_id !== req.auth.userId) {
      await admin.from('organizations').delete().eq('id', org.id);
      res.status(500).json({ error: 'Organization ownership verification failed.' });
      return;
    }

    const { error: memberError } = await admin.from('organization_members').insert({
      organization_id: org.id,
      user_id: req.auth.userId,
      role: 'owner',
      status: 'active',
    });

    if (memberError) {
      console.error('Owner assignment error:', memberError);
      const { error: rollbackError } = await admin.from('organizations').delete().eq('id', org.id);
      if (rollbackError) {
        console.error('Failed to rollback orphaned organization after member insert failure:', rollbackError);
      }
      res.status(500).json({ error: 'Unable to assign organization owner.' });
      return;
    }

    await deps.auditLogger({
      organizationId: org.id,
      actorUserId: req.auth.userId,
      action: 'organization.created',
      entityType: 'organization',
      entityId: org.id,
      metadata: { name: org.name, owner_user_id: req.auth.userId },
    });

    res.status(201).json({ organization: org });
  });

  router.get('/current', authGuard, orgGuard, async (req, res) => {
    const admin = deps.getAdmin()!;
    const { data, error } = await admin
      .from('organizations')
      .select(`
        *,
        owner:profiles!organizations_owner_user_id_fkey(id, full_name, email)
      `)
      .eq('id', req.org!.organizationId)
      .single();

    if (error || !data) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }

    res.json({ organization: data, role: req.org!.role });
  });

  router.patch(
    '/current',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin']),
    async (req, res) => {
      const admin = deps.getAdmin()!;

      if (req.body && typeof req.body === 'object' && 'owner_user_id' in (req.body as Record<string, unknown>)) {
        res.status(403).json({ error: 'Organization ownership must be transferred through the ownership transfer workflow.' });
        return;
      }

      const parsed = orgInputSchema.partial().safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation failed.', details: parsed.error.flatten().fieldErrors });
        return;
      }

      if (Object.keys(parsed.data).length === 0) {
        res.status(400).json({ error: 'At least one organization field must be provided for update.' });
        return;
      }

      const { data, error } = await admin
        .from('organizations')
        .update(parsed.data)
        .eq('id', req.org!.organizationId)
        .select(`
          *,
          owner:profiles!organizations_owner_user_id_fkey(id, full_name, email)
        `)
        .single();

      if (error || !data) {
        console.error('Organization update error:', error);
        const mapped = mapPgError(error, 'Failed to update organization.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      await deps.auditLogger({
        organizationId: req.org!.organizationId,
        actorUserId: req.auth!.userId,
        action: 'organization.updated',
        entityType: 'organization',
        entityId: req.org!.organizationId,
      });

      res.json({ organization: data });
    }
  );

  router.get('/profile', authGuard, async (req, res) => {
    const admin = deps.getAdmin()!;
    const { data, error } = await admin
      .from('profiles')
      .select('id, email, full_name, job_title, phone')
      .eq('id', req.auth!.userId)
      .single();

    if (error || !data) {
      res.status(404).json({ error: 'Profile not found.' });
      return;
    }

    res.json({ profile: data });
  });

  router.patch('/profile', authGuard, async (req, res) => {
    const admin = deps.getAdmin()!;

    if (req.body && typeof req.body === 'object') {
      const rawBody = req.body as Record<string, unknown>;
      if ('email' in rawBody && rawBody.email !== undefined && rawBody.email !== req.auth!.email) {
        res.status(403).json({ error: 'Profile email is managed through Supabase Auth and cannot be changed independently.' });
        return;
      }
    }

    const parsed = profileInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid profile details.', details: parsed.error.flatten().fieldErrors });
      return;
    }

    const { data, error } = await admin
      .from('profiles')
      .upsert({
        id: req.auth!.userId,
        email: req.auth!.email,
        full_name: parsed.data.full_name,
        job_title: parsed.data.job_title,
        phone: parsed.data.phone,
      })
      .select('id, email, full_name, job_title, phone')
      .single();

    if (error || !data) {
      console.error('Profile update error:', error);
      res.status(500).json({ error: 'Failed to update profile.' });
      return;
    }

    res.json({ profile: data });
  });

  router.get('/members', authGuard, orgGuard, async (req, res) => {
    const admin = deps.getAdmin()!;
    const { data, error } = await admin
      .from('organization_members')
      .select(`
        id,
        organization_id,
        user_id,
        role,
        status,
        created_at,
        profile:profiles!organization_members_user_id_fkey(id, email, full_name, job_title, phone)
      `)
      .eq('organization_id', req.org!.organizationId)
      .order('created_at', { ascending: true });

    if (error) {
      console.error('Load organization members error:', error);
      res.status(500).json({ error: 'Unable to load organization team members.' });
      return;
    }

    const roleOrder: Record<string, number> = { owner: 0, admin: 1, analyst: 2, viewer: 3 };
    const sorted = (data ?? []).slice().sort((a, b) => {
      const diff = (roleOrder[String(a.role)] ?? 9) - (roleOrder[String(b.role)] ?? 9);
      if (diff !== 0) return diff;
      return new Date(String(a.created_at)).getTime() - new Date(String(b.created_at)).getTime();
    });

    res.json({ members: sorted });
  });

  router.post(
    '/members/invite',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin']),
    async (req, res) => {
      if (req.body && typeof req.body === 'object' && (req.body as Record<string, unknown>).role === 'owner') {
        res.status(403).json({ error: 'Members cannot be invited directly as owner. Use ownership transfer instead.' });
        return;
      }

      const parsed = inviteMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Please provide a valid member email and role.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const admin = deps.getAdmin()!;
      const orgId = req.org!.organizationId;
      const normalizedEmail = parsed.data.email.trim().toLowerCase();

      if (normalizedEmail === req.auth!.email.toLowerCase()) {
        res.status(400).json({ error: 'You are already a member of this organization.' });
        return;
      }

      let targetUserId: string | null = null;
      const { data: existingProfile } = await admin
        .from('profiles')
        .select('id, email, full_name')
        .ilike('email', normalizedEmail)
        .limit(1)
        .maybeSingle();

      if (existingProfile?.id) {
        targetUserId = String(existingProfile.id);
      } else {
        const { data: inviteAuthRes, error: inviteAuthErr } = await admin.auth.admin.inviteUserByEmail(
          normalizedEmail,
          {
            data: {
              invited_org_id: orgId,
              invited_role: parsed.data.role,
            },
          }
        );

        if (inviteAuthErr || !inviteAuthRes?.user?.id) {
          res.status(400).json({
            error:
              inviteAuthErr?.message ||
              'Unable to invite an unregistered email automatically. Ask the teammate to register in ClearPort first, then send an invite.',
          });
          return;
        }

        targetUserId = inviteAuthRes.user.id;
        await admin.from('profiles').upsert(
          {
            id: targetUserId,
            email: normalizedEmail,
            full_name: '',
          },
          { onConflict: 'id', ignoreDuplicates: true }
        );
      }

      const { data: existingMember } = await admin
        .from('organization_members')
        .select('id, role, status')
        .eq('organization_id', orgId)
        .eq('user_id', targetUserId)
        .maybeSingle();

      let memberRecord: Record<string, unknown> | null = null;
      if (existingMember) {
        if (existingMember.status === 'active') {
          res.status(409).json({ error: 'This user is already an active member of the organization.' });
          return;
        }
        if (existingMember.status === 'invited') {
          res.status(409).json({ error: 'An invitation is already pending for this user.' });
          return;
        }
        const { data: updated, error: reactivateErr } = await admin
          .from('organization_members')
          .update({ role: parsed.data.role, status: 'invited' })
          .eq('id', existingMember.id)
          .eq('organization_id', orgId)
          .select(`
            id,
            organization_id,
            user_id,
            role,
            status,
            created_at,
            profile:profiles!organization_members_user_id_fkey(id, email, full_name, job_title, phone)
          `)
          .single();

        if (reactivateErr || !updated) {
          const mapped = mapPgError(reactivateErr, 'Failed to re-invite member.');
          res.status(mapped.status).json({ error: mapped.message });
          return;
        }
        memberRecord = updated as Record<string, unknown>;
      } else {
        const { data: created, error: insertErr } = await admin
          .from('organization_members')
          .insert({
            organization_id: orgId,
            user_id: targetUserId,
            role: parsed.data.role,
            status: 'invited',
          })
          .select(`
            id,
            organization_id,
            user_id,
            role,
            status,
            created_at,
            profile:profiles!organization_members_user_id_fkey(id, email, full_name, job_title, phone)
          `)
          .single();

        if (insertErr || !created) {
          const mapped = mapPgError(insertErr, 'Failed to invite team member.');
          res.status(mapped.status).json({ error: mapped.message });
          return;
        }
        memberRecord = created as Record<string, unknown>;
      }

      await deps.auditLogger({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'member.invited',
        entityType: 'organization_member',
        entityId: String(memberRecord.id),
        metadata: { email: normalizedEmail, role: parsed.data.role },
      });

      await notify(admin, {
        organizationId: orgId,
        userId: targetUserId,
        category: 'team',
        title: 'Organization invitation sent',
        body: `You have been invited to join this organization as ${parsed.data.role}.`,
      });

      res.status(201).json({ member: memberRecord });
    }
  );

  router.patch(
    '/members/:memberId',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin']),
    async (req, res) => {
      const { memberId } = req.params;
      if (!uuidSchema.safeParse(memberId).success) {
        res.status(400).json({ error: 'Invalid member identifier.' });
        return;
      }

      if (req.body && typeof req.body === 'object' && (req.body as Record<string, unknown>).role === 'owner') {
        res.status(403).json({ error: 'Use ownership transfer to assign the organization owner role.' });
        return;
      }

      const parsed = updateMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid membership update parameters.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      if (!parsed.data.role && !parsed.data.status) {
        res.status(400).json({ error: 'Provide a role or status update.' });
        return;
      }

      const admin = deps.getAdmin()!;
      const orgId = req.org!.organizationId;
      const { data: target, error: findErr } = await admin
        .from('organization_members')
        .select('id, user_id, role, status')
        .eq('id', memberId)
        .eq('organization_id', orgId)
        .maybeSingle();

      if (findErr || !target) {
        res.status(404).json({ error: 'Team member not found in this organization.' });
        return;
      }

      if (target.user_id === req.auth!.userId) {
        res.status(403).json({ error: 'You cannot modify your own membership role or status.' });
        return;
      }

      if (target.role === 'owner') {
        res.status(403).json({ error: 'Organization owner membership cannot be modified directly.' });
        return;
      }

      if (target.role === 'admin' && req.org!.role !== 'owner') {
        res.status(403).json({ error: 'Only the organization owner can modify another administrator.' });
        return;
      }

      const updatePayload: Record<string, unknown> = {};
      if (parsed.data.role) updatePayload.role = parsed.data.role;
      if (parsed.data.status) updatePayload.status = parsed.data.status;

      const { data: updated, error: updateErr } = await admin
        .from('organization_members')
        .update(updatePayload)
        .eq('id', memberId)
        .eq('organization_id', orgId)
        .select(`
          id,
          organization_id,
          user_id,
          role,
          status,
          created_at,
          profile:profiles!organization_members_user_id_fkey(id, email, full_name, job_title, phone)
        `)
        .single();

      if (updateErr || !updated) {
        const mapped = mapPgError(updateErr, 'Failed to update team member.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      await deps.auditLogger({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'member.updated',
        entityType: 'organization_member',
        entityId: memberId,
        metadata: updatePayload,
      });

      res.json({ member: updated });
    }
  );

  router.delete(
    '/members/:memberId',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin']),
    async (req, res) => {
      const { memberId } = req.params;
      if (!uuidSchema.safeParse(memberId).success) {
        res.status(400).json({ error: 'Invalid member identifier.' });
        return;
      }

      const admin = deps.getAdmin()!;
      const orgId = req.org!.organizationId;
      const { data: target, error: findErr } = await admin
        .from('organization_members')
        .select('id, user_id, role, status')
        .eq('id', memberId)
        .eq('organization_id', orgId)
        .maybeSingle();

      if (findErr || !target) {
        res.status(404).json({ error: 'Team member not found in this organization.' });
        return;
      }

      if (target.user_id === req.auth!.userId) {
        res.status(403).json({ error: 'You cannot remove your own membership.' });
        return;
      }

      if (target.role === 'owner') {
        res.status(403).json({ error: 'Transfer organization ownership before removing the owner.' });
        return;
      }

      if (target.role === 'admin' && req.org!.role !== 'owner') {
        res.status(403).json({ error: 'Only the organization owner can remove another administrator.' });
        return;
      }

      const { error: deleteErr } = await admin
        .from('organization_members')
        .delete()
        .eq('id', memberId)
        .eq('organization_id', orgId);

      if (deleteErr) {
        const mapped = mapPgError(deleteErr, 'Failed to remove team member.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      await deps.auditLogger({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'member.removed',
        entityType: 'organization_member',
        entityId: memberId,
        metadata: { removed_user_id: target.user_id, previous_role: target.role },
      });

      res.json({ deletedId: memberId });
    }
  );

  router.post(
    '/transfer-ownership',
    authGuard,
    orgGuard,
    roleGuard(['owner']),
    async (req, res) => {
      const parsed = transferOwnershipSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Valid new_owner_user_id is required.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      if (parsed.data.new_owner_user_id === req.auth!.userId) {
        res.status(400).json({ error: 'You are already the organization owner.' });
        return;
      }

      const userClient = getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Supabase user client unavailable for ownership transfer.' });
        return;
      }

      const { data, error } = await userClient.rpc('transfer_organization_ownership', {
        p_organization_id: req.org!.organizationId,
        p_new_owner_user_id: parsed.data.new_owner_user_id,
      });

      if (error || !data) {
        const mapped = mapPgError(error, 'Failed to transfer organization ownership.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      const admin = deps.getAdmin();
      await notify(admin, {
        organizationId: req.org!.organizationId,
        userId: parsed.data.new_owner_user_id,
        category: 'team',
        title: 'Organization ownership transferred',
        body: 'You have been assigned as the owner of this ClearPort organization.',
      });

      res.json({ organization: data });
    }
  );

  return router;
}

export const organizationsRouter = createOrganizationsRouter();
