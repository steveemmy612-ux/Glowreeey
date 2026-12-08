import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Edit2,
  Eye,
  FileSpreadsheet,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { parseShipmentsCsv } from '../lib/csv';
import { filterShipments } from '../lib/maritime';
import type { Carrier, ContainerRecord, Shipment, ShipmentStatus } from '../types/domain';

interface ShipmentFormState {
  shipment_reference: string;
  bill_of_lading_number: string;
  carrier_id: string;
  vessel_name: string;
  voyage_number: string;
  port_of_loading: string;
  port_of_discharge: string;
  terminal_name: string;
  arrival_date: string;
  cargo_availability_date: string;
  status: ShipmentStatus;
  notes: string;
}

const EMPTY_FORM: ShipmentFormState = {
  shipment_reference: '',
  bill_of_lading_number: '',
  carrier_id: '',
  vessel_name: '',
  voyage_number: '',
  port_of_loading: '',
  port_of_discharge: '',
  terminal_name: '',
  arrival_date: '',
  cargo_availability_date: '',
  status: 'in_transit',
  notes: '',
};

const SAMPLE_CSV = `shipment_reference,bill_of_lading_number,carrier_scac,vessel_name,port_of_discharge,terminal_name,arrival_date,cargo_availability_date,status
IMP-2026-4201,MAEU44112233,MAEU,Maersk Sentosa,"Los Angeles, CA (USLAX)",APM Terminals Pier 400,2026-12-01,2026-12-02,available`;

