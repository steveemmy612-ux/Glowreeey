import { Router, type RequestHandler } from 'express';
import { isContainerPastLastFreeDay } from '../../src/lib/maritime.ts';
import { requireAuth, requireOrgContext } from '../middleware.ts';
import { getSupabaseAdmin } from '../supabase.ts';

export interface DashboardRouterDeps {
  getAdmin: typeof getSupabaseAdmin;
  requireAuthMiddleware?: RequestHandler;
  requireOrgContextMiddleware?: RequestHandler;
}

export function createDashboardRouter(
  deps: DashboardRouterDeps = {
    getAdmin: getSupabaseAdmin,
  }
) {
  const router = Router();
  const authGuard = deps.requireAuthMiddleware ?? requireAuth;
  const orgGuard = deps.requireOrgContextMiddleware ?? requireOrgContext;

  router.get('/summary', authGuard, orgGuard, async (req, res) => {
    const admin = deps.getAdmin()!;
    const orgId = req.org!.organizationId;
    const todayIso = new Date().toISOString().slice(0, 10);

    const [shipmentsRes, containersRes, recentShipmentsRes, recentContainersRes] = await Promise.all([
      admin
        .from('shipments')
        .select('id, status', { count: 'exact' })
        .eq('organization_id', orgId)
        .is('archived_at', null),
      admin
        .from('containers')
        .select('id, last_free_day, pickup_at, verification_status', { count: 'exact' })
        .eq('organization_id', orgId),
      admin
        .from('shipments')
        .select('id, shipment_reference, bill_of_lading_number, port_of_discharge, status, created_at')
        .eq('organization_id', orgId)
        .order('created_at', { ascending: false })
        .limit(5),
      admin
        .from('containers')
        .select('id, container_number, last_free_day, verification_status, updated_at')
        .eq('organization_id', orgId)
        .order('updated_at', { ascending: false })
        .limit(5),
    ]);

    if (shipmentsRes.error || containersRes.error || recentShipmentsRes.error || recentContainersRes.error) {
      console.error('Dashboard summary error:', {
        shipments: shipmentsRes.error,
        containers: containersRes.error,
      });
      res.status(500).json({ error: 'Unable to load dashboard summary.' });
      return;
    }

    // Safely query Stage 2+ tables if migration 0002 has been applied; otherwise default to 0/empty
    let totalInvoices = 0;
    let invoicesUnderReview = 0;
    let potentialFindings = 0;
    let confirmedDiscrepancyUsd = 0;
    let activeDisputes = 0;
    let verifiedRecoveriesUsd = 0;
    let verifiedCashRecoveriesUsd = 0;
    let verifiedNonCashRecoveriesUsd = 0;
    let outstandingCases = 0;
    let recentInvoices: Array<{
      id: string;
      invoice_number: string;
      total_amount_cents: number;
      status: string;
      created_at: string;
    }> = [];
    let recentDisputes: Array<{
      id: string;
      case_number: string;
      subject: string;
      claimed_amount_cents: number;
      status: string;
      created_at: string;
    }> = [];

    try {
      const [invRes, dispRes, recRes, runsRes, findingsRes] = await Promise.all([
        admin
          .from('invoices')
          .select('id, invoice_number, total_amount_cents, status, created_at')
          .eq('organization_id', orgId)
          .order('created_at', { ascending: false })
          .limit(50),
        admin
          .from('disputes')
          .select('id, case_number, subject, claimed_amount_cents, status, created_at')
          .eq('organization_id', orgId)
          .order('created_at', { ascending: false })
          .limit(50),
        admin
          .from('recoveries')
          .select('recovery_type, amount_cents, verification_status, verified_at')
          .eq('organization_id', orgId),
        admin
          .from('audit_runs')
          .select('invoice_id, potential_discrepancy_cents, status, created_at')
          .eq('organization_id', orgId)
          .eq('status', 'completed')
          .order('created_at', { ascending: false }),
        admin
          .from('audit_findings')
          .select('classification, resolution_status')
          .eq('organization_id', orgId),
      ]);

      if (!invRes.error && invRes.data) {
        totalInvoices = invRes.data.length;
        invoicesUnderReview = invRes.data.filter((i) => i.status === 'extracted' || i.status === 'under_review').length;
        recentInvoices = invRes.data.slice(0, 5);
      }
      if (!dispRes.error && dispRes.data) {
        activeDisputes = dispRes.data.filter((d) => d.status === 'submitted' || d.status === 'in_review').length;
        outstandingCases = dispRes.data.filter((d) => !['closed', 'settled', 'cancelled'].includes(String(d.status))).length;
        recentDisputes = dispRes.data.slice(0, 5);
      }
      if (!recRes.error && recRes.data) {
        const verifiedRows = recRes.data.filter(
          (r) => r.verification_status === 'verified' && Boolean(r.verified_at)
        );
        const cashCents = verifiedRows
          .filter((r) => r.recovery_type === 'cash_refund')
          .reduce((sum, r) => sum + Number(r.amount_cents || 0), 0);
        const totalCents = verifiedRows.reduce((sum, r) => sum + Number(r.amount_cents || 0), 0);
        const nonCashCents = totalCents - cashCents;
        verifiedCashRecoveriesUsd = cashCents / 100;
        verifiedNonCashRecoveriesUsd = nonCashCents / 100;
        verifiedRecoveriesUsd = totalCents / 100;
      }
      if (!runsRes.error && runsRes.data) {
        const seenInvoices = new Set<string>();
        let discrepancyCents = 0;
        for (const run of runsRes.data) {
          const invId = String(run.invoice_id);
          if (!seenInvoices.has(invId)) {
            seenInvoices.add(invId);
            discrepancyCents += Number(run.potential_discrepancy_cents || 0);
          }
        }
        confirmedDiscrepancyUsd = discrepancyCents / 100;
      }
      if (!findingsRes.error && findingsRes.data) {
        potentialFindings = findingsRes.data.filter(
          (f) =>
            ['confirmed_discrepancy', 'potential_regulatory_issue'].includes(String(f.classification)) &&
            ['open', 'acknowledged', 'disputed'].includes(String(f.resolution_status))
        ).length;
      }
    } catch {
      // Stage 2 tables optional until migration 0002 is run
    }

    const containersList = containersRes.data ?? [];
    const unverifiedContainers = containersList.filter((c) => c.verification_status === 'unverified').length;
    const pastLfdContainers = containersList.filter((c) =>
      isContainerPastLastFreeDay(
        {
          last_free_day: c.last_free_day as string | null,
          pickup_at: c.pickup_at as string | null,
          verification_status: c.verification_status as 'verified' | 'partial' | 'unverified',
        },
        todayIso
      )
    ).length;

    const recentActivity = [
      ...(recentShipmentsRes.data ?? []).map((s) => ({
        id: `shipment-${s.id}`,
        entityType: 'shipment' as const,
        title: `Shipment ${s.shipment_reference}`,
        detail: `B/L ${s.bill_of_lading_number} · ${s.port_of_discharge} · ${String(s.status).replace(/_/g, ' ')}`,
        timestamp: s.created_at as string,
      })),
      ...(recentContainersRes.data ?? []).map((c) => ({
        id: `container-${c.id}`,
        entityType: 'container' as const,
        title: `Container ${c.container_number}`,
        detail: `${c.last_free_day ? `LFD ${c.last_free_day}` : 'LFD pending verification'} · ${String(c.verification_status)}`,
        timestamp: c.updated_at as string,
      })),
    ]
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, 8);

    res.json({
      kpis: {
        totalInvoices,
        invoicesUnderReview,
        potentialFindings: potentialFindings > 0 ? potentialFindings : pastLfdContainers,
        confirmedDiscrepancyUsd,
        activeDisputes,
        verifiedRecoveriesUsd,
        verifiedCashRecoveriesUsd,
        verifiedNonCashRecoveriesUsd,
        outstandingCases,
      },
      operations: {
        activeShipments: shipmentsRes.count ?? 0,
        trackedContainers: containersRes.count ?? 0,
        unverifiedContainers,
        pastLfdContainers,
      },
      recentInvoices,
      recentDisputes,
      recentActivity,
    });
  });

  return router;
}

export const dashboardRouter = createDashboardRouter();
