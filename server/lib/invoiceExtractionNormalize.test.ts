import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildScopedStoragePath,
  MAX_PDF_BYTES,
  normalizeDateIso,
  normalizeGeminiExtraction,
  sanitizePdfFilename,
  validatePdfBuffer,
} from './invoiceExtractionNormalize.ts';

const CONTEXT = {
  carriers: [
    { id: 'c-maeu', scac: 'MAEU', name: 'Maersk' },
    { id: 'c-mscu', scac: 'MSCU', name: 'MSC Mediterranean Shipping' },
  ],
  shipments: [
    {
      id: 's-1',
      shipment_reference: 'IMP-2026-4108',
      bill_of_lading_number: 'MAEU918273645',
    },
  ],
  containers: [
    {
      id: 'cnt-1',
      container_number: 'MSKU1234567',
      shipment_id: 's-1',
    },
  ],
};

test('validatePdfBuffer rejects empty, oversized, and non-PDF payloads', () => {
  assert.equal(validatePdfBuffer(Buffer.alloc(0)).ok, false);
  assert.equal(validatePdfBuffer(Buffer.from('<html>not a pdf</html>')).ok, false);
  assert.equal(validatePdfBuffer(Buffer.alloc(MAX_PDF_BYTES + 1, 0x25)).ok, false);
  assert.equal(validatePdfBuffer(Buffer.from('%PDF-1.7\n1 0 obj\n')).ok, true);
});

test('sanitizePdfFilename and buildScopedStoragePath enforce safe org-confined paths', () => {
  assert.equal(sanitizePdfFilename('../../etc/passwd'), 'passwd.pdf');
  assert.equal(sanitizePdfFilename('  Maersk Invoice #42!.PDF '), 'Maersk_Invoice_42_.PDF');
  assert.equal(sanitizePdfFilename('...'), 'invoice.pdf');

  const path = buildScopedStoragePath(
    '11111111-1111-4111-8111-111111111111',
    'doc-123',
    'Maersk_Invoice_42_.PDF'
  );
  assert.equal(path, '11111111-1111-4111-8111-111111111111/doc-123_Maersk_Invoice_42_.PDF');
  assert.equal(path.includes('..'), false);
});

test('normalizeDateIso rejects invalid calendar dates and non-ISO strings', () => {
  assert.equal(normalizeDateIso('2026-02-30'), null);
  assert.equal(normalizeDateIso('12/01/2026'), null);
  assert.equal(normalizeDateIso('2026-12-01'), '2026-12-01');
});

test('normalizeGeminiExtraction matches entities and preserves high-confidence structured invoice', () => {
  const result = normalizeGeminiExtraction(
    {
      is_valid_invoice: true,
      carrier_name: 'Maersk Line',
      carrier_scac: 'maeu',
      invoice_number: 'INV-2026-9001',
      invoice_date: '2026-12-01',
      due_date: '2026-12-31',
      currency: 'usd',
      bill_of_lading_number: 'MAEU 918273645',
      subtotal_cents: 120000,
      total_amount_cents: 120000,
      extraction_confidence: 0.95,
      field_confidences: {
        invoice_number: 0.99,
        total_amount: 0.97,
        dates: 0.94,
        carrier: 0.96,
        line_items: 0.93,
      },
      line_items: [
        {
          container_number: 'msku-123456-7',
          charge_type: 'Import Demurrage Tier 1',
          description: 'Demurrage days 5-8',
          period_start: '2026-11-26',
          period_end: '2026-11-29',
          billed_days: 4,
          daily_rate_cents: 30000,
          line_total_cents: 120000,
        },
      ],
    },
    CONTEXT
  );

  assert.equal(result.isValidInvoice, true);
  assert.equal(result.carrierId, 'c-maeu');
  assert.equal(result.shipmentId, 's-1');
  assert.equal(result.invoiceNumber, 'INV-2026-9001');
  assert.equal(result.currency, 'USD');
  assert.equal(result.totalAmountCents, 120000);
  assert.equal(result.lineItems.length, 1);
  assert.equal(result.lineItems[0].container_id, 'cnt-1');
  assert.equal(result.lineItems[0].container_number, 'MSKU1234567');
  assert.equal(result.lineItems[0].charge_type, 'demurrage');
  assert.equal(result.lineItems[0].computed_line_total_cents, 120000);
  assert.deepEqual(result.missingFields, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.needsReview, false);
});

test('normalizeGeminiExtraction never invents missing fields and flags inverted dates and financial discrepancies', () => {
  const result = normalizeGeminiExtraction(
    {
      is_valid_invoice: true,
      invoice_number: null,
      invoice_date: '2026-12-10',
      due_date: '2026-12-01', // inverted
      currency: null,
      total_amount_cents: 50000,
      extraction_confidence: 0.62,
      line_items: [
        {
          charge_type: 'Detention / Per Diem',
          period_start: '2026-12-08',
          period_end: '2026-12-03', // inverted
          billed_days: 2,
          daily_rate_cents: 15000,
          line_total_cents: 45000,
        },
      ],
    },
    CONTEXT
  );

  assert.equal(result.invoiceNumber, null);
  assert.equal(result.currency, null);
  assert.equal(result.dueDate, null);
  assert.equal(result.carrierId, null);
  assert.equal(result.shipmentId, null);
  assert.equal(result.lineItems[0].period_end, null);
  assert.ok(result.missingFields.includes('invoice_number'));
  assert.ok(result.missingFields.includes('currency'));
  assert.ok(result.missingFields.includes('carrier'));
  assert.ok(result.warnings.some((w) => w.includes('precedes invoice date')));
  assert.ok(result.warnings.some((w) => w.includes('before period_start')));
  assert.ok(result.warnings.some((w) => w.includes('differs from quantity x rate')));
  assert.ok(result.warnings.some((w) => w.includes('differs from sum of line items')));
  assert.equal(result.needsReview, true);
});
