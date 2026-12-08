import type { ShipmentStatus } from '../types/domain';

export interface ParsedShipmentCsvRow {
  rowNumber: number;
  shipment_reference: string;
  bill_of_lading_number: string;
  carrier_scac: string | null;
  vessel_name: string | null;
  port_of_discharge: string;
  terminal_name: string | null;
  arrival_date: string | null;
  cargo_availability_date: string | null;
  status: ShipmentStatus;
}

export interface CsvRowError {
  rowNumber: number;
  message: string;
}

const VALID_STATUSES = new Set<ShipmentStatus>([
  'planned',
  'in_transit',
  'arrived',
  'available',
  'completed',
]);

function splitCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"' && normalized[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row);
  }

  return rows;
}

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function parseShipmentsCsv(csvText: string): {
  rows: ParsedShipmentCsvRow[];
  errors: CsvRowError[];
} {
  const matrix = splitCsvLines(csvText);
  if (matrix.length < 2) {
    return {
      rows: [],
      errors: [{ rowNumber: 1, message: 'CSV must include a header row and at least one shipment row.' }],
    };
  }

  const headers = matrix[0].map(normalizeHeader);
  const colIndex = (aliases: string[]): number => {
    for (const alias of aliases) {
      const idx = headers.indexOf(alias);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const refIdx = colIndex(['shipment_reference', 'reference', 'reference_number']);
  const bolIdx = colIndex(['bill_of_lading_number', 'bill_of_lading', 'bol', 'master_bol', 'master_bill_of_lading']);
  const carrierIdx = colIndex(['carrier_scac', 'scac', 'carrier']);
  const vesselIdx = colIndex(['vessel_name', 'vessel']);
  const podIdx = colIndex(['port_of_discharge', 'pod', 'discharge_port']);
  const terminalIdx = colIndex(['terminal_name', 'terminal']);
  const arrivalIdx = colIndex(['arrival_date', 'ata', 'ata_date']);
  const availIdx = colIndex(['cargo_availability_date', 'availability_date']);
  const statusIdx = colIndex(['status', 'shipment_status']);

  if (refIdx === -1 || bolIdx === -1 || podIdx === -1) {
    return {
      rows: [],
      errors: [
        {
          rowNumber: 1,
          message: 'Missing required CSV columns: shipment_reference, bill_of_lading_number, and port_of_discharge.',
        },
      ],
    };
  }

  const rows: ParsedShipmentCsvRow[] = [];
  const errors: CsvRowError[] = [];

  for (let i = 1; i < matrix.length; i++) {
    const line = matrix[i];
    const rowNumber = i + 1;

    const shipment_reference = (line[refIdx] ?? '').trim();
    const bill_of_lading_number = (line[bolIdx] ?? '').trim();
    const port_of_discharge = (line[podIdx] ?? '').trim();

    if (!shipment_reference || shipment_reference.length < 2) {
      errors.push({ rowNumber, message: 'Missing or invalid shipment_reference.' });
      continue;
    }
    if (!bill_of_lading_number || bill_of_lading_number.length < 4) {
      errors.push({ rowNumber, message: 'Missing or invalid bill_of_lading_number.' });
      continue;
    }
    if (!port_of_discharge || port_of_discharge.length < 2) {
      errors.push({ rowNumber, message: 'Missing or invalid port_of_discharge.' });
      continue;
    }

    const arrivalRaw = arrivalIdx !== -1 ? (line[arrivalIdx] ?? '').trim() : '';
    const availRaw = availIdx !== -1 ? (line[availIdx] ?? '').trim() : '';
    if (arrivalRaw && !isIsoDate(arrivalRaw)) {
      errors.push({ rowNumber, message: `Invalid arrival_date "${arrivalRaw}". Use YYYY-MM-DD.` });
      continue;
    }
    if (availRaw && !isIsoDate(availRaw)) {
      errors.push({ rowNumber, message: `Invalid cargo_availability_date "${availRaw}". Use YYYY-MM-DD.` });
      continue;
    }

    const statusRaw = (statusIdx !== -1 ? (line[statusIdx] ?? '').trim().toLowerCase() : '') as ShipmentStatus;
    if (statusRaw && !VALID_STATUSES.has(statusRaw)) {
      errors.push({ rowNumber, message: `Invalid status "${statusRaw}".` });
      continue;
    }

    const scacRaw = carrierIdx !== -1 ? (line[carrierIdx] ?? '').trim().toUpperCase() : '';
    if (scacRaw && !/^[A-Z]{2,4}$/.test(scacRaw)) {
      errors.push({ rowNumber, message: `Invalid carrier SCAC "${scacRaw}". Expected 2-4 uppercase letters.` });
      continue;
    }

    rows.push({
      rowNumber,
      shipment_reference,
      bill_of_lading_number,
      carrier_scac: scacRaw || null,
      vessel_name: vesselIdx !== -1 ? (line[vesselIdx] ?? '').trim() || null : null,
      port_of_discharge,
      terminal_name: terminalIdx !== -1 ? (line[terminalIdx] ?? '').trim() || null : null,
      arrival_date: arrivalRaw || null,
      cargo_availability_date: availRaw || null,
      status: statusRaw || 'in_transit',
    });
  }

  return { rows, errors };
}
