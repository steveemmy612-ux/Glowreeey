import type { DataVerificationStatus, FreeTimeSource, Shipment, ShipmentStatus } from '../types/domain';

const ISO_6346_REGEX = /^[A-Z]{4}[0-9]{7}$/;

const LETTER_VALUES: Record<string, number> = {
  A: 10, B: 12, C: 13, D: 14, E: 15, F: 16, G: 17, H: 18, I: 19,
  J: 20, K: 21, L: 23, M: 24, N: 25, O: 26, P: 27, Q: 28, R: 29,
  S: 30, T: 31, U: 32, V: 34, W: 35, X: 36, Y: 37, Z: 38,
};

export function normalizeContainerNumber(input: string): string {
  return input.trim().toUpperCase().replace(/[\s-]+/g, '');
}

export function isValidIso6346Format(input: string): boolean {
  return ISO_6346_REGEX.test(normalizeContainerNumber(input));
}

export function validateIso6346CheckDigit(input: string): boolean {
  const normalized = normalizeContainerNumber(input);
  if (!ISO_6346_REGEX.test(normalized)) {
    return false;
  }

  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const ch = normalized[i];
    const num = i < 4 ? LETTER_VALUES[ch] : Number(ch);
    if (num === undefined || Number.isNaN(num)) {
      return false;
    }
    sum += num * 2 ** i;
  }

  const remainder = sum % 11;
  const expectedDigit = remainder === 10 ? 0 : remainder;
  return Number(normalized[10]) === expectedDigit;
}

export function inspectContainerNumber(input: string): {
  normalized: string;
  validFormat: boolean;
  validCheckDigit: boolean;
} {
  const normalized = normalizeContainerNumber(input);
  const validFormat = ISO_6346_REGEX.test(normalized);
  const validCheckDigit = validFormat ? validateIso6346CheckDigit(normalized) : false;
  return { normalized, validFormat, validCheckDigit };
}

/**
 * Evaluates whether a container record has complete verified operational facts.
 * Never fabricates missing timestamps or allowances.
 */
export function evaluateContainerVerification(input: {
  cargo_availability_at?: string | null;
  free_time_allowance_days?: number | null;
  free_time_source?: FreeTimeSource | null;
  last_free_day?: string | null;
}): {
  recommendedStatus: DataVerificationStatus;
  missingFields: string[];
} {
  const missingFields: string[] = [];

  if (!input.cargo_availability_at) missingFields.push('Cargo availability timestamp');
  if (input.free_time_allowance_days === null || input.free_time_allowance_days === undefined) {
    missingFields.push('Free-time allowance');
  }
  if (!input.free_time_source || input.free_time_source === 'unverified') {
    missingFields.push('Verified free-time source');
  }
  if (!input.last_free_day) missingFields.push('Last free day');

  if (missingFields.length === 0) {
    return { recommendedStatus: 'verified', missingFields };
  }
  if (missingFields.length < 4) {
    return { recommendedStatus: 'partial', missingFields };
  }
  return { recommendedStatus: 'unverified', missingFields };
}

/**
 * Explicitly calculates a tentative calendar-day Last Free Day ONLY when both
 * cargo availability and free-time allowance are provided by the user.
 * Never called silently to invent missing facts.
 */
export function calculateCalendarLastFreeDay(
  cargoAvailabilityIso: string | null | undefined,
  freeTimeDays: number | null | undefined
): string | null {
  if (!cargoAvailabilityIso || freeTimeDays === null || freeTimeDays === undefined) {
    return null;
  }
  if (!Number.isInteger(freeTimeDays) || freeTimeDays < 0 || freeTimeDays > 90) {
    return null;
  }
  const dateOnly = cargoAvailabilityIso.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {
    return null;
  }
  const dt = new Date(`${dateOnly}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) {
    return null;
  }
  const offset = Math.max(0, freeTimeDays - 1);
  dt.setUTCDate(dt.getUTCDate() + offset);
  return dt.toISOString().slice(0, 10);
}

/**
 * Returns true only when Last Free Day is explicitly recorded, container has not been picked up,
 * and referenceDateIso is strictly after Last Free Day.
 */
export function isContainerPastLastFreeDay(
  container: {
    last_free_day: string | null;
    pickup_at: string | null;
    verification_status: DataVerificationStatus;
  },
  referenceDateIso: string
): boolean {
  if (!container.last_free_day || container.pickup_at) {
    return false;
  }
  return referenceDateIso > container.last_free_day;
}

export function filterShipments(
  shipments: Shipment[],
  options: {
    query?: string;
    status?: ShipmentStatus | 'all';
    includeArchived?: boolean;
  }
): Shipment[] {
  const q = (options.query ?? '').trim().toLowerCase();
  const status = options.status ?? 'all';
  const includeArchived = Boolean(options.includeArchived);

  return shipments.filter((s) => {
    if (!includeArchived && (s.archived_at !== null || s.status === 'archived')) {
      return false;
    }
    if (status !== 'all' && s.status !== status) {
      return false;
    }
    if (!q) return true;

    const haystacks = [
      s.shipment_reference,
      s.bill_of_lading_number,
      s.port_of_discharge,
      s.terminal_name ?? '',
      s.vessel_name ?? '',
      s.carrier?.name ?? '',
      s.carrier?.scac ?? '',
    ];
    return haystacks.some((h) => h.toLowerCase().includes(q));
  });
}

export function formatCurrencyFromCents(cents: number): string {
  return (cents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  });
}
