import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { createOrgNotification } from '../lib/notificationsHelper.ts';
import { mapPgError, requireAuth, requireOrgContext, requireOrgRole } from '../middleware.ts';
import { getSupabaseAdmin, getSupabaseForUser, writeAuditLog } from '../supabase.ts';

export interface DisputesRouterDeps {
  getUserClient: typeof getSupabaseForUser;
  getAdmin: typeof getSupabaseAdmin;
  notify: typeof createOrgNotification;
  writeAudit: typeof writeAuditLog;
  requireAuthMiddleware?: RequestHandler;
  requireOrgContextMiddleware?: RequestHandler;
  requireOrgRoleMiddleware?: typeof requireOrgRole;
}

const uuidSchema = z.string().uuid();

const createDisputeSchema = z
  .object({
    invoice_id: z.string().uuid('Valid invoice_id is required.'),
    case_number: z.string().trim().min(2).max(60).optional(),
    recipient_name: z.string().trim().min(1, 'Recipient name is required.').max(160),
    recipient_email: z
      .string()
      .trim()
      .email('Invalid recipient email format.')
      .max(254)
      .nullable()
      .optional()
      .or(z.literal('').transform(() => null)),
    subject: z.string().trim().min(3, 'Dispute subject is required.').max(250),
    draft_body: z.string().trim().min(10, 'Dispute body is required.').max(20000),
    claimed_amount_cents: z.number().int().min(0).max(1_000_000_000_000),
    finding_ids: z.array(z.string().uuid()).max(100).optional(),
    document_ids: z.array(z.string().uuid()).max(50).optional(),
  })
  .strict();

const updateDraftSchema = z
  .object({
    recipient_name: z.string().trim().min(1).max(160).optional(),
    recipient_email: z
      .string()
      .trim()
      .email('Invalid recipient email format.')
      .max(254)
      .nullable()
      .optional()
      .or(z.literal('').transform(() => null)),
    subject: z.string().trim().min(3).max(250).optional(),
    draft_body: z.string().trim().min(10).max(20000).optional(),
    claimed_amount_cents: z.number().int().min(0).max(1_000_000_000_000).optional(),
  })
  .strict();

