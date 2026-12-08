import type {
  DataVerificationStatus,
  FindingClassification,
  FreeTimeSource,
} from '../../src/types/domain.ts';

export const AUDIT_ENGINE_VERSION = 'clearport-audit-v1.0';

export interface RegulatoryRuleSeed {
  rule_code: string;
  jurisdiction: string;
  title: string;
  citation: string;
  effective_date: string;
  version: string;
  description: string;
  is_active: boolean;
}

export const US_FMC_REGULATORY_RULES: RegulatoryRuleSeed[] = [
  {
    rule_code: 'OSRA-541-4',
    jurisdiction: 'US_FMC',
    title: 'Billing Party & Contractual Relationship Requirements',
    citation: '46 CFR § 541.4',
    effective_date: '2024-05-28',
    version: '2024.1',
    description:
      'Demurrage and detention invoices must be issued to the properly billed party (contracting shipper/consignee as permitted under 46 CFR § 541.4) with clear carrier and shipment identification.',
    is_active: true,
  },
  {
    rule_code: 'OSRA-541-5',
    jurisdiction: 'US_FMC',
    title: 'Minimum Invoice Content & 30-Day Billing Timeframe',
    citation: '46 CFR § 541.5',
    effective_date: '2024-05-28',
    version: '2024.1',
    description:
      'Invoices must state container availability, free time allowed, billing start/end dates, applicable rates, and basis for charges, and generally must be issued within 30 calendar days after charges stop accruing.',
    is_active: true,
  },
  {
    rule_code: 'OSRA-541-7',
    jurisdiction: 'US_FMC',
    title: 'Billed Party Mitigation, Refund & 30-Day Dispute Window',
    citation: '46 CFR § 541.7',
    effective_date: '2024-05-28',
    version: '2024.1',
    description:
      'Documents the billed party right to request fee mitigation, refund, or waiver within 30 calendar days of invoice receipt and flags invoices missing required § 541.5 information.',
    is_active: true,
  },
  {
    rule_code: 'FMC-545-5',
    jurisdiction: 'US_FMC',
    title: 'Interpretive Rule on Demurrage & Detention Reasonableness (Incentive Principle)',
    citation: '46 CFR § 545.5',
    effective_date: '2020-05-18',
    version: '2020.1',
    description:
      'Demurrage and detention charges are evaluated under the incentive principle; charges assessed during free time, prior to cargo availability, or after container pickup/empty return fail to incentivize freight fluidity.',
    is_active: true,
  },
];

export interface AuditableContainer {
  id: string;
  container_number: string;
  cargo_availability_at: string | null;
  free_time_allowance_days: number | null;
  free_time_source: FreeTimeSource;
  last_free_day: string | null;
  pickup_at: string | null;
  empty_return_deadline: string | null;
  empty_return_at: string | null;
  verification_status: DataVerificationStatus;
}

export interface AuditableLineItem {
  id: string;
  container_id: string | null;
  container_number: string | null;
  charge_type: string;
  description: string | null;
  period_start: string | null;
  period_end: string | null;
  quantity: number;
  unit_rate_cents: number;
  line_total_cents: number;
}

export interface AuditableCrossInvoiceLineItem {
  id: string;
  invoice_id: string;
  invoice_number: string;
  invoice_status: string;
  container_number: string | null;
  charge_type: string;
  period_start: string | null;
  period_end: string | null;
  unit_rate_cents: number;
  line_total_cents: number;
}

export interface AuditableInvoice {
  id: string;
  invoice_number: string;
  invoice_date: string | null;
  due_date: string | null;
  currency: string;
  subtotal_cents: number | null;
  total_amount_cents: number;
  carrier_id: string | null;
  shipment_id: string | null;
  status: string;
}

export interface AuditFindingDraft {
  line_item_id: string | null;
  rule_code: string | null;
  finding_category:
    | 'completeness'
    | 'arithmetic'
    | 'duplicate_billing'
    | 'free_time_verification'
    | 'regulatory'
    | 'summary';
  classification: FindingClassification;
  summary: string;
  explanation: string;
  potential_impact_cents: number;
}

