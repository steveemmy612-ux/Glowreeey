import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createRecoveriesRouter, summarizeRecoveries } from './recoveries.ts';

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

test('summarizeRecoveries separates verified cash refunds from non-cash savings and excludes pending/rejected', () => {
  const summary = summarizeRecoveries([
    { recovery_type: 'cash_refund', amount_cents: 45000, verification_status: 'verified', verified_at: '2026-12-02T00:00:00Z' },
    { recovery_type: 'credit_memo', amount_cents: 15000, verification_status: 'verified', verified_at: '2026-12-03T00:00:00Z' },
    { recovery_type: 'waiver', amount_cents: 10000, verification_status: 'verified', verified_at: '2026-12-04T00:00:00Z' },
    { recovery_type: 'mitigation', amount_cents: 5000, verification_status: 'verified', verified_at: '2026-12-05T00:00:00Z' },
    { recovery_type: 'cash_refund', amount_cents: 99999, verification_status: 'pending', verified_at: null },
    { recovery_type: 'cash_refund', amount_cents: 88888, verification_status: 'verified', verified_at: null }, // Guard against missing timestamp
    { recovery_type: 'waiver', amount_cents: 25000, verification_status: 'rejected', verified_at: null },
  ]);

  assert.equal(summary.verifiedCashCents, 45000);
  assert.equal(summary.verifiedNonCashCents, 30000);
  assert.equal(summary.verifiedTotalCents, 75000);
  assert.equal(summary.pendingCents, 99999);
  assert.equal(summary.rejectedCents, 25000);
  assert.equal(summary.verifiedCount, 4);
});

test('POST /api/recoveries/:id/verify rejects analysts with 403 and verifies admins via RPC', async () => {
  let role: 'analyst' | 'admin' = 'analyst';
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const mockUserClient = {
    async rpc(fn: string, args: Record<string, unknown>) {
      rpcCalls.push({ fn, args });
      return {
        data: {
          id: args.p_recovery_id,
          recovery_type: 'cash_refund',
          amount_cents: 30000,
          currency: 'USD',
          reference_number: args.p_reference_number,
          verification_document_id: args.p_verification_document_id,
          verification_status: 'verified',
          verified_at: '2026-12-06T00:00:00Z',
        },
        error: null,
      };
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api/recoveries',
    createRecoveriesRouter({
      getUserClient: () => mockUserClient as never,
      getAdmin: () => ({}) as never,
      notify: async () => true,
      writeAudit: async () => {},
      requireAuthMiddleware: (req, _res, next) => {
        req.accessToken = 'tok';
        req.auth = { userId: 'user-1', email: 'user@test.example' };
        next();
      },
      requireOrgContextMiddleware: (req, _res, next) => {
        req.org = { userId: 'user-1', email: 'user@test.example', organizationId: 'org-1', role };
        next();
      },
    })
  );

  await withServer(app, async (baseUrl) => {
    const analystRes = await fetch(
      `${baseUrl}/api/recoveries/11111111-1111-4111-8111-111111111111/verify`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          verification_document_id: '22222222-2222-4222-8222-222222222222',
          reference_number: 'ACH-9910',
        }),
      }
    );
    assert.equal(analystRes.status, 403);

    role = 'admin';
    const adminRes = await fetch(
      `${baseUrl}/api/recoveries/11111111-1111-4111-8111-111111111111/verify`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          verification_document_id: '22222222-2222-4222-8222-222222222222',
          reference_number: 'ACH-9910',
        }),
      }
    );
    assert.equal(adminRes.status, 200);
    assert.equal(rpcCalls[0].fn, 'verify_recovery');
  });
});
