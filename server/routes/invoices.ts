import crypto from 'node:crypto';
import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { normalizeContainerNumber } from '../../src/lib/maritime.ts';
import {
  buildScopedStoragePath,
  MAX_PDF_BYTES,
  normalizeGeminiExtraction,
  sanitizePdfFilename,
  validatePdfBuffer,
  type NormalizedInvoiceExtraction,
} from '../lib/invoiceExtractionNormalize.ts';
import { extractInvoiceFromPdfBuffer, GeminiExtractionError } from '../lib/invoiceExtractor.ts';
import {
  mapPgError,
  requireAuth,
  requireOrgContext,
  requireOrgRole,
} from '../middleware.ts';
import { getSupabaseAdmin, getSupabaseForUser, writeAuditLog } from '../supabase.ts';

export interface InvoicesRouterDeps {
  getUserClient: typeof getSupabaseForUser;
  getAdmin: typeof getSupabaseAdmin;
  extractInvoice: typeof extractInvoiceFromPdfBuffer;
  writeAudit: typeof writeAuditLog;
  requireAuthMiddleware?: RequestHandler;
  requireOrgContextMiddleware?: RequestHandler;
  requireOrgRoleMiddleware?: typeof requireOrgRole;
}

const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.')
  .nullable()
  .optional();

const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Use a 3-letter ISO currency code (e.g. USD).');

const invoiceUpdateSchema = z
  .object({
    invoice_number: z.string().trim().min(1, 'Invoice number is required.').max(100).optional(),
    invoice_date: dateOnlySchema,
    due_date: dateOnlySchema,
    currency: currencySchema.optional(),
    carrier_id: z.string().uuid().nullable().optional(),
    shipment_id: z.string().uuid().nullable().optional(),
    subtotal_cents: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
    total_amount_cents: z.number().int().min(0).max(1_000_000_000_000).optional(),
    status: z.enum(['extracted', 'under_review']).optional(),
  })
  .strict();

const lineItemInputSchema = z
  .object({
    container_id: z.string().uuid().nullable().optional(),
    container_number: z.string().trim().max(40).nullable().optional(),
    charge_type: z.string().trim().min(1, 'Charge type is required.').max(60),
    description: z.string().trim().max(400).nullable().optional(),
    period_start: dateOnlySchema,
    period_end: dateOnlySchema,
    quantity: z.coerce.number().min(0).max(1_000_000),
    unit_rate_cents: z.coerce.number().int().min(0).max(100_000_000_000),
  })
  .strict();

const fromDocumentSchema = z
  .object({
    document_id: z.string().uuid('Valid document_id is required.'),
    invoice_number: z.string().trim().min(1, 'Invoice number is required.').max(100),
    invoice_date: dateOnlySchema,
    due_date: dateOnlySchema,
    currency: currencySchema,
    carrier_id: z.string().uuid().nullable().optional(),
    shipment_id: z.string().uuid().nullable().optional(),
    subtotal_cents: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
    total_amount_cents: z.number().int().min(0).max(1_000_000_000_000),
    extraction_confidence: z.number().min(0).max(1).nullable().optional(),
    line_items: z.array(lineItemInputSchema).max(200).optional(),
  })
  .strict();

const correctFinancialsSchema = z
  .object({
    reason: z.string().trim().min(5, 'Correction reason must be at least 5 characters.').max(500),
    subtotal_cents: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
    total_amount_cents: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
    currency: currencySchema.nullable().optional(),
  })
  .strict();

function mapInvoiceTriggerError(
  error: { code?: string; message?: string } | null,
  fallback: string
): { status: number; message: string } {
  const msg = error?.message ?? '';
  if (msg.includes('locked after review') || msg.includes('cannot be modified') || msg.includes('cannot be deleted')) {
    return { status: 409, message: msg };
  }
  if (msg.includes('correct_invoice_financials') || msg.includes('mark_invoice_reviewed')) {
    return { status: 409, message: msg };
  }
  if (msg.includes('Insufficient permissions') || msg.includes('Only organization owners or admins')) {
    return { status: 403, message: msg };
  }
  if (msg.includes('chk_invoice_due_after_date')) {
    return { status: 400, message: 'Due date cannot be earlier than invoice date.' };
  }
  if (msg.includes('chk_line_item_period_range')) {
    return { status: 400, message: 'Line item period end date cannot precede start date.' };
  }
  return mapPgError(error, fallback);
}

