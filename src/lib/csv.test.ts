import test from 'node:test';
import assert from 'node:assert/strict';
import { parseShipmentsCsv } from './csv';

test('parseShipmentsCsv parses valid quoted rows and reports row-level errors', () => {
  const csv = [
    'shipment_reference,bill_of_lading_number,carrier_scac,vessel_name,port_of_discharge,terminal_name,arrival_date,status',
    'IMP-1001,MAEU77889900,maeu,"MV Pacific, Star","Los Angeles, CA",APM Pier 400,2026-11-18,arrived',
    'IMP-1002,BAD,mscu,MSC Vega,Savannah,Garden City,not-a-date,in_transit',
  ].join('\n');

  const result = parseShipmentsCsv(csv);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].carrier_scac, 'MAEU');
  assert.equal(result.rows[0].vessel_name, 'MV Pacific, Star');
  assert.equal(result.rows[0].port_of_discharge, 'Los Angeles, CA');
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].rowNumber, 3);
});
