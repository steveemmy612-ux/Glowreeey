import { Router, type RequestHandler } from 'express';
import {
  buildFinancialReportCsv,
  buildFinancialReportData,
  type ReportAuditRunInput,
  type ReportDisputeInput,
  type ReportFindingInput,
  type ReportInvoiceInput,
  type ReportRecoveryInput,
} from '../lib/reporting.ts';
import { requireAuth, requireOrgContext } from '../middleware.ts';
import { getSupabaseAdmin, writeAuditLog } from '../supabase.ts';

export interface ReportsRouterDeps {
  getAdmin: typeof getSupabaseAdmin;
  auditLogger: typeof writeAuditLog;
  requireAuthMiddleware?: RequestHandler;
  requireOrgContextMiddleware?: RequestHandler;
}

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createReportsRouter(
  deps: ReportsRouterDeps = {
    getAdmin: getSupabaseAdmin,
    auditLogger: writeAuditLog,
  }
) {
  const router = Router();
  const authGuard = deps.requireAuthMiddleware ?? requireAuth;
  const orgGuard = deps.requireOrgContextMiddleware ?? requireOrgContext;

  async function computeReport(
    orgId: string,
    query: { start_date?: unknown; end_date?: unknown; carrier_id?: unknown }
  ) {
    const startDate =
      typeof query.start_date === 'string' && isoDateRegex.test(query.start_date)
        ? query.start_date
        : null;
    const endDate =
      typeof query.end_date === 'string' && isoDateRegex.test(query.end_date)
        ? query.end_date
        : null;
    const carrierId =
      typeof query.carrier_id === 'string' && uuidRegex.test(query.carrier_id)
        ? query.carrier_id
        : null;

    const admin = deps.getAdmin()!;
    const [invRes, runsRes, findingsRes, dispRes, recRes] = await Promise.all([
      admin
        .from('invoices')
        .select('id, invoice_number, invoice_date, carrier_id, total_amount_cents, status, created_at, carrier:carriers(id, name, scac)')
        .eq('organization_id', orgId),
      admin
        .from('audit_runs')
        .select('id, invoice_id, status, potential_discrepancy_cents, created_at')
        .eq('organization_id', orgId),
      admin
        .from('audit_findings')
        .select('audit_run_id, invoice_id, classification, potential_impact_cents')
        .eq('organization_id', orgId),
      admin
        .from('disputes')
        .select('invoice_id, case_number, claimed_amount_cents, status, created_at')
        .eq('organization_id', orgId),
      admin
        .from('recoveries')
        .select('invoice_id, recovery_type, amount_cents, verification_status, verified_at')
        .eq('organization_id', orgId),
    ]);

    if (invRes.error || runsRes.error || findingsRes.error || dispRes.error || recRes.error) {
      throw new Error('Unable to load financial reporting dataset.');
    }

    return buildFinancialReportData({
      startDate,
      endDate,
      carrierId,
      invoices: (invRes.data ?? []) as unknown as ReportInvoiceInput[],
      auditRuns: (runsRes.data ?? []) as unknown as ReportAuditRunInput[],
      findings: (findingsRes.data ?? []) as unknown as ReportFindingInput[],
      disputes: (dispRes.data ?? []) as unknown as ReportDisputeInput[],
      recoveries: (recRes.data ?? []) as unknown as ReportRecoveryInput[],
    });
  }

  router.get('/financial', authGuard, orgGuard, async (req, res) => {
    try {
      const report = await computeReport(req.org!.organizationId, req.query);
      res.json({ report });
    } catch (err) {
      console.error('Financial report error:', err);
      res.status(500).json({ error: 'Unable to generate financial report.' });
    }
  });

  router.get('/export.csv', authGuard, orgGuard, async (req, res) => {
    try {
      const report = await computeReport(req.org!.organizationId, req.query);
      const csv = buildFinancialReportCsv(report);

      await deps.auditLogger({
        organizationId: req.org!.organizationId,
        actorUserId: req.auth!.userId,
        action: 'report.exported_csv',
        entityType: 'organization',
        entityId: req.org!.organizationId,
        metadata: {
          filters: report.filters,
          invoiceCount: report.summary.totalInvoicesCount,
        },
      });

      const dateStamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="clearport-financial-report-${dateStamp}.csv"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(csv);
    } catch (err) {
      console.error('CSV export error:', err);
      res.status(500).json({ error: 'Unable to export CSV report.' });
    }
  });

  return router;
}

export const reportsRouter = createReportsRouter();
