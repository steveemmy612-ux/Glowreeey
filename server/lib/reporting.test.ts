import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFinancialReportCsv, buildFinancialReportData, escapeCsvCell } from './reporting.ts';

test('buildFinancialReportData aggregates latest completed audits without double-counting and separates cash vs non-cash verified recoveries', () => {
  const report = buildFinancialReportData({
    invoices: [
      {
        id: 'inv-1',
        invoice_number: 'MAEU-1001',
        invoice_date: '2026-11-10',
        carrier_id: 'car-1',
        total_amount_cents: 250000,
        status: 'settled',
        created_at: '2026-11-10T10:00:00Z',
        carrier: { id: 'car-1', name: 'Maersk Line', scac: 'MAEU' },
      },
      {
        id: 'inv-2',
        invoice_number: 'COSU-2002',
        invoice_date: '2026-12-02',
        carrier_id: 'car-2',
        total_amount_cents: 120000,
        status: 'audited',
        created_at: '2026-12-02T10:00:00Z',
        carrier: { id: 'car-2', name: 'COSCO Shipping', scac: 'COSU' },
      },
      {
        id: 'inv-void',
        invoice_number: 'VOID-999',
        invoice_date: '2026-12-02',
        carrier_id: 'car-2',
        total_amount_cents: 999999,
        status: 'void',
        created_at: '2026-12-02T10:00:00Z',
        carrier: { id: 'car-2', name: 'COSCO Shipping', scac: 'COSU' },
      },
    ],
    auditRuns: [
      {
        id: 'run-old',
        invoice_id: 'inv-1',
        status: 'completed',
        potential_discrepancy_cents: 80000,
        created_at: '2026-11-11T00:00:00Z',
      },
      {
        id: 'run-new',
        invoice_id: 'inv-1',
        status: 'completed',
        potential_discrepancy_cents: 100000,
        created_at: '2026-11-12T00:00:00Z',
      },
      {
        id: 'run-2',
        invoice_id: 'inv-2',
        status: 'completed',
        potential_discrepancy_cents: 50000,
        created_at: '2026-12-03T00:00:00Z',
      },
    ],
    findings: [
      { audit_run_id: 'run-old', invoice_id: 'inv-1', classification: 'confirmed_discrepancy', potential_impact_cents: 80000 },
      { audit_run_id: 'run-new', invoice_id: 'inv-1', classification: 'confirmed_discrepancy', potential_impact_cents: 100000 },
      { audit_run_id: 'run-2', invoice_id: 'inv-2', classification: 'confirmed_discrepancy', potential_impact_cents: 50000 },
      { audit_run_id: 'run-2', invoice_id: 'inv-2', classification: 'potential_regulatory_issue', potential_impact_cents: 20000 },
    ],
    disputes: [
      { invoice_id: 'inv-1', case_number: 'DISP-1001', claimed_amount_cents: 100000, status: 'settled', created_at: '2026-11-13T00:00:00Z' },
      { invoice_id: 'inv-2', case_number: 'DISP-2002', claimed_amount_cents: 50000, status: 'cancelled', created_at: '2026-12-03T00:00:00Z' },
    ],
    recoveries: [
      { invoice_id: 'inv-1', recovery_type: 'cash_refund', amount_cents: 60000, verification_status: 'verified', verified_at: '2026-11-20T00:00:00Z' },
      { invoice_id: 'inv-1', recovery_type: 'waiver', amount_cents: 30000, verification_status: 'verified', verified_at: '2026-11-21T00:00:00Z' },
      { invoice_id: 'inv-2', recovery_type: 'credit_memo', amount_cents: 40000, verification_status: 'pending', verified_at: null },
    ],
  });

  assert.equal(report.summary.totalInvoicesCount, 2);
  assert.equal(report.summary.totalBilledCents, 370000);
  assert.equal(report.summary.confirmedDiscrepancyCents, 150000);
  assert.equal(report.summary.potentialRegulatoryCents, 20000);
  assert.equal(report.summary.activeDisputedCents, 100000);
  assert.equal(report.summary.verifiedCashRefundCents, 60000);
  assert.equal(report.summary.verifiedNonCashSavingsCents, 30000);
  assert.equal(report.summary.verifiedTotalRecoveryCents, 90000);
  assert.equal(report.summary.pendingRecoveryCents, 40000);
  assert.equal(report.summary.recoveryRatePct, 60);
  assert.equal(report.monthlyTrend.length, 2);
  assert.equal(report.monthlyTrend[0].month, '2026-11');
  assert.equal(report.monthlyTrend[1].month, '2026-12');
});

test('escapeCsvCell neutralizes formula injection payloads and quotes special characters', () => {
  assert.equal(escapeCsvCell('=CMD|"/C calc"!A0'), `"'=CMD|""/C calc""!A0"`);
  assert.equal(escapeCsvCell('+1234'), "'+1234");
  assert.equal(escapeCsvCell('-900'), "'-900");
  assert.equal(escapeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");

  const report = buildFinancialReportData({
    invoices: [
      {
        id: 'inv-1',
        invoice_number: '=HYPERLINK("http://evil")',
        invoice_date: '2026-12-01',
        carrier_id: null,
        total_amount_cents: 10000,
        status: 'reviewed',
        created_at: '2026-12-01T00:00:00Z',
        carrier: null,
      },
    ],
    auditRuns: [],
    findings: [],
    disputes: [],
    recoveries: [],
  });
  const csv = buildFinancialReportCsv(report);
  assert.ok(csv.includes(`"'=HYPERLINK(""http://evil"")"`));
  assert.ok(csv.includes('TOTAL'));
});