const attachEvidenceSchema = z
  .object({
    document_id: z.string().uuid().nullable().optional(),
    finding_id: z.string().uuid().nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict()
  .refine((v) => Boolean(v.document_id || v.finding_id || (v.note && v.note.length > 0)), {
    message: 'Provide a document, audit finding, or evidence note.',
  });

const submitDisputeSchema = z
  .object({
    submission_method: z
      .enum(['carrier_portal', 'billing_email', 'edi_dispute_desk', 'other'])
      .default('billing_email'),
    external_reference: z.string().trim().max(120).nullable().optional(),
    submission_note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

const appendEventSchema = z
  .object({
    event_type: z.enum([
      'correspondence',
      'carrier_response',
      'escalation',
      'internal_note',
    ]),
    description: z.string().trim().min(2, 'Event description is required.').max(2000),
  })
  .strict();

const updateStatusSchema = z
  .object({
    status: z.enum(['in_review', 'settled', 'rejected', 'closed', 'cancelled']),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

function generateCaseNumber(invoiceNumber: string): string {
  const year = new Date().getUTCFullYear();
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  const invPart = invoiceNumber.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase() || 'INV';
  return `DSP-${year}-${invPart}-${suffix}`;
}

export function createDisputesRouter(
  deps: DisputesRouterDeps = {
    getUserClient: getSupabaseForUser,
    getAdmin: getSupabaseAdmin,
    notify: createOrgNotification,
    writeAudit: writeAuditLog,
  }
) {
  const router = Router();
  const authGuard = deps.requireAuthMiddleware ?? requireAuth;
  const orgGuard = deps.requireOrgContextMiddleware ?? requireOrgContext;
  const roleGuard = deps.requireOrgRoleMiddleware ?? requireOrgRole;

  router.get('/', authGuard, orgGuard, async (req, res) => {
    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Authenticated client unavailable.' });
      return;
    }

    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    let query = userClient
      .from('disputes')
      .select(`
        *,
        invoice:invoices (
          id,
          invoice_number,
          invoice_date,
          total_amount_cents,
          currency,
          status,
          carrier_id,
          carrier:carriers ( id, scac, name, website )
        ),
        dispute_evidence ( id )
      `)
      .eq('organization_id', req.org!.organizationId)
      .order('updated_at', { ascending: false });

    if (statusFilter) {
      query = query.eq('status', statusFilter);
    }

    const { data, error } = await query;
    if (error) {
      const mapped = mapPgError(error, 'Failed to load disputes.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    const disputes = (data ?? []).map((row: Record<string, unknown>) => {
      const ev = Array.isArray(row.dispute_evidence) ? row.dispute_evidence : [];
      return {
        ...row,
        evidence_count: ev.length,
        dispute_evidence: undefined,
      };
    });

    res.json({ disputes });
  });

  router.get('/:id', authGuard, orgGuard, async (req, res) => {
    const parsedId = uuidSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Invalid dispute identifier.' });
      return;
    }

    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Authenticated client unavailable.' });
      return;
    }

    const orgId = req.org!.organizationId;
    const [dispRes, evRes, eventsRes] = await Promise.all([
      userClient
        .from('disputes')
        .select(`
          *,
          invoice:invoices (
            id,
            invoice_number,
            invoice_date,
            total_amount_cents,
            currency,
            status,
            carrier_id,
            carrier:carriers ( id, scac, name, website )
          )
        `)
        .eq('id', parsedId.data)
        .eq('organization_id', orgId)
        .single(),
      userClient
        .from('dispute_evidence')
        .select(`
          *,
          document:documents ( id, original_filename, mime_type, created_at ),
          finding:audit_findings ( id, finding_category, classification, summary, potential_impact_cents, resolution_status )
        `)
        .eq('dispute_id', parsedId.data)
        .eq('organization_id', orgId)
        .order('created_at', { ascending: true }),
      userClient
        .from('dispute_events')
        .select(`
          *,
          actor:profiles!dispute_events_actor_user_id_fkey ( id, full_name, email )
        `)
        .eq('dispute_id', parsedId.data)
        .eq('organization_id', orgId)
        .order('created_at', { ascending: false }),
    ]);

    if (dispRes.error || !dispRes.data) {
      res.status(404).json({ error: 'Dispute not found.' });
      return;
    }

    res.json({
      dispute: dispRes.data,
      evidence: evRes.data ?? [],
      events: eventsRes.data ?? [],
    });
  });

  router.post(
    '/',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const parsed = createDisputeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Please check your dispute draft fields.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Authenticated client unavailable.' });
        return;
      }

      const orgId = req.org!.organizationId;
      const { data: invoice, error: invErr } = await userClient
        .from('invoices')
        .select('id, invoice_number, document_id, status')
        .eq('id', parsed.data.invoice_id)
        .eq('organization_id', orgId)
        .single();

      if (invErr || !invoice) {
        res.status(404).json({ error: 'Invoice not found in active organization.' });
        return;
      }
      if (invoice.status === 'void') {
        res.status(409).json({ error: 'Cannot create a dispute for a void invoice.' });
        return;
      }

      const caseNumber = parsed.data.case_number || generateCaseNumber(String(invoice.invoice_number));

      const { data: created, error: createErr } = await userClient
        .from('disputes')
        .insert({
          organization_id: orgId,
          invoice_id: invoice.id,
          case_number: caseNumber,
          recipient_name: parsed.data.recipient_name,
          recipient_email: parsed.data.recipient_email ?? null,
          subject: parsed.data.subject,
          draft_body: parsed.data.draft_body,
          claimed_amount_cents: parsed.data.claimed_amount_cents,
          status: 'draft',
          created_by: req.auth!.userId,
        })
        .select('*')
        .single();

      if (createErr || !created) {
        const mapped = mapPgError(createErr, 'Failed to create dispute draft.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      // Attach initial findings & documents cleanly as dispute_evidence
      const evidenceRows: Array<{
        organization_id: string;
        dispute_id: string;
        document_id: string | null;
        finding_id: string | null;
        note: string | null;
      }> = [];

      const docSet = new Set<string>(parsed.data.document_ids ?? []);
      if (invoice.document_id) {
        docSet.add(String(invoice.document_id));
      }

      for (const docId of docSet) {
        evidenceRows.push({
          organization_id: orgId,
          dispute_id: created.id,
          document_id: docId,
          finding_id: null,
          note: docId === invoice.document_id ? 'Source invoice PDF document' : 'Supporting evidence document',
        });
      }

      for (const findingId of parsed.data.finding_ids ?? []) {
        evidenceRows.push({
          organization_id: orgId,
          dispute_id: created.id,
          document_id: null,
          finding_id: findingId,
          note: 'Linked deterministic audit finding',
        });
      }

      if (evidenceRows.length > 0) {
        const { error: evErr } = await userClient.from('dispute_evidence').insert(evidenceRows);
        if (evErr) {
          console.error('Failed to attach initial dispute evidence:', evErr);
        }
      }

      await userClient.from('dispute_events').insert({
        organization_id: orgId,
        dispute_id: created.id,
        event_type: 'draft_created',
        description: `Draft dispute ${created.case_number} created for invoice ${invoice.invoice_number} (claimed ${(created.claimed_amount_cents / 100).toFixed(2)}). Pending explicit customer approval before submission.`,
        actor_user_id: req.auth!.userId,
      });

      res.status(201).json({ dispute: created });
    }
  );

  router.patch(
    '/:id',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const parsedId = uuidSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(400).json({ error: 'Invalid dispute identifier.' });
        return;
      }

      const parsed = updateDraftSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid dispute update payload.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }
      if (Object.keys(parsed.data).length === 0) {
        res.status(400).json({ error: 'No fields provided for update.' });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Authenticated client unavailable.' });
        return;
      }

      const { data: existing, error: lookupErr } = await userClient
        .from('disputes')
        .select('id, status')
        .eq('id', parsedId.data)
        .eq('organization_id', req.org!.organizationId)
        .single();

      if (lookupErr || !existing) {
        res.status(404).json({ error: 'Dispute not found.' });
        return;
      }
      if (existing.status !== 'draft') {
        res.status(409).json({
          error: 'Only draft disputes can be edited. Approved or submitted disputes are locked for audit integrity.',
        });
        return;
      }

      const { data: updated, error: updateErr } = await userClient
        .from('disputes')
        .update(parsed.data)
        .eq('id', parsedId.data)
        .eq('organization_id', req.org!.organizationId)
        .select('*')
        .single();

      if (updateErr || !updated) {
        const mapped = mapPgError(updateErr, 'Failed to update dispute draft.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.json({ dispute: updated });
    }
  );

  router.post(
    '/:id/evidence',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const parsedId = uuidSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(400).json({ error: 'Invalid dispute identifier.' });
        return;
      }

      const parsed = attachEvidenceSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid evidence attachment request.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Authenticated client unavailable.' });
        return;
      }

      const orgId = req.org!.organizationId;
      const { data: dispute, error: dispErr } = await userClient
        .from('disputes')
        .select('id, status')
        .eq('id', parsedId.data)
        .eq('organization_id', orgId)
        .single();

      if (dispErr || !dispute) {
        res.status(404).json({ error: 'Dispute not found.' });
        return;
      }
      if (!['draft', 'approved'].includes(String(dispute.status))) {
        res.status(409).json({ error: 'Cannot alter evidence links after dispute submission.' });
        return;
      }

      const { data: created, error: insertErr } = await userClient
        .from('dispute_evidence')
        .insert({
          organization_id: orgId,
          dispute_id: dispute.id,
          document_id: parsed.data.document_id ?? null,
          finding_id: parsed.data.finding_id ?? null,
          note: parsed.data.note ?? null,
        })
        .select(`
          *,
          document:documents ( id, original_filename, mime_type, created_at ),
          finding:audit_findings ( id, finding_category, classification, summary, potential_impact_cents, resolution_status )
        `)
        .single();

      if (insertErr || !created) {
        const mapped = mapPgError(insertErr, 'Failed to attach dispute evidence.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.status(201).json({ evidence: created });
    }
  );

  router.delete(
    '/:id/evidence/:evidenceId',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin']),
    async (req, res) => {
      const disputeIdParsed = uuidSchema.safeParse(req.params.id);
      const evidenceIdParsed = uuidSchema.safeParse(req.params.evidenceId);
      if (!disputeIdParsed.success || !evidenceIdParsed.success) {
        res.status(400).json({ error: 'Invalid identifier.' });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Authenticated client unavailable.' });
        return;
      }

      const { error } = await userClient
        .from('dispute_evidence')
        .delete()
        .eq('id', evidenceIdParsed.data)
        .eq('dispute_id', disputeIdParsed.data)
        .eq('organization_id', req.org!.organizationId);

      if (error) {
        const mapped = mapPgError(error, 'Failed to remove evidence link.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.status(204).send();
    }
  );

  router.post(
    '/:id/approve',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin']),
    async (req, res) => {
      const parsedId = uuidSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(400).json({ error: 'Invalid dispute identifier.' });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      const admin = deps.getAdmin();
      if (!userClient || !admin) {
        res.status(503).json({ error: 'Database client unavailable.' });
        return;
      }

      const { data: dispute, error: rpcErr } = await userClient.rpc('approve_dispute', {
        p_dispute_id: parsedId.data,
      });

      if (rpcErr || !dispute) {
        const mapped = mapPgError(rpcErr, 'Failed to approve dispute.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      await deps.notify(admin, {
        organizationId: req.org!.organizationId,
        category: 'dispute_status',
        title: `Dispute ${dispute.case_number} approved for submission`,
        body: `Approved for $${(Number(dispute.claimed_amount_cents || 0) / 100).toFixed(2)} to ${dispute.recipient_name}. Ready for controlled submission.`,
      });

      res.json({ dispute });
    }
  );

  router.post(
    '/:id/submit',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const parsedId = uuidSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(400).json({ error: 'Invalid dispute identifier.' });
        return;
      }

      const parsedBody = submitDisputeSchema.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        res.status(400).json({
          error: 'Invalid submission metadata.',
          details: parsedBody.error.flatten().fieldErrors,
        });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      const admin = deps.getAdmin();
      if (!userClient || !admin) {
        res.status(503).json({ error: 'Database client unavailable.' });
        return;
      }

      const { data: dispute, error: rpcErr } = await userClient.rpc('submit_dispute', {
        p_dispute_id: parsedId.data,
      });

      if (rpcErr || !dispute) {
        const mapped = mapPgError(rpcErr, 'Failed to submit dispute.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      const methodLabel = parsedBody.data.submission_method.replace(/_/g, ' ');
      const refPart = parsedBody.data.external_reference
        ? ` · Ref: ${parsedBody.data.external_reference}`
        : '';
      const notePart = parsedBody.data.submission_note ? ` · ${parsedBody.data.submission_note}` : '';

      await userClient.from('dispute_events').insert({
        organization_id: req.org!.organizationId,
        dispute_id: dispute.id,
        event_type: 'submission_dispatch_logged',
        description: `Submission channel: ${methodLabel}${refPart}${notePart}`,
        actor_user_id: req.auth!.userId,
      });

      await deps.notify(admin, {
        organizationId: req.org!.organizationId,
        category: 'dispute_status',
        title: `Dispute ${dispute.case_number} submitted`,
        body: `Submitted to ${dispute.recipient_name} via ${methodLabel} for $${(Number(dispute.submitted_amount_cents || 0) / 100).toFixed(2)}.`,
      });

      res.json({ dispute });
    }
  );

  router.post(
    '/:id/events',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const parsedId = uuidSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(400).json({ error: 'Invalid dispute identifier.' });
        return;
      }

      const parsed = appendEventSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid dispute timeline event.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      const admin = deps.getAdmin();
      if (!userClient || !admin) {
        res.status(503).json({ error: 'Database client unavailable.' });
        return;
      }

      const orgId = req.org!.organizationId;
      const { data: dispute, error: dispErr } = await userClient
        .from('disputes')
        .select('id, case_number')
        .eq('id', parsedId.data)
        .eq('organization_id', orgId)
        .single();

      if (dispErr || !dispute) {
        res.status(404).json({ error: 'Dispute not found.' });
        return;
      }

      const { data: eventRow, error: insertErr } = await userClient
        .from('dispute_events')
        .insert({
          organization_id: orgId,
          dispute_id: dispute.id,
          event_type: parsed.data.event_type,
          description: parsed.data.description,
          actor_user_id: req.auth!.userId,
        })
        .select(`
          *,
          actor:profiles!dispute_events_actor_user_id_fkey ( id, full_name, email )
        `)
        .single();

      if (insertErr || !eventRow) {
        const mapped = mapPgError(insertErr, 'Failed to record dispute correspondence.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      if (parsed.data.event_type === 'carrier_response') {
        await deps.notify(admin, {
          organizationId: orgId,
          category: 'carrier_response',
          title: `Carrier response logged on ${dispute.case_number}`,
          body: parsed.data.description.slice(0, 240),
        });
      }

      res.status(201).json({ event: eventRow });
    }
  );

  router.post(
    '/:id/status',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const parsedId = uuidSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(400).json({ error: 'Invalid dispute identifier.' });
        return;
      }

      const parsed = updateStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid dispute status transition.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      const admin = deps.getAdmin();
      if (!userClient || !admin) {
        res.status(503).json({ error: 'Database client unavailable.' });
        return;
      }

      const orgId = req.org!.organizationId;
      const { data: existing, error: lookupErr } = await userClient
        .from('disputes')
        .select('id, case_number, status, invoice_id')
        .eq('id', parsedId.data)
        .eq('organization_id', orgId)
        .single();

      if (lookupErr || !existing) {
        res.status(404).json({ error: 'Dispute not found.' });
        return;
      }

      const targetStatus = parsed.data.status;
      if (targetStatus === 'cancelled') {
        if (!['draft', 'approved'].includes(String(existing.status))) {
          res.status(409).json({ error: 'Only unsubmitted draft or approved disputes can be cancelled.' });
          return;
        }
        if (req.org!.role !== 'owner' && req.org!.role !== 'admin') {
          res.status(403).json({ error: 'Only organization owners or admins can cancel disputes.' });
          return;
        }
      } else {
        if (!['submitted', 'in_review', 'settled', 'rejected'].includes(String(existing.status))) {
          res.status(409).json({
            error: 'Dispute must be submitted before transitioning to review, settled, rejected, or closed status.',
          });
          return;
        }
      }

      const { data: updated, error: updateErr } = await userClient
        .from('disputes')
        .update({ status: targetStatus })
        .eq('id', existing.id)
        .eq('organization_id', orgId)
        .select('*')
        .single();

      if (updateErr || !updated) {
        const mapped = mapPgError(updateErr, 'Failed to update dispute status.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      await userClient.from('dispute_events').insert({
        organization_id: orgId,
        dispute_id: existing.id,
        event_type: 'status_changed',
        description: `Status updated from ${existing.status} to ${targetStatus}${parsed.data.note ? `: ${parsed.data.note}` : ''}.`,
        actor_user_id: req.auth!.userId,
      });

      await deps.writeAudit({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'dispute.status_updated',
        entityType: 'dispute',
        entityId: existing.id,
        metadata: { from: existing.status, to: targetStatus, note: parsed.data.note ?? null },
      });

      await deps.notify(admin, {
        organizationId: orgId,
        category: 'dispute_status',
        title: `Dispute ${existing.case_number} marked ${targetStatus.replace(/_/g, ' ')}`,
        body: parsed.data.note || `Dispute status changed to ${targetStatus.replace(/_/g, ' ')}.`,
      });

      res.json({ dispute: updated });
    }
  );

  return router;
}

export const disputesRouter = createDisputesRouter();
