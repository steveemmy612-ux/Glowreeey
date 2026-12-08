import crypto from 'node:crypto';
import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  buildScopedStoragePath,
  sanitizePdfFilename,
  validatePdfBuffer,
} from '../lib/invoiceExtractionNormalize.ts';
import { createOrgNotification } from '../lib/notificationsHelper.ts';
import { mapPgError, requireAuth, requireOrgContext, requireOrgRole } from '../middleware.ts';
import { getSupabaseAdmin, getSupabaseForUser, writeAuditLog } from '../supabase.ts';

export interface RecoveriesRouterDeps {
  getUserClient: typeof getSupabaseForUser;
  getAdmin: typeof getSupabaseAdmin;
  notify: typeof createOrgNotification;
  writeAudit: typeof writeAuditLog;
  requireAuthMiddleware?: RequestHandler;
  requireOrgContextMiddleware?: RequestHandler;
  requireOrgRoleMiddleware?: typeof requireOrgRole;
}

const uuidSchema = z.string().uuid();
const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Use a 3-letter ISO currency code.');

const createRecoverySchema = z
  .object({
    invoice_id: z.string().uuid('Valid invoice_id is required.'),
    dispute_id: z.string().uuid().nullable().optional(),
    recovery_type: z.enum(['cash_refund', 'credit_memo', 'waiver', 'mitigation']),
    amount_cents: z.number().int().min(1, 'Recovery amount must be greater than zero.').max(1_000_000_000_000),
    currency: currencySchema.default('USD'),
    reference_number: z.string().trim().max(120).nullable().optional(),
    verification_document_id: z.string().uuid().nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

const updatePendingRecoverySchema = z
  .object({
    dispute_id: z.string().uuid().nullable().optional(),
    recovery_type: z.enum(['cash_refund', 'credit_memo', 'waiver', 'mitigation']).optional(),
    amount_cents: z.number().int().min(1).max(1_000_000_000_000).optional(),
    currency: currencySchema.optional(),
    reference_number: z.string().trim().max(120).nullable().optional(),
    verification_document_id: z.string().uuid().nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

const verifyRecoverySchema = z
  .object({
    verification_document_id: z.string().uuid('Supporting verification document is required.'),
    reference_number: z
      .string()
      .trim()
      .min(2, 'Reference number (minimum 2 characters) is required.')
      .max(120),
  })
  .strict();

const rejectRecoverySchema = z
  .object({
    reason: z.string().trim().min(3, 'Rejection reason (minimum 3 characters) is required.').max(500),
  })
  .strict();

export function summarizeRecoveries(
  rows: Array<{
    recovery_type: string;
    amount_cents: number;
    verification_status: string;
    verified_at: string | null;
  }>
) {
  let verifiedCashCents = 0;
  let verifiedCreditMemoCents = 0;
  let verifiedWaiverCents = 0;
  let verifiedMitigationCents = 0;
  let pendingCents = 0;
  let rejectedCents = 0;
  let verifiedCount = 0;
  let pendingCount = 0;
  let rejectedCount = 0;

  for (const row of rows) {
    const amount = Number(row.amount_cents || 0);
    if (row.verification_status === 'verified' && Boolean(row.verified_at)) {
      verifiedCount += 1;
      if (row.recovery_type === 'cash_refund') {
        verifiedCashCents += amount;
      } else if (row.recovery_type === 'credit_memo') {
        verifiedCreditMemoCents += amount;
      } else if (row.recovery_type === 'waiver') {
        verifiedWaiverCents += amount;
      } else if (row.recovery_type === 'mitigation') {
        verifiedMitigationCents += amount;
      }
    } else if (row.verification_status === 'pending') {
      pendingCount += 1;
      pendingCents += amount;
    } else if (row.verification_status === 'rejected') {
      rejectedCount += 1;
      rejectedCents += amount;
    }
  }

  const verifiedNonCashCents =
    verifiedCreditMemoCents + verifiedWaiverCents + verifiedMitigationCents;

  return {
    verifiedCashCents,
    verifiedCreditMemoCents,
    verifiedWaiverCents,
    verifiedMitigationCents,
    verifiedNonCashCents,
    verifiedTotalCents: verifiedCashCents + verifiedNonCashCents,
    pendingCents,
    rejectedCents,
    verifiedCount,
    pendingCount,
    rejectedCount,
  };
}

export function createRecoveriesRouter(
  deps: RecoveriesRouterDeps = {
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

    const { data, error } = await userClient
      .from('recoveries')
      .select(`
        *,
        invoice:invoices (
          id,
          invoice_number,
          total_amount_cents,
          currency,
          carrier:carriers ( id, scac, name, website )
        ),
        dispute:disputes (
          id,
          case_number,
          status,
          claimed_amount_cents
        ),
        verification_document:documents (
          id,
          original_filename,
          created_at
        )
      `)
      .eq('organization_id', req.org!.organizationId)
      .order('created_at', { ascending: false });

    if (error) {
      const mapped = mapPgError(error, 'Failed to load recovery records.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    const recoveries = (data ?? []) as Array<{
      recovery_type: string;
      amount_cents: number;
      verification_status: string;
      verified_at: string | null;
    }>;

    res.json({
      recoveries,
      summary: summarizeRecoveries(recoveries),
    });
  });

  router.get('/:id', authGuard, orgGuard, async (req, res) => {
    const parsedId = uuidSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Invalid recovery identifier.' });
      return;
    }

    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Authenticated client unavailable.' });
      return;
    }

    const orgId = req.org!.organizationId;
    const { data: recovery, error } = await userClient
      .from('recoveries')
      .select(`
        *,
        invoice:invoices (
          id,
          invoice_number,
          total_amount_cents,
          currency,
          carrier:carriers ( id, scac, name, website )
        ),
        dispute:disputes (
          id,
          case_number,
          status,
          claimed_amount_cents
        ),
        verification_document:documents (
          id,
          original_filename,
          created_at
        )
      `)
      .eq('id', parsedId.data)
      .eq('organization_id', orgId)
      .single();

    if (error || !recovery) {
      res.status(404).json({ error: 'Recovery record not found.' });
      return;
    }

    let history: Array<Record<string, unknown>> = [];
    if (req.org!.role === 'owner' || req.org!.role === 'admin') {
      const { data: logs } = await userClient
        .from('audit_logs')
        .select('id, action, actor_user_id, metadata, created_at')
        .eq('organization_id', orgId)
        .eq('entity_type', 'recovery')
        .eq('entity_id', parsedId.data)
        .order('created_at', { ascending: false })
        .limit(30);
      history = (logs ?? []) as Array<Record<string, unknown>>;
    }

    res.json({
      recovery: {
        ...recovery,
        history,
      },
    });
  });

  // Supporting verification document upload (does not auto-run invoice extraction)
  router.post(
    '/documents/upload',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    express.raw({ type: ['application/pdf', 'application/octet-stream'], limit: '16mb' }),
    async (req, res) => {
      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Authenticated client unavailable.' });
        return;
      }
      if (!Buffer.isBuffer(req.body)) {
        res.status(400).json({ error: 'Upload body must be a binary PDF document.' });
        return;
      }

      const pdfCheck = validatePdfBuffer(req.body);
      if (!pdfCheck.ok) {
        res.status(400).json({ error: pdfCheck.error, code: 'INVALID_PDF' });
        return;
      }

      const rawFilename =
        typeof req.headers['x-file-name'] === 'string'
          ? decodeURIComponent(req.headers['x-file-name'])
          : 'recovery-proof.pdf';
      const safeFilename = sanitizePdfFilename(rawFilename);
      const storagePath = buildScopedStoragePath(
        req.org!.organizationId,
        crypto.randomUUID(),
        safeFilename
      );
      const sha256Hash = crypto.createHash('sha256').update(req.body).digest('hex');

      const { error: uploadErr } = await userClient.storage
        .from('documents')
        .upload(storagePath, req.body, {
          contentType: 'application/pdf',
          upsert: false,
        });

      if (uploadErr) {
        res.status(502).json({ error: 'Failed to store supporting PDF document.' });
        return;
      }

      const { data: doc, error: docErr } = await userClient
        .from('documents')
        .insert({
          organization_id: req.org!.organizationId,
          storage_bucket: 'documents',
          storage_path: storagePath,
          original_filename: safeFilename,
          mime_type: 'application/pdf',
          byte_size: req.body.length,
          sha256_hash: sha256Hash,
          document_type: 'recovery_proof',
          processing_status: 'extracted',
          uploaded_by: req.auth!.userId,
        })
        .select('*')
        .single();

      if (docErr || !doc) {
        await userClient.storage.from('documents').remove([storagePath]).catch(() => {});
        const mapped = mapPgError(docErr, 'Failed to register supporting document.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.status(201).json({ document: doc });
    }
  );

  router.post(
    '/',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const parsed = createRecoverySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Please check your recovery record fields.',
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
        .select('id, invoice_number, status')
        .eq('id', parsed.data.invoice_id)
        .eq('organization_id', orgId)
        .single();

      if (invErr || !invoice) {
        res.status(404).json({ error: 'Invoice not found in active organization.' });
        return;
      }

      if (parsed.data.dispute_id) {
        const { data: disp, error: dispErr } = await userClient
          .from('disputes')
          .select('id, invoice_id')
          .eq('id', parsed.data.dispute_id)
          .eq('organization_id', orgId)
          .single();
        if (dispErr || !disp) {
          res.status(404).json({ error: 'Linked dispute not found.' });
          return;
        }
        if (disp.invoice_id !== invoice.id) {
          res.status(400).json({ error: 'Linked dispute must belong to the same invoice.' });
          return;
        }
      }

      const { data: created, error: createErr } = await userClient
        .from('recoveries')
        .insert({
          organization_id: orgId,
          invoice_id: invoice.id,
          dispute_id: parsed.data.dispute_id ?? null,
          recovery_type: parsed.data.recovery_type,
          amount_cents: parsed.data.amount_cents,
          currency: parsed.data.currency,
          reference_number: parsed.data.reference_number ?? null,
          verification_document_id: parsed.data.verification_document_id ?? null,
          verification_status: 'pending',
          created_by: req.auth!.userId,
        })
        .select('*')
        .single();

      if (createErr || !created) {
        const mapped = mapPgError(createErr, 'Failed to create recovery record.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      await deps.writeAudit({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'recovery.created',
        entityType: 'recovery',
        entityId: created.id as string,
        metadata: {
          recovery_type: parsed.data.recovery_type,
          amount_cents: parsed.data.amount_cents,
          currency: parsed.data.currency,
          note: parsed.data.note ?? null,
        },
      });

      res.status(201).json({ recovery: created });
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
        res.status(400).json({ error: 'Invalid recovery identifier.' });
        return;
      }

      const parsed = updatePendingRecoverySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid recovery update fields.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Authenticated client unavailable.' });
        return;
      }

      const { data: existing, error: lookupErr } = await userClient
        .from('recoveries')
        .select('id, verification_status')
        .eq('id', parsedId.data)
        .eq('organization_id', req.org!.organizationId)
        .single();

      if (lookupErr || !existing) {
        res.status(404).json({ error: 'Recovery record not found.' });
        return;
      }
      if (existing.verification_status !== 'pending') {
        res.status(409).json({
          error: 'Only pending recoveries can be edited. Verified or rejected recoveries are immutable.',
        });
        return;
      }

      const { note, ...updateFields } = parsed.data;
      if (Object.keys(updateFields).length > 0) {
        const { data: updated, error: updateErr } = await userClient
          .from('recoveries')
          .update(updateFields)
          .eq('id', parsedId.data)
          .eq('organization_id', req.org!.organizationId)
          .select('*')
          .single();

        if (updateErr || !updated) {
          const mapped = mapPgError(updateErr, 'Failed to update pending recovery.');
          res.status(mapped.status).json({ error: mapped.message });
          return;
        }

        await deps.writeAudit({
          organizationId: req.org!.organizationId,
          actorUserId: req.auth!.userId,
          action: 'recovery.updated',
          entityType: 'recovery',
          entityId: parsedId.data,
          metadata: { ...updateFields, note: note ?? null },
        });

        res.json({ recovery: updated });
        return;
      }

      res.json({ recovery: existing });
    }
  );

  router.post(
    '/:id/verify',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin']),
    async (req, res) => {
      const parsedId = uuidSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(400).json({ error: 'Invalid recovery identifier.' });
        return;
      }

      const parsed = verifyRecoverySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Verification document and reference number are required.',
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

      const { data: verified, error: rpcErr } = await userClient.rpc('verify_recovery', {
        p_recovery_id: parsedId.data,
        p_verification_document_id: parsed.data.verification_document_id,
        p_reference_number: parsed.data.reference_number,
      });

      if (rpcErr || !verified) {
        const mapped = mapPgError(rpcErr, 'Failed to verify recovery.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      await deps.notify(admin, {
        organizationId: req.org!.organizationId,
        category: 'recovery_verified',
        title: `Recovery verified (${String(verified.recovery_type).replace(/_/g, ' ')})`,
        body: `Verified ${(Number(verified.amount_cents || 0) / 100).toFixed(2)} ${verified.currency} with reference ${verified.reference_number}.`,
      });

      res.json({ recovery: verified });
    }
  );

  router.post(
    '/:id/reject',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin']),
    async (req, res) => {
      const parsedId = uuidSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(400).json({ error: 'Invalid recovery identifier.' });
        return;
      }

      const parsed = rejectRecoverySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Rejection reason is required.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Authenticated client unavailable.' });
        return;
      }

      const { data: rejected, error: rpcErr } = await userClient.rpc('reject_recovery', {
        p_recovery_id: parsedId.data,
        p_reason: parsed.data.reason,
      });

      if (rpcErr || !rejected) {
        const mapped = mapPgError(rpcErr, 'Failed to reject recovery.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.json({ recovery: rejected });
    }
  );

  router.delete(
    '/:id',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin']),
    async (req, res) => {
      const parsedId = uuidSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(400).json({ error: 'Invalid recovery identifier.' });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Authenticated client unavailable.' });
        return;
      }

      const { data: existing } = await userClient
        .from('recoveries')
        .select('id, verification_status')
        .eq('id', parsedId.data)
        .eq('organization_id', req.org!.organizationId)
        .single();

      if (!existing) {
        res.status(404).json({ error: 'Recovery record not found.' });
        return;
      }
      if (existing.verification_status === 'verified') {
        res.status(409).json({ error: 'Verified recoveries cannot be deleted.' });
        return;
      }

      const { error } = await userClient
        .from('recoveries')
        .delete()
        .eq('id', parsedId.data)
        .eq('organization_id', req.org!.organizationId);

      if (error) {
        const mapped = mapPgError(error, 'Failed to delete recovery.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.status(204).send();
    }
  );

  return router;
}

export const recoveriesRouter = createRecoveriesRouter();
