import type { FinancialReportData, InvoiceStatus } from '../../src/types/domain.ts';

export interface ReportCarrierInput {
  id: string;
  name: string;
  scac: string;
}

export interface ReportInvoiceInput {
  id: string;
  invoice_number: string;
  invoice_date: string | null;
  carrier_id: string | null;
  total_amount_cents: number;
  status: string;
  created_at: string;
  carrier?: ReportCarrierInput | null;
}

export interface ReportAuditRunInput {
  id: string;
  invoice_id: string;
  status: string;
  potential_discrepancy_cents: number;
  created_at: string;
}

export interface ReportFindingInput {
  audit_run_id: string;
  invoice_id: string;
  classification: string;
  potential_impact_cents: number;
}

export interface ReportDisputeInput {
  invoice_id: string;
  case_number: string;
  claimed_amount_cents: number;
  status: string;
  created_at: string;
}

export interface ReportRecoveryInput {
  invoice_id: string;
  recovery_type: string;
  amount_cents: number;
  verification_status: string;
  verified_at: string | null;
}

export interface BuildFinancialReportInput {
  startDate?: string | null;
  endDate?: string | null;
  carrierId?: string | null;
  invoices: ReportInvoiceInput[];
  auditRuns: ReportAuditRunInput[];
  findings: ReportFindingInput[];
  disputes: ReportDisputeInput[];
  recoveries: ReportRecoveryInput[];
}

