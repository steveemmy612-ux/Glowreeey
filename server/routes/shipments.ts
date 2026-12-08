import { Router } from 'express';
import { z } from 'zod';
import { parseShipmentsCsv } from '../../src/lib/csv.ts';
import { mapPgError, requireAuth, requireOrgContext, requireOrgRole } from '../middleware.ts';
import { getSupabaseAdmin, writeAuditLog } from '../supabase.ts';

export const shipmentsRouter = Router();

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format.').nullable().optional();

const shipmentSchema = z.object({
  shipment_reference: z.string().trim().min(2, 'Shipment reference is required.').max(80),
  bill_of_lading_number: z.string().trim().min(4, 'Bill of lading number is required.').max(80),
  carrier_id: z.string().uuid().nullable().optional(),
  vessel_name: z.string().trim().max(120).nullable().optional(),
  voyage_number: z.string().trim().max(40).nullable().optional(),
  port_of_loading: z.string().trim().max(100).nullable().optional(),
  port_of_discharge: z.string().trim().min(2, 'Port of discharge is required.').max(100),
  terminal_name: z.string().trim().max(120).nullable().optional(),
  arrival_date: dateSchema,
  cargo_availability_date: dateSchema,
  status: z.enum(['planned', 'in_transit', 'arrived', 'available', 'completed', 'archived']).optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

shipmentsRouter.get('/', requireAuth, requireOrgContext, async (req, res) => {
  const admin = getSupabaseAdmin()!;
  const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const includeArchived = req.query.includeArchived === 'true';
  const status = typeof req.query.status === 'string' ? req.query.status : '';

  let query = admin
    .from('shipments')
    .select(`
      *,
      carrier:carriers(id, scac, name, website),
      containers(count)
    `)
    .eq('organization_id', req.org!.organizationId)
    .order('created_at', { ascending: false });

  if (!includeArchived) {
    query = query.is('archived_at', null);
  }
  if (status && status !== 'all') {
    query = query.eq('status', status);
  }
  if (search) {
    const escaped = search.replace(/[%_,()]/g, '');
    if (escaped.length > 0) {
      query = query.or(
        `shipment_reference.ilike.%${escaped}%,bill_of_lading_number.ilike.%${escaped}%,port_of_discharge.ilike.%${escaped}%,terminal_name.ilike.%${escaped}%,vessel_name.ilike.%${escaped}%`
      );
    }
  }

  const { data, error } = await query;
  if (error) {
    console.error('List shipments error:', error);
    res.status(500).json({ error: 'Unable to load shipments.' });
    return;
  }

  const normalized = (data ?? []).map((row: Record<string, unknown>) => {
    const counts = row.containers as Array<{ count: number }> | undefined;
    return {
      ...row,
      container_count: counts?.[0]?.count ?? 0,
    };
  });

  res.json({ shipments: normalized });
});

shipmentsRouter.get('/:id', requireAuth, requireOrgContext, async (req, res) => {
  const admin = getSupabaseAdmin()!;
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: 'Invalid shipment identifier.' });
    return;
  }

  const { data, error } = await admin
    .from('shipments')
    .select(`
      *,
      carrier:carriers(id, scac, name, website),
      containers(*, carrier:carriers(id, scac, name, website))
    `)
    .eq('id', id.data)
    .eq('organization_id', req.org!.organizationId)
    .single();

  if (error || !data) {
    res.status(404).json({ error: 'Shipment not found.' });
    return;
  }

  res.json({ shipment: data });
});

shipmentsRouter.post(
  '/',
  requireAuth,
  requireOrgContext,
  requireOrgRole(['owner', 'admin', 'analyst']),
  async (req, res) => {
    const admin = getSupabaseAdmin()!;
    const parsed = shipmentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please review the highlighted shipment fields.', details: parsed.error.flatten().fieldErrors });
      return;
    }

    const { data, error } = await admin
      .from('shipments')
      .insert({
        ...parsed.data,
        organization_id: req.org!.organizationId,
        created_by: req.auth!.userId,
      })
      .select('*, carrier:carriers(id, scac, name, website)')
      .single();

    if (error || !data) {
      console.error('Create shipment error:', error);
      const mapped = mapPgError(error, 'Unable to create shipment.');
      res.status(mapped.status).json({
        error: error?.code === '23505' ? 'A shipment with this reference already exists in your organization.' : mapped.message,
      });
      return;
    }

    await writeAuditLog({
      organizationId: req.org!.organizationId,
      actorUserId: req.auth!.userId,
      action: 'shipment.created',
      entityType: 'shipment',
      entityId: data.id,
      metadata: { shipment_reference: data.shipment_reference },
    });

    res.status(201).json({ shipment: { ...data, container_count: 0 } });
  }
);

