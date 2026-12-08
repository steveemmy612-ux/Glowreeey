import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createAuditsRouter } from './audits.ts';

async function withServer(
  app: express.Express,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

test('POST /api/audits/run rejects viewers with 403', async () => {
  const app = express();
  app.use(express.json());
  app.use(
    '/api/audits',
    createAuditsRouter({
      getUserClient: () => null,
      getAdmin: () => null,
      notify: async () => false,
      requireAuthMiddleware: (req, _res, next) => {
        req.accessToken = 'tok';
        req.auth = { userId: 'user-1', email: 'viewer@test.example' };
        next();
      },
      requireOrgContextMiddleware: (req, _res, next) => {
        req.org = { userId: 'user-1', email: 'viewer@test.example', organizationId: 'org-1', role: 'viewer' };
        next();
      },
    })
  );

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/audits/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoice_id: '11111111-1111-4111-8111-111111111111' }),
    });
    assert.equal(res.status, 403);
  });
});

test('POST /api/audits/run executes deterministic checks and seals run via complete_audit_run RPC', async () => {
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const insertedFindings: Array<Record<string, unknown>> = [];

  const mockUserClient = {
    from(table: string) {
      if (table === 'invoices') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: '11111111-1111-4111-8111-111111111111',
                    invoice_number: 'MAEU-101',
                    invoice_date: '2026-12-05',
                    due_date: '2026-12-20',
                    currency: 'USD',
                    subtotal_cents: 45000,
                    total_amount_cents: 45000,
                    carrier_id: 'car-1',
                    shipment_id: 'ship-1',
                    status: 'reviewed',
                  },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'invoice_line_items') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: async () => ({
                  data: [
                    {
                      id: 'li-1',
                      container_id: 'cnt-1',
                      container_number: 'MSKU4829103',
                      charge_type: 'demurrage',
                      description: 'Demurrage Nov 27-29',
                      period_start: '2026-11-27',
                      period_end: '2026-11-29',
                      quantity: 3,
                      unit_rate_cents: 15000,
                      line_total_cents: 45000,
                    },
                  ],
                  error: null,
                }),
              }),
              neq: async () => ({ data: [], error: null }),
            }),
          }),
        };
      }
      if (table === 'containers') {
        return {
          select: () => ({
            eq: async () => ({
              data: [
                {
                  id: 'cnt-1',
                  container_number: 'MSKU4829103',
                  cargo_availability_at: '2026-11-24T08:00:00Z',
                  free_time_allowance_days: 4,
                  free_time_source: 'service_contract',
                  last_free_day: '2026-11-27',
                  pickup_at: '2026-12-02T10:00:00Z',
                  empty_return_deadline: '2026-12-06',
                  empty_return_at: null,
                  verification_status: 'verified',
                },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === 'audit_runs') {
        return {
          insert: () => ({
            select: () => ({
              single: async () => ({
                data: {
                  id: 'run-1',
                  organization_id: 'org-1',
                  invoice_id: '11111111-1111-4111-8111-111111111111',
                  status: 'running',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'audit_findings') {
        return {
          insert: async (rows: Array<Record<string, unknown>>) => {
            insertedFindings.push(...rows);
            return { error: null };
          },
          select: () => ({
            eq: () => ({
              order: async () => ({ data: insertedFindings, error: null }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    async rpc(fn: string, args: Record<string, unknown>) {
      rpcCalls.push({ fn, args });
      return {
        data: {
          id: 'run-1',
          organization_id: 'org-1',
          invoice_id: '11111111-1111-4111-8111-111111111111',
          status: 'completed',
          findings_count: insertedFindings.length,
          potential_discrepancy_cents: insertedFindings.reduce(
            (sum, f) => sum + Number(f.potential_impact_cents || 0),
            0
          ),
        },
        error: null,
      };
    },
  };

  const mockAdmin = {
    from() {
      return {
        select: () => ({
          eq: async () => ({
            data: [
              { id: 'rule-545-5', rule_code: 'FMC-545-5' },
              { id: 'rule-541-5', rule_code: 'OSRA-541-5' },
              { id: 'rule-541-4', rule_code: 'OSRA-541-4' },
              { id: 'rule-541-7', rule_code: 'OSRA-541-7' },
            ],
            error: null,
          }),
        }),
      };
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api/audits',
    createAuditsRouter({
      getUserClient: () => mockUserClient as never,
      getAdmin: () => mockAdmin as never,
      notify: async () => true,
      requireAuthMiddleware: (req, _res, next) => {
        req.accessToken = 'tok';
        req.auth = { userId: 'user-1', email: 'analyst@test.example' };
        next();
      },
      requireOrgContextMiddleware: (req, _res, next) => {
        req.org = { userId: 'user-1', email: 'analyst@test.example', organizationId: 'org-1', role: 'analyst' };
        next();
      },
    })
  );

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/audits/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoice_id: '11111111-1111-4111-8111-111111111111' }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as {
      auditRun: { status: string; potential_discrepancy_cents: number };
      findings: Array<{ regulatory_rule_id: string | null }>;
    };
    assert.equal(body.auditRun.status, 'completed');
    assert.equal(body.auditRun.potential_discrepancy_cents, 15000);
    assert.equal(rpcCalls[0].fn, 'complete_audit_run');
    assert.equal(insertedFindings[0].regulatory_rule_id, 'rule-545-5');
  });
});
