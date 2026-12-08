import React, { useCallback, useEffect, useState } from 'react';
import { Calculator, Edit2, Plus, Search, Trash2, X } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import {
  calculateCalendarLastFreeDay,
  evaluateContainerVerification,
  inspectContainerNumber,
} from '../lib/maritime';
import type {
  Carrier,
  ContainerRecord,
  DataVerificationStatus,
  FreeTimeSource,
  Shipment,
} from '../types/domain';

interface ContainerFormState {
  shipment_id: string;
  carrier_id: string;
  container_number: string;
  container_size_type: string;
  terminal_name: string;
  cargo_availability_at: string;
  free_time_allowance_days: string;
  free_time_source: FreeTimeSource;
  last_free_day: string;
  pickup_at: string;
  empty_return_deadline: string;
  empty_return_at: string;
  verification_status: DataVerificationStatus;
  notes: string;
}

const EMPTY_FORM: ContainerFormState = {
  shipment_id: '',
  carrier_id: '',
  container_number: '',
  container_size_type: '40HC',
  terminal_name: '',
  cargo_availability_at: '',
  free_time_allowance_days: '',
  free_time_source: 'unverified',
  last_free_day: '',
  pickup_at: '',
  empty_return_deadline: '',
  empty_return_at: '',
  verification_status: 'unverified',
  notes: '',
};

function toDateTimeLocal(iso: string | null): string {
  if (!iso) return '';
  return iso.slice(0, 16);
}