export function ShipmentsPage() {
  const { activeOrg, isDesignPreview, previewStore, setPreviewStore } = useAuth();
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [carriers, setCarriers] = useState<Carrier[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ShipmentStatus | 'all'>('all');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [formModalOpen, setFormModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ShipmentFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const [detailShipment, setDetailShipment] = useState<Shipment | null>(null);
  const [detailContainers, setDetailContainers] = useState<ContainerRecord[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [csvErrors, setCsvErrors] = useState<string[]>([]);
  const [importingCsv, setImportingCsv] = useState(false);

  const [archiveTarget, setArchiveTarget] = useState<Shipment | null>(null);

  const loadData = useCallback(async () => {
    if (isDesignPreview) {
      const enriched = previewStore.shipments.map((s) => ({
        ...s,
        container_count: previewStore.containers.filter((c) => c.shipment_id === s.id).length,
      }));
      setShipments(
        filterShipments(enriched, {
          query: search,
          status: statusFilter,
          includeArchived,
        })
      );
      setCarriers(previewStore.carriers);
      setLoading(false);
      setError(null);
      return;
    }

    if (!activeOrg) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('q', search.trim());
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (includeArchived) qs.set('includeArchived', 'true');

      const [shipRes, carRes] = await Promise.all([
        apiRequest<{ shipments: Shipment[] }>(`/api/shipments?${qs.toString()}`, {
          organizationId: activeOrg.id,
        }),
        apiRequest<{ carriers: Carrier[] }>('/api/carriers'),
      ]);
      setShipments(shipRes.shipments);
      setCarriers(carRes.carriers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load shipments.');
    } finally {
      setLoading(false);
    }
  }, [activeOrg, isDesignPreview, previewStore.shipments, previewStore.containers, previewStore.carriers, search, statusFilter, includeArchived]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setError(null);
    setFormModalOpen(true);
  };

  const openEdit = (s: Shipment) => {
    setEditingId(s.id);
    setForm({
      shipment_reference: s.shipment_reference,
      bill_of_lading_number: s.bill_of_lading_number,
      carrier_id: s.carrier_id ?? '',
      vessel_name: s.vessel_name ?? '',
      voyage_number: s.voyage_number ?? '',
      port_of_loading: s.port_of_loading ?? '',
      port_of_discharge: s.port_of_discharge,
      terminal_name: s.terminal_name ?? '',
      arrival_date: s.arrival_date ?? '',
      cargo_availability_date: s.cargo_availability_date ?? '',
      status: s.status,
      notes: s.notes ?? '',
    });
    setError(null);
    setFormModalOpen(true);
  };

  const openDetails = async (s: Shipment) => {
    setDetailShipment(s);
    if (isDesignPreview) {
      setDetailContainers(previewStore.containers.filter((c) => c.shipment_id === s.id));
      return;
    }
    if (!activeOrg) return;
    setDetailLoading(true);
    try {
      const res = await apiRequest<{ shipment: Shipment & { containers?: ContainerRecord[] } }>(
        `/api/shipments/${s.id}`,
        { organizationId: activeOrg.id }
      );
      setDetailShipment(res.shipment);
      setDetailContainers(res.shipment.containers ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load shipment details.');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (form.shipment_reference.trim().length < 2) {
      setError('Shipment reference must be at least 2 characters.');
      return;
    }
    if (form.bill_of_lading_number.trim().length < 4) {
      setError('Bill of lading number must be at least 4 characters.');
      return;
    }

    const payload = {
      shipment_reference: form.shipment_reference.trim(),
      bill_of_lading_number: form.bill_of_lading_number.trim(),
      carrier_id: form.carrier_id || null,
      vessel_name: form.vessel_name.trim() || null,
      voyage_number: form.voyage_number.trim() || null,
      port_of_loading: form.port_of_loading.trim() || null,
      port_of_discharge: form.port_of_discharge.trim(),
      terminal_name: form.terminal_name.trim() || null,
      arrival_date: form.arrival_date || null,
      cargo_availability_date: form.cargo_availability_date || null,
      status: form.status,
      notes: form.notes.trim() || null,
    };

    if (isDesignPreview) {
      const selectedCarrier = previewStore.carriers.find((c) => c.id === payload.carrier_id) ?? null;
      const now = new Date().toISOString();
      if (editingId) {
        setPreviewStore((prev) => ({
          ...prev,
          shipments: prev.shipments.map((s) =>
            s.id === editingId ? { ...s, ...payload, carrier: selectedCarrier, updated_at: now } : s
          ),
        }));
        setSuccess(`Shipment ${payload.shipment_reference} updated.`);
      } else {
        const created: Shipment = {
          id: `ship-${Date.now()}`,
          organization_id: previewStore.organization.id,
          ...payload,
          carrier: selectedCarrier,
          archived_at: null,
          created_at: now,
          updated_at: now,
          container_count: 0,
        };
        setPreviewStore((prev) => ({ ...prev, shipments: [created, ...prev.shipments] }));
        setSuccess(`Shipment ${payload.shipment_reference} created.`);
      }
      setFormModalOpen(false);
      return;
    }

    if (!activeOrg) return;
    setSaving(true);
    try {
      if (editingId) {
        await apiRequest(`/api/shipments/${editingId}`, {
          method: 'PATCH',
          organizationId: activeOrg.id,
          body: JSON.stringify(payload),
        });
        setSuccess(`Shipment ${payload.shipment_reference} updated.`);
      } else {
        await apiRequest('/api/shipments', {
          method: 'POST',
          organizationId: activeOrg.id,
          body: JSON.stringify(payload),
        });
        setSuccess(`Shipment ${payload.shipment_reference} created.`);
      }
      setFormModalOpen(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save shipment.');
    } finally {
      setSaving(false);
    }
  };

  const confirmArchiveToggle = async () => {
    if (!archiveTarget) return;
    const restore = Boolean(archiveTarget.archived_at || archiveTarget.status === 'archived');
    setError(null);

    if (isDesignPreview) {
      const now = new Date().toISOString();
      setPreviewStore((prev) => ({
        ...prev,
        shipments: prev.shipments.map((s) =>
          s.id === archiveTarget.id
            ? {
                ...s,
                archived_at: restore ? null : now,
                status: restore ? 'in_transit' : 'archived',
                updated_at: now,
              }
            : s
        ),
      }));
      setSuccess(restore ? `Shipment ${archiveTarget.shipment_reference} restored.` : `Shipment ${archiveTarget.shipment_reference} archived.`);
      setArchiveTarget(null);
      return;
    }

    if (!activeOrg) return;
    try {
      await apiRequest(`/api/shipments/${archiveTarget.id}/archive`, {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({ restore }),
      });
      setSuccess(restore ? `Shipment ${archiveTarget.shipment_reference} restored.` : `Shipment ${archiveTarget.shipment_reference} archived.`);
      setArchiveTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update archive state.');
      setArchiveTarget(null);
    }
  };

  const handleCsvImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setCsvErrors([]);
    const parsed = parseShipmentsCsv(csvText);
    if (parsed.errors.length > 0) {
      setCsvErrors(parsed.errors.map((err) => `Row ${err.rowNumber}: ${err.message}`));
      return;
    }

    if (isDesignPreview) {
      const now = new Date().toISOString();
      const newShipments: Shipment[] = parsed.rows.map((r, idx) => {
        const carrier = previewStore.carriers.find((c) => c.scac === r.carrier_scac) ?? null;
        return {
          id: `ship-csv-${Date.now()}-${idx}`,
          organization_id: previewStore.organization.id,
          shipment_reference: r.shipment_reference,
          bill_of_lading_number: r.bill_of_lading_number,
          carrier_id: carrier?.id ?? null,
          carrier,
          vessel_name: r.vessel_name,
          voyage_number: null,
          port_of_loading: null,
          port_of_discharge: r.port_of_discharge,
          terminal_name: r.terminal_name,
          arrival_date: r.arrival_date,
          cargo_availability_date: r.cargo_availability_date,
          status: r.status,
          notes: 'Imported via CSV',
          archived_at: null,
          created_at: now,
          updated_at: now,
          container_count: 0,
        };
      });
      setPreviewStore((prev) => ({ ...prev, shipments: [...newShipments, ...prev.shipments] }));
      setSuccess(`Imported ${newShipments.length} shipment(s) from CSV.`);
      setCsvModalOpen(false);
      return;
    }

    if (!activeOrg) return;
    setImportingCsv(true);
    try {
      const res = await apiRequest<{ importedCount: number }>('/api/shipments/import', {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({ csvText }),
      });
      setSuccess(`Imported ${res.importedCount} shipment(s) from CSV.`);
      setCsvModalOpen(false);
      await loadData();
    } catch (err) {
      setCsvErrors([err instanceof Error ? err.message : 'Failed to import CSV.']);
    } finally {
      setImportingCsv(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#0B1F3A] tracking-tight">Shipments</h1>
          <p className="text-sm text-slate-500 mt-1">
            Ocean import bills of lading, discharge ports, terminals, and arrival dates
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              setCsvErrors([]);
              setCsvModalOpen(true);
            }}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
          >
            <FileSpreadsheet size={15} />
            Import CSV
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded-md whitespace-nowrap"
          >
            <Plus size={16} />
            New Shipment
          </button>
        </div>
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

      {/* Search & Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col md:flex-row md:items-center gap-3">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            aria-label="Search shipments"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search reference, bill of lading, carrier, port, or terminal..."
            className="w-full rounded-md border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
          />
        </div>

        <select
          aria-label="Filter by shipment status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as ShipmentStatus | 'all')}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
        >
          <option value="all">All Active Statuses</option>
          <option value="planned">Planned</option>
          <option value="in_transit">In Transit</option>
          <option value="arrived">Arrived</option>
          <option value="available">Available</option>
          <option value="completed">Completed</option>
          {includeArchived && <option value="archived">Archived</option>}
        </select>

        <label className="inline-flex items-center gap-2 text-sm text-slate-700 whitespace-nowrap cursor-pointer">
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(e) => setIncludeArchived(e.target.checked)}
            className="rounded border-slate-300 text-[#0D9488]"
          />
          <span>Show archived</span>
        </label>
      </div>

      {/* Shipments Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading shipments...</div>
        ) : shipments.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-700">No shipments match your current filters.</p>
            <p className="text-xs text-slate-500">
              Create your first ocean import shipment or import a CSV batch to start associating containers.
            </p>
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded-md"
            >
              <Plus size={15} />
              New Shipment
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-3 font-semibold">Reference</th>
                  <th className="py-3 px-3 font-semibold">Bill of Lading</th>
                  <th className="py-3 px-3 font-semibold">Carrier</th>
                  <th className="py-3 px-3 font-semibold">Port & Terminal</th>
                  <th className="py-3 px-3 font-semibold">Arrival / Avail.</th>
                  <th className="py-3 px-3 font-semibold text-right">Cnt</th>
                  <th className="py-3 px-3 font-semibold">Status</th>
                  <th className="py-3 px-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shipments.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-3 font-mono font-medium text-[#0B1F3A] whitespace-nowrap">
                      {s.shipment_reference}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-700 whitespace-nowrap">
                      {s.bill_of_lading_number}
                    </td>
                    <td
                      className="py-3 px-3 text-slate-700 max-w-[175px] truncate"
                      title={s.carrier ? `${s.carrier.scac} · ${s.carrier.name}` : undefined}
                    >
                      {s.carrier ? `${s.carrier.scac} · ${s.carrier.name}` : '—'}
                    </td>
                    <td className="py-3 px-3">
                      <div className="text-slate-900 font-medium">{s.port_of_discharge}</div>
                      {s.terminal_name && (
                        <div className="text-xs text-slate-500">{s.terminal_name}</div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-xs font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      <div>Arr: {s.arrival_date ?? '—'}</div>
                      <div>Avail: {s.cargo_availability_date ?? '—'}</div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                      {s.container_count ?? 0}
                    </td>
                    <td className="py-3 px-3">
                      <StatusBadge status={s.status} />
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openDetails(s)}
                          aria-label={`View ${s.shipment_reference}`}
                          className="p-1.5 text-slate-600 hover:text-[#0B1F3A] hover:bg-slate-100 rounded"
                        >
                          <Eye size={15} />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEdit(s)}
                          aria-label={`Edit ${s.shipment_reference}`}
                          className="p-1.5 text-slate-600 hover:text-[#0B1F3A] hover:bg-slate-100 rounded"
                        >
                          <Edit2 size={15} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setArchiveTarget(s)}
                          aria-label={`${s.archived_at ? 'Restore' : 'Archive'} ${s.shipment_reference}`}
                          className="p-1.5 text-slate-600 hover:text-rose-700 hover:bg-rose-50 rounded"
                        >
                          {s.archived_at ? <RotateCcw size={15} /> : <Archive size={15} />}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create / Edit Shipment Modal */}
      {formModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="shipment-modal-title" className="bg-white rounded-lg border border-slate-200 w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 shadow-xl">
            <div className="flex items-center justify-between pb-4 mb-5 border-b border-slate-200">
              <h2 id="shipment-modal-title" className="text-lg font-semibold text-[#0B1F3A]">
                {editingId ? 'Edit Shipment' : 'Create Shipment'}
              </h2>
              <button
                type="button"
                onClick={() => setFormModalOpen(false)}
                aria-label="Close shipment form"
                className="p-1 text-slate-400 hover:text-slate-700 rounded"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSave} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="ship-ref" className="block text-sm font-medium text-slate-700 mb-1">
                  Shipment Reference *
                </label>
                <input
                  id="ship-ref"
                  required
                  value={form.shipment_reference}
                  onChange={(e) => setForm({ ...form, shipment_reference: e.target.value })}
                  placeholder="IMP-2026-4108"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>

              <div>
                <label htmlFor="ship-bol" className="block text-sm font-medium text-slate-700 mb-1">
                  Bill of Lading Number *
                </label>
                <input
                  id="ship-bol"
                  required
                  value={form.bill_of_lading_number}
                  onChange={(e) => setForm({ ...form, bill_of_lading_number: e.target.value })}
                  placeholder="MAEU918273645"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>

              <div>
                <label htmlFor="ship-carrier" className="block text-sm font-medium text-slate-700 mb-1">
                  Ocean Carrier
                </label>
                <select
                  id="ship-carrier"
                  value={form.carrier_id}
                  onChange={(e) => setForm({ ...form, carrier_id: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">Select carrier...</option>
                  {carriers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.scac} — {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="ship-pod" className="block text-sm font-medium text-slate-700 mb-1">
                  Port of Discharge *
                </label>
                <input
                  id="ship-pod"
                  required
                  value={form.port_of_discharge}
                  onChange={(e) => setForm({ ...form, port_of_discharge: e.target.value })}
                  placeholder="Los Angeles, CA (USLAX)"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="ship-terminal" className="block text-sm font-medium text-slate-700 mb-1">
                  Terminal (optional)
                </label>
                <input
                  id="ship-terminal"
                  value={form.terminal_name}
                  onChange={(e) => setForm({ ...form, terminal_name: e.target.value })}
                  placeholder="APM Terminals Pier 400"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="ship-vessel" className="block text-sm font-medium text-slate-700 mb-1">
                  Vessel Name (optional)
                </label>
                <input
                  id="ship-vessel"
                  value={form.vessel_name}
                  onChange={(e) => setForm({ ...form, vessel_name: e.target.value })}
                  placeholder="Maersk Edmonton"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="ship-arrival" className="block text-sm font-medium text-slate-700 mb-1">
                  Arrival Date (optional)
                </label>
                <input
                  id="ship-arrival"
                  type="date"
                  value={form.arrival_date}
                  onChange={(e) => setForm({ ...form, arrival_date: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="ship-avail" className="block text-sm font-medium text-slate-700 mb-1">
                  Cargo Availability Date (optional)
                </label>
                <input
                  id="ship-avail"
                  type="date"
                  value={form.cargo_availability_date}
                  onChange={(e) => setForm({ ...form, cargo_availability_date: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="ship-status" className="block text-sm font-medium text-slate-700 mb-1">
                  Shipment Status
                </label>
                <select
                  id="ship-status"
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value as ShipmentStatus })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="planned">Planned</option>
                  <option value="in_transit">In Transit</option>
                  <option value="arrived">Arrived</option>
                  <option value="available">Available</option>
                  <option value="completed">Completed</option>
                </select>
              </div>

              <div>
                <label htmlFor="ship-pol" className="block text-sm font-medium text-slate-700 mb-1">
                  Port of Loading (optional)
                </label>
                <input
                  id="ship-pol"
                  value={form.port_of_loading}
                  onChange={(e) => setForm({ ...form, port_of_loading: e.target.value })}
                  placeholder="Yantian, CN"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="ship-notes" className="block text-sm font-medium text-slate-700 mb-1">
                  Notes
                </label>
                <textarea
                  id="ship-notes"
                  rows={2}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="sm:col-span-2 flex justify-end gap-2.5 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setFormModalOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
                >
                  {saving ? 'Saving...' : 'Save Shipment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Shipment Details Modal */}
      {detailShipment && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" className="bg-white rounded-lg border border-slate-200 w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 shadow-xl space-y-5">
            <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-200">
              <div>
                <div className="flex items-center gap-2.5">
                  <h2 className="text-lg font-semibold text-[#0B1F3A] font-mono">
                    {detailShipment.shipment_reference}
                  </h2>
                  <StatusBadge status={detailShipment.status} />
                </div>
                <p className="text-xs text-slate-500 mt-1 font-mono">
                  B/L {detailShipment.bill_of_lading_number} · {detailShipment.port_of_discharge}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailShipment(null)}
                aria-label="Close shipment details"
                className="p-1 text-slate-400 hover:text-slate-700 rounded"
              >
                <X size={18} />
              </button>
            </div>

            <dl className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-sm">
              <div>
                <dt className="text-xs text-slate-500">Carrier</dt>
                <dd className="font-medium text-slate-900 mt-0.5">
                  {detailShipment.carrier ? `${detailShipment.carrier.scac} — ${detailShipment.carrier.name}` : 'Not specified'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Terminal</dt>
                <dd className="font-medium text-slate-900 mt-0.5">{detailShipment.terminal_name || 'Not specified'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Vessel</dt>
                <dd className="font-medium text-slate-900 mt-0.5">{detailShipment.vessel_name || 'Not specified'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Arrival Date</dt>
                <dd className="font-mono text-slate-900 mt-0.5">{detailShipment.arrival_date || 'Pending'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Cargo Availability</dt>
                <dd className="font-mono text-slate-900 mt-0.5">{detailShipment.cargo_availability_date || 'Pending'}</dd>
              </div>
            </dl>

            {detailShipment.notes && (
              <div className="rounded-md bg-slate-50 border border-slate-200 p-3 text-xs text-slate-700">
                {detailShipment.notes}
              </div>
            )}

            <div className="pt-2 border-t border-slate-200">
              <h3 className="text-sm font-semibold text-[#0B1F3A] mb-3">
                Associated Containers ({detailContainers.length})
              </h3>
              {detailLoading ? (
                <p className="text-xs text-slate-500">Loading containers...</p>
              ) : detailContainers.length === 0 ? (
                <p className="text-xs text-slate-500">No containers linked to this shipment yet.</p>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-md">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                        <th className="py-2 px-3">Container #</th>
                        <th className="py-2 px-3">Size</th>
                        <th className="py-2 px-3">Last Free Day</th>
                        <th className="py-2 px-3">Verification</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detailContainers.map((c) => (
                        <tr key={c.id}>
                          <td className="py-2 px-3 font-mono font-medium text-[#0B1F3A]">{c.container_number}</td>
                          <td className="py-2 px-3">{c.container_size_type}</td>
                          <td className="py-2 px-3 font-mono">{c.last_free_day ?? 'Unrecorded'}</td>
                          <td className="py-2 px-3"><StatusBadge status={c.verification_status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* CSV Import Modal */}
      {csvModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" className="bg-white rounded-lg border border-slate-200 w-full max-w-2xl p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h2 className="text-lg font-semibold text-[#0B1F3A]">Import Shipments via CSV</h2>
              <button
                type="button"
                onClick={() => setCsvModalOpen(false)}
                aria-label="Close CSV import"
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X size={18} />
              </button>
            </div>

            <p className="text-xs text-slate-600">
              Required headers: <span className="font-mono">shipment_reference</span>,{' '}
              <span className="font-mono">bill_of_lading_number</span>, <span className="font-mono">port_of_discharge</span>. Optional:{' '}
              <span className="font-mono">carrier_scac, vessel_name, terminal_name, arrival_date, cargo_availability_date, status</span>.
            </p>

            {csvErrors.length > 0 && (
              <div role="alert" className="rounded-md border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 space-y-1">
                {csvErrors.map((errMsg) => (
                  <div key={errMsg}>{errMsg}</div>
                ))}
              </div>
            )}

            <form onSubmit={handleCsvImport} className="space-y-4">
              <textarea
                aria-label="CSV shipment payload"
                rows={7}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                className="w-full rounded-md border border-slate-300 p-3 text-xs font-mono"
              />
              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setCsvModalOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={importingCsv}
                  className="px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
                >
                  {importingCsv ? 'Importing...' : 'Validate & Import'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Archive / Restore Confirmation Modal */}
      {archiveTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" className="bg-white rounded-lg border border-slate-200 w-full max-w-md p-6 shadow-xl space-y-4">
            <h2 className="text-lg font-semibold text-[#0B1F3A]">
              {archiveTarget.archived_at ? 'Restore Shipment' : 'Archive Shipment'}
            </h2>
            <p className="text-sm text-slate-600">
              {archiveTarget.archived_at
                ? `Restore shipment ${archiveTarget.shipment_reference} to active operations?`
                : `Archive shipment ${archiveTarget.shipment_reference}? Its records and linked containers remain preserved for audit traceability.`}
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setArchiveTarget(null)}
                className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmArchiveToggle}
                className="px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded-md"
              >
                {archiveTarget.archived_at ? 'Restore' : 'Confirm Archive'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
