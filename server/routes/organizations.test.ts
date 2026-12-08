import test from 'node:test';
import assert from 'node:assert/strict';
import express, { type RequestHandler } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createOrganizationsRouter, orgInputSchema } from './organizations.ts';

function createMockAdmin(options?: {
  userId?: string;
  email?: string;
  failMemberInsert?: boolean;
  captureOrgInsert?: (payload: Record<string, unknown>) => void;
  captureOrgDelete?: (id: string) => void;
  captureProfileUpsert?: (payload: Record<string, unknown>) => void;
}) {
  const userId = options?.userId ?? '11111111-1111-4111-8111-111111111111';
  const email = options?.email ?? 'owner@importer.test';
  const orgId = '22222222-2222-4222-8222-222222222222';

  return {
    auth: {
      getUser: async (token: string) => {
        if (token === 'valid-token') {
          return { data: { user: { id: userId, email } }, error: null };
        }
        return { data: { user: null }, error: { message: 'Invalid JWT' } };
      },
    },
    from: (table: string) => {
      if (table === 'organization_members') {
        return {
          insert: async (payload: Record<string, unknown>) => {
            if (options?.failMemberInsert) {
              return { error: { code: '23503', message: 'Simulated member insert failure' } };
            }
            return { data: payload, error: null };
          },
        };
      }

      if (table === 'profiles') {
        return {
          upsert: (payload: Record<string, unknown>) => {
            options?.captureProfileUpsert?.(payload);
            const result = { id: userId, email, ...payload };
            return {
              error: null,
              select: () => ({
                single: async () => ({ data: result, error: null }),
              }),
            };
          },
        };
      }

      if (table === 'organizations') {
        return {
          insert: (payload: Record<string, unknown>) => {
            options?.captureOrgInsert?.(payload);
            const created = {
              id: orgId,
              ...payload,
              created_at: '2026-12-02T00:00:00Z',
              updated_at: '2026-12-02T00:00:00Z',
            };
            return {
              select: () => ({
                single: async () => ({ data: created, error: null }),
              }),
            };
          },
          update: (payload: Record<string, unknown>) => ({
            eq: () => ({
              select: () => ({
                single: async () => ({
                  data: { id: orgId, owner_user_id: userId, ...payload },
                  error: null,
                }),
              }),
            }),
          }),
          delete: () => ({
            eq: async (_col: string, id: string) => {
              options?.captureOrgDelete?.(id);
              return { error: null };
            },
          }),
        };
      }

      return {};
    },
  };
}

async function withTestServer(
  mockAdmin: ReturnType<typeof createMockAdmin>,
  fn: (baseUrl: string, auditLogs: Array<Record<string, unknown>>) => Promise<void>
) {
  const app = express();
  app.use(express.json());
  const auditLogs: Array<Record<string, unknown>> = [];

  const mockAuth: RequestHandler = async (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const token = authHeader.slice('Bearer '.length).trim();
    const { data, error } = await mockAdmin.auth.getUser(token);
    if (error || !data.user) {
      res.status(401).json({ error: 'Invalid token.' });
      return;
    }
    req.auth = { userId: data.user.id, email: data.user.email };
    next();
  };

  const mockOrgContext: RequestHandler = (req, _res, next) => {
    req.org = {
      userId: req.auth!.userId,
      email: req.auth!.email,
      organizationId: '22222222-2222-4222-8222-222222222222',
      role: (req.headers['x-test-role'] as 'owner' | 'admin' | 'analyst' | 'viewer') ?? 'owner',
    };
    next();
  };

  const router = createOrganizationsRouter({
    getAdmin: () => mockAdmin as never,
    auditLogger: async (entry) => {
      auditLogs.push(entry as unknown as Record<string, unknown>);
    },
    requireAuthMiddleware: mockAuth,
    requireOrgContextMiddleware: mockOrgContext,
  });

  app.use('/api/organizations', router);

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${addr.port}`, auditLogs);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('orgInputSchema rejects non-http website URLs and invalid emails', () => {
  const badUrl = orgInputSchema.safeParse({
    name: 'Pacific Imports',
    business_email: 'ops@pacific.test',
    country: 'United States',
    state: 'CA',
    business_address: '450 Oceangate, Long Beach, CA',
    website: 'javascript:alert(1)',
    primary_contact_name: 'Elena Vance',
  });
  assert.equal(badUrl.success, false);

  const good = orgInputSchema.safeParse({
    name: 'Pacific Imports',
    business_email: 'ops@pacific.test',
    country: 'United States',
    state: 'CA',
    business_address: '450 Oceangate, Long Beach, CA',
    website: 'https://pacific.test',
    primary_contact_name: 'Elena Vance',
  });
  assert.equal(good.success, true);
});

test('POST /api/organizations enforces auth, derives owner_user_id, rejects forged owner/role, and logs audit', async () => {
  let capturedInsert: Record<string, unknown> | null = null;
  const mockAdmin = createMockAdmin({
    captureOrgInsert: (p) => {
      capturedInsert = p;
    },
  });

  await withTestServer(mockAdmin, async (baseUrl, auditLogs) => {
    const validBody = {
      name: 'Pacific Imports LLC',
      business_email: 'ops@pacific.test',
      country: 'United States',
      state: 'California',
      business_address: '450 Oceangate, Long Beach, CA',
      website: 'https://pacific.test',
      primary_contact_name: 'Owner User',
    };

    const unauth = await fetch(`${baseUrl}/api/organizations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validBody),
    });
    assert.equal(unauth.status, 401);

    const forgedOwner = await fetch(`${baseUrl}/api/organizations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-token',
      },
      body: JSON.stringify({
        ...validBody,
        owner_user_id: '99999999-9999-4999-8999-999999999999',
      }),
    });
    assert.equal(forgedOwner.status, 403);

    const forgedRole = await fetch(`${baseUrl}/api/organizations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-token',
      },
      body: JSON.stringify({
        ...validBody,
        role: 'owner',
      }),
    });
    assert.equal(forgedRole.status, 400);

    const created = await fetch(`${baseUrl}/api/organizations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-token',
      },
      body: JSON.stringify(validBody),
    });
    assert.equal(created.status, 201);
    assert.equal(capturedInsert?.owner_user_id, '11111111-1111-4111-8111-111111111111');
    assert.equal(auditLogs.length, 1);
    assert.equal(auditLogs[0].action, 'organization.created');
  });
});

test('POST /api/organizations rolls back created organization if owner membership assignment fails', async () => {
  let deletedOrgId: string | null = null;
  const mockAdmin = createMockAdmin({
    failMemberInsert: true,
    captureOrgDelete: (id) => {
      deletedOrgId = id;
    },
  });

  await withTestServer(mockAdmin, async (baseUrl, auditLogs) => {
    const res = await fetch(`${baseUrl}/api/organizations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-token',
      },
      body: JSON.stringify({
        name: 'Rollback Org',
        business_email: 'ops@rollback.test',
        country: 'United States',
        state: 'California',
        business_address: '450 Oceangate, Long Beach, CA',
        primary_contact_name: 'Owner User',
      }),
    });
    assert.equal(res.status, 500);
    assert.equal(deletedOrgId, '22222222-2222-4222-8222-222222222222');
    assert.equal(auditLogs.length, 0);
  });
});