export function ContainersPage() {
  const { activeOrg, activeRole, isDesignPreview, previewStore, setPreviewStore } = useAuth();
  const [containers, setContainers] = useState<ContainerRecord[]>([]);
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [carriers, setCarriers] = useState<Carrier[]>([]);
  const [search, setSearch] = useState('');
  const [verificationFilter, setVerificationFilter] = useState<DataVerificationStatus | 'all'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ContainerFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ContainerRecord | null>(null);

  const canDelete = activeRole === 'owner' || activeRole === 'admin';

  const loadData = useCallback(async () => {
    if (isDesignPreview) {
      const q = search.trim().toUpperCase();
      const filtered = previewStore.containers.filter((c) => {
        if (verificationFilter !== 'all' && c.verification_status !== verificationFilter) return false;
        if (!q) return true;
        return (
          c.container_number.includes(q) ||
          (c.shipment?.shipment_reference.toUpperCase().includes(q) ?? false) ||
          (c.terminal_name?.toUpperCase().includes(q) ?? false)
        );
      });
      setContainers(filtered);
      setShipments(previewStore.shipments.filter((s) => !s.archived_at));
      setCarriers(previewStore.carriers);
      setLoading(false);
      setError(null);
      return;
    }

    if (!activeOrg) return;
    setLoading(true);
    setError(null);
    try {
      const qs = search.trim() ? `?q=${encodeURIComponent(search.trim())}` : '';
      const [cntRes, shipRes, carRes] = await Promise.all([
        apiRequest<{ containers: ContainerRecord[] }>(`/api/containers${qs}`, {
          organizationId: activeOrg.id,
        }),
        apiRequest<{ shipments: Shipment[] }>('/api/shipments', { organizationId: activeOrg.id }),
        apiRequest<{ carriers: Carrier[] }>('/api/carriers'),
      ]);
      const list =
        verificationFilter === 'all'
          ? cntRes.containers
          : cntRes.containers.filter((c) => c.verification_status === verificationFilter);
      setContainers(list);
      setShipments(shipRes.shipments);
      setCarriers(carRes.carriers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load containers.');
    } finally {
      setLoading(false);
    }
  }, [activeOrg, isDesignPreview, previewStore.containers, previewStore.shipments, previewStore.carriers, search, verificationFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openCreate = () => {
    setEditingId(null);
    const defaultShip = shipments[0];
    setForm({
      ...EMPTY_FORM,
      shipment_id: defaultShip?.id ?? '',
      carrier_id: defaultShip?.carrier_id ?? '',
      terminal_name: defaultShip?.terminal_name ?? '',
    });
    setError(null);
    setModalOpen(true);
  };

  const openEdit = (c: ContainerRecord) => {
    setEditingId(c.id);
    setForm({
      shipment_id: c.shipment_id,
      carrier_id: c.carrier_id ?? '',
      container_number: c.container_number,
      container_size_type: c.container_size_type,
      terminal_name: c.terminal_name ?? '',
      cargo_availability_at: toDateTimeLocal(c.cargo_availability_at),
      free_time_allowance_days:
        c.free_time_allowance_days !== null && c.free_time_allowance_days !== undefined
          ? String(c.free_time_allowance_days)
          : '',
      free_time_source: c.free_time_source,
      last_free_day: c.last_free_day ?? '',
      pickup_at: toDateTimeLocal(c.pickup_at),
      empty_return_deadline: c.empty_return_deadline ?? '',
      empty_return_at: toDateTimeLocal(c.empty_return_at),
      verification_status: c.verification_status,
      notes: c.notes ?? '',
    });
    setError(null);
    setModalOpen(true);
  };

  const handleExplicitLfdCompute = () => {
    const days = form.free_time_allowance_days !== '' ? Number(form.free_time_allowance_days) : null;
    const computed = calculateCalendarLastFreeDay(form.cargo_availability_at, days);
    if (!computed) {
      setError('Enter both Cargo Availability Timestamp and Free-Time Allowance (days) to calculate an estimated calendar LFD.');
      return;
    }
    setError(null);
    setForm((prev) => ({ ...prev, last_free_day: computed }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    const inspected = inspectContainerNumber(form.container_number);
    if (!inspected.validFormat) {
      setError('Container number must follow ISO 6346 format (4 letters followed by 7 digits, e.g. CSQU3054383).');
      return;
    }

    const freeTimeDays =
      form.free_time_allowance_days !== '' ? Number(form.free_time_allowance_days) : null;

    if (form.pickup_at && form.empty_return_at && form.empty_return_at < form.pickup_at) {
      setError('Empty return timestamp cannot be earlier than pickup timestamp.');
      return;
    }

    const payload = {
      shipment_id: form.shipment_id,
      carrier_id: form.carrier_id || null,
      container_number: inspected.normalized,
      container_size_type: form.container_size_type,
      terminal_name: form.terminal_name.trim() || null,
      cargo_availability_at: form.cargo_availability_at ? new Date(form.cargo_availability_at).toISOString() : null,
      free_time_allowance_days: freeTimeDays,
      free_time_source: form.free_time_source,
      last_free_day: form.last_free_day || null,
      pickup_at: form.pickup_at ? new Date(form.pickup_at).toISOString() : null,
      empty_return_deadline: form.empty_return_deadline || null,
      empty_return_at: form.empty_return_at ? new Date(form.empty_return_at).toISOString() : null,
      verification_status: form.verification_status,
      notes: form.notes.trim() || null,
    };

    if (isDesignPreview) {
      const shipment = previewStore.shipments.find((s) => s.id === payload.shipment_id);
      const carrier = previewStore.carriers.find((c) => c.id === (payload.carrier_id ?? shipment?.carrier_id)) ?? null;
      const now = new Date().toISOString();

      if (editingId) {
        setPreviewStore((prev) => ({
          ...prev,
          containers: prev.containers.map((c) =>
            c.id === editingId
              ? {
                  ...c,
                  ...payload,
                  carrier,
                  shipment: shipment
                    ? {
                        id: shipment.id,
                        shipment_reference: shipment.shipment_reference,
                        bill_of_lading_number: shipment.bill_of_lading_number,
                        port_of_discharge: shipment.port_of_discharge,
                        terminal_name: shipment.terminal_name,
                      }
                    : c.shipment,
                  updated_at: now,
                }
              : c
          ),
        }));
        setSuccess(`Container ${payload.container_number} updated.`);
      } else {
        const created: ContainerRecord = {
          id: `cnt-${Date.now()}`,
          organization_id: previewStore.organization.id,
          ...payload,
          carrier,
          shipment: shipment
            ? {
                id: shipment.id,
                shipment_reference: shipment.shipment_reference,
                bill_of_lading_number: shipment.bill_of_lading_number,
                port_of_discharge: shipment.port_of_discharge,
                terminal_name: shipment.terminal_name,
              }
            : null,
          created_at: now,
          updated_at: now,
        };
        setPreviewStore((prev) => ({ ...prev, containers: [created, ...prev.containers] }));
        setSuccess(`Container ${payload.container_number} added.`);
      }
      setModalOpen(false);
      return;
    }

    if (!activeOrg) return;
    setSaving(true);
    try {
      if (editingId) {
        await apiRequest(`/api/containers/${editingId}`, {
          method: 'PATCH',
          organizationId: activeOrg.id,
          body: JSON.stringify(payload),
        });
        setSuccess(`Container ${payload.container_number} updated.`);
      } else {
        await apiRequest('/api/containers', {
          method: 'POST',
          organizationId: activeOrg.id,
          body: JSON.stringify(payload),
        });
        setSuccess(`Container ${payload.container_number} added.`);
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save container.');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setError(null);
    if (isDesignPreview) {
      setPreviewStore((prev) => ({
        ...prev,
        containers: prev.containers.filter((c) => c.id !== deleteTarget.id),
      }));
      setSuccess(`Container ${deleteTarget.container_number} removed.`);
      setDeleteTarget(null);
      return;
    }
    if (!activeOrg) return;
    try {
      await apiRequest(`/api/containers/${deleteTarget.id}`, {
        method: 'DELETE',
        organizationId: activeOrg.id,
      });
      setSuccess(`Container ${deleteTarget.container_number} deleted.`);
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete container.');
      setDeleteTarget(null);
    }
  };

  const verificationEval = evaluateContainerVerification({
    cargo_availability_at: form.cargo_availability_at || null,
    free_time_allowance_days:
      form.free_time_allowance_days !== '' ? Number(form.free_time_allowance_days) : null,
    free_time_source: form.free_time_source,
    last_free_day: form.last_free_day || null,
  });

  const numberInspect = form.container_number ? inspectContainerNumber(form.container_number) : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#0B1F3A] tracking-tight">Containers</h1>
          <p className="text-sm text-slate-500 mt-1">
            Availability timestamps, free-time allowances, Last Free Day, pickup, empty returns, and verification status
          </p>
        </div>

        <button
          type="button"
          onClick={openCreate}
          disabled={shipments.length === 0}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md whitespace-nowrap self-start sm:self-auto"
        >
          <Plus size={16} />
          Add Container
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}
      {success && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {success}
        </div>
      )}

      {shipments.length === 0 && !loading && (
        <div className="rounded-md border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
          Create an active shipment first before associating container records.
        </div>
      )}

      {/* Search & Verification Filter */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            aria-label="Search containers"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search container # (e.g. MSKU4829103) or shipment reference..."
            className="w-full rounded-md border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
          />
        </div>

        <select
          aria-label="Filter by verification status"
          value={verificationFilter}
          onChange={(e) => setVerificationFilter(e.target.value as DataVerificationStatus | 'all')}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
        >
          <option value="all">All Verification States</option>
          <option value="verified">Verified</option>
          <option value="partial">Partial</option>
          <option value="unverified">Unverified</option>
        </select>
      </div>

      {/* Containers Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading containers...</div>
        ) : containers.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No container records found matching your filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-4 font-semibold">Container #</th>
                  <th className="py-3 px-4 font-semibold">Shipment / Carrier</th>
                  <th className="py-3 px-4 font-semibold">Availability</th>
                  <th className="py-3 px-4 font-semibold">Free Time</th>
                  <th className="py-3 px-4 font-semibold">Last Free Day</th>
                  <th className="py-3 px-4 font-semibold">Pickup / Return</th>
                  <th className="py-3 px-4 font-semibold">Verification</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {containers.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-mono font-semibold text-[#0B1F3A]">{c.container_number}</div>
                      <div className="text-xs text-slate-500">{c.container_size_type}</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-mono text-xs font-medium text-slate-900">
                        {c.shipment?.shipment_reference ?? '—'}
                      </div>
                      <div className="text-xs text-slate-500">
                        {c.carrier?.scac ?? '—'} · {c.terminal_name || c.shipment?.terminal_name || 'No terminal'}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-700 whitespace-nowrap">
                      {c.cargo_availability_at ? c.cargo_availability_at.slice(0, 16).replace('T', ' ') : 'Missing'}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                      <div className="font-mono tabular-nums">
                        {c.free_time_allowance_days !== null ? `${c.free_time_allowance_days} days` : 'Unrecorded'}
                      </div>
                      <div className="text-slate-500 capitalize">{c.free_time_source.replace(/_/g, ' ')}</div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs font-medium tabular-nums text-[#0B1F3A] whitespace-nowrap">
                      {c.last_free_day ?? 'Missing'}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                      <div>Out: {c.pickup_at ? c.pickup_at.slice(0, 10) : '—'}</div>
                      <div>Ret: {c.empty_return_at ? c.empty_return_at.slice(0, 10) : c.empty_return_deadline ? `Due ${c.empty_return_deadline}` : '—'}</div>
                    </td>
                    <td className="py-3 px-4">
                      <StatusBadge status={c.verification_status} />
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEdit(c)}
                          aria-label={`Edit ${c.container_number}`}
                          className="p-1.5 text-slate-600 hover:text-[#0B1F3A] hover:bg-slate-100 rounded"
                        >
                          <Edit2 size={15} />
                        </button>
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(c)}
                            aria-label={`Delete ${c.container_number}`}
                            className="p-1.5 text-slate-600 hover:text-rose-700 hover:bg-rose-50 rounded"
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Container Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="container-modal-title" className="bg-white rounded-lg border border-slate-200 w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 shadow-xl">
            <div className="flex items-center justify-between pb-4 mb-5 border-b border-slate-200">
              <h2 id="container-modal-title" className="text-lg font-semibold text-[#0B1F3A]">
                {editingId ? 'Edit Container Record' : 'Add Container to Shipment'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close container form"
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSave} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="cnt-shipment" className="block text-sm font-medium text-slate-700 mb-1">
                  Shipment *
                </label>
                <select
                  id="cnt-shipment"
                  required
                  value={form.shipment_id}
                  onChange={(e) => setForm({ ...form, shipment_id: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">Select shipment...</option>
                  {shipments.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.shipment_reference} ({s.bill_of_lading_number})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="cnt-num" className="block text-sm font-medium text-slate-700 mb-1">
                  Container Number *
                </label>
                <input
                  id="cnt-num"
                  required
                  value={form.container_number}
                  onChange={(e) => setForm({ ...form, container_number: e.target.value.toUpperCase() })}
                  placeholder="CSQU3054383"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                />
                {numberInspect && numberInspect.validFormat && !numberInspect.validCheckDigit && (
                  <p className="text-xs text-amber-700 mt-1">
                    Note: ISO 6346 check digit did not match; verify container number against B/L.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="cnt-size" className="block text-sm font-medium text-slate-700 mb-1">
                  Container Size / Type *
                </label>
                <select
                  id="cnt-size"
                  value={form.container_size_type}
                  onChange={(e) => setForm({ ...form, container_size_type: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="20GP">20GP</option>
                  <option value="40GP">40GP</option>
                  <option value="40HC">40HC</option>
                  <option value="45HC">45HC</option>
                  <option value="40RF">40RF (Reefer)</option>
                </select>
              </div>

              <div>
                <label htmlFor="cnt-carrier" className="block text-sm font-medium text-slate-700 mb-1">
                  Carrier
                </label>
                <select
                  id="cnt-carrier"
                  value={form.carrier_id}
                  onChange={(e) => setForm({ ...form, carrier_id: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">Inherit from shipment...</option>
                  {carriers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.scac} — {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="cnt-terminal" className="block text-sm font-medium text-slate-700 mb-1">
                  Terminal
                </label>
                <input
                  id="cnt-terminal"
                  value={form.terminal_name}
                  onChange={(e) => setForm({ ...form, terminal_name: e.target.value })}
                  placeholder="APM Terminals Pier 400"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="cnt-avail" className="block text-sm font-medium text-slate-700 mb-1">
                  Cargo Availability Timestamp
                </label>
                <input
                  id="cnt-avail"
                  type="datetime-local"
                  value={form.cargo_availability_at}
                  onChange={(e) => setForm({ ...form, cargo_availability_at: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="cnt-ft-days" className="block text-sm font-medium text-slate-700 mb-1">
                  Free-Time Allowance (Days)
                </label>
                <input
                  id="cnt-ft-days"
                  type="number"
                  min={0}
                  max={90}
                  value={form.free_time_allowance_days}
                  onChange={(e) => setForm({ ...form, free_time_allowance_days: e.target.value })}
                  placeholder="Leave blank if unknown"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="cnt-ft-source" className="block text-sm font-medium text-slate-700 mb-1">
                  Free-Time Source
                </label>
                <select
                  id="cnt-ft-source"
                  value={form.free_time_source}
                  onChange={(e) => setForm({ ...form, free_time_source: e.target.value as FreeTimeSource })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="unverified">Unverified / Unknown</option>
                  <option value="service_contract">Service Contract</option>
                  <option value="carrier_tariff">Carrier Public Tariff</option>
                  <option value="terminal_schedule">Terminal Schedule</option>
                  <option value="manual_entry">Manual Entry</option>
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="cnt-lfd" className="text-sm font-medium text-slate-700">
                    Last Free Day
                  </label>
                  <button
                    type="button"
                    onClick={handleExplicitLfdCompute}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#0F766E] hover:underline"
                  >
                    <Calculator size={12} />
                    Estimate Calendar LFD
                  </button>
                </div>
                <input
                  id="cnt-lfd"
                  type="date"
                  value={form.last_free_day}
                  onChange={(e) => setForm({ ...form, last_free_day: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="cnt-pickup" className="block text-sm font-medium text-slate-700 mb-1">
                  Pickup Timestamp
                </label>
                <input
                  id="cnt-pickup"
                  type="datetime-local"
                  value={form.pickup_at}
                  onChange={(e) => setForm({ ...form, pickup_at: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="cnt-ret-deadline" className="block text-sm font-medium text-slate-700 mb-1">
                  Empty Return Deadline
                </label>
                <input
                  id="cnt-ret-deadline"
                  type="date"
                  value={form.empty_return_deadline}
                  onChange={(e) => setForm({ ...form, empty_return_deadline: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="cnt-ret-at" className="block text-sm font-medium text-slate-700 mb-1">
                  Empty Return Timestamp
                </label>
                <input
                  id="cnt-ret-at"
                  type="datetime-local"
                  value={form.empty_return_at}
                  onChange={(e) => setForm({ ...form, empty_return_at: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="cnt-verify" className="block text-sm font-medium text-slate-700 mb-1">
                  Data Verification Status
                </label>
                <select
                  id="cnt-verify"
                  value={form.verification_status}
                  onChange={(e) =>
                    setForm({ ...form, verification_status: e.target.value as DataVerificationStatus })
                  }
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="unverified">Unverified</option>
                  <option value="partial">Partial</option>
                  <option value="verified">Verified</option>
                </select>
              </div>

              <div className="sm:col-span-2 rounded-md bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-600">
                Verification assessment: <strong className="capitalize text-slate-900">{verificationEval.recommendedStatus}</strong>
                {verificationEval.missingFields.length > 0
                  ? ` · Missing: ${verificationEval.missingFields.join(', ')}`
                  : ' · All core free-time fields recorded'}
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="cnt-notes" className="block text-sm font-medium text-slate-700 mb-1">
                  Notes
                </label>
                <textarea
                  id="cnt-notes"
                  rows={2}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="sm:col-span-2 flex justify-end gap-2.5 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
                >
                  {saving ? 'Saving...' : 'Save Container'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" className="bg-white rounded-lg border border-slate-200 w-full max-w-md p-6 shadow-xl space-y-4">
            <h2 className="text-lg font-semibold text-[#0B1F3A]">Delete Container Record</h2>
            <p className="text-sm text-slate-600">
              Permanently delete container <span className="font-mono font-semibold">{deleteTarget.container_number}</span>? This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDelete}
                className="px-4 py-2 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-md"
              >
                Delete Container
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
