import test from 'node:test';
import assert from 'node:assert/strict';
import express, { type RequestHandler } from 'express';
import type { AddressInfo } from 'node:net';
import { createNotificationsRouter } from './notifications.ts';

test('POST /api/notifications/sync-reminders enforces RBAC and triggers deduplicated container deadline reminders', async () => {
  const orgId = '22222222-2222-4222-8222-222222222222';
  const userId = '11111111-1111-4111-8111-111111111111';
  const emitted: Array<{ title: string; dedupeHours?: number }> = [];

  const mockAdmin = {
    from: (table: string) => {
      if (table === 'containers') {
        return {
          select: () => ({
            eq: async () => ({
              data: [
                {
                  id: 'c-1',
                  container_number: 'MSKU1234567',
                  last_free_day: '2020-01-01',
                  pickup_at: null,
                  empty_return_deadline: null,
                  empty_return_at: null,
                },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === 'disputes') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                lte: async () => ({
                  data: [{ id: 'd-1', case_number: 'DISP-101', approved_at: '2020-01-01T00:00:00Z', status: 'approved' }],
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      return {};
    },
  };

  const app = express();
  app.use(express.json());
  const mockAuth: RequestHandler = (req, _res, next) => {
    req.auth = { userId, email: 'analyst@importer.test' };
    req.accessToken = 'valid-token';
    next();
  };
  const mockOrg: RequestHandler = (req, _res, next) => {
    req.org = {
      userId,
      email: 'analyst@importer.test',
      organizationId: orgId,
      role: (req.headers['x-test-role'] as 'owner' | 'admin' | 'analyst' | 'viewer') ?? 'analyst',
    };
    next();
  };

  app.use(
    '/api/notifications',
    createNotificationsRouter({
      getAdmin: () => mockAdmin as never,
      getUserClient: () => null,
      notify: async (_admin, params) => {
        emitted.push({ title: params.title, dedupeHours: params.dedupeHours });
        return true;
      },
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

    const viewerSync = await fetch(`${baseUrl}/api/notifications/sync-reminders`, {
      method: 'POST',
      headers: { 'x-test-role': 'viewer' },
    });
    assert.equal(viewerSync.status, 403);

    const analystSync = await fetch(`${baseUrl}/api/notifications/sync-reminders`, {
      method: 'POST',
      headers: { 'x-test-role': 'analyst' },
    });
    assert.equal(analystSync.status, 200);
    const body = (await analystSync.json()) as { createdCount: number };
    assert.equal(body.createdCount, 2);
    assert.ok(emitted.some((e) => e.title.includes('MSKU1234567') && e.dedupeHours === 24));
    assert.ok(emitted.some((e) => e.title.includes('DISP-101') && e.dedupeHours === 48));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