test('PATCH /api/organizations/current enforces RBAC and blocks owner_user_id tampering; PATCH /profile pins Auth email', async () => {
  let capturedProfile: Record<string, unknown> | null = null;
  const mockAdmin = createMockAdmin({
    captureProfileUpsert: (p) => {
      capturedProfile = p;
    },
  });

  await withTestServer(mockAdmin, async (baseUrl) => {
    const analystPatch = await fetch(`${baseUrl}/api/organizations/current`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-token',
        'x-test-role': 'analyst',
      },
      body: JSON.stringify({ name: 'Should Fail' }),
    });
    assert.equal(analystPatch.status, 403);

    const ownerChangeAttempt = await fetch(`${baseUrl}/api/organizations/current`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-token',
        'x-test-role': 'owner',
      },
      body: JSON.stringify({ owner_user_id: '99999999-9999-4999-8999-999999999999' }),
    });
    assert.equal(ownerChangeAttempt.status, 403);

    const spoofEmail = await fetch(`${baseUrl}/api/organizations/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-token',
      },
      body: JSON.stringify({
        full_name: 'Owner Name',
        email: 'spoof@attacker.test',
      }),
    });
    assert.equal(spoofEmail.status, 403);

    const okProfile = await fetch(`${baseUrl}/api/organizations/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-token',
      },
      body: JSON.stringify({
        full_name: 'Verified Owner',
      }),
    });
    assert.equal(okProfile.status, 200);
    assert.equal(capturedProfile?.email, 'owner@importer.test');
  });
});

test('Supabase SQL migrations include all hardened RPCs, triggers, constraints, and policies', () => {
  const m1 = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/0001_stage1_foundation.sql'), 'utf8');
  const m2 = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/0002_stage2_to_6_architecture.sql'), 'utf8');

  for (const symbol of [
    'public.create_organization(',
    'public.transfer_organization_ownership(',
    'public.protect_profile_identity(',
    'public.sync_auth_user_email(',
    'public.protect_organization_owner_column(',
    'public.protect_organization_owner_membership(',
    'public.protect_audit_logs_append_only(',
    'public.try_parse_uuid(',
  ]) {
    assert.ok(m1.includes(symbol), `0001 missing expected security symbol: ${symbol}`);
  }

  for (const symbol of [
    'public.recalculate_invoice_totals(',
    'public.mark_invoice_reviewed(',
    'public.correct_invoice_financials(',
    'public.complete_audit_run(',
    'public.resolve_audit_finding(',
    'public.approve_dispute(',
    'public.submit_dispute(',
    'public.verify_recovery(',
    'public.reject_recovery(',
    'chk_dispute_submission_snapshot',
    'chk_recovery_verification_integrity',
    'public.protect_dispute_events_append_only(',
  ]) {
    assert.ok(m2.includes(symbol), `0002 missing expected security symbol: ${symbol}`);
  }
});

