import { useEffect, useState } from 'react';
import { Anchor, ArrowRight, Box, FileText, Scale } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { formatCurrencyFromCents, isContainerPastLastFreeDay } from '../lib/maritime';
import type { DashboardSummary } from '../types/domain';

export function OverviewPage() {
  const { activeOrg, isDesignPreview, previewStore } = useAuth();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isDesignPreview) {
      const todayIso = new Date().toISOString().slice(0, 10);
      const activeShipments = previewStore.shipments.filter((s) => !s.archived_at && s.status !== 'archived');
      const unverifiedContainers = previewStore.containers.filter((c) => c.verification_status === 'unverified').length;
      const pastLfdContainers = previewStore.containers.filter((c) =>
        isContainerPastLastFreeDay(c, todayIso)
      ).length;

      const activity = [
        ...previewStore.shipments.slice(0, 5).map((s) => ({
          id: `ship-${s.id}`,
          entityType: 'shipment' as const,
          title: `Shipment ${s.shipment_reference}`,
          detail: `B/L ${s.bill_of_lading_number} · ${s.port_of_discharge} · ${s.status.replace(/_/g, ' ')}`,
          timestamp: s.updated_at,
        })),
        ...previewStore.containers.slice(0, 5).map((c) => ({
          id: `cnt-${c.id}`,
          entityType: 'container' as const,
          title: `Container ${c.container_number}`,
          detail: `${c.last_free_day ? `LFD ${c.last_free_day}` : 'LFD pending verification'} · ${c.verification_status}`,
          timestamp: c.updated_at,
        })),
      ]
        .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
        .slice(0, 8);

      setSummary({
        kpis: {
          totalInvoices: 0,
          invoicesUnderReview: 0,
          potentialFindings: pastLfdContainers,
          activeDisputes: 0,
          verifiedRecoveriesUsd: 0,
          outstandingCases: 0,
        },
        operations: {
          activeShipments: activeShipments.length,
          trackedContainers: previewStore.containers.length,
          unverifiedContainers,
          pastLfdContainers,
        },
        recentInvoices: [],
        recentDisputes: [],
        recentActivity: activity,
      });
      setLoading(false);
      setError(null);
      return;
    }

    if (!activeOrg) return;
    setLoading(true);
    setError(null);
    apiRequest<DashboardSummary>('/api/dashboard/summary', { organizationId: activeOrg.id })
      .then(setSummary)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load dashboard overview.'))
      .finally(() => setLoading(false));
  }, [activeOrg, isDesignPreview, previewStore]);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-64 bg-slate-200 rounded animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="h-28 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
        {error}
      </div>
    );
  }

  if (!summary) return null;

  const kpiCards = [
    {
      label: 'Total Invoices',
      value: String(summary.kpis.totalInvoices),
      caption: 'Invoice intake & extraction',
    },
    {
      label: 'Invoices Under Review',
      value: String(summary.kpis.invoicesUnderReview),
      caption: 'Pending customer verification',
    },
    {
      label: 'Potential Findings',
      value: String(summary.kpis.potentialFindings),
      caption: summary.kpis.confirmedDiscrepancyUsd
        ? `${summary.kpis.confirmedDiscrepancyUsd.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} quantified across latest audits`
        : 'Open audit discrepancies & past-LFD alerts',
    },
    {
      label: 'Active Disputes',
      value: String(summary.kpis.activeDisputes),
      caption: 'Submitted carrier & terminal requests',
    },
    {
      label: 'Verified Recoveries',
      value: summary.kpis.verifiedRecoveriesUsd.toLocaleString('en-US', {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: 2,
      }),
      caption:
        summary.kpis.verifiedCashRecoveriesUsd !== undefined && summary.kpis.verifiedNonCashRecoveriesUsd !== undefined
          ? `${summary.kpis.verifiedCashRecoveriesUsd.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} cash · ${summary.kpis.verifiedNonCashRecoveriesUsd.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} credits/waivers`
          : 'Confirmed refunds, credits, and waivers',
    },
    {
      label: 'Outstanding Cases',
      value: String(summary.kpis.outstandingCases),
      caption: 'Open dispute & resolution workflows',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#0B1F3A] tracking-tight">Operations Overview</h1>
          <p className="text-sm text-slate-500 mt-1 tabular-nums">
            {summary.operations.activeShipments} active shipments · {summary.operations.trackedContainers} tracked containers ·{' '}
            {summary.operations.unverifiedContainers} awaiting verification
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            to="/shipments"
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
          >
            <Anchor size={15} />
            Manage Shipments
          </Link>
          <Link
            to="/containers"
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
          >
            <Box size={15} />
            Track Containers
          </Link>
        </div>
      </div>

      {/* 6 Required Dashboard Metrics */}
      <section aria-label="Financial Operations Metrics" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {kpiCards.map((card) => (
          <div key={card.label} className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="text-sm font-medium text-slate-600">{card.label}</div>
            <div className="mt-2 text-3xl font-semibold text-[#0B1F3A] font-mono tabular-nums">
              {card.value}
            </div>
            <div className="mt-1.5 text-xs text-slate-500">{card.caption}</div>
          </div>
        ))}
      </section>

      {/* Recent Invoices & Recent Disputes */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold text-[#0B1F3A]">Recent Invoices</h2>
            <Link to="/invoices" className="inline-flex items-center gap-1 text-xs font-medium text-[#0F766E] hover:underline">
              <span>View Invoices</span>
              <ArrowRight size={13} />
            </Link>
          </div>
          {summary.recentInvoices.length === 0 ? (
            <div className="py-8 text-center text-sm text-slate-500 space-y-2">
              <FileText size={22} className="mx-auto text-slate-400" />
              <p>No demurrage or detention invoices uploaded yet.</p>
              <p className="text-xs text-slate-400">
                Add shipments and containers first, then upload carrier or terminal invoices in Stage 2.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                    <th className="py-2 font-medium">Invoice #</th>
                    <th className="py-2 font-medium text-right">Total</th>
                    <th className="py-2 font-medium text-right">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.recentInvoices.map((inv) => (
                    <tr key={inv.id} className="border-b border-slate-100 last:border-0">
                      <td className="py-2.5 font-mono text-slate-900">{inv.invoice_number}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        {formatCurrencyFromCents(inv.total_amount_cents)}
                      </td>
                      <td className="py-2.5 text-right text-xs text-slate-600 capitalize">{inv.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold text-[#0B1F3A]">Recent Disputes</h2>
            <Link to="/disputes" className="inline-flex items-center gap-1 text-xs font-medium text-[#0F766E] hover:underline">
              <span>View Disputes</span>
              <ArrowRight size={13} />
            </Link>
          </div>
          {summary.recentDisputes.length === 0 ? (
            <div className="py-8 text-center text-sm text-slate-500 space-y-2">
              <Scale size={22} className="mx-auto text-slate-400" />
              <p>No active disputes recorded yet.</p>
              <p className="text-xs text-slate-400">
                Dispute requests are prepared after invoice extraction and deterministic audit review.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                    <th className="py-2 font-medium">Case #</th>
                    <th className="py-2 font-medium">Subject</th>
                    <th className="py-2 font-medium text-right">Claimed</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.recentDisputes.map((d) => (
                    <tr key={d.id} className="border-b border-slate-100 last:border-0">
                      <td className="py-2.5 font-mono text-slate-900">{d.case_number}</td>
                      <td className="py-2.5 text-slate-700 truncate max-w-[200px]">{d.subject}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        {formatCurrencyFromCents(d.claimed_amount_cents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Recent Activity */}
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold text-[#0B1F3A]">Recent Activity</h2>
          <span className="text-xs text-slate-500">Latest shipment and container records</span>
        </div>

        {summary.recentActivity.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500">
            No shipment or container activity yet. Create your first shipment to begin tracking free time.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                  <th className="py-2.5 pr-4 font-medium">Entity</th>
                  <th className="py-2.5 pr-4 font-medium">Record</th>
                  <th className="py-2.5 pr-4 font-medium">Details</th>
                  <th className="py-2.5 font-medium text-right">Updated</th>
                </tr>
              </thead>
              <tbody>
                {summary.recentActivity.map((item) => (
                  <tr key={item.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50">
                    <td className="py-3 pr-4 text-xs font-medium text-slate-600 capitalize whitespace-nowrap">
                      {item.entityType}
                    </td>
                    <td className="py-3 pr-4 font-medium text-[#0B1F3A] whitespace-nowrap">{item.title}</td>
                    <td className="py-3 pr-4 text-slate-600">{item.detail}</td>
                    <td className="py-3 text-right text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
                      {new Date(item.timestamp).toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
