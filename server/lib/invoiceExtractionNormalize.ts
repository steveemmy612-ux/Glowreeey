import path from 'node:path';
import { normalizeContainerNumber } from '../../src/lib/maritime.ts';

export const MAX_PDF_BYTES = 15 * 1024 * 1024;
const MAX_CENTS = 1_000_000_000_000;

export interface RawGeminiLineItem {
  container_number?: string | null;
  charge_type?: string | null;
  description?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  billed_days?: number | null;
  daily_rate_cents?: number | null;
  line_total_cents?: number | null;
}

export interface RawGeminiInvoiceExtraction {
  is_valid_invoice?: boolean | null;
  rejection_reason?: string | null;
  carrier_name?: string | null;
  carrier_scac?: string | null;
  invoice_number?: string | null;
  invoice_date?: string | null;
  due_date?: string | null;
  currency?: string | null;
  bill_of_lading_number?: string | null;
  shipment_reference?: string | null;
  subtotal_cents?: number | null;
  total_amount_cents?: number | null;
  extraction_confidence?: number | null;
  field_confidences?: {
    invoice_number?: number | null;
    total_amount?: number | null;
    dates?: number | null;
    carrier?: number | null;
    line_items?: number | null;
  } | null;
  line_items?: RawGeminiLineItem[] | null;
}

export interface MatchingContext {
  carriers: Array<{ id: string; scac: string; name: string }>;
  shipments: Array<{ id: string; shipment_reference: string; bill_of_lading_number: string }>;
  containers: Array<{ id: string; container_number: string; shipment_id: string }>;
}

export interface NormalizedLineItem {
  container_id: string | null;
  container_number: string | null;
  charge_type: string;
  description: string | null;
  period_start: string | null;
  period_end: string | null;
  quantity: number;
  unit_rate_cents: number;
  printed_line_total_cents: number | null;
  computed_line_total_cents: number;
}

export interface NormalizedInvoiceExtraction {
  isValidInvoice: boolean;
  rejectionReason: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  currency: string | null;
  subtotalCents: number | null;
  totalAmountCents: number | null;
  carrierId: string | null;
  carrierNameExtracted: string | null;
  carrierScacExtracted: string | null;
  billOfLadingExtracted: string | null;
  shipmentReferenceExtracted: string | null;
  shipmentId: string | null;
  extractionConfidence: number | null;
  fieldConfidences: {
    invoice_number: number | null;
    total_amount: number | null;
    dates: number | null;
    carrier: number | null;
    line_items: number | null;
  };
  lineItems: NormalizedLineItem[];
  computedLineItemsTotalCents: number;
  missingFields: string[];
  warnings: string[];
  needsReview: boolean;
}

export function validatePdfBuffer(buffer: Buffer): { ok: true } | { ok: false; error: string } {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, error: 'Uploaded file is empty.' };
  }
  if (buffer.length > MAX_PDF_BYTES) {
    return { ok: false, error: 'PDF file exceeds the 15 MB upload limit.' };
  }
  const head = buffer.subarray(0, Math.min(buffer.length, 64)).toString('latin1').trimStart();
  if (!head.startsWith('%PDF-')) {
    return {
      ok: false,
      error: 'Unsupported file format. Only valid PDF files (%PDF-) are accepted.',
    };
  }
  return { ok: true };
}