export function buildFinancialReportData(input: BuildFinancialReportInput): FinancialReportData {
  const startDate = input.startDate || null;
  const endDate = input.endDate || null;
  const carrierId = input.carrierId || null;

  const filteredInvoices = input.invoices.filter((inv) => {
    if (inv.status === 'void') return false;
    if (carrierId && inv.carrier_id !== carrierId) return false;
    const effectiveDate = inv.invoice_date || inv.created_at.slice(0, 10);
    if (startDate && effectiveDate < startDate) return false;
    if (endDate && effectiveDate > endDate) return false;
    return true;
  });

  const filteredInvoiceIds = new Set(filteredInvoices.map((i) => i.id));

  // Pick only the latest completed audit run per invoice to avoid double-counting re-runs
  const latestRunByInvoice = new Map<string, ReportAuditRunInput>();
  const sortedRuns = input.auditRuns
    .filter((r) => r.status === 'completed' && filteredInvoiceIds.has(r.invoice_id))
    .slice()
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  for (const run of sortedRuns) {
    if (!latestRunByInvoice.has(run.invoice_id)) {
      latestRunByInvoice.set(run.invoice_id, run);
    }
  }

  const latestRunIds = new Set(Array.from(latestRunByInvoice.values()).map((r) => r.id));

  const confirmedByInvoice = new Map<string, number>();
  const regulatoryByInvoice = new Map<string, number>();

  for (const f of input.findings) {
    if (!latestRunIds.has(f.audit_run_id)) continue;
    const impact = Number(f.potential_impact_cents || 0);
    if (f.classification === 'confirmed_discrepancy') {
      confirmedByInvoice.set(f.invoice_id, (confirmedByInvoice.get(f.invoice_id) ?? 0) + impact);
    } else if (f.classification === 'potential_regulatory_issue') {
      regulatoryByInvoice.set(f.invoice_id, (regulatoryByInvoice.get(f.invoice_id) ?? 0) + impact);
    }
  }

  const disputesByInvoice = new Map<string, { caseNumber: string | null; claimedCents: number; count: number }>();
  for (const d of input.disputes) {
    if (!filteredInvoiceIds.has(d.invoice_id) || d.status === 'cancelled') continue;
    const prev = disputesByInvoice.get(d.invoice_id) ?? { caseNumber: d.case_number, claimedCents: 0, count: 0 };
    prev.claimedCents += Number(d.claimed_amount_cents || 0);
    prev.count += 1;
    if (!prev.caseNumber) prev.caseNumber = d.case_number;
    disputesByInvoice.set(d.invoice_id, prev);
  }

  const recoveriesByInvoice = new Map<
    string,
    { verifiedCashCents: number; verifiedNonCashCents: number; pendingCents: number }
  >();
  for (const r of input.recoveries) {
    if (!filteredInvoiceIds.has(r.invoice_id)) continue;
    const prev = recoveriesByInvoice.get(r.invoice_id) ?? {
      verifiedCashCents: 0,
      verifiedNonCashCents: 0,
      pendingCents: 0,
    };
    const amt = Number(r.amount_cents || 0);
    if (r.verification_status === 'verified' && Boolean(r.verified_at)) {
      if (r.recovery_type === 'cash_refund') {
        prev.verifiedCashCents += amt;
      } else {
        prev.verifiedNonCashCents += amt;
      }
    } else if (r.verification_status === 'pending') {
      prev.pendingCents += amt;
    }
    recoveriesByInvoice.set(r.invoice_id, prev);
  }

  let totalBilledCents = 0;
  let auditedBilledCents = 0;
  let auditedInvoicesCount = 0;
  let confirmedDiscrepancyCents = 0;
  let potentialRegulatoryCents = 0;
  let activeDisputedCents = 0;
  let totalDisputesCount = 0;
  let verifiedCashRefundCents = 0;
  let verifiedNonCashSavingsCents = 0;
  let pendingRecoveryCents = 0;

  const carrierMap = new Map<
    string,
    {
      carrierId: string | null;
      carrierName: string;
      carrierScac: string | null;
      invoiceCount: number;
      billedCents: number;
      discrepancyCents: number;
      disputedCents: number;
      verifiedRecoveryCents: number;
    }
  >();

  const monthlyMap = new Map<
    string,
    {
      month: string;
      billedCents: number;
      discrepancyCents: number;
      verifiedCashCents: number;
      verifiedNonCashCents: number;
    }
  >();

  const ledgerRows: FinancialReportData['ledgerRows'] = [];

  const sortedInvoices = filteredInvoices
    .slice()
    .sort((a, b) => {
      const da = a.invoice_date || a.created_at.slice(0, 10);
      const db = b.invoice_date || b.created_at.slice(0, 10);
      return db.localeCompare(da);
    });

  for (const inv of sortedInvoices) {
    const billed = Number(inv.total_amount_cents || 0);
    const hasRun = latestRunByInvoice.has(inv.id);
    const confirmedInv =
      confirmedByInvoice.get(inv.id) ??
      (hasRun ? Number(latestRunByInvoice.get(inv.id)!.potential_discrepancy_cents || 0) : 0);
    const regulatoryInv = regulatoryByInvoice.get(inv.id) ?? 0;
    const dispInfo = disputesByInvoice.get(inv.id) ?? { caseNumber: null, claimedCents: 0, count: 0 };
    const recInfo = recoveriesByInvoice.get(inv.id) ?? {
      verifiedCashCents: 0,
      verifiedNonCashCents: 0,
      pendingCents: 0,
    };

    totalBilledCents += billed;
    if (hasRun) {
      auditedInvoicesCount += 1;
      auditedBilledCents += billed;
    }
    confirmedDiscrepancyCents += confirmedInv;
    potentialRegulatoryCents += regulatoryInv;
    activeDisputedCents += dispInfo.claimedCents;
    totalDisputesCount += dispInfo.count;
    verifiedCashRefundCents += recInfo.verifiedCashCents;
    verifiedNonCashSavingsCents += recInfo.verifiedNonCashCents;
    pendingRecoveryCents += recInfo.pendingCents;

    const carrierKey = inv.carrier_id ?? 'unassigned';
    const carrierName = inv.carrier?.name || 'Unassigned / Other Carrier';
    const carrierEntry = carrierMap.get(carrierKey) ?? {
      carrierId: inv.carrier_id,
      carrierName,
      carrierScac: inv.carrier?.scac ?? null,
      invoiceCount: 0,
      billedCents: 0,
      discrepancyCents: 0,
      disputedCents: 0,
      verifiedRecoveryCents: 0,
    };
    carrierEntry.invoiceCount += 1;
    carrierEntry.billedCents += billed;
    carrierEntry.discrepancyCents += confirmedInv;
    carrierEntry.disputedCents += dispInfo.claimedCents;
    carrierEntry.verifiedRecoveryCents += recInfo.verifiedCashCents + recInfo.verifiedNonCashCents;
    carrierMap.set(carrierKey, carrierEntry);

    const monthKey = (inv.invoice_date || inv.created_at).slice(0, 7);
    const monthEntry = monthlyMap.get(monthKey) ?? {
      month: monthKey,
      billedCents: 0,
      discrepancyCents: 0,
      verifiedCashCents: 0,
      verifiedNonCashCents: 0,
    };
    monthEntry.billedCents += billed;
    monthEntry.discrepancyCents += confirmedInv;
    monthEntry.verifiedCashCents += recInfo.verifiedCashCents;
    monthEntry.verifiedNonCashCents += recInfo.verifiedNonCashCents;
    monthlyMap.set(monthKey, monthEntry);

    ledgerRows.push({
      invoiceId: inv.id,
      invoiceNumber: inv.invoice_number,
      invoiceDate: inv.invoice_date,
      carrierName,
      status: inv.status as InvoiceStatus,
      totalBilledCents: billed,
      confirmedDiscrepancyCents: confirmedInv,
      disputeCaseNumber: dispInfo.caseNumber,
      disputedCents: dispInfo.claimedCents,
      verifiedCashCents: recInfo.verifiedCashCents,
      verifiedNonCashCents: recInfo.verifiedNonCashCents,
    });
  }

  const verifiedTotalRecoveryCents = verifiedCashRefundCents + verifiedNonCashSavingsCents;
  const totalIdentifiedSavingsOpportunityCents = confirmedDiscrepancyCents + potentialRegulatoryCents;
  const recoveryRatePct =
    confirmedDiscrepancyCents > 0
      ? Math.round((verifiedTotalRecoveryCents / confirmedDiscrepancyCents) * 1000) / 10
      : null;

  return {
    generatedAt: new Date().toISOString(),
    filters: {
      startDate,
      endDate,
      carrierId,
    },
    summary: {
      totalInvoicesCount: filteredInvoices.length,
      auditedInvoicesCount,
      totalBilledCents,
      auditedBilledCents,
      confirmedDiscrepancyCents,
      potentialRegulatoryCents,
      totalIdentifiedSavingsOpportunityCents,
      activeDisputedCents,
      totalDisputesCount,
      verifiedCashRefundCents,
      verifiedNonCashSavingsCents,
      verifiedTotalRecoveryCents,
      pendingRecoveryCents,
      recoveryRatePct,
    },
    byCarrier: Array.from(carrierMap.values()).sort((a, b) => b.billedCents - a.billedCents),
    monthlyTrend: Array.from(monthlyMap.values()).sort((a, b) => a.month.localeCompare(b.month)),
    ledgerRows,
  };
}

