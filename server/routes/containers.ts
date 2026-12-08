import { Router } from 'express';
import { z } from 'zod';
import { evaluateContainerVerification, normalizeContainerNumber } from '../../src/lib/maritime.ts';
import { mapPgError, requireAuth, requireOrgContext, requireOrgRole } from '../middleware.ts';
import { getSupabaseAdmin, writeAuditLog } from '../supabase.ts';

export const containersRouter = Router();

const dateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.').nullable().optional();
const timestampSchema = z.string().min(10).nullable().optional();

const containerSchema = z.object({
  shipment_id: z.string().uuid('Select a valid shipment.'),
  carrier_id: z.string().uuid().nullable().optional(),
  container_number: z
    .string()
    .trim()
    .transform(normalizeContainerNumber)
    .refine((v) => /^[A-Z]{4}[0-9]{7}$/.test(v), 'Container number must follow ISO 6346 format (e.g. CSQU3054383).'),
  container_size_type: z.string().trim().min(2).max(20).default('40HC'),
  terminal_name: z.string().trim().max(120).nullable().optional(),
  cargo_availability_at: timestampSchema,
  free_time_allowance_days: z.coerce.number().int().min(0).max(90).nullable().optional(),
  free_time_source: z
    .enum(['carrier_tariff', 'service_contract', 'terminal_schedule', 'manual_entry', 'unverified'])
    .optional(),
  last_free_day: dateOnlySchema,
  pickup_at: timestampSchema,
  empty_return_deadline: dateOnlySchema,
  empty_return_at: timestampSchema,
  verification_status: z.enum(['verified', 'partial', 'unverified']).optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

containersRouter.get('/', requireAuth, requireOrgContext, async (req, res) => {
  const admin = getSupabaseAdmin()!;
  const shipmentId = typeof req.query.shipmentId === 'string' ? req.query.shipmentId : undefined;
  const search = typeof req.query.q === 'string' ? req.query.q.trim().toUpperCase() : '';

  let query = admin
    .from('containers')
    .select(`
      *,
      carrier:carriers(id, scac, name, website),
      shipment:shipments(id, shipment_reference, bill_of_lading_number, port_of_discharge, terminal_name)
    `)
    .eq('organization_id', req.org!.organizationId)
    .order('created_at', { ascending: false });

  if (shipmentId) {
    query = query.eq('shipment_id', shipmentId);
  }
  if (search) {
    const cleaned = search.replace(/[%_,()]/g, '');
    if (cleaned) {
      query = query.ilike('container_number', `%${cleaned}%`);
    }
  }

  const { data, error } = await query;
  if (error) {
    console.error('List containers error:', error);
    res.status(500).json({ error: 'Unable to load containers.' });
    return;
  }

  res.json({ containers: data ?? [] });
});

containersRouter.post(
  '/',
  requireAuth,
  requireOrgContext,
  requireOrgRole(['owner', 'admin', 'analyst']),
  async (req, res) => {
    const admin = getSupabaseAdmin()!;
    const parsed = containerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please check container fields.', details: parsed.error.flatten().fieldErrors });
      return;
    }

    const { data: shipment } = await admin
      .from('shipments')
      .select('id, carrier_id, terminal_name')
      .eq('id', parsed.data.shipment_id)
      .eq('organization_id', req.org!.organizationId)
      .single();

    if (!shipment) {
      res.status(404).json({ error: 'Parent shipment was not found in your organization.' });
      return;
    }

    // Never invent missing dates or free-time allowances; only evaluate verification status accurately.
    const freeTimeSource = parsed.data.free_time_source ?? 'unverified';
    const verificationStatus =
      parsed.data.verification_status ??
      evaluateContainerVerification({
        cargo_availability_at: parsed.data.cargo_availability_at,
        free_time_allowance_days: parsed.data.free_time_allowance_days,
        free_time_source: freeTimeSource,
        last_free_day: parsed.data.last_free_day,
      }).recommendedStatus;

    const { data, error } = await admin
      .from('containers')
      .insert({
        ...parsed.data,
        carrier_id: parsed.data.carrier_id ?? shipment.carrier_id,
        terminal_name: parsed.data.terminal_name ?? shipment.terminal_name,
        free_time_source: freeTimeSource,
        verification_status: verificationStatus,
        organization_id: req.org!.organizationId,
        created_by: req.auth!.userId,
      })
      .select(`
        *,
        carrier:carriers(id, scac, name, website),
        shipment:shipments(id, shipment_reference, bill_of_lading_number, port_of_discharge, terminal_name)
      `)
      .single();

    if (error || !data) {
      console.error('Create container error:', error);
      const mapped = mapPgError(error, 'Failed to add container.');
      res.status(mapped.status).json({
        error: error?.code === '23505' ? 'This container number is already associated with this shipment.' : mapped.message,
      });
      return;
    }

    await writeAuditLog({
      organizationId: req.org!.organizationId,
      actorUserId: req.auth!.userId,
      action: 'container.created',
      entityType: 'container',
      entityId: data.id,
      metadata: { container_number: data.container_number, shipment_id: data.shipment_id },
    });

    res.status(201).json({ container: data });
  }
);

containersRouter.patch(
  '/:id',
  requireAuth,
  requireOrgContext,
  requireOrgRole(['owner', 'admin', 'analyst']),
  async (req, res) => {
    const admin = getSupabaseAdmin()!;
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: 'Invalid container identifier.' });
      return;
    }

    const parsed = containerSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid container values.', details: parsed.error.flatten().fieldErrors });
      return;
    }

    if (parsed.data.shipment_id) {
      const { data: shipment } = await admin
        .from('shipments')
        .select('id')
        .eq('id', parsed.data.shipment_id)
        .eq('organization_id', req.org!.organizationId)
        .single();
      if (!shipment) {
        res.status(404).json({ error: 'Target shipment not found in your organization.' });
        return;
      }
    }

    const { data, error } = await admin
      .from('containers')
      .update(parsed.data)
      .eq('id', id.data)
      .eq('organization_id', req.org!.organizationId)
      .select(`
        *,
        carrier:carriers(id, scac, name, website),
        shipment:shipments(id, shipment_reference, bill_of_lading_number, port_of_discharge, terminal_name)
      `)
      .single();

    if (error || !data) {
      if (!error) {
        res.status(404).json({ error: 'Container not found.' });
        return;
      }
      const mapped = mapPgError(error, 'Failed to update container.');
      res.status(mapped.status).json({ error: mapped.message });
      return;
    }

    await writeAuditLog({
      organizationId: req.org!.organizationId,
      actorUserId: req.auth!.userId,
      action: 'container.updated',
      entityType: 'container',
      entityId: data.id,
    });

    res.json({ container: data });
  }
);

containersRouter.delete(
  '/:id',
  requireAuth,
  requireOrgContext,
  requireOrgRole(['owner', 'admin']),
  async (req, res) => {
    const admin = getSupabaseAdmin()!;
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: 'Invalid container identifier.' });
      return;
    }

    const { error } = await admin
      .from('containers')
      .delete()
      .eq('id', id.data)
      .eq('organization_id', req.org!.organizationId);

    if (error) {
      console.error('Delete container error:', error);
      res.status(500).json({ error: 'Failed to delete container.' });
      return;
    }

    await writeAuditLog({
      organizationId: req.org!.organizationId,
      actorUserId: req.auth!.userId,
      action: 'container.deleted',
      entityType: 'container',
      entityId: id.data,
    });

    res.status(204).send();
  }
);