export function sanitizePdfFilename(rawName: string | undefined | null): string {
  const base = path.posix.basename((rawName ?? '').replace(/\\/g, '/').trim());
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^\.+/, '');
  if (!cleaned) return 'invoice.pdf';
  const withExt = cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`;
  return withExt.slice(0, 120);
}

export function buildScopedStoragePath(
  organizationId: string,
  uniquePrefix: string,
  safeFilename: string
): string {
  return `${organizationId}/${uniquePrefix}_${safeFilename}`;
}

export function normalizeDateIso(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return trimmed;
}

function normalizeNonEmptyString(val: unknown, maxLen = 240): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function normalizeCurrency(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const upper = val.trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(upper)) return upper;
  if (upper === '$' || upper === 'US$') return 'USD';
  return null;
}

function normalizeCents(val: unknown, max = MAX_CENTS): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  const rounded = Math.round(val);
  if (rounded < 0 || rounded > max) return null;
  return rounded;
}

function normalizeConfidence(val: unknown): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  const clamped = Math.max(0, Math.min(1, val));
  return Number(clamped.toFixed(4));
}

function normalizeChargeType(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!s) return 'other';
  if (s.includes('demurrage')) return 'demurrage';
  if (s.includes('detention')) return 'detention';
  if (s.includes('per diem') || s === 'per_diem') return 'per_diem';
  if (s.includes('storage')) return 'storage';
  if (s.includes('chassis')) return 'chassis';
  if (s.includes('terminal') || s.includes('thc')) return 'terminal_handling';
  return s.slice(0, 60);
}

function matchCarrierId(
  scac: string | null,
  name: string | null,
  carriers: MatchingContext['carriers']
): string | null {
  if (scac) {
    const upperScac = scac.toUpperCase();
    const byScac = carriers.find((c) => c.scac.toUpperCase() === upperScac);
    if (byScac) return byScac.id;
  }
  if (name) {
    const lower = name.toLowerCase();
    const byExact = carriers.find((c) => c.name.toLowerCase() === lower);
    if (byExact) return byExact.id;
    const byContained = carriers.find(
      (c) => lower.includes(c.name.toLowerCase()) || c.name.toLowerCase().includes(lower)
    );
    if (byContained) return byContained.id;
  }
  return null;
}

function matchShipmentId(
  bol: string | null,
  ref: string | null,
  shipments: MatchingContext['shipments']
): string | null {
  if (bol) {
    const normBol = bol.replace(/\s+/g, '').toUpperCase();
    const byBol = shipments.find(
      (s) => s.bill_of_lading_number.replace(/\s+/g, '').toUpperCase() === normBol
    );
    if (byBol) return byBol.id;
  }
  if (ref) {
    const normRef = ref.replace(/\s+/g, '').toUpperCase();
    const byRef = shipments.find(
      (s) => s.shipment_reference.replace(/\s+/g, '').toUpperCase() === normRef
    );
    if (byRef) return byRef.id;
  }
  return null;
}

export function normalizeGeminiExtraction(
  raw: RawGeminiInvoiceExtraction,
  context: MatchingContext
): NormalizedInvoiceExtraction {
  const warnings: string[] = [];
  const missingFields: string[] = [];

  const isValidInvoice = raw.is_valid_invoice !== false;
  const rejectionReason = normalizeNonEmptyString(raw.rejection_reason, 500);

  const invoiceNumber = normalizeNonEmptyString(raw.invoice_number, 100);
  const carrierNameExtracted = normalizeNonEmptyString(raw.carrier_name, 140);
  const carrierScacExtracted = normalizeNonEmptyString(raw.carrier_scac, 16)?.toUpperCase() ?? null;
  const carrierId = matchCarrierId(carrierScacExtracted, carrierNameExtracted, context.carriers);

  const invoiceDate = normalizeDateIso(raw.invoice_date);
  let dueDate = normalizeDateIso(raw.due_date);
  if (invoiceDate && dueDate && dueDate < invoiceDate) {
    warnings.push(
      `Extracted due date (${dueDate}) precedes invoice date (${invoiceDate}); cleared due date for manual verification.`
    );
    dueDate = null;
  }

  const currency = normalizeCurrency(raw.currency);
  const subtotalCents = normalizeCents(raw.subtotal_cents);
  const totalAmountCents = normalizeCents(raw.total_amount_cents);

  const billOfLadingExtracted = normalizeNonEmptyString(raw.bill_of_lading_number, 80);
  const shipmentReferenceExtracted = normalizeNonEmptyString(raw.shipment_reference, 80);
  const shipmentId = matchShipmentId(
    billOfLadingExtracted,
    shipmentReferenceExtracted,
    context.shipments
  );

  const extractionConfidence = normalizeConfidence(raw.extraction_confidence);
  const fieldConfidences = {
    invoice_number: normalizeConfidence(raw.field_confidences?.invoice_number),
    total_amount: normalizeConfidence(raw.field_confidences?.total_amount),
    dates: normalizeConfidence(raw.field_confidences?.dates),
    carrier: normalizeConfidence(raw.field_confidences?.carrier),
    line_items: normalizeConfidence(raw.field_confidences?.line_items),
  };

  const containerLookup = new Map<string, string>();
  for (const c of context.containers) {
    containerLookup.set(normalizeContainerNumber(c.container_number), c.id);
  }

  const lineItems: NormalizedLineItem[] = [];
  const rawItems = Array.isArray(raw.line_items) ? raw.line_items : [];
  for (let idx = 0; idx < rawItems.length; idx += 1) {
    const item = rawItems[idx];
    if (!item || typeof item !== 'object') continue;

    const rawContainer = normalizeNonEmptyString(item.container_number, 40);
    const normalizedContainer = rawContainer ? normalizeContainerNumber(rawContainer) : null;
    const containerId = normalizedContainer ? containerLookup.get(normalizedContainer) ?? null : null;

    const periodStart = normalizeDateIso(item.period_start);
    let periodEnd = normalizeDateIso(item.period_end);
    if (periodStart && periodEnd && periodEnd < periodStart) {
      warnings.push(
        `Line item #${idx + 1} had period_end (${periodEnd}) before period_start (${periodStart}); cleared period_end for review.`
      );
      periodEnd = null;
    }

    const rawQty =
      typeof item.billed_days === 'number' && Number.isFinite(item.billed_days) && item.billed_days >= 0
        ? Math.min(1_000_000, Number(item.billed_days.toFixed(2)))
        : null;
    const rawRate = normalizeCents(item.daily_rate_cents, 100_000_000_000);
    const printedLineTotal = normalizeCents(item.line_total_cents);

    // Never invent rate/days if missing; preserve 0 when unprinted and warn
    let quantity = rawQty ?? 1;
    let unitRateCents = rawRate ?? 0;
    if (rawQty === null && rawRate === null && printedLineTotal !== null) {
      quantity = 1;
      unitRateCents = printedLineTotal;
      warnings.push(
        `Line item #${idx + 1} did not print billed days/daily rate separately; review quantity and rate.`
      );
    } else if (rawRate === null && printedLineTotal !== null && rawQty !== null && rawQty > 0) {
      unitRateCents = Math.round(printedLineTotal / rawQty);
      warnings.push(
        `Line item #${idx + 1} did not print an explicit daily rate; review rate before approving.`
      );
    }

    const computedLineTotalCents = Math.round(quantity * unitRateCents);
    if (printedLineTotal !== null && Math.abs(printedLineTotal - computedLineTotalCents) > 1) {
      warnings.push(
        `Line item #${idx + 1} printed total (${printedLineTotal} cents) differs from quantity x rate (${computedLineTotalCents} cents).`
      );
    }

    lineItems.push({
      container_id: containerId,
      container_number: normalizedContainer,
      charge_type: normalizeChargeType(item.charge_type),
      description: normalizeNonEmptyString(item.description, 400),
      period_start: periodStart,
      period_end: periodEnd,
      quantity,
      unit_rate_cents: unitRateCents,
      printed_line_total_cents: printedLineTotal,
      computed_line_total_cents: computedLineTotalCents,
    });
  }

  const computedLineItemsTotalCents = lineItems.reduce(
    (sum, item) => sum + item.computed_line_total_cents,
    0
  );

  if (!invoiceNumber) missingFields.push('invoice_number');
  if (totalAmountCents === null) missingFields.push('total_amount_cents');
  if (!currency) missingFields.push('currency');
  if (!carrierId) missingFields.push('carrier');
  if (!invoiceDate) missingFields.push('invoice_date');
  if (!dueDate) missingFields.push('due_date');
  if (!shipmentId) missingFields.push('shipment');
  if (lineItems.length === 0) missingFields.push('line_items');

  if (
    totalAmountCents !== null &&
    lineItems.length > 0 &&
    Math.abs(totalAmountCents - computedLineItemsTotalCents) > 1
  ) {
    warnings.push(
      `Extracted invoice total (${totalAmountCents} cents) differs from sum of line items (${computedLineItemsTotalCents} cents).`
    );
  }

  const needsReview =
    missingFields.length > 0 ||
    warnings.length > 0 ||
    (extractionConfidence !== null && extractionConfidence < 0.85);

  return {
    isValidInvoice,
    rejectionReason,
    invoiceNumber,
    invoiceDate,
    dueDate,
    currency,
    subtotalCents,
    totalAmountCents,
    carrierId,
    carrierNameExtracted,
    carrierScacExtracted,
    billOfLadingExtracted,
    shipmentReferenceExtracted,
    shipmentId,
    extractionConfidence,
    fieldConfidences,
    lineItems,
    computedLineItemsTotalCents,
    missingFields,
    warnings,
    needsReview,
  };
}