export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Neutralize formula injection (=, +, -, @, tab, CR)
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function formatCentsToDecimal(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function buildFinancialReportCsv(report: FinancialReportData): string {
  const headers = [
    'Invoice Number',
    'Invoice Date',
    'Carrier',
    'Status',
    'Total Billed (USD)',
    'Confirmed Discrepancy (USD)',
    'Dispute Case',
    'Disputed Claim (USD)',
    'Verified Cash Refund (USD)',
    'Verified Non-Cash Savings (USD)',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];

  for (const row of report.ledgerRows) {
    lines.push(
      [
        row.invoiceNumber,
        row.invoiceDate ?? '',
        row.carrierName,
        row.status,
        formatCentsToDecimal(row.totalBilledCents),
        formatCentsToDecimal(row.confirmedDiscrepancyCents),
        row.disputeCaseNumber ?? '',
        formatCentsToDecimal(row.disputedCents),
        formatCentsToDecimal(row.verifiedCashCents),
        formatCentsToDecimal(row.verifiedNonCashCents),
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  lines.push(
    [
      'TOTAL',
      '',
      '',
      `${report.summary.totalInvoicesCount} invoices`,
      formatCentsToDecimal(report.summary.totalBilledCents),
      formatCentsToDecimal(report.summary.confirmedDiscrepancyCents),
      `${report.summary.totalDisputesCount} disputes`,
      formatCentsToDecimal(report.summary.activeDisputedCents),
      formatCentsToDecimal(report.summary.verifiedCashRefundCents),
      formatCentsToDecimal(report.summary.verifiedNonCashSavingsCents),
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return lines.join('\r\n');
}
