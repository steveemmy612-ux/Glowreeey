import test from 'node:test';
import assert from 'node:assert/strict';
import express, { type RequestHandler } from 'express';
import type { AddressInfo } from 'node:net';
import { createInvoicesRouter } from './invoices.ts';
import { GeminiExtractionError } from '../lib/invoiceExtractor.ts';

const ORG_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '33333333-3333-4333-8333-333333333333';
const INV_ID = '44444444-4444-4444-8444-444444444444';

interface MockDbOptions {
  duplicateInvoiceId?: string | null;
  failDocumentInsert?: boolean;
  failLineItemsInsert?: boolean;
  storageUploadPathCapture?: (path: string) => void;
  storageRemovedPaths?: string[];
  deletedInvoiceIds?: string[];
  updatedDocStatuses?: string[];
  docStoragePathOverride?: string;
  rpcResponses?: Record<string, { data?: unknown; error?: { message: string; code?: string } | null }>;
}

function createMockUserClient(options: MockDbOptions = {}) {
  return {
    storage: {
      from: (_bucket: string) => ({
        upload: async (storagePath: string) => {
          options.storageUploadPathCapture?.(storagePath);
          return { data: { path: storagePath }, error: null };
        },
        remove: async (paths: string[]) => {
          options.storageRemovedPaths?.push(...paths);
          return { data: [], error: null };
        },
        createSignedUrl: async (storagePath: string, expires: number) => ({
          data: { signedUrl: `https://signed.example.test/${storagePath}?exp=${expires}` },
          error: null,
        }),
        download: async () => ({
          data: new Blob([Buffer.from('%PDF-1.7\n%mock')]),
          error: null,
        }),
      }),
    },
    rpc: async (fnName: string, _args: Record<string, unknown>) => {
      if (options.rpcResponses?.[fnName]) {
        return options.rpcResponses[fnName];
      }
      return { data: { id: INV_ID, status: fnName === 'mark_invoice_reviewed' ? 'reviewed' : 'under_review' }, error: null };
    },
    from: (table: string) => {
      if (table === 'carriers') {
        return {
          select: () => ({
            eq: async () => ({
              data: [{ id: '55555555-5555-4555-8555-555555555555', scac: 'MAEU', name: 'Maersk' }],
              error: null,
            }),
          }),
        };
      }
      if (table === 'shipments') {
        return {
          select: () => ({
            eq: async () => ({
              data: [
                {
                  id: '66666666-6666-4666-8666-666666666666',
                  shipment_reference: 'IMP-2026-100',
                  bill_of_lading_number: 'MAEU778899',
                },
              ],
              error: null,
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
                  id: '77777777-7777-4777-8777-777777777777',
                  container_number: 'MSKU1234567',
                  shipment_id: '66666666-6666-4666-8666-666666666666',
                },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === 'documents') {
        return {
          insert: (payload: Record<string, unknown>) => ({
            select: () => ({
              single: async () => {
                if (options.failDocumentInsert) {
                  return { data: null, error: { code: '42501', message: 'Denied' } };
                }
                return {
                  data: { id: DOC_ID, ...payload, created_at: '2026-12-08T00:00:00Z' },
                  error: null,
                };
              },
            }),
          }),
          update: (payload: Record<string, unknown>) => {
            if (typeof payload.processing_status === 'string') {
              options.updatedDocStatuses?.push(payload.processing_status);
            }
            const chain = {
              eq: () => chain,
            };
            return chain;
          },
          select: () => ({
            eq: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: DOC_ID,
                    organization_id: ORG_ID,
                    storage_bucket: 'documents',
                    storage_path:
                      options.docStoragePathOverride ?? `${ORG_ID}/doc_sample-invoice.pdf`,
                    original_filename: 'sample-invoice.pdf',
                  },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'invoices') {
        return {
          select: () => {
            const chain: Record<string, unknown> = {
              eq: () => chain,
              ilike: () => chain,
              is: () => chain,
              order: async () => ({ data: [], error: null }),
              limit: async () => ({
                data: options.duplicateInvoiceId ? [{ id: options.duplicateInvoiceId }] : [],
                error: null,
              }),
              single: async () => ({
                data: {
                  id: INV_ID,
                  organization_id: ORG_ID,
                  document_id: DOC_ID,
                  invoice_number: 'INV-1001',
                  currency: 'USD',
                  total_amount_cents: 45000,
                  status: 'extracted',
                },
                error: null,
              }),
            };
            return chain;
          },
          insert: (payload: Record<string, unknown>) => ({
            select: () => ({
              single: async () => ({
                data: { id: INV_ID, ...payload },
                error: null,
              }),
            }),
          }),
          delete: () => ({
            eq: (_col: string, id: string) => {
              options.deletedInvoiceIds?.push(id);
              return {
                eq: async () => ({ error: null }),
              };
            },
          }),
        };
      }
      if (table === 'invoice_line_items') {
        return {
          insert: (rows: Array<Record<string, unknown>>) => ({
            select: async () => {
              if (options.failLineItemsInsert) {
                return { data: null, error: { code: '23514', message: 'chk_line_item_period_range' } };
              }
              return {
                data: rows.map((r, i) => ({
                  id: `item-${i}`,
                  ...r,
                  line_total_cents: Math.round(Number(r.quantity) * Number(r.unit_rate_cents)),
                })),
                error: null,
              };
            },
          }),
        };
      }
      return {};
    },
  };
}

async function withInvoicesServer(
  opts: {
    dbOptions?: MockDbOptions;
    extractInvoice?: (buf: Buffer) => Promise<Record<string, unknown>>;
  },
  fn: (baseUrl: string, audits: Array<Record<string, unknown>>) => Promise<void>
) {
  const app = express();
  app.use(express.json());
  const audits: Array<Record<string, unknown>> = [];
  const mockClient = createMockUserClient(opts.dbOptions);

  const mockAuth: RequestHandler = (req, res, next) => {
    const auth = req.headers.authorization;
    if (!auth?.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    req.accessToken = auth.slice('Bearer '.length);
    req.auth = { userId: USER_ID, email: 'analyst@importer.test' };
    next();
  };

  const mockOrg: RequestHandler = (req, _res, next) => {
    req.org = {
      userId: USER_ID,
      email: 'analyst@importer.test',
      organizationId: ORG_ID,
      role: (req.headers['x-test-role'] as 'owner' | 'admin' | 'analyst' | 'viewer') ?? 'analyst',
    };
    next();
  };

  const router = createInvoicesRouter({
    getUserClient: () => mockClient as never,
    getAdmin: () => null,
    extractInvoice: (opts.extractInvoice ??
      (async () => ({
        is_valid_invoice: true,
        carrier_name: 'Maersk',
        carrier_scac: 'MAEU',
        invoice_number: 'INV-2026-500',
        invoice_date: '2026-12-01',
        due_date: '2026-12-15',
        currency: 'USD',
        bill_of_lading_number: 'MAEU778899',
        subtotal_cents: 45000,
        total_amount_cents: 45000,
        extraction_confidence: 0.94,
        line_items: [
          {
            container_number: 'MSKU1234567',
            charge_type: 'demurrage',
            period_start: '2026-11-28',
            period_end: '2026-11-30',
            billed_days: 3,
            daily_rate_cents: 15000,
            line_total_cents: 45000,
          },
        ],
      }))) as never,
    writeAudit: async (entry) => {
      audits.push(entry as unknown as Record<string, unknown>);
    },
    requireAuthMiddleware: mockAuth,
    requireOrgContextMiddleware: mockOrg,
  });

  app.use('/api/invoices', router);

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${addr.port}`, audits);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('Invoices API enforces authentication and RBAC roles', async () => {
  await withInvoicesServer({}, async (baseUrl) => {
    const unauth = await fetch(`${baseUrl}/api/invoices`);
    assert.equal(unauth.status, 401);

    const viewerUpload = await fetch(`${baseUrl}/api/invoices/upload`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok',
        'x-test-role': 'viewer',
        'Content-Type': 'application/pdf',
      },
      body: Buffer.from('%PDF-1.7\n'),
    });
    assert.equal(viewerUpload.status, 403);

    const analystCorrect = await fetch(`${baseUrl}/api/invoices/${INV_ID}/correct-financials`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok',
        'x-test-role': 'analyst',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'Should be blocked for analysts', total_amount_cents: 1000 }),
    });
    assert.equal(analystCorrect.status, 403);
  });
});

test('POST /api/invoices/upload validates PDF format, stores in org-confined path, and persists extraction', async () => {
  let uploadedPath = '';
  await withInvoicesServer(
    {
      dbOptions: {
        storageUploadPathCapture: (p) => {
          uploadedPath = p;
        },
      },
    },
    async (baseUrl, audits) => {
      const badPdf = await fetch(`${baseUrl}/api/invoices/upload?filename=notpdf.pdf`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer tok',
          'Content-Type': 'application/pdf',
        },
        body: Buffer.from('plain text payload'),
      });
      assert.equal(badPdf.status, 400);
      const badJson = (await badPdf.json()) as { code?: string };
      assert.equal(badJson.code, 'INVALID_PDF');

      const goodPdf = await fetch(`${baseUrl}/api/invoices/upload?filename=maersk-500.pdf`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer tok',
          'Content-Type': 'application/pdf',
        },
        body: Buffer.from('%PDF-1.7\n%valid invoice'),
      });
      assert.equal(goodPdf.status, 201);
      assert.ok(uploadedPath.startsWith(`${ORG_ID}/`));
      const body = (await goodPdf.json()) as {
        invoice: { invoice_number: string; total_amount_cents: number };
        lineItems: Array<{ container_number: string; line_total_cents: number }>;
      };
      assert.equal(body.invoice.invoice_number, 'INV-2026-500');
      assert.equal(body.invoice.total_amount_cents, 45000);
      assert.equal(body.lineItems[0].container_number, 'MSKU1234567');
      assert.equal(audits.some((a) => a.action === 'document.uploaded'), true);
      assert.equal(audits.some((a) => a.action === 'invoice.extracted'), true);
    }
  );
});

test('POST /api/invoices/upload handles unsupported PDFs, missing core fields without invention, and duplicates', async () => {
  await withInvoicesServer(
    {
      extractInvoice: async () => ({
        is_valid_invoice: false,
        rejection_reason: 'Document is a packing list with no monetary charges.',
      }),
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/invoices/upload?filename=packing.pdf`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/pdf' },
        body: Buffer.from('%PDF-1.7\n%packing'),
      });
      assert.equal(res.status, 422);
      const data = (await res.json()) as { code: string };
      assert.equal(data.code, 'UNSUPPORTED_PDF');
    }
  );

  const docStatuses: string[] = [];
  await withInvoicesServer(
    {
      dbOptions: { updatedDocStatuses: docStatuses },
      extractInvoice: async () => ({
        is_valid_invoice: true,
        invoice_number: null,
        total_amount_cents: null,
        currency: 'USD',
        extraction_confidence: 0.4,
      }),
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/invoices/upload?filename=blurry.pdf`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/pdf' },
        body: Buffer.from('%PDF-1.7\n%blurry'),
      });
      assert.equal(res.status, 422);
      const data = (await res.json()) as {
        code: string;
        document: { id: string };
        extraction: { invoiceNumber: string | null };
      };
      assert.equal(data.code, 'MISSING_REQUIRED_FIELDS');
      assert.equal(data.document.id, DOC_ID);
      assert.equal(data.extraction.invoiceNumber, null);
      assert.ok(docStatuses.includes('failed'));
    }
  );

  await withInvoicesServer(
    {
      dbOptions: { duplicateInvoiceId: '99999999-9999-4999-8999-999999999999' },
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/invoices/upload?filename=dup.pdf`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/pdf' },
        body: Buffer.from('%PDF-1.7\n%dup'),
      });
      assert.equal(res.status, 409);
      const data = (await res.json()) as { code: string; existingInvoiceId: string };
      assert.equal(data.code, 'DUPLICATE_INVOICE');
      assert.equal(data.existingInvoiceId, '99999999-9999-4999-8999-999999999999');
    }
  );
});