shipmentsRouter.post(
  '/import',
  requireAuth,
  requireOrgContext,
  requireOrgRole(['owner', 'admin', 'analyst']),
  async (req, res) => {
    const admin = getSupabaseAdmin()!;
    const bodySchema = z.object({ csvText: z.string().min(10).max(500_000) });
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'CSV content is required.' });
      return;
    }

    const { rows, errors } = parseShipmentsCsv(parsed.data.csvText);
    if (errors.length > 0) {
      res.status(400).json({ error: 'CSV validation failed.', rowErrors: errors });
      return;
    }

    const { data: carriers } = await admin.from('carriers').select('id, scac');
    const scacMap = new Map<string, string>();
    for (const c of carriers ?? []) {
      scacMap.set((c.scac as string).toUpperCase(), c.id as string);
    }

    const inserts = rows.map((r) => ({
      organization_id: req.org!.organizationId,
      shipment_reference: r.shipment_reference,
      bill_of_lading_number: r.bill_of_lading_number,
      carrier_id: r.carrier_scac ? scacMap.get(r.carrier_scac) ?? null : null,
      vessel_name: r.vessel_name,
      port_of_discharge: r.port_of_discharge,
      terminal_name: r.terminal_name,
      arrival_date: r.arrival_date,
      cargo_availability_date: r.cargo_availability_date,
      status: r.status,
      created_by: req.auth!.userId,
    }));

    const { data, error } = await admin
      .from('shipments')
      .insert(inserts)
      .select('*, carrier:carriers(id, scac, name, website)');

    if (error) {
      console.error('CSV shipment import error:', error);
      const mapped = mapPgError(error, 'Failed to import shipments.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    await writeAuditLog({
      organizationId: req.org!.organizationId,
      actorUserId: req.auth!.userId,
      action: 'shipment.imported',
      entityType: 'shipment',
      metadata: { count: data?.length ?? 0 },
    });

    res.status(201).json({ importedCount: data?.length ?? 0, shipments: data ?? [] });
  }
);

shipmentsRouter.patch(
  '/:id',
  requireAuth,
  requireOrgContext,
  requireOrgRole(['owner', 'admin', 'analyst']),
  async (req, res) => {
    const admin = getSupabaseAdmin()!;
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: 'Invalid shipment identifier.' });
      return;
    }

    const parsed = shipmentSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid shipment values.', details: parsed.error.flatten().fieldErrors });
      return;
    }

    const { data, error } = await admin
      .from('shipments')
      .update(parsed.data)
      .eq('id', id.data)
      .eq('organization_id', req.org!.organizationId)
      .select('*, carrier:carriers(id, scac, name, website)')
      .single();

    if (error || !data) {
      if (!error) {
        res.status(404).json({ error: 'Shipment not found.' });
        return;
      }
      const mapped = mapPgError(error, 'Failed to update shipment.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    await writeAuditLog({
      organizationId: req.org!.organizationId,
      actorUserId: req.auth!.userId,
      action: 'shipment.updated',
      entityType: 'shipment',
      entityId: data.id,
    });

    res.json({ shipment: data });
  }
);

shipmentsRouter.post(
  '/:id/archive',
  requireAuth,
  requireOrgContext,
  requireOrgRole(['owner', 'admin', 'analyst']),
  async (req, res) => {
    const admin = getSupabaseAdmin()!;
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: 'Invalid shipment identifier.' });
      return;
    }

    const restore = req.body?.restore === true;
    const payload = restore
      ? { archived_at: null, status: 'in_transit' }
      : { archived_at: new Date().toISOString(), status: 'archived' };

    const { data, error } = await admin
      .from('shipments')
      .update(payload)
      .eq('id', id.data)
      .eq('organization_id', req.org!.organizationId)
      .select('*')
      .single();

    if (error || !data) {
      res.status(error ? 500 : 404).json({ error: error ? 'Unable to update shipment archive status.' : 'Shipment not found.' });
      return;
    }

    await writeAuditLog({
      organizationId: req.org!.organizationId,
      actorUserId: req.auth!.userId,
      action: restore ? 'shipment.restored' : 'shipment.archived',
      entityType: 'shipment',
      entityId: data.id,
    });

    res.json({ shipment: data });
  }
);
