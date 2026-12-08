import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUDIT_ENGINE_VERSION,
  runDeterministicInvoiceAudit,
  type AuditableContainer,
  type AuditableInvoice,
  type AuditableLineItem,
} from './auditEngine.ts';

function baseInvoice(overrides: Partial<AuditableInvoice> = {}): AuditableInvoice {
  return {
    id: 'inv-1',
    invoice_number: 'MAEU-INV-9001',
    invoice_date: '2026-12-05',
    due_date: '2026-12-20',
    currency: 'USD',
    subtotal_cents: 45000,
    total_amount_cents: 45000,
    carrier_id: 'car-1',
    shipment_id: 'ship-1',
    status: 'reviewed',
    ...overrides,
  };
}

function verifiedContainer(overrides: Partial<AuditableContainer> = {}): AuditableContainer {
  return {
    id: 'cnt-1',
    container_number: 'MSKU4829103',
    cargo_availability_at: '2026-11-24T08:00:00Z',
    free_time_allowance_days: 4,
    free_time_source: 'service_contract',
    last_free_day: '2026-11-27',
    pickup_at: '2026-11-30T14:00:00Z',
    empty_return_deadline: '2026-12-04',
    empty_return_at: '2026-12-06T10:00:00Z',
    verification_status: 'verified',
    ...overrides,
  };
}

test('flags demurrage inside verified LFD and after gate-out pickup without double-counting', () => {
  const container = verifiedContainer();
  const lineItems: AuditableLineItem[] = [
    {
      id: 'li-1',
      container_id: container.id,
      container_number: container.container_number,
      charge_type: 'demurrage',
      description: 'Import demurrage Nov 27 - Dec 01',
      period_start: '2026-11-27',
      period_end: '2026-12-01',
      quantity: 5,
      unit_rate_cents: 15000,
      line_total_cents: 75000,
    },
  ];

  const result = runDeterministicInvoiceAudit({
    invoice: baseInvoice({ total_amount_cents: 75000, subtotal_cents: 75000 }),
    lineItems,
    containersById: new Map([[container.id, container]]),
    containersByNumber: new Map([[container.container_number, container]]),
  });

  assert.equal(result.engineVersion, AUDIT_ENGINE_VERSION);
  const confirmed = result.findings.filter((f) => f.classification === 'confirmed_discrepancy');
  assert.equal(confirmed.length, 2);
  // Nov 27 is LFD (1 day) + Dec 01 is post-pickup (1 day) = 2 * $150 = $300
  assert.equal(result.potentialDiscrepancyCents, 30000);
});

test('never auto-flags unverified container dates as confirmed overcharges', () => {
  const unverified = verifiedContainer({
    verification_status: 'unverified',
    last_free_day: null,
    cargo_availability_at: null,
    free_time_allowance_days: null,
    free_time_source: 'unverified',
    pickup_at: null,
  });
  const lineItems: AuditableLineItem[] = [
    {
      id: 'li-1',
      container_id: unverified.id,
      container_number: unverified.container_number,
      charge_type: 'demurrage',
      description: 'Import demurrage',
      period_start: '2026-11-27',
      period_end: '2026-11-29',
      quantity: 3,
      unit_rate_cents: 15000,
      line_total_cents: 45000,
    },
  ];

  const result = runDeterministicInvoiceAudit({
    invoice: baseInvoice(),
    lineItems,
    containersById: new Map([[unverified.id, unverified]]),
    containersByNumber: new Map([[unverified.container_number, unverified]]),
  });

  assert.equal(result.potentialDiscrepancyCents, 0);
  assert.equal(result.findings.some((f) => f.classification === 'unverified_information'), true);
  assert.equal(result.findings.some((f) => f.classification === 'confirmed_discrepancy'), false);
});

