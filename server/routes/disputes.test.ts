import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createDisputesRouter } from './disputes.ts';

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

test('POST /api/disputes/:id/approve enforces owner|admin role', async () => {
  const app = express();
  app.use(express.json());
  app.use(
    '/api/disputes',
    createDisputesRouter({
      getUserClient: () => null,
      getAdmin: () => null,
      notify: async () => false,
      writeAudit: async () => {},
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
    const res = await fetch(`${baseUrl}/api/disputes/11111111-1111-4111-8111-111111111111/approve`, {
      method: 'POST',
    });
    assert.equal(res.status, 403);
  });
});

test('POST /api/disputes creates draft in draft state and blocks editing once approved/submitted', async () => {
  let createdDispute: Record<string, unknown> | null = null;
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
                    document_id: '22222222-2222-4222-8222-222222222222',
                    status: 'audited',
                  },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'disputes') {
        return {
          insert: (payload: Record<string, unknown>) => ({
            select: () => ({
              single: async () => {
                createdDispute = { id: '33333333-3333-4333-8333-333333333333', ...payload };
                return { data: createdDispute, error: null };
              },
            }),
          }),
          select: () => ({
            eq: () => ({
              eq: () => ({
                single: async () => ({
                  data: { id: '33333333-3333-4333-8333-333333333333', status: 'submitted' },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'dispute_evidence' || table === 'dispute_events') {
        return {
          insert: async () => ({ error: null }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api/disputes',
    createDisputesRouter({
      getUserClient: () => mockUserClient as never,
      getAdmin: () => ({}) as never,
      notify: async () => true,
      writeAudit: async () => {},
      requireAuthMiddleware: (req, _res, next) => {
        req.accessToken = 'tok';
        req.auth = { userId: 'user-1', email: 'admin@test.example' };
        next();
      },
      requireOrgContextMiddleware: (req, _res, next) => {
        req.org = { userId: 'user-1', email: 'admin@test.example', organizationId: 'org-1', role: 'admin' };
        next();
      },
    })
  );

  await withServer(app, async (baseUrl) => {
    const createRes = await fetch(`${baseUrl}/api/disputes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoice_id: '11111111-1111-4111-8111-111111111111',
        recipient_name: 'Maersk Billing Disputes',
        recipient_email: 'disputes@maersk.example',
        subject: 'Demurrage overcharge dispute for MAEU-101',
        draft_body: 'Requesting mitigation for verified LFD day 2026-11-27 under 46 CFR 545.5.',
        claimed_amount_cents: 15000,
        finding_ids: ['44444444-4444-4444-8444-444444444444'],
      }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as { dispute: { status: string; claimed_amount_cents: number } };
    assert.equal(createdBody.dispute.status, 'draft');
    assert.equal(createdBody.dispute.claimed_amount_cents, 15000);

    const patchRes = await fetch(`${baseUrl}/api/disputes/33333333-3333-4333-8333-333333333333`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ claimed_amount_cents: 99999 }),
    });
    assert.equal(patchRes.status, 409);
  });
});

test('POST /api/disputes/:id/submit calls submit_dispute RPC and records channel event', async () => {
  const rpcCalls: string[] = [];
  const insertedEvents: Array<Record<string, unknown>> = [];
  const mockUserClient = {
    from(table: string) {
      if (table === 'dispute_events') {
        return {
          insert: async (row: Record<string, unknown>) => {
            insertedEvents.push(row);
            return { error: null };
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    async rpc(fn: string) {
      rpcCalls.push(fn);
      return {
        data: {
          id: '33333333-3333-4333-8333-333333333333',
          case_number: 'DSP-2026-MAEU-101',
          recipient_name: 'Maersk Disputes',
          submitted_amount_cents: 15000,
          status: 'submitted',
        },
        error: null,
      };
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api/disputes',
    createDisputesRouter({
      getUserClient: () => mockUserClient as never,
      getAdmin: () => ({}) as never,
      notify: async () => true,
      writeAudit: async () => {},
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
    const res = await fetch(`${baseUrl}/api/disputes/33333333-3333-4333-8333-333333333333/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        submission_method: 'carrier_portal',
        external_reference: 'CASE-99182',
      }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(rpcCalls, ['submit_dispute']);
    assert.equal(insertedEvents.length, 1);
    assert.match(String(insertedEvents[0].description), /CASE-99182/);
  });
});