export function createInvoicesRouter(
  deps: InvoicesRouterDeps = {
    getUserClient: getSupabaseForUser,
    getAdmin: getSupabaseAdmin,
    extractInvoice: extractInvoiceFromPdfBuffer,
    writeAudit: writeAuditLog,
  }
) {
  const router = Router();
  const authGuard = deps.requireAuthMiddleware ?? requireAuth;
  const orgGuard = deps.requireOrgContextMiddleware ?? requireOrgContext;
  const roleGuard = deps.requireOrgRoleMiddleware ?? requireOrgRole;

  async function resolveMatchingContext(
    userClient: NonNullable<ReturnType<typeof getSupabaseForUser>>,
    orgId: string
  ) {
    const [carriersRes, shipmentsRes, containersRes] = await Promise.all([
      userClient.from('carriers').select('id, scac, name').eq('is_active', true),
      userClient
        .from('shipments')
        .select('id, shipment_reference, bill_of_lading_number')
        .eq('organization_id', orgId),
      userClient
        .from('containers')
        .select('id, container_number, shipment_id')
        .eq('organization_id', orgId),
    ]);

    return {
      carriers: (carriersRes.data ?? []) as Array<{ id: string; scac: string; name: string }>,
      shipments: (shipmentsRes.data ?? []) as Array<{
        id: string;
        shipment_reference: string;
        bill_of_lading_number: string;
      }>,
      containers: (containersRes.data ?? []) as Array<{
        id: string;
        container_number: string;
        shipment_id: string;
      }>,
    };
  }

  async function findDuplicateInvoice(
    userClient: NonNullable<ReturnType<typeof getSupabaseForUser>>,
    orgId: string,
    invoiceNumber: string,
    carrierId: string | null
  ): Promise<string | null> {
    let query = userClient
      .from('invoices')
      .select('id')
      .eq('organization_id', orgId)
      .ilike('invoice_number', invoiceNumber.trim());

    if (carrierId) {
      query = query.eq('carrier_id', carrierId);
    } else {
      query = query.is('carrier_id', null);
    }

    const { data } = await query.limit(1);
    return (data?.[0]?.id as string | undefined) ?? null;
  }

  async function extractAndPersistForDocument(params: {
    userClient: NonNullable<ReturnType<typeof getSupabaseForUser>>;
    orgId: string;
    userId: string;
    doc: Record<string, unknown>;
    pdfBuffer: Buffer;
    overrideShipmentId?: string | null;
    overrideCarrierId?: string | null;
  }): Promise<
    | {
        ok: true;
        invoice: Record<string, unknown>;
        lineItems: Array<Record<string, unknown>>;
        document: Record<string, unknown>;
        extraction: NormalizedInvoiceExtraction;
      }
    | {
        ok: false;
        status: number;
        code: string;
        error: string;
        existingInvoiceId?: string;
        document: Record<string, unknown>;
        extraction?: NormalizedInvoiceExtraction;
      }
  > {
    const { userClient, orgId, userId, doc, pdfBuffer } = params;
    const docId = doc.id as string;
    const context = await resolveMatchingContext(userClient, orgId);

    let rawExtraction;
    try {
      rawExtraction = await deps.extractInvoice(pdfBuffer);
    } catch (err) {
      await userClient
        .from('documents')
        .update({ processing_status: 'failed' })
        .eq('id', docId)
        .eq('organization_id', orgId);

      const gErr =
        err instanceof GeminiExtractionError
          ? err
          : new GeminiExtractionError('EXTRACTION_FAILED', 'Unable to extract invoice fields.', 502);

      return {
        ok: false,
        status: gErr.status,
        code: gErr.code,
        error: gErr.message,
        document: { ...doc, processing_status: 'failed' },
      };
    }

    const normalized = normalizeGeminiExtraction(rawExtraction, context);
    if (params.overrideCarrierId && context.carriers.some((c) => c.id === params.overrideCarrierId)) {
      normalized.carrierId = params.overrideCarrierId;
    }
    if (params.overrideShipmentId && context.shipments.some((s) => s.id === params.overrideShipmentId)) {
      normalized.shipmentId = params.overrideShipmentId;
    }

    if (!normalized.isValidInvoice) {
      await userClient
        .from('documents')
        .update({ processing_status: 'failed' })
        .eq('id', docId)
        .eq('organization_id', orgId);

      return {
        ok: false,
        status: 422,
        code: 'UNSUPPORTED_PDF',
        error:
          normalized.rejectionReason ||
          'The uploaded PDF does not appear to be a legible freight or terminal invoice.',
        document: { ...doc, processing_status: 'failed' },
        extraction: normalized,
      };
    }

    if (
      !normalized.invoiceNumber ||
      normalized.totalAmountCents === null ||
      !normalized.currency
    ) {
      await userClient
        .from('documents')
        .update({ processing_status: 'failed' })
        .eq('id', docId)
        .eq('organization_id', orgId);

      const missingCore = [
        !normalized.invoiceNumber ? 'invoice_number' : null,
        normalized.totalAmountCents === null ? 'total_amount_cents' : null,
        !normalized.currency ? 'currency' : null,
      ].filter((v): v is string => Boolean(v));

      return {
        ok: false,
        status: 422,
        code: 'MISSING_REQUIRED_FIELDS',
        error: `Extraction could not reliably read required invoice fields (${missingCore.join(', ')}). Review the PDF and enter the missing verified fields manually.`,
        document: { ...doc, processing_status: 'failed' },
        extraction: normalized,
      };
    }

    const duplicateId = await findDuplicateInvoice(
      userClient,
      orgId,
      normalized.invoiceNumber,
      normalized.carrierId
    );
    if (duplicateId) {
      await userClient
        .from('documents')
        .update({ processing_status: 'failed' })
        .eq('id', docId)
        .eq('organization_id', orgId);

      return {
        ok: false,
        status: 409,
        code: 'DUPLICATE_INVOICE',
        error: `Invoice "${normalized.invoiceNumber}" already exists for this carrier in your organization.`,
        existingInvoiceId: duplicateId,
        document: { ...doc, processing_status: 'failed' },
        extraction: normalized,
      };
    }

    const initialStatus = normalized.needsReview ? 'under_review' : 'extracted';

    const { data: createdInvoice, error: invErr } = await userClient
      .from('invoices')
      .insert({
        organization_id: orgId,
        document_id: docId,
        shipment_id: normalized.shipmentId,
        carrier_id: normalized.carrierId,
        invoice_number: normalized.invoiceNumber,
        invoice_date: normalized.invoiceDate,
        due_date: normalized.dueDate,
        currency: normalized.currency,
        subtotal_cents: normalized.subtotalCents,
        total_amount_cents: normalized.totalAmountCents,
        status: initialStatus,
        extraction_confidence: normalized.extractionConfidence,
        created_by: userId,
      })
      .select(`
        *,
        document:documents(id, original_filename, mime_type, byte_size, processing_status, storage_path, created_at),
        carrier:carriers(id, scac, name, website),
        shipment:shipments(id, shipment_reference, bill_of_lading_number, port_of_discharge, terminal_name)
      `)
      .single();

    if (invErr || !createdInvoice) {
      await userClient
        .from('documents')
        .update({ processing_status: 'failed' })
        .eq('id', docId)
        .eq('organization_id', orgId);

      if (invErr?.code === '23505') {
        return {
          ok: false,
          status: 409,
          code: 'DUPLICATE_INVOICE',
          error: `Invoice "${normalized.invoiceNumber}" already exists in your organization.`,
          document: { ...doc, processing_status: 'failed' },
          extraction: normalized,
        };
      }

      const mapped = mapInvoiceTriggerError(invErr, 'Failed to save extracted invoice.');
      return {
        ok: false,
        status: mapped.status,
        code: 'INVOICE_PERSIST_FAILED',
        error: mapped.message,
        document: { ...doc, processing_status: 'failed' },
        extraction: normalized,
      };
    }

    let insertedItems: Array<Record<string, unknown>> = [];
    if (normalized.lineItems.length > 0) {
      const linePayloads = normalized.lineItems.map((item) => ({
        organization_id: orgId,
        invoice_id: createdInvoice.id,
        container_id: item.container_id,
        container_number: item.container_number,
        charge_type: item.charge_type,
        description: item.description,
        period_start: item.period_start,
        period_end: item.period_end,
        quantity: item.quantity,
        unit_rate_cents: item.unit_rate_cents,
      }));

      const { data: itemsData, error: itemsErr } = await userClient
        .from('invoice_line_items')
        .insert(linePayloads)
        .select('*, container:containers(id, container_number, verification_status, last_free_day)');

      if (itemsErr) {
        // Roll back partial invoice if line item insertion fails
        await userClient
          .from('invoices')
          .delete()
          .eq('id', createdInvoice.id)
          .eq('organization_id', orgId);
        await userClient
          .from('documents')
          .update({ processing_status: 'failed' })
          .eq('id', docId)
          .eq('organization_id', orgId);

        const mapped = mapInvoiceTriggerError(itemsErr, 'Failed to save extracted line items.');
        return {
          ok: false,
          status: mapped.status,
          code: 'LINE_ITEMS_PERSIST_FAILED',
          error: mapped.message,
          document: { ...doc, processing_status: 'failed' },
          extraction: normalized,
        };
      }
      insertedItems = (itemsData ?? []) as Array<Record<string, unknown>>;
    }

    await userClient
      .from('documents')
      .update({ processing_status: 'extracted' })
      .eq('id', docId)
      .eq('organization_id', orgId);

    await deps.writeAudit({
      organizationId: orgId,
      actorUserId: userId,
      action: 'invoice.extracted',
      entityType: 'invoice',
      entityId: createdInvoice.id as string,
      metadata: {
        document_id: docId,
        invoice_number: normalized.invoiceNumber,
        confidence: normalized.extractionConfidence,
        line_items_count: insertedItems.length,
        missing_fields: normalized.missingFields,
      },
    });

    return {
      ok: true,
      invoice: createdInvoice as Record<string, unknown>,
      lineItems: insertedItems,
      document: { ...doc, processing_status: 'extracted' },
      extraction: normalized,
    };
  }

  router.get('/', authGuard, orgGuard, async (req, res) => {
    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Supabase user client unavailable.' });
      return;
    }

    const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';

    let query = userClient
      .from('invoices')
      .select(`
        *,
        document:documents(id, original_filename, mime_type, byte_size, processing_status, storage_path, created_at),
        carrier:carriers(id, scac, name, website),
        shipment:shipments(id, shipment_reference, bill_of_lading_number, port_of_discharge, terminal_name),
        invoice_line_items(count)
      `)
      .eq('organization_id', req.org!.organizationId)
      .order('created_at', { ascending: false });

    if (status && status !== 'all') {
      query = query.eq('status', status);
    }
    if (search) {
      const cleaned = search.replace(/[%_,()]/g, '');
      if (cleaned) {
        query = query.ilike('invoice_number', `%${cleaned}%`);
      }
    }

    const { data, error } = await query;
    if (error) {
      console.error('List invoices error:', error);
      res.status(500).json({ error: 'Unable to load invoices.' });
      return;
    }

    const invoices = (data ?? []).map((row: Record<string, unknown>) => {
      const counts = row.invoice_line_items as Array<{ count: number }> | undefined;
      return {
        ...row,
        line_items_count: counts?.[0]?.count ?? 0,
      };
    });

    res.json({ invoices });
  });

  router.get('/documents', authGuard, orgGuard, async (req, res) => {
    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Supabase user client unavailable.' });
      return;
    }

    const { data, error } = await userClient
      .from('documents')
      .select('id, original_filename, mime_type, byte_size, processing_status, storage_path, created_at, invoices(id, invoice_number, status)')
      .eq('organization_id', req.org!.organizationId)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      console.error('List documents error:', error);
      res.status(500).json({ error: 'Unable to load uploaded documents.' });
      return;
    }

    res.json({ documents: data ?? [] });
  });

  router.get('/documents/:documentId/download-url', authGuard, orgGuard, async (req, res) => {
    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Supabase user client unavailable.' });
      return;
    }

    const docId = z.string().uuid().safeParse(req.params.documentId);
    if (!docId.success) {
      res.status(400).json({ error: 'Invalid document identifier.' });
      return;
    }

    const { data: doc, error } = await userClient
      .from('documents')
      .select('id, organization_id, storage_bucket, storage_path, original_filename')
      .eq('id', docId.data)
      .eq('organization_id', req.org!.organizationId)
      .single();

    if (error || !doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const pathStr = String(doc.storage_path ?? '');
    if (
      !pathStr.startsWith(`${req.org!.organizationId}/`) ||
      pathStr.includes('..') ||
      pathStr.length <= 37
    ) {
      res.status(403).json({ error: 'Invalid document storage path.' });
      return;
    }

    const { data: signed, error: signErr } = await userClient.storage
      .from('documents')
      .createSignedUrl(pathStr, 60);

    if (signErr || !signed?.signedUrl) {
      console.error('Signed URL error:', signErr);
      res.status(500).json({ error: 'Unable to generate secure document download URL.' });
      return;
    }

    res.json({
      signedUrl: signed.signedUrl,
      filename: doc.original_filename,
      expiresInSeconds: 60,
    });
  });

  router.get('/:id', authGuard, orgGuard, async (req, res) => {
    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Supabase user client unavailable.' });
      return;
    }

    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: 'Invalid invoice identifier.' });
      return;
    }

    const [invRes, itemsRes] = await Promise.all([
      userClient
        .from('invoices')
        .select(`
          *,
          document:documents(id, original_filename, mime_type, byte_size, processing_status, storage_path, created_at),
          carrier:carriers(id, scac, name, website),
          shipment:shipments(id, shipment_reference, bill_of_lading_number, port_of_discharge, terminal_name)
        `)
        .eq('id', id.data)
        .eq('organization_id', req.org!.organizationId)
        .single(),
      userClient
        .from('invoice_line_items')
        .select('*, container:containers(id, container_number, verification_status, last_free_day)')
        .eq('invoice_id', id.data)
        .eq('organization_id', req.org!.organizationId)
        .order('created_at', { ascending: true }),
    ]);

    if (invRes.error || !invRes.data) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }

    let auditLogs: Array<Record<string, unknown>> = [];
    if (req.org!.role === 'owner' || req.org!.role === 'admin') {
      const { data: logsData } = await userClient
        .from('audit_logs')
        .select('id, action, actor_user_id, metadata, created_at')
        .eq('organization_id', req.org!.organizationId)
        .eq('entity_type', 'invoice')
        .eq('entity_id', id.data)
        .order('created_at', { ascending: false })
        .limit(20);
      auditLogs = (logsData ?? []) as Array<Record<string, unknown>>;
    }

    res.json({
      invoice: invRes.data,
      lineItems: itemsRes.data ?? [],
      auditLogs,
    });
  });

  router.get('/:id/document-url', authGuard, orgGuard, async (req, res) => {
    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Supabase user client unavailable.' });
      return;
    }

    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: 'Invalid invoice identifier.' });
      return;
    }

    const { data: invoice, error: invErr } = await userClient
      .from('invoices')
      .select('id, document_id')
      .eq('id', id.data)
      .eq('organization_id', req.org!.organizationId)
      .single();

    if (invErr || !invoice || !invoice.document_id) {
      res.status(404).json({ error: 'No source PDF document is linked to this invoice.' });
      return;
    }

    const { data: doc, error: docErr } = await userClient
      .from('documents')
      .select('id, storage_path, original_filename')
      .eq('id', invoice.document_id)
      .eq('organization_id', req.org!.organizationId)
      .single();

    if (docErr || !doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const pathStr = String(doc.storage_path ?? '');
    if (
      !pathStr.startsWith(`${req.org!.organizationId}/`) ||
      pathStr.includes('..') ||
      pathStr.length <= 37
    ) {
      res.status(403).json({ error: 'Invalid document storage path.' });
      return;
    }

    const { data: signed, error: signErr } = await userClient.storage
      .from('documents')
      .createSignedUrl(pathStr, 60);

    if (signErr || !signed?.signedUrl) {
      res.status(500).json({ error: 'Unable to generate signed document URL.' });
      return;
    }

    res.json({
      signedUrl: signed.signedUrl,
      filename: doc.original_filename,
      expiresInSeconds: 60,
    });
  });

  router.post(
    '/upload',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    express.raw({ type: ['application/pdf', 'application/octet-stream'], limit: '16mb' }),
    async (req, res) => {
      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Supabase user client unavailable.' });
        return;
      }

      if (!Buffer.isBuffer(req.body)) {
        res.status(400).json({
          error: 'Upload body must be a binary PDF with Content-Type: application/pdf.',
        });
        return;
      }

      const pdfCheck = validatePdfBuffer(req.body);
      if (!pdfCheck.ok) {
        res.status(400).json({ error: pdfCheck.error, code: 'INVALID_PDF' });
        return;
      }

      const rawFilename =
        typeof req.query.filename === 'string'
          ? req.query.filename
          : typeof req.headers['x-file-name'] === 'string'
            ? decodeURIComponent(req.headers['x-file-name'])
            : 'invoice.pdf';
      const safeFilename = sanitizePdfFilename(rawFilename);
      const storagePath = buildScopedStoragePath(
        req.org!.organizationId,
        crypto.randomUUID(),
        safeFilename
      );
      const sha256Hash = crypto.createHash('sha256').update(req.body).digest('hex');

      const overrideShipmentId =
        typeof req.query.shipmentId === 'string' && z.string().uuid().safeParse(req.query.shipmentId).success
          ? req.query.shipmentId
          : null;
      const overrideCarrierId =
        typeof req.query.carrierId === 'string' && z.string().uuid().safeParse(req.query.carrierId).success
          ? req.query.carrierId
          : null;

      const { error: uploadErr } = await userClient.storage
        .from('documents')
        .upload(storagePath, req.body, {
          contentType: 'application/pdf',
          upsert: false,
        });

      if (uploadErr) {
        console.error('Storage upload error:', uploadErr);
        res.status(502).json({
          error: 'Failed to store PDF in private organization storage.',
          code: 'STORAGE_UPLOAD_FAILED',
        });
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
          document_type: 'invoice',
          processing_status: 'processing',
          uploaded_by: req.auth!.userId,
        })
        .select('*')
        .single();

      if (docErr || !doc) {
        await userClient.storage.from('documents').remove([storagePath]).catch(() => {});
        console.error('Document metadata insert error:', docErr);
        const mapped = mapPgError(docErr, 'Failed to save document metadata.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      await deps.writeAudit({
        organizationId: req.org!.organizationId,
        actorUserId: req.auth!.userId,
        action: 'document.uploaded',
        entityType: 'document',
        entityId: doc.id as string,
        metadata: {
          original_filename: safeFilename,
          byte_size: req.body.length,
          sha256_hash: sha256Hash,
        },
      });

      const result = await extractAndPersistForDocument({
        userClient,
        orgId: req.org!.organizationId,
        userId: req.auth!.userId,
        doc: doc as Record<string, unknown>,
        pdfBuffer: req.body,
        overrideShipmentId,
        overrideCarrierId,
      });

      if (!result.ok) {
        res.status(result.status).json({
          error: result.error,
          code: result.code,
          existingInvoiceId: result.existingInvoiceId,
          document: result.document,
          extraction: result.extraction,
        });
        return;
      }

      res.status(201).json({
        document: result.document,
        invoice: result.invoice,
        lineItems: result.lineItems,
        extraction: result.extraction,
      });
    }
  );

  router.post(
    '/documents/:documentId/extract',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Supabase user client unavailable.' });
        return;
      }

      const docId = z.string().uuid().safeParse(req.params.documentId);
      if (!docId.success) {
        res.status(400).json({ error: 'Invalid document identifier.' });
        return;
      }

      const { data: doc, error: docErr } = await userClient
        .from('documents')
        .select('*')
        .eq('id', docId.data)
        .eq('organization_id', req.org!.organizationId)
        .single();

      if (docErr || !doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const { data: existingLinked } = await userClient
        .from('invoices')
        .select('id, invoice_number')
        .eq('document_id', docId.data)
        .eq('organization_id', req.org!.organizationId)
        .limit(1);

      if (existingLinked && existingLinked.length > 0) {
        res.status(409).json({
          error: `This document is already linked to invoice ${existingLinked[0].invoice_number}.`,
          code: 'DOCUMENT_ALREADY_LINKED',
          existingInvoiceId: existingLinked[0].id,
        });
        return;
      }

      const { data: blob, error: dlErr } = await userClient.storage
        .from('documents')
        .download(doc.storage_path as string);

      if (dlErr || !blob) {
        res.status(502).json({ error: 'Unable to retrieve PDF from private storage for extraction.' });
        return;
      }

      const pdfBuffer = Buffer.from(await blob.arrayBuffer());
      if (pdfBuffer.length > MAX_PDF_BYTES) {
        res.status(400).json({ error: 'Stored PDF exceeds 15 MB limit.' });
        return;
      }

      await userClient
        .from('documents')
        .update({ processing_status: 'processing' })
        .eq('id', docId.data)
        .eq('organization_id', req.org!.organizationId);

      const result = await extractAndPersistForDocument({
        userClient,
        orgId: req.org!.organizationId,
        userId: req.auth!.userId,
        doc: doc as Record<string, unknown>,
        pdfBuffer,
      });

      if (!result.ok) {
        res.status(result.status).json({
          error: result.error,
          code: result.code,
          existingInvoiceId: result.existingInvoiceId,
          document: result.document,
          extraction: result.extraction,
        });
        return;
      }

      res.status(201).json({
        document: result.document,
        invoice: result.invoice,
        lineItems: result.lineItems,
        extraction: result.extraction,
      });
    }
  );

  router.post(
    '/from-document',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Supabase user client unavailable.' });
        return;
      }

      const parsed = fromDocumentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Please check invoice fields.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const data = parsed.data;
      if (data.invoice_date && data.due_date && data.due_date < data.invoice_date) {
        res.status(400).json({ error: 'Due date cannot precede invoice date.' });
        return;
      }

      const duplicateId = await findDuplicateInvoice(
        userClient,
        req.org!.organizationId,
        data.invoice_number,
        data.carrier_id ?? null
      );
      if (duplicateId) {
        res.status(409).json({
          error: `Invoice "${data.invoice_number}" already exists in your organization.`,
          code: 'DUPLICATE_INVOICE',
          existingInvoiceId: duplicateId,
        });
        return;
      }

      const { data: createdInvoice, error: invErr } = await userClient
        .from('invoices')
        .insert({
          organization_id: req.org!.organizationId,
          document_id: data.document_id,
          shipment_id: data.shipment_id ?? null,
          carrier_id: data.carrier_id ?? null,
          invoice_number: data.invoice_number,
          invoice_date: data.invoice_date ?? null,
          due_date: data.due_date ?? null,
          currency: data.currency,
          subtotal_cents: data.subtotal_cents ?? null,
          total_amount_cents: data.total_amount_cents,
          status: 'under_review',
          extraction_confidence: data.extraction_confidence ?? null,
          created_by: req.auth!.userId,
        })
        .select(`
          *,
          document:documents(id, original_filename, mime_type, byte_size, processing_status, storage_path, created_at),
          carrier:carriers(id, scac, name, website),
          shipment:shipments(id, shipment_reference, bill_of_lading_number, port_of_discharge, terminal_name)
        `)
        .single();

      if (invErr || !createdInvoice) {
        const mapped = mapInvoiceTriggerError(invErr, 'Unable to create invoice from document.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      let lineItems: Array<Record<string, unknown>> = [];
      if (data.line_items && data.line_items.length > 0) {
        const { data: itemsData, error: itemsErr } = await userClient
          .from('invoice_line_items')
          .insert(
            data.line_items.map((item) => ({
              organization_id: req.org!.organizationId,
              invoice_id: createdInvoice.id,
              container_id: item.container_id ?? null,
              container_number: item.container_number ? normalizeContainerNumber(item.container_number) : null,
              charge_type: item.charge_type,
              description: item.description ?? null,
              period_start: item.period_start ?? null,
              period_end: item.period_end ?? null,
              quantity: item.quantity,
              unit_rate_cents: item.unit_rate_cents,
            }))
          )
          .select('*, container:containers(id, container_number, verification_status, last_free_day)');

        if (itemsErr) {
          await userClient.from('invoices').delete().eq('id', createdInvoice.id);
          const mapped = mapInvoiceTriggerError(itemsErr, 'Failed to save invoice line items.');
          res.status(mapped.status).json({ error: mapped.message });
          return;
        }
        lineItems = (itemsData ?? []) as Array<Record<string, unknown>>;
      }

      await userClient
        .from('documents')
        .update({ processing_status: 'extracted' })
        .eq('id', data.document_id)
        .eq('organization_id', req.org!.organizationId);

      res.status(201).json({ invoice: createdInvoice, lineItems });
    }
  );

  router.patch(
    '/:id',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Supabase user client unavailable.' });
        return;
      }

      const id = z.string().uuid().safeParse(req.params.id);
      if (!id.success) {
        res.status(400).json({ error: 'Invalid invoice identifier.' });
        return;
      }

      const parsed = invoiceUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid invoice values.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      if (
        parsed.data.invoice_date &&
        parsed.data.due_date &&
        parsed.data.due_date < parsed.data.invoice_date
      ) {
        res.status(400).json({ error: 'Due date cannot precede invoice date.' });
        return;
      }

      const { data, error } = await userClient
        .from('invoices')
        .update(parsed.data)
        .eq('id', id.data)
        .eq('organization_id', req.org!.organizationId)
        .select(`
          *,
          document:documents(id, original_filename, mime_type, byte_size, processing_status, storage_path, created_at),
          carrier:carriers(id, scac, name, website),
          shipment:shipments(id, shipment_reference, bill_of_lading_number, port_of_discharge, terminal_name)
        `)
        .single();

      if (error || !data) {
        if (!error) {
          res.status(404).json({ error: 'Invoice not found.' });
          return;
        }
        const mapped = mapInvoiceTriggerError(error, 'Failed to update invoice.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      await deps.writeAudit({
        organizationId: req.org!.organizationId,
        actorUserId: req.auth!.userId,
        action: 'invoice.updated',
        entityType: 'invoice',
        entityId: data.id as string,
      });

      res.json({ invoice: data });
    }
  );

  router.post(
    '/:id/line-items',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Supabase user client unavailable.' });
        return;
      }

      const id = z.string().uuid().safeParse(req.params.id);
      if (!id.success) {
        res.status(400).json({ error: 'Invalid invoice identifier.' });
        return;
      }

      const parsed = lineItemInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid line item fields.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      if (
        parsed.data.period_start &&
        parsed.data.period_end &&
        parsed.data.period_end < parsed.data.period_start
      ) {
        res.status(400).json({ error: 'Line item end date cannot precede start date.' });
        return;
      }

      const normContainer = parsed.data.container_number
        ? normalizeContainerNumber(parsed.data.container_number)
        : null;
      let containerId = parsed.data.container_id ?? null;
      if (!containerId && normContainer) {
        const { data: foundContainer } = await userClient
          .from('containers')
          .select('id')
          .eq('organization_id', req.org!.organizationId)
          .eq('container_number', normContainer)
          .limit(1);
        containerId = (foundContainer?.[0]?.id as string | undefined) ?? null;
      }

      const { data, error } = await userClient
        .from('invoice_line_items')
        .insert({
          organization_id: req.org!.organizationId,
          invoice_id: id.data,
          container_id: containerId,
          container_number: normContainer,
          charge_type: parsed.data.charge_type,
          description: parsed.data.description ?? null,
          period_start: parsed.data.period_start ?? null,
          period_end: parsed.data.period_end ?? null,
          quantity: parsed.data.quantity,
          unit_rate_cents: parsed.data.unit_rate_cents,
        })
        .select('*, container:containers(id, container_number, verification_status, last_free_day)')
        .single();

      if (error || !data) {
        const mapped = mapInvoiceTriggerError(error, 'Unable to add line item.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.status(201).json({ lineItem: data });
    }
  );

  router.patch(
    '/:id/line-items/:itemId',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Supabase user client unavailable.' });
        return;
      }

      const id = z.string().uuid().safeParse(req.params.id);
      const itemId = z.string().uuid().safeParse(req.params.itemId);
      if (!id.success || !itemId.success) {
        res.status(400).json({ error: 'Invalid invoice or line item identifier.' });
        return;
      }

      const parsed = lineItemInputSchema.partial().safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid line item values.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      if (
        parsed.data.period_start &&
        parsed.data.period_end &&
        parsed.data.period_end < parsed.data.period_start
      ) {
        res.status(400).json({ error: 'Line item end date cannot precede start date.' });
        return;
      }

      const updatePayload: Record<string, unknown> = { ...parsed.data };
      if (parsed.data.container_number !== undefined) {
        updatePayload.container_number = parsed.data.container_number
          ? normalizeContainerNumber(parsed.data.container_number)
          : null;
      }

      const { data, error } = await userClient
        .from('invoice_line_items')
        .update(updatePayload)
        .eq('id', itemId.data)
        .eq('invoice_id', id.data)
        .eq('organization_id', req.org!.organizationId)
        .select('*, container:containers(id, container_number, verification_status, last_free_day)')
        .single();

      if (error || !data) {
        if (!error) {
          res.status(404).json({ error: 'Line item not found.' });
          return;
        }
        const mapped = mapInvoiceTriggerError(error, 'Unable to update line item.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.json({ lineItem: data });
    }
  );

  router.delete(
    '/:id/line-items/:itemId',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Supabase user client unavailable.' });
        return;
      }

      const id = z.string().uuid().safeParse(req.params.id);
      const itemId = z.string().uuid().safeParse(req.params.itemId);
      if (!id.success || !itemId.success) {
        res.status(400).json({ error: 'Invalid invoice or line item identifier.' });
        return;
      }

      const { error } = await userClient
        .from('invoice_line_items')
        .delete()
        .eq('id', itemId.data)
        .eq('invoice_id', id.data)
        .eq('organization_id', req.org!.organizationId);

      if (error) {
        const mapped = mapInvoiceTriggerError(error, 'Unable to delete line item.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.status(204).send();
    }
  );

  router.post(
    '/:id/recalculate',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Supabase user client unavailable.' });
        return;
      }

      const id = z.string().uuid().safeParse(req.params.id);
      if (!id.success) {
        res.status(400).json({ error: 'Invalid invoice identifier.' });
        return;
      }

      const { data, error } = await userClient.rpc('recalculate_invoice_totals', {
        p_invoice_id: id.data,
      });

      if (error || !data) {
        const mapped = mapInvoiceTriggerError(error, 'Unable to recalculate invoice totals.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.json({ invoice: data });
    }
  );

  router.post(
    '/:id/review',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Supabase user client unavailable.' });
        return;
      }

      const id = z.string().uuid().safeParse(req.params.id);
      if (!id.success) {
        res.status(400).json({ error: 'Invalid invoice identifier.' });
        return;
      }

      const { data, error } = await userClient.rpc('mark_invoice_reviewed', {
        p_invoice_id: id.data,
      });

      if (error || !data) {
        const mapped = mapInvoiceTriggerError(error, 'Unable to mark invoice as reviewed.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.json({ invoice: data });
    }
  );

  router.post(
    '/:id/correct-financials',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin']),
    async (req, res) => {
      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Supabase user client unavailable.' });
        return;
      }

      const id = z.string().uuid().safeParse(req.params.id);
      if (!id.success) {
        res.status(400).json({ error: 'Invalid invoice identifier.' });
        return;
      }

      const parsed = correctFinancialsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Please provide a valid correction reason and financial values.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const { data, error } = await userClient.rpc('correct_invoice_financials', {
        p_invoice_id: id.data,
        p_reason: parsed.data.reason,
        p_subtotal_cents: parsed.data.subtotal_cents ?? null,
        p_total_amount_cents: parsed.data.total_amount_cents ?? null,
        p_currency: parsed.data.currency ?? null,
      });

      if (error || !data) {
        const mapped = mapInvoiceTriggerError(error, 'Unable to correct invoice financials.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.json({ invoice: data });
    }
  );

  router.delete(
    '/:id',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin']),
    async (req, res) => {
      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Supabase user client unavailable.' });
        return;
      }

      const id = z.string().uuid().safeParse(req.params.id);
      if (!id.success) {
        res.status(400).json({ error: 'Invalid invoice identifier.' });
        return;
      }

      const { error } = await userClient
        .from('invoices')
        .delete()
        .eq('id', id.data)
        .eq('organization_id', req.org!.organizationId);

      if (error) {
        const mapped = mapInvoiceTriggerError(error, 'Unable to delete invoice.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.status(204).send();
    }
  );

  return router;
}

export const invoicesRouter = createInvoicesRouter();
