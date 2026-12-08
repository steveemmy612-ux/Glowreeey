import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateCalendarLastFreeDay,
  evaluateContainerVerification,
  filterShipments,
  inspectContainerNumber,
  isContainerPastLastFreeDay,
} from './maritime';
import type { Shipment } from '../types/domain';

test('ISO 6346 format and check digit validation handles real container numbers', () => {
  // Valid ISO 6346 example: MSCU1234561 -> check digit check
  // Wait: let's test standard known valid number CSQU3054383
  const valid = inspectContainerNumber('csqu3054383');
  assert.equal(valid.normalized, 'CSQU3054383');
  assert.equal(valid.validFormat, true);
  assert.equal(valid.validCheckDigit, true);

  const badDigit = inspectContainerNumber('CSQU3054389');
  assert.equal(badDigit.validFormat, true);
  assert.equal(badDigit.validCheckDigit, false);

  const badFormat = inspectContainerNumber('ABC123');
  assert.equal(badFormat.validFormat, false);
  assert.equal(badFormat.validCheckDigit, false);
});

test('evaluateContainerVerification distinguishes verified, partial, and unverified records without inventing fields', () => {
  const unverified = evaluateContainerVerification({});
  assert.equal(unverified.recommendedStatus, 'unverified');
  assert.equal(unverified.missingFields.length, 4);

  const partial = evaluateContainerVerification({
    cargo_availability_at: '2026-11-10T08:00:00Z',
    free_time_allowance_days: 4,
    free_time_source: 'unverified',
    last_free_day: null,
  });
  assert.equal(partial.recommendedStatus, 'partial');
  assert.deepEqual(partial.missingFields, ['Verified free-time source', 'Last free day']);

  const verified = evaluateContainerVerification({
    cargo_availability_at: '2026-11-10T08:00:00Z',
    free_time_allowance_days: 4,
    free_time_source: 'carrier_tariff',
    last_free_day: '2026-11-13',
  });
  assert.equal(verified.recommendedStatus, 'verified');
  assert.equal(verified.missingFields.length, 0);
});

test('calculateCalendarLastFreeDay returns null when inputs are missing and computes when explicit', () => {
  assert.equal(calculateCalendarLastFreeDay(null, 4), null);
  assert.equal(calculateCalendarLastFreeDay('2026-11-10T08:00:00Z', null), null);
  assert.equal(calculateCalendarLastFreeDay('2026-11-10T08:00:00Z', 4), '2026-11-13');
});

test('isContainerPastLastFreeDay never flags missing LFD or picked-up containers', () => {
  assert.equal(
    isContainerPastLastFreeDay({ last_free_day: null, pickup_at: null, verification_status: 'unverified' }, '2026-12-01'),
    false
  );
  assert.equal(
    isContainerPastLastFreeDay(
      { last_free_day: '2026-11-20', pickup_at: '2026-11-19T14:00:00Z', verification_status: 'verified' },
      '2026-12-01'
    ),
    false
  );
  assert.equal(
    isContainerPastLastFreeDay(
      { last_free_day: '2026-11-20', pickup_at: null, verification_status: 'verified' },
      '2026-12-01'
    ),
    true
  );
});

test('filterShipments respects archive status, status filter, and search query', () => {
  const base: Shipment[] = [
    {
      id: '1',
      organization_id: 'org-1',
      shipment_reference: 'IMP-2026-001',
      bill_of_lading_number: 'MAEU99112233',
      carrier_id: null,
      port_of_discharge: 'Los Angeles, CA',
      terminal_name: 'Pier 400',
      vessel_name: 'Maersk Sentosa',
      voyage_number: null,
      port_of_loading: null,
      arrival_date: '2026-11-12',
      cargo_availability_date: null,
      status: 'arrived',
      notes: null,
      archived_at: null,
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-01T00:00:00Z',
    },
    {
      id: '2',
      organization_id: 'org-1',
      shipment_reference: 'IMP-2026-002',
      bill_of_lading_number: 'MSCU55443322',
      carrier_id: null,
      port_of_discharge: 'Savannah, GA',
      terminal_name: 'Garden City',
      vessel_name: null,
      voyage_number: null,
      port_of_loading: null,
      arrival_date: null,
      cargo_availability_date: null,
      status: 'archived',
      notes: null,
      archived_at: '2026-11-15T00:00:00Z',
      created_at: '2026-11-02T00:00:00Z',
      updated_at: '2026-11-02T00:00:00Z',
    },
  ];

  assert.equal(filterShipments(base, {}).length, 1);
  assert.equal(filterShipments(base, { includeArchived: true }).length, 2);
  assert.equal(filterShipments(base, { query: 'pier 400' }).length, 1);
  assert.equal(filterShipments(base, { query: 'savannah', includeArchived: true }).length, 1);
});