test('Upload cleans up orphaned storage objects and partial invoices on failure, and handles Gemini failure', async () => {
  const removedPaths: string[] = [];
  await withInvoicesServer(
    {
      dbOptions: {
        failDocumentInsert: true,
        storageRemovedPaths: removedPaths,
      },
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/invoices/upload?filename=cleanup.pdf`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/pdf' },
        body: Buffer.from('%PDF-1.7\n%cleanup'),
      });
      assert.equal(res.status, 403);
      assert.equal(removedPaths.length, 1);
      assert.ok(removedPaths[0].startsWith(`${ORG_ID}/`));
    }
  );

  const deletedInvoiceIds: string[] = [];
  await withInvoicesServer(
    {
      dbOptions: {
        failLineItemsInsert: true,
        deletedInvoiceIds,
      },
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/invoices/upload?filename=badlines.pdf`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/pdf' },
        body: Buffer.from('%PDF-1.7\n%badlines'),
      });
      assert.equal(res.status, 400);
      assert.deepEqual(deletedInvoiceIds, [INV_ID]);
    }
  );

  await withInvoicesServer(
    {
      extractInvoice: async () => {
        throw new GeminiExtractionError('RATE_LIMITED', 'Gemini API busy', 429);
      },
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/invoices/upload?filename=ratelimit.pdf`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/pdf' },
        body: Buffer.from('%PDF-1.7\n%rl'),
      });
      assert.equal(res.status, 429);
    }
  );
});

test('Signed download URL blocks cross-organization paths and RPC endpoints enforce review & financial correction workflow', async () => {
  await withInvoicesServer(
    {
      dbOptions: {
        docStoragePathOverride: '99999999-9999-4999-8999-999999999999/foreign.pdf',
      },
    },
    async (baseUrl) => {
      const blocked = await fetch(`${baseUrl}/api/invoices/documents/${DOC_ID}/download-url`, {
        headers: { Authorization: 'Bearer tok' },
      });
      assert.equal(blocked.status, 403);
    }
  );

  await withInvoicesServer(
    {
      dbOptions: {
        rpcResponses: {
          mark_invoice_reviewed: {
            data: { id: INV_ID, status: 'reviewed' },
            error: null,
          },
          correct_invoice_financials: {
            data: { id: INV_ID, total_amount_cents: 41000, status: 'reviewed' },
            error: null,
          },
        },
      },
    },
    async (baseUrl) => {
      const recalc = await fetch(`${baseUrl}/api/invoices/${INV_ID}/recalculate`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'x-test-role': 'analyst' },
      });
      assert.equal(recalc.status, 200);

      const review = await fetch(`${baseUrl}/api/invoices/${INV_ID}/review`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'x-test-role': 'analyst' },
      });
      assert.equal(review.status, 200);

      const ownerCorrect = await fetch(`${baseUrl}/api/invoices/${INV_ID}/correct-financials`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer tok',
          'x-test-role': 'owner',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          reason: 'Adjusted after carrier credit note confirmation.',
          total_amount_cents: 41000,
        }),
      });
      assert.equal(ownerCorrect.status, 200);
      const corrected = (await ownerCorrect.json()) as { invoice: { total_amount_cents: number } };
      assert.equal(corrected.invoice.total_amount_cents, 41000);
    }
  );
});