export interface DeterministicAuditResult {
  engineVersion: string;
  findings: AuditFindingDraft[];
  findingsCount: number;
  potentialDiscrepancyCents: number;
}

const DAILY_CHARGE_TYPES = new Set([
  'demurrage',
  'detention',
  'per_diem',
  'storage',
]);

const DEMURRAGE_CHARGE_TYPES = new Set(['demurrage', 'storage']);
const DETENTION_CHARGE_TYPES = new Set(['detention', 'per_diem']);

function normalizeChargeType(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function normalizeContainerCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase().replace(/[\s-]+/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

function toDateOnly(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const trimmed = iso.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  return null;
}

function parseUtcDate(dateOnly: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) return null;
  const dt = new Date(`${dateOnly}T00:00:00.000Z`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function enumerateUtcDays(startIso: string, endIso: string): string[] {
  const start = parseUtcDate(startIso);
  const end = parseUtcDate(endIso);
  if (!start || !end || end < start) return [];

  const days: string[] = [];
  const cursor = new Date(start.getTime());
  const MAX_DAYS = 1095; // Guard against malformed multi-year spans
  while (cursor <= end && days.length < MAX_DAYS) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

export function diffUtcCalendarDays(earlierIso: string, laterIso: string): number | null {
  const d1 = parseUtcDate(earlierIso);
  const d2 = parseUtcDate(laterIso);
  if (!d1 || !d2) return null;
  return Math.round((d2.getTime() - d1.getTime()) / (24 * 60 * 60 * 1000));
}

function maxDate(a: string, b: string): string {
  return a >= b ? a : b;
}

function minDate(a: string, b: string): string {
  return a <= b ? a : b;
}

export function runDeterministicInvoiceAudit(input: {
  invoice: AuditableInvoice;
  lineItems: AuditableLineItem[];
  containersById: Map<string, AuditableContainer>;
  containersByNumber: Map<string, AuditableContainer>;
  crossInvoiceLineItems?: AuditableCrossInvoiceLineItem[];
}): DeterministicAuditResult {
  const { invoice, lineItems, containersById, containersByNumber } = input;
  const crossInvoiceLineItems = (input.crossInvoiceLineItems ?? []).filter(
    (other) => other.invoice_id !== invoice.id && other.invoice_status !== 'void'
  );

  const findings: AuditFindingDraft[] = [];

  // Track already-counted overbilled cents & dates per line item to avoid double-counting
  const remainingImpactBudgetByLine = new Map<string, number>();
  const claimedOverbilledDaysByLine = new Map<string, Set<string>>();

  for (const li of lineItems) {
    remainingImpactBudgetByLine.set(li.id, Math.max(0, li.line_total_cents));
    claimedOverbilledDaysByLine.set(li.id, new Set());
  }

  function allocateDateRangeImpact(
    lineItem: AuditableLineItem,
    overlapDays: string[]
  ): { countedDays: number; impactCents: number } {
    if (overlapDays.length === 0 || lineItem.unit_rate_cents <= 0) {
      return { countedDays: 0, impactCents: 0 };
    }
    const already = claimedOverbilledDaysByLine.get(lineItem.id) ?? new Set<string>();
    const newlyClaimed: string[] = [];
    for (const day of overlapDays) {
      if (!already.has(day)) {
        newlyClaimed.push(day);
        already.add(day);
      }
    }
    claimedOverbilledDaysByLine.set(lineItem.id, already);
    if (newlyClaimed.length === 0) {
      return { countedDays: 0, impactCents: 0 };
    }

    const budget = remainingImpactBudgetByLine.get(lineItem.id) ?? 0;
    const rawImpact = Math.round(newlyClaimed.length * lineItem.unit_rate_cents);
    const impactCents = Math.min(budget, rawImpact);
    remainingImpactBudgetByLine.set(lineItem.id, Math.max(0, budget - impactCents));
    return { countedDays: newlyClaimed.length, impactCents };
  }

  // =========================================================
  // 1. HEADER & INVOICE COMPLETENESS CHECKS
  // =========================================================
  if (!invoice.invoice_date) {
    findings.push({
      line_item_id: null,
      rule_code: 'OSRA-541-5',
      finding_category: 'completeness',
      classification: 'missing_information',
      summary: 'Invoice issue date is missing',
      explanation:
        'No invoice issue date is recorded on this invoice. Issue date is required to verify the 30-day billing timeframe under 46 CFR § 541.5 and the 30-day dispute window under § 541.7.',
      potential_impact_cents: 0,
    });
  }

  if (!invoice.carrier_id) {
    findings.push({
      line_item_id: null,
      rule_code: 'OSRA-541-4',
      finding_category: 'completeness',
      classification: 'missing_information',
      summary: 'Issuing ocean carrier is not linked',
      explanation:
        'The invoice is not linked to a verified ocean carrier SCAC record. Link the issuing carrier to confirm billing relationship requirements and prevent duplicate invoice collisions.',
      potential_impact_cents: 0,
    });
  }

  if (!invoice.shipment_id) {
    findings.push({
      line_item_id: null,
      rule_code: 'OSRA-541-4',
      finding_category: 'completeness',
      classification: 'missing_information',
      summary: 'Shipment / Bill of Lading is not linked',
      explanation:
        'No ClearPort shipment record is linked to this invoice. Link the corresponding shipment to confirm contracted party billing and terminal context.',
      potential_impact_cents: 0,
    });
  }

  if (lineItems.length === 0) {
    findings.push({
      line_item_id: null,
      rule_code: 'OSRA-541-5',
      finding_category: 'completeness',
      classification: 'missing_information',
      summary: 'Invoice has no itemized charge lines',
      explanation:
        'No line items are recorded on this invoice. Itemized container, charge type, billing period, and daily rate details are required under 46 CFR § 541.5 before billing accuracy can be audited.',
      potential_impact_cents: 0,
    });
  }

  // =========================================================
  // 2. ARITHMETIC & HEADER TOTAL RECONCILIATION
  // =========================================================
  let sumLineTotals = 0;
  for (const li of lineItems) {
    sumLineTotals += li.line_total_cents;
    const expectedLineTotal = Math.round(li.quantity * li.unit_rate_cents);
    if (expectedLineTotal !== li.line_total_cents) {
      const overbilled = Math.max(0, li.line_total_cents - expectedLineTotal);
      const budget = remainingImpactBudgetByLine.get(li.id) ?? 0;
      const impact = Math.min(budget, overbilled);
      remainingImpactBudgetByLine.set(li.id, Math.max(0, budget - impact));

      findings.push({
        line_item_id: li.id,
        rule_code: 'OSRA-541-5',
        finding_category: 'arithmetic',
        classification: 'confirmed_discrepancy',
        summary: `Line total arithmetic mismatch (${li.charge_type})`,
        explanation: `Quantity (${li.quantity}) × unit rate (${(li.unit_rate_cents / 100).toFixed(2)}) equals ${(expectedLineTotal / 100).toFixed(2)}, which differs from the recorded line total of ${(li.line_total_cents / 100).toFixed(2)}.`,
        potential_impact_cents: impact,
      });
    }

    const chargeNorm = normalizeChargeType(li.charge_type);
    if (DAILY_CHARGE_TYPES.has(chargeNorm) && li.period_start && li.period_end && li.unit_rate_cents > 0) {
      const periodDays = enumerateUtcDays(li.period_start, li.period_end);
      if (periodDays.length > 0 && li.quantity > periodDays.length) {
        const excessDays = Number((li.quantity - periodDays.length).toFixed(2));
        const rawOvercharge = Math.round(excessDays * li.unit_rate_cents);
        const budget = remainingImpactBudgetByLine.get(li.id) ?? 0;
        const impact = Math.min(budget, rawOvercharge);
        remainingImpactBudgetByLine.set(li.id, Math.max(0, budget - impact));

        findings.push({
          line_item_id: li.id,
          rule_code: 'OSRA-541-5',
          finding_category: 'arithmetic',
          classification: 'confirmed_discrepancy',
          summary: `Billed days (${li.quantity}) exceed billing period calendar span (${periodDays.length} days)`,
          explanation: `Billing period ${li.period_start} through ${li.period_end} covers ${periodDays.length} inclusive calendar day(s), but ${li.quantity} day(s) were billed at ${(li.unit_rate_cents / 100).toFixed(2)}/day.`,
          potential_impact_cents: impact,
        });
      }
    }
  }

  if (lineItems.length > 0 && invoice.total_amount_cents !== sumLineTotals) {
    const overbilledHeader = Math.max(0, invoice.total_amount_cents - sumLineTotals);
    findings.push({
      line_item_id: null,
      rule_code: 'OSRA-541-5',
      finding_category: 'arithmetic',
      classification: 'confirmed_discrepancy',
      summary: 'Invoice header total does not match sum of itemized charges',
      explanation: `Invoice total (${(invoice.total_amount_cents / 100).toFixed(2)} ${invoice.currency}) differs from the sum of line items (${(sumLineTotals / 100).toFixed(2)} ${invoice.currency}) by ${(Math.abs(invoice.total_amount_cents - sumLineTotals) / 100).toFixed(2)} ${invoice.currency}.`,
      potential_impact_cents: overbilledHeader,
    });
  }

  // =========================================================
  // 3. DUPLICATE & OVERLAPPING BILLING CHECKS
  // =========================================================
  // Intra-invoice overlap check (pairs checked once with i < j)
  for (let i = 0; i < lineItems.length; i += 1) {
    const a = lineItems[i];
    const containerA = normalizeContainerCode(a.container_number);
    const chargeA = normalizeChargeType(a.charge_type);
    if (!containerA || !a.period_start || !a.period_end) continue;

    for (let j = i + 1; j < lineItems.length; j += 1) {
      const b = lineItems[j];
      const containerB = normalizeContainerCode(b.container_number);
      const chargeB = normalizeChargeType(b.charge_type);
      if (containerA !== containerB || chargeA !== chargeB || !b.period_start || !b.period_end) {
        continue;
      }

      if (a.period_start <= b.period_end && b.period_start <= a.period_end) {
        const overlapStart = maxDate(a.period_start, b.period_start);
        const overlapEnd = minDate(a.period_end, b.period_end);
        const overlapDays = enumerateUtcDays(overlapStart, overlapEnd);
        if (overlapDays.length > 0) {
          const { countedDays, impactCents } = allocateDateRangeImpact(b, overlapDays);
          findings.push({
            line_item_id: b.id,
            rule_code: 'OSRA-541-5',
            finding_category: 'duplicate_billing',
            classification: 'confirmed_discrepancy',
            summary: `Duplicate overlapping ${chargeB} charge on ${containerB}`,
            explanation: `Container ${containerB} is billed twice on this invoice for ${chargeB} overlapping ${overlapStart} through ${overlapEnd} (${overlapDays.length} overlapping day(s); ${countedDays} newly quantified).`,
            potential_impact_cents: impactCents,
          });
        }
      }
    }
  }

  // Cross-invoice overlap check within organization
  for (const li of lineItems) {
    const containerCode = normalizeContainerCode(li.container_number);
    const chargeNorm = normalizeChargeType(li.charge_type);
    if (!containerCode || !li.period_start || !li.period_end) continue;

    for (const other of crossInvoiceLineItems) {
      const otherCode = normalizeContainerCode(other.container_number);
      const otherCharge = normalizeChargeType(other.charge_type);
      if (containerCode !== otherCode || chargeNorm !== otherCharge || !other.period_start || !other.period_end) {
        continue;
      }

      if (li.period_start <= other.period_end && other.period_start <= li.period_end) {
        const overlapStart = maxDate(li.period_start, other.period_start);
        const overlapEnd = minDate(li.period_end, other.period_end);
        const overlapDays = enumerateUtcDays(overlapStart, overlapEnd);
        if (overlapDays.length > 0) {
          const { countedDays, impactCents } = allocateDateRangeImpact(li, overlapDays);
          findings.push({
            line_item_id: li.id,
            rule_code: 'OSRA-541-5',
            finding_category: 'duplicate_billing',
            classification: 'confirmed_discrepancy',
            summary: `Cross-invoice overlap with ${other.invoice_number} for ${containerCode}`,
            explanation: `Container ${containerCode} (${chargeNorm}) overlaps billing on invoice ${other.invoice_number} (${other.period_start} to ${other.period_end}) across ${overlapDays.length} day(s) (${countedDays} newly quantified).`,
            potential_impact_cents: impactCents,
          });
        }
      }
    }
  }

  // =========================================================
  // 4. LINE-ITEM FREE TIME, LFD, PICKUP & RETURN VERIFICATION
  // =========================================================
  let latestChargePeriodEnd: string | null = null;

  for (const li of lineItems) {
    const chargeNorm = normalizeChargeType(li.charge_type);
    const isDemurrage = DEMURRAGE_CHARGE_TYPES.has(chargeNorm);
    const isDetention = DETENTION_CHARGE_TYPES.has(chargeNorm);
    const isDnd = isDemurrage || isDetention;

    if (li.period_end && (!latestChargePeriodEnd || li.period_end > latestChargePeriodEnd)) {
      latestChargePeriodEnd = li.period_end;
    }

    const containerCode = normalizeContainerCode(li.container_number);
    const linkedContainer =
      (li.container_id ? containersById.get(li.container_id) : undefined) ??
      (containerCode ? containersByNumber.get(containerCode) : undefined);

    if (isDnd && (!li.period_start || !li.period_end)) {
      findings.push({
        line_item_id: li.id,
        rule_code: 'OSRA-541-5',
        finding_category: 'completeness',
        classification: 'missing_information',
        summary: `Missing billing start/end dates for ${li.charge_type}`,
        explanation: `Line item ${containerCode ? `for container ${containerCode}` : ''} lacks explicit billing period start and end dates required under 46 CFR § 541.5. No overcharge is assumed without billing dates.`,
        potential_impact_cents: 0,
      });
    }

    if (!linkedContainer) {
      if (isDnd) {
        findings.push({
          line_item_id: li.id,
          rule_code: 'OSRA-541-5',
          finding_category: 'free_time_verification',
          classification: containerCode ? 'unverified_information' : 'missing_information',
          summary: containerCode
            ? `Container ${containerCode} not found in ClearPort operational tracking`
            : `Line item lacks a container identifier`,
          explanation: containerCode
            ? `Container ${containerCode} has not been linked to a tracked operational container record in ClearPort. Add and verify Last Free Day, pickup, and empty-return records before disputing free-time dates.`
            : `No ISO container number is recorded on this line item, preventing container-level free-time verification.`,
          potential_impact_cents: 0,
        });
      }
      continue;
    }

    if (linkedContainer.verification_status !== 'verified') {
      findings.push({
        line_item_id: li.id,
        rule_code: 'OSRA-541-5',
        finding_category: 'free_time_verification',
        classification: 'unverified_information',
        summary: `Container ${linkedContainer.container_number} operational dates are ${linkedContainer.verification_status}`,
        explanation: `Operational timestamps and free-time source on container ${linkedContainer.container_number} have verification status "${linkedContainer.verification_status}". Verify cargo availability, free-time source, and Last Free Day before claiming a date-based overcharge.`,
        potential_impact_cents: 0,
      });
      continue;
    }

    if (!li.period_start || !li.period_end) {
      continue;
    }

    const billedDays = enumerateUtcDays(li.period_start, li.period_end);
    if (billedDays.length === 0) continue;

    // 4a. Demurrage / Storage checks against availability, LFD, and gate-out pickup
    if (isDemurrage) {
      const availDate = toDateOnly(linkedContainer.cargo_availability_at);
      if (availDate) {
        const preAvailDays = billedDays.filter((d) => d < availDate);
        if (preAvailDays.length > 0) {
          const { countedDays, impactCents } = allocateDateRangeImpact(li, preAvailDays);
          findings.push({
            line_item_id: li.id,
            rule_code: 'FMC-545-5',
            finding_category: 'free_time_verification',
            classification: 'confirmed_discrepancy',
            summary: `Demurrage billed prior to cargo availability (${linkedContainer.container_number})`,
            explanation: `Container ${linkedContainer.container_number} became available on ${availDate}, but demurrage was billed starting ${li.period_start} (${preAvailDays.length} pre-availability day(s); ${countedDays} newly quantified). Under 46 CFR § 545.5, demurrage cannot incentivize pickup before cargo is available.`,
            potential_impact_cents: impactCents,
          });
        }
      }

      if (linkedContainer.last_free_day) {
        const lfdOverlapDays = billedDays.filter((d) => d <= linkedContainer.last_free_day!);
        if (lfdOverlapDays.length > 0) {
          const { countedDays, impactCents } = allocateDateRangeImpact(li, lfdOverlapDays);
          findings.push({
            line_item_id: li.id,
            rule_code: 'FMC-545-5',
            finding_category: 'free_time_verification',
            classification: 'confirmed_discrepancy',
            summary: `Demurrage charged inside verified free-time window (${linkedContainer.container_number})`,
            explanation: `Verified Last Free Day is ${linkedContainer.last_free_day} (source: ${linkedContainer.free_time_source.replace(/_/g, ' ')}), yet ${lfdOverlapDays.length} billed day(s) fall on or before LFD (${countedDays} newly quantified).`,
            potential_impact_cents: impactCents,
          });
        }
      }

      const pickupDate = toDateOnly(linkedContainer.pickup_at);
      if (pickupDate) {
        const postPickupDays = billedDays.filter((d) => d > pickupDate);
        if (postPickupDays.length > 0) {
          const { countedDays, impactCents } = allocateDateRangeImpact(li, postPickupDays);
          findings.push({
            line_item_id: li.id,
            rule_code: 'FMC-545-5',
            finding_category: 'free_time_verification',
            classification: 'confirmed_discrepancy',
            summary: `Demurrage charged after gate-out pickup (${linkedContainer.container_number})`,
            explanation: `Container ${linkedContainer.container_number} gated out on ${pickupDate}, yet demurrage was billed through ${li.period_end} (${postPickupDays.length} post-pickup day(s); ${countedDays} newly quantified).`,
            potential_impact_cents: impactCents,
          });
        }
      }
    }

    // 4b. Detention / Per-Diem checks against pickup, empty-return deadline, and empty return
    if (isDetention) {
      const pickupDate = toDateOnly(linkedContainer.pickup_at);
      if (pickupDate) {
        const prePickupDays = billedDays.filter((d) => d < pickupDate);
        if (prePickupDays.length > 0) {
          const { countedDays, impactCents } = allocateDateRangeImpact(li, prePickupDays);
          findings.push({
            line_item_id: li.id,
            rule_code: 'FMC-545-5',
            finding_category: 'free_time_verification',
            classification: 'confirmed_discrepancy',
            summary: `Detention billed before container gate-out pickup (${linkedContainer.container_number})`,
            explanation: `Container ${linkedContainer.container_number} was picked up on ${pickupDate}, so equipment detention should not accrue on prior days (${prePickupDays.length} pre-pickup day(s); ${countedDays} newly quantified).`,
            potential_impact_cents: impactCents,
          });
        }
      }

      if (linkedContainer.empty_return_deadline) {
        const withinReturnFreeDays = billedDays.filter(
          (d) => d <= linkedContainer.empty_return_deadline!
        );
        if (withinReturnFreeDays.length > 0) {
          const { countedDays, impactCents } = allocateDateRangeImpact(li, withinReturnFreeDays);
          findings.push({
            line_item_id: li.id,
            rule_code: 'FMC-545-5',
            finding_category: 'free_time_verification',
            classification: 'confirmed_discrepancy',
            summary: `Detention charged inside verified empty-return free time (${linkedContainer.container_number})`,
            explanation: `Verified empty-return deadline is ${linkedContainer.empty_return_deadline}, but ${withinReturnFreeDays.length} billed day(s) fall on or before that deadline (${countedDays} newly quantified).`,
            potential_impact_cents: impactCents,
          });
        }
      }

      const emptyReturnDate = toDateOnly(linkedContainer.empty_return_at);
      if (emptyReturnDate) {
        const postReturnDays = billedDays.filter((d) => d > emptyReturnDate);
        if (postReturnDays.length > 0) {
          const { countedDays, impactCents } = allocateDateRangeImpact(li, postReturnDays);
          findings.push({
            line_item_id: li.id,
            rule_code: 'FMC-545-5',
            finding_category: 'free_time_verification',
            classification: 'confirmed_discrepancy',
            summary: `Detention billed after verified empty container return (${linkedContainer.container_number})`,
            explanation: `Container ${linkedContainer.container_number} empty return was completed on ${emptyReturnDate}, yet detention was billed through ${li.period_end} (${postReturnDays.length} post-return day(s); ${countedDays} newly quantified).`,
            potential_impact_cents: impactCents,
          });
        }
      }
    }
  }

  // =========================================================
  // 5. US FMC REGULATORY TIMING CHECK (46 CFR § 541.5 / § 541.7)
  // =========================================================
  if (invoice.invoice_date && latestChargePeriodEnd) {
    const billingLagDays = diffUtcCalendarDays(latestChargePeriodEnd, invoice.invoice_date);
    if (billingLagDays !== null && billingLagDays > 30) {
      findings.push({
        line_item_id: null,
        rule_code: 'OSRA-541-5',
        finding_category: 'regulatory',
        classification: 'potential_regulatory_issue',
        summary: `Invoice issued ${billingLagDays} days after last billed charge date (>30-day 46 CFR § 541.5 window)`,
        explanation: `Latest billed charge period ended on ${latestChargePeriodEnd}, and invoice date is ${invoice.invoice_date} (${billingLagDays} calendar days later). Under 46 CFR § 541.5, D&D invoices generally must be issued within 30 calendar days after charges stop accruing. Confirm date of actual invoice receipt and contractual exclusions before asserting fee elimination under § 541.7.`,
        potential_impact_cents: 0, // Do not auto-add full invoice total on top of line findings; requires legal confirmation
      });
    }
  }

  if (findings.length === 0) {
    findings.push({
      line_item_id: null,
      rule_code: null,
      finding_category: 'summary',
      classification: 'no_issue_detected',
      summary: 'All deterministic completeness, arithmetic, duplicate, and verified date checks passed',
      explanation: `Audited ${lineItems.length} line item(s) totaling ${(invoice.total_amount_cents / 100).toFixed(2)} ${invoice.currency} with no arithmetic mismatches, overlapping billing, or verified free-time conflicts.`,
      potential_impact_cents: 0,
    });
  }

  const potentialDiscrepancyCents = findings.reduce((sum, f) => sum + f.potential_impact_cents, 0);

  return {
    engineVersion: AUDIT_ENGINE_VERSION,
    findings,
    findingsCount: findings.length,
    potentialDiscrepancyCents,
  };
}