test('detects line arithmetic mismatch, header total mismatch, and cross-invoice duplicate overlap', () => {
  const container = verifiedContainer({
    last_free_day: '2026-11-26',
    pickup_at: '2026-12-05T10:00:00Z',
  });
  const lineItems: AuditableLineItem[] = [
    {
      id: 'li-1',
      container_id: container.id,
      container_number: container.container_number,
      charge_type: 'demurrage',
      description: 'Tier 1 Demurrage',
      period_start: '2026-11-28',
      period_end: '2026-11-30',
      quantity: 3,
      unit_rate_cents: 15000,
      line_total_cents: 60000, // Overbilled by $150 vs 3 * $150 = $450
    },
  ];

  const result = runDeterministicInvoiceAudit({
    invoice: baseInvoice({ total_amount_cents: 65000, subtotal_cents: 60000 }), // Header +$50 over line sum
    lineItems,
    containersById: new Map([[container.id, container]]),
    containersByNumber: new Map([[container.container_number, container]]),
    crossInvoiceLineItems: [
      {
        id: 'other-li',
        invoice_id: 'inv-other',
        invoice_number: 'MAEU-OLD-11',
        invoice_status: 'audited',
        container_number: 'MSKU4829103',
        charge_type: 'demurrage',
        period_start: '2026-11-29',
        period_end: '2026-12-01',
        unit_rate_cents: 15000,
        line_total_cents: 45000,
      },
    ],
  });

  const categories = new Set(result.findings.map((f) => f.finding_category));
  assert.equal(categories.has('arithmetic'), true);
  assert.equal(categories.has('duplicate_billing'), true);
  // $150 line math + $50 header + $300 overlap (Nov 29-30) = $500
  assert.equal(result.potentialDiscrepancyCents, 50000);
});

test('flags 46 CFR 541.5 billing delay when invoice date exceeds 30 days after last charge date', () => {
  const container = verifiedContainer({
    last_free_day: '2026-10-01',
    pickup_at: '2026-10-10T10:00:00Z',
  });
  const lineItems: AuditableLineItem[] = [
    {
      id: 'li-1',
      container_id: container.id,
      container_number: container.container_number,
      charge_type: 'demurrage',
      description: 'Oct Demurrage',
      period_start: '2026-10-03',
      period_end: '2026-10-05',
      quantity: 3,
      unit_rate_cents: 15000,
      line_total_cents: 45000,
    },
  ];

  const result = runDeterministicInvoiceAudit({
    invoice: baseInvoice({ invoice_date: '2026-11-20', due_date: '2026-12-05' }),
    lineItems,
    containersById: new Map([[container.id, container]]),
    containersByNumber: new Map([[container.container_number, container]]),
  });

  const reg = result.findings.find(
    (f) => f.finding_category === 'regulatory' && f.classification === 'potential_regulatory_issue'
  );
  assert.ok(reg);
  assert.equal(reg.rule_code, 'OSRA-541-5');
});

test('emits clean no_issue_detected summary when all checks pass', () => {
  const container = verifiedContainer({
    last_free_day: '2026-11-27',
    pickup_at: '2026-12-01T10:00:00Z',
  });
  const lineItems: AuditableLineItem[] = [
    {
      id: 'li-1',
      container_id: container.id,
      container_number: container.container_number,
      charge_type: 'demurrage',
      description: 'Post-LFD demurrage Nov 28-30',
      period_start: '2026-11-28',
      period_end: '2026-11-30',
      quantity: 3,
      unit_rate_cents: 15000,
      line_total_cents: 45000,
    },
  ];

  const result = runDeterministicInvoiceAudit({
    invoice: baseInvoice({ invoice_date: '2026-12-05', total_amount_cents: 45000, subtotal_cents: 45000 }),
    lineItems,
    containersById: new Map([[container.id, container]]),
    containersByNumber: new Map([[container.container_number, container]]),
  });

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].classification, 'no_issue_detected');
  assert.equal(result.potentialDiscrepancyCents, 0);
});
