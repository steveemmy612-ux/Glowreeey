import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { normalizeContainerNumber } from '../../src/lib/maritime.ts';
import {
  AUDIT_ENGINE_VERSION,
  runDeterministicInvoiceAudit,
  US_FMC_REGULATORY_RULES,
  type AuditableContainer,
  type AuditableCrossInvoiceLineItem,
  type AuditableInvoice,
  type AuditableLineItem,
} from '../lib/auditEngine.ts';
import { createOrgNotification } from '../lib/notificationsHelper.ts';
import { mapPgError, requireAuth, requireOrgContext, requireOrgRole } from '../middleware.ts';
import { getSupabaseAdmin, getSupabaseForUser } from '../supabase.ts';

export interface AuditsRouterDeps {
  getUserClient: typeof getSupabaseForUser;
  getAdmin: typeof getSupabaseAdmin;
  notify: typeof createOrgNotification;
  requireAuthMiddleware?: RequestHandler;
  requireOrgContextMiddleware?: RequestHandler;
  requireOrgRoleMiddleware?: typeof requireOrgRole;
}

const runAuditSchema = z
  .object({
    invoice_id: z.string().uuid('Valid invoice_id is required.'),
  })
  .strict();

const resolveFindingSchema = z
  .object({
    resolution_status: z.enum(['open', 'acknowledged', 'disputed', 'resolved', 'dismissed']),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

const uuidSchema = z.string().uuid();

export function createAuditsRouter(
  deps: AuditsRouterDeps = {
    getUserClient: getSupabaseForUser,
    getAdmin: getSupabaseAdmin,
    notify: createOrgNotification,
  }
) {
  const router = Router();
  const authGuard = deps.requireAuthMiddleware ?? requireAuth;
  const orgGuard = deps.requireOrgContextMiddleware ?? requireOrgContext;
  const roleGuard = deps.requireOrgRoleMiddleware ?? requireOrgRole;

  async function ensureRegulatoryRules(admin: NonNullable<ReturnType<typeof getSupabaseAdmin>>) {
    const { data: existing, error: selectErr } = await admin
      .from('regulatory_rules')
      .select('*')
      .eq('is_active', true);

    if (!selectErr && existing && existing.length >= US_FMC_REGULATORY_RULES.length) {
      return existing as Array<{ id: string; rule_code: string }>;
    }

    const { data: upserted, error: upsertErr } = await admin
      .from('regulatory_rules')
      .upsert(US_FMC_REGULATORY_RULES, { onConflict: 'rule_code,version' })
      .select('*');

    if (upsertErr) {
      console.error('Failed to ensure regulatory rules:', upsertErr);
      return (existing ?? []) as Array<{ id: string; rule_code: string }>;
    }

    return (upserted ?? existing ?? []) as Array<{ id: string; rule_code: string }>;
  }

  router.get('/rules', authGuard, orgGuard, async (req, res) => {
    const admin = deps.getAdmin();
    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient || !admin) {
      res.status(503).json({ error: 'Database client unavailable.' });
      return;
    }

    await ensureRegulatoryRules(admin);
    const { data, error } = await userClient
      .from('regulatory_rules')
      .select('*')
      .eq('is_active', true)
      .order('effective_date', { ascending: false });

    if (error) {
      const mapped = mapPgError(error, 'Failed to load regulatory rules.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    res.json({ rules: data ?? [] });
  });

  router.get('/runs', authGuard, orgGuard, async (req, res) => {
    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Authenticated client unavailable.' });
      return;
    }

    const invoiceId = typeof req.query.invoiceId === 'string' ? req.query.invoiceId.trim() : '';
    if (invoiceId && !uuidSchema.safeParse(invoiceId).success) {
      res.status(400).json({ error: 'Invalid invoiceId query parameter.' });
      return;
    }

    let query = userClient
      .from('audit_runs')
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
          shipment_id,
          carrier:carriers ( id, scac, name, website )
        )
      `)
      .eq('organization_id', req.org!.organizationId)
      .order('created_at', { ascending: false });

    if (invoiceId) {
      query = query.eq('invoice_id', invoiceId);
    }

    const { data, error } = await query;
    if (error) {
      const mapped = mapPgError(error, 'Failed to load audit runs.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    res.json({ auditRuns: data ?? [] });
  });

  router.get('/runs/:runId', authGuard, orgGuard, async (req, res) => {
    const runIdParsed = uuidSchema.safeParse(req.params.runId);
    if (!runIdParsed.success) {
      res.status(400).json({ error: 'Invalid audit run identifier.' });
      return;
    }

    const userClient = deps.getUserClient(req.accessToken!);
    if (!userClient) {
      res.status(503).json({ error: 'Authenticated client unavailable.' });
      return;
    }

    const [runRes, findingsRes] = await Promise.all([
      userClient
        .from('audit_runs')
        .select(`
          *,
          invoice:invoices (
            id,
            invoice_number,
            invoice_date,
            due_date,
            total_amount_cents,
            currency,
            status,
            carrier_id,
            shipment_id,
            carrier:carriers ( id, scac, name, website )
          )
        `)
        .eq('id', runIdParsed.data)
        .eq('organization_id', req.org!.organizationId)
        .single(),
      userClient
        .from('audit_findings')
        .select(`
          *,
          regulatory_rule:regulatory_rules ( * ),
          line_item:invoice_line_items (
            id,
            container_number,
            charge_type,
            period_start,
            period_end,
            quantity,
            unit_rate_cents,
            line_total_cents
          )
        `)
        .eq('audit_run_id', runIdParsed.data)
        .eq('organization_id', req.org!.organizationId)
        .order('potential_impact_cents', { ascending: false })
        .order('created_at', { ascending: true }),
    ]);

    if (runRes.error || !runRes.data) {
      res.status(404).json({ error: 'Audit run not found.' });
      return;
    }

    if (findingsRes.error) {
      const mapped = mapPgError(findingsRes.error, 'Failed to load audit findings.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    res.json({
      auditRun: runRes.data,
      findings: findingsRes.data ?? [],
    });
  });

  router.post(
    '/run',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const parsed = runAuditSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Valid invoice_id is required to execute an audit.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      const admin = deps.getAdmin();
      if (!userClient || !admin) {
        res.status(503).json({ error: 'Database service unavailable.' });
        return;
      }

      const orgId = req.org!.organizationId;
      const invoiceId = parsed.data.invoice_id;

      const [invRes, itemsRes, containersRes, otherItemsRes, ruleRows] = await Promise.all([
        userClient
          .from('invoices')
          .select('id, invoice_number, invoice_date, due_date, currency, subtotal_cents, total_amount_cents, carrier_id, shipment_id, status')
          .eq('id', invoiceId)
          .eq('organization_id', orgId)
          .single(),
        userClient
          .from('invoice_line_items')
          .select('id, container_id, container_number, charge_type, description, period_start, period_end, quantity, unit_rate_cents, line_total_cents')
          .eq('invoice_id', invoiceId)
          .eq('organization_id', orgId)
          .order('created_at', { ascending: true }),
        userClient
          .from('containers')
          .select('id, container_number, cargo_availability_at, free_time_allowance_days, free_time_source, last_free_day, pickup_at, empty_return_deadline, empty_return_at, verification_status')
          .eq('organization_id', orgId),
        userClient
          .from('invoice_line_items')
          .select(`
            id,
            invoice_id,
            container_number,
            charge_type,
            period_start,
            period_end,
            unit_rate_cents,
            line_total_cents,
            invoice:invoices!inner ( id, invoice_number, status )
          `)
          .eq('organization_id', orgId)
          .neq('invoice_id', invoiceId),
        ensureRegulatoryRules(admin),
      ]);

      if (invRes.error || !invRes.data) {
        res.status(404).json({ error: 'Invoice not found in active organization.' });
        return;
      }

      const invoice = invRes.data as AuditableInvoice;
      if (invoice.status === 'void') {
        res.status(409).json({ error: 'Void invoices cannot be audited.' });
        return;
      }

      if (itemsRes.error || containersRes.error) {
        res.status(500).json({ error: 'Failed to load invoice line items or containers for auditing.' });
        return;
      }

      const containersById = new Map<string, AuditableContainer>();
      const containersByNumber = new Map<string, AuditableContainer>();
      for (const raw of (containersRes.data ?? []) as AuditableContainer[]) {
        containersById.set(raw.id, raw);
        containersByNumber.set(normalizeContainerNumber(raw.container_number), raw);
      }

      const crossInvoiceLineItems: AuditableCrossInvoiceLineItem[] = (otherItemsRes.data ?? []).map(
        (row: Record<string, unknown>) => {
          const parentInv = (Array.isArray(row.invoice) ? row.invoice[0] : row.invoice) as
            | { id?: string; invoice_number?: string; status?: string }
            | undefined;
          return {
            id: String(row.id),
            invoice_id: String(row.invoice_id),
            invoice_number: String(parentInv?.invoice_number ?? ''),
            invoice_status: String(parentInv?.status ?? ''),
            container_number: (row.container_number as string | null) ?? null,
            charge_type: String(row.charge_type ?? ''),
            period_start: (row.period_start as string | null) ?? null,
            period_end: (row.period_end as string | null) ?? null,
            unit_rate_cents: Number(row.unit_rate_cents ?? 0),
            line_total_cents: Number(row.line_total_cents ?? 0),
          };
        }
      );

      const lineItems = (itemsRes.data ?? []).map((li: Record<string, unknown>) => ({
        id: String(li.id),
        container_id: (li.container_id as string | null) ?? null,
        container_number: (li.container_number as string | null) ?? null,
        charge_type: String(li.charge_type ?? ''),
        description: (li.description as string | null) ?? null,
        period_start: (li.period_start as string | null) ?? null,
        period_end: (li.period_end as string | null) ?? null,
        quantity: Number(li.quantity ?? 0),
        unit_rate_cents: Number(li.unit_rate_cents ?? 0),
        line_total_cents: Number(li.line_total_cents ?? 0),
      })) as AuditableLineItem[];

      const result = runDeterministicInvoiceAudit({
        invoice,
        lineItems,
        containersById,
        containersByNumber,
        crossInvoiceLineItems,
      });

      const ruleIdByCode = new Map<string, string>();
      for (const r of ruleRows) {
        ruleIdByCode.set(r.rule_code, r.id);
      }

      // 1. Create running audit_run record
      const { data: createdRun, error: runInsertErr } = await userClient
        .from('audit_runs')
        .insert({
          organization_id: orgId,
          invoice_id: invoice.id,
          engine_version: AUDIT_ENGINE_VERSION,
          status: 'running',
          executed_by: req.auth!.userId,
        })
        .select('*')
        .single();

      if (runInsertErr || !createdRun) {
        const mapped = mapPgError(runInsertErr, 'Failed to initialize audit run.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      // 2. Insert deterministic findings linked to audit_run
      const findingInserts = result.findings.map((f) => ({
        organization_id: orgId,
        audit_run_id: createdRun.id,
        invoice_id: invoice.id,
        line_item_id: f.line_item_id,
        regulatory_rule_id: f.rule_code ? ruleIdByCode.get(f.rule_code) ?? null : null,
        finding_category: f.finding_category,
        classification: f.classification,
        summary: f.summary,
        explanation: f.explanation,
        potential_impact_cents: f.potential_impact_cents,
        resolution_status: 'open',
      }));

      const { error: findingsInsertErr } = await userClient
        .from('audit_findings')
        .insert(findingInserts);

      if (findingsInsertErr) {
        await userClient.from('audit_runs').delete().eq('id', createdRun.id);
        const mapped = mapPgError(findingsInsertErr, 'Failed to record audit findings.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      // 3. Complete & seal audit run deterministically via PostgreSQL RPC
      const { data: completedRun, error: completeErr } = await userClient.rpc(
        'complete_audit_run',
        { p_audit_run_id: createdRun.id }
      );

      if (completeErr || !completedRun) {
        await userClient.from('audit_runs').delete().eq('id', createdRun.id);
        const mapped = mapPgError(completeErr, 'Failed to finalize audit run.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      const { data: savedFindings } = await userClient
        .from('audit_findings')
        .select(`
          *,
          regulatory_rule:regulatory_rules ( * ),
          line_item:invoice_line_items (
            id,
            container_number,
            charge_type,
            period_start,
            period_end,
            quantity,
            unit_rate_cents,
            line_total_cents
          )
        `)
        .eq('audit_run_id', createdRun.id)
        .order('potential_impact_cents', { ascending: false });

      const impactDollars = (Number(completedRun.potential_discrepancy_cents || 0) / 100).toFixed(2);
      await deps.notify(admin, {
        organizationId: orgId,
        category: 'audit_completed',
        title: `Audit completed for invoice ${invoice.invoice_number}`,
        body:
          Number(completedRun.potential_discrepancy_cents || 0) > 0
            ? `${completedRun.findings_count} finding(s) recorded with $${impactDollars} ${invoice.currency} in quantified potential discrepancies.`
            : `${completedRun.findings_count} audit check record(s) completed with no confirmed overcharge discrepancies.`,
      });

      res.status(201).json({
        auditRun: completedRun,
        findings: savedFindings ?? [],
      });
    }
  );

  router.post(
    '/findings/:findingId/resolve',
    authGuard,
    orgGuard,
    roleGuard(['owner', 'admin', 'analyst']),
    async (req, res) => {
      const findingIdParsed = uuidSchema.safeParse(req.params.findingId);
      if (!findingIdParsed.success) {
        res.status(400).json({ error: 'Invalid finding identifier.' });
        return;
      }

      const parsed = resolveFindingSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid finding resolution update.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const userClient = deps.getUserClient(req.accessToken!);
      if (!userClient) {
        res.status(503).json({ error: 'Authenticated client unavailable.' });
        return;
      }

      const { data: existingFinding, error: lookupErr } = await userClient
        .from('audit_findings')
        .select('id, organization_id')
        .eq('id', findingIdParsed.data)
        .eq('organization_id', req.org!.organizationId)
        .single();

      if (lookupErr || !existingFinding) {
        res.status(404).json({ error: 'Audit finding not found in active organization.' });
        return;
      }

      const { data: updated, error: rpcErr } = await userClient.rpc('resolve_audit_finding', {
        p_finding_id: findingIdParsed.data,
        p_resolution_status: parsed.data.resolution_status,
        p_note: parsed.data.note ?? null,
      });

      if (rpcErr || !updated) {
        const mapped = mapPgError(rpcErr, 'Failed to update finding resolution.');
        res.status(mapped.status).json({ error: mapped.message });
        return;
      }

      res.json({ finding: updated });
    }
  );

  return router;
}

export const auditsRouter = createAuditsRouter();