test('Team endpoints enforce RBAC, reject owner invite/self-edit, and route ownership transfer through RPC', async () => {
  const selfUserId = '11111111-1111-4111-8111-111111111111';
  const analystMemberId = '33333333-3333-4333-8333-333333333333';
  const selfMemberId = '44444444-4444-4444-8444-444444444444';
  const analystUserId = '55555555-5555-4555-8555-555555555555';
  const orgId = '22222222-2222-4222-8222-222222222222';
  let rpcCalled: { fn: string; params: Record<string, unknown> } | null = null;
  let invitedPayload: Record<string, unknown> | null = null;

  const mockAdmin = {
    auth: {
      getUser: async () => ({ data: { user: { id: selfUserId, email: 'owner@importer.test' } }, error: null }),
      admin: {
        inviteUserByEmail: async () => ({ data: { user: { id: analystUserId } }, error: null }),
      },
    },
    from: (table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            ilike: () => ({
              limit: () => ({
                maybeSingle: async () => ({
                  data: { id: analystUserId, email: 'analyst@importer.test', full_name: 'Ana Lyst' },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'organization_members') {
        return {
          select: () => ({
            eq: (_c1: string, v1: string) => ({
              eq: (_c2: string, v2: string) => ({
                maybeSingle: async () => {
                  if (v1 === analystMemberId) {
                    return { data: { id: analystMemberId, user_id: analystUserId, role: 'analyst', status: 'active' }, error: null };
                  }
                  if (v1 === selfMemberId) {
                    return { data: { id: selfMemberId, user_id: selfUserId, role: 'owner', status: 'active' }, error: null };
                  }
                  if (v1 === orgId && v2 === analystUserId) {
                    return { data: null, error: null };
                  }
                  return { data: null, error: null };
                },
              }),
            }),
          }),
          insert: (payload: Record<string, unknown>) => {
            invitedPayload = payload;
            return {
              select: () => ({
                single: async () => ({
                  data: { id: analystMemberId, ...payload, created_at: '2026-12-03T00:00:00Z' },
                  error: null,
                }),
              }),
            };
          },
        };
      }
      return {};
    },
  };

  const app = express();
  app.use(express.json());
  const mockAuth: RequestHandler = (req, _res, next) => {
    req.auth = { userId: selfUserId, email: 'owner@importer.test' };
    req.accessToken = 'valid-token';
    next();
  };
  const mockOrg: RequestHandler = (req, _res, next) => {
    req.org = {
      userId: selfUserId,
      email: 'owner@importer.test',
      organizationId: orgId,
      role: (req.headers['x-test-role'] as 'owner' | 'admin' | 'analyst' | 'viewer') ?? 'owner',
    };
    next();
  };

  app.use(
    '/api/organizations',
    createOrganizationsRouter({
      getAdmin: () => mockAdmin as never,
      getUserClient: () =>
        ({
          rpc: async (fn: string, params: Record<string, unknown>) => {
            rpcCalled = { fn, params };
            return { data: { id: orgId, owner_user_id: params.p_new_owner_user_id }, error: null };
          },
        }) as never,
      auditLogger: async () => undefined,
      notify: async () => true,
      requireAuthMiddleware: mockAuth,
      requireOrgContextMiddleware: mockOrg,
    })
  );

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Direct owner invitation must be rejected
    const ownerInvite = await fetch(`${baseUrl}/api/organizations/members/invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'owner' },
      body: JSON.stringify({ email: 'analyst@importer.test', role: 'owner' }),
    });
    assert.equal(ownerInvite.status, 403);

    // Valid invite creates invited membership
    const okInvite = await fetch(`${baseUrl}/api/organizations/members/invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'admin' },
      body: JSON.stringify({ email: 'analyst@importer.test', role: 'analyst' }),
    });
    assert.equal(okInvite.status, 201);
    const savedInvite = invitedPayload as Record<string, unknown> | null;
    assert.equal(savedInvite?.status, 'invited');
    assert.equal(savedInvite?.role, 'analyst');

    // Self modification must be rejected
    const selfPatch = await fetch(`${baseUrl}/api/organizations/members/${selfMemberId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'owner' },
      body: JSON.stringify({ role: 'viewer' }),
    });
    assert.equal(selfPatch.status, 403);

    // Admin cannot transfer ownership; owner can via RPC
    const adminTransfer = await fetch(`${baseUrl}/api/organizations/transfer-ownership`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'admin' },
      body: JSON.stringify({ new_owner_user_id: analystUserId }),
    });
    assert.equal(adminTransfer.status, 403);

    const ownerTransfer = await fetch(`${baseUrl}/api/organizations/transfer-ownership`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'owner' },
      body: JSON.stringify({ new_owner_user_id: analystUserId }),
    });
    assert.equal(ownerTransfer.status, 200);
    assert.deepEqual(rpcCalled, {
      fn: 'transfer_organization_ownership',
      params: {
        p_organization_id: orgId,
        p_new_owner_user_id: analystUserId,
      },
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
