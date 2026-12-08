import test from 'node:test';
import assert from 'node:assert/strict';
import express, { type RequestHandler } from 'express';
import type { AddressInfo } from 'node:net';
import { createDashboardRouter } from './dashboard.ts';

function createMockQuery(result: { data: unknown; error: unknown; count?: number | null }) {
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: () => chain,
    is: () => chain,
    order: () => chain,
    limit: () => chain,
    then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

async function withDashboardServer(
  tableResults: Record<string, { data: unknown; error: unknown; count?: number | null }>,
  fn: (baseUrl: string) => Promise<void>
) {
  const app = express();
  const mockAuth: RequestHandler = (req, _res, next) => {
    req.auth = { userId: '11111111-1111-4111-8111-111111111111', email: 'analyst@importer.test' };
    next();
  };
  const mockOrg: RequestHandler = (req, _res, next) => {
    req.org = {
      userId: '11111111-1111-4111-8111-111111111111',
      email: 'analyst@importer.test',
      organizationId: '22222222-2222-4222-8222-222222222222',
      role: 'analyst',
    };
    next();
  };

  let shipmentCalls = 0;
  let containerCalls = 0;
  const mockAdmin = {
    from: (table: string) => {
      if (table === 'shipments') {
        shipmentCalls += 1;
        return createMockQuery(
          shipmentCalls === 1
            ? (tableResults.shipmentsCount ?? { data: [], error: null, count: 0 })
            : (tableResults.shipmentsRecent ?? { data: [], error: null })
        );
      }
      if (table === 'containers') {
        containerCalls += 1;
        return createMockQuery(
          containerCalls === 1
            ? (tableResults.containersCount ?? { data: [], error: null, count: 0 })
            : (tableResults.containersRecent ?? { data: [], error: null })
        );
      }
      return createMockQuery(tableResults[table] ?? { data: [], error: null });
    },
  };

  app.use(
    '/api/dashboard',
    createDashboardRouter({
      getAdmin: () => mockAdmin as never,
      requireAuthMiddleware: mockAuth,
      requireOrgContextMiddleware: mockOrg,
    })
  );

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('GET /api/dashboard/summary counts only verified recoveries with verified_at timestamp', async () => {
  await withDashboardServer(
    {
      shipmentsCount: { data: [{ id: 's1', status: 'arrived' }], error: null, count: 1 },
      containersCount: {
        data: [
          {
            id: 'c1',
            last_free_day: '2020-01-01',
            pickup_at: null,
            verification_status: 'verified',
          },
          {
            id: 'c2',
            last_free_day: null,
            pickup_at: null,
            verification_status: 'unverified',
          },
        ],
        error: null,
        count: 2,
      },
      shipmentsRecent: { data: [], error: null },
      containersRecent: { data: [], error: null },
      invoices: {
        data: [
          { id: 'i1', invoice_number: 'INV-1', total_amount_cents: 45000, status: 'extracted', created_at: '2026-12-01T00:00:00Z' },
          { id: 'i2', invoice_number: 'INV-2', total_amount_cents: 30000, status: 'audited', created_at: '2026-12-01T00:00:00Z' },
        ],
        error: null,
      },
      disputes: {
        data: [
          { id: 'd1', case_number: 'C-1', subject: 'Demurrage', claimed_amount_cents: 15000, status: 'submitted', created_at: '2026-12-01T00:00:00Z' },
          { id: 'd2', case_number: 'C-2', subject: 'Detention', claimed_amount_cents: 10000, status: 'settled', created_at: '2026-12-01T00:00:00Z' },
        ],
        error: null,
      },
      recoveries: {
        data: [
          { recovery_type: 'cash_refund', amount_cents: 15000, verification_status: 'verified', verified_at: '2026-12-01T12:00:00Z' },
          { recovery_type: 'credit_memo', amount_cents: 5000, verification_status: 'verified', verified_at: '2026-12-01T14:00:00Z' },
          { recovery_type: 'cash_refund', amount_cents: 25000, verification_status: 'pending', verified_at: null },
          { recovery_type: 'waiver', amount_cents: 10000, verification_status: 'rejected', verified_at: null },
          { recovery_type: 'cash_refund', amount_cents: 50000, verification_status: 'verified', verified_at: null },
        ],
        error: null,
      },
      audit_runs: {
        data: [
          { invoice_id: 'i2', potential_discrepancy_cents: 20000, status: 'completed', created_at: '2026-12-02T00:00:00Z' },
          { invoice_id: 'i2', potential_discrepancy_cents: 99999, status: 'completed', created_at: '2026-12-01T00:00:00Z' },
        ],
        error: null,
      },
      audit_findings: {
        data: [
          { classification: 'confirmed_discrepancy', resolution_status: 'open' },
          { classification: 'no_issue_detected', resolution_status: 'open' },
        ],
        error: null,
      },
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/dashboard/summary`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        kpis: {
          totalInvoices: number;
          invoicesUnderReview: number;
          potentialFindings: number;
          confirmedDiscrepancyUsd: number;
          activeDisputes: number;
          verifiedRecoveriesUsd: number;
          verifiedCashRecoveriesUsd: number;
          verifiedNonCashRecoveriesUsd: number;
          outstandingCases: number;
        };
        operations: {
          activeShipments: number;
          trackedContainers: number;
          unverifiedContainers: number;
          pastLfdContainers: number;
        };
      };

      assert.equal(body.kpis.totalInvoices, 2);
      assert.equal(body.kpis.invoicesUnderReview, 1);
      assert.equal(body.kpis.potentialFindings, 1);
      assert.equal(body.kpis.confirmedDiscrepancyUsd, 200);
      assert.equal(body.kpis.activeDisputes, 1);
      assert.equal(body.kpis.outstandingCases, 1);
      assert.equal(body.kpis.verifiedCashRecoveriesUsd, 150);
      assert.equal(body.kpis.verifiedNonCashRecoveriesUsd, 50);
      assert.equal(body.kpis.verifiedRecoveriesUsd, 200);
      assert.equal(body.operations.activeShipments, 1);
      assert.equal(body.operations.trackedContainers, 2);
      assert.equal(body.operations.unverifiedContainers, 1);
      assert.equal(body.operations.pastLfdContainers, 1);
    }
  );
});

test('GET /api/dashboard/summary defaults Stage 2 KPIs cleanly when 0002 tables are absent', async () => {
  await withDashboardServer(
    {
      shipmentsCount: { data: [], error: null, count: 1 },
      containersCount: { data: [], error: null, count: 0 },
      invoices: { data: null, error: { code: '42P01', message: 'relation public.invoices does not exist' } },
      disputes: { data: null, error: { code: '42P01', message: 'relation public.disputes does not exist' } },
      recoveries: { data: null, error: { code: '42P01', message: 'relation public.recoveries does not exist' } },
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/dashboard/summary`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { kpis: Record<string, number>; operations: Record<string, number> };
      assert.equal(body.operations.activeShipments, 1);
      assert.equal(body.kpis.totalInvoices, 0);
      assert.equal(body.kpis.verifiedRecoveriesUsd, 0);
    }
  );
});
