import { useCallback, useEffect, useState } from 'react';
import { BarChart3, Download, Filter, RefreshCw } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiRequest, downloadAuthenticatedFile } from '../lib/api';
import { formatCurrencyFromCents } from '../lib/maritime';
import type { Carrier, FinancialReportData } from '../types/domain';

export function ReportsPage() {
  const { activeOrg, isDesignPreview } = useAuth();

  const [report, setReport] = useState<FinancialReportData | null>(null);
  const [carriers, setCarriers] = useState<Carrier[]>([]);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [carrierId, setCarrierId] = useState('');

  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildQueryString = useCallback(() => {
    const params = new URLSearchParams();
    if (startDate) params.set('start_date', startDate);
    if (endDate) params.set('end_date', endDate);
    if (carrierId) params.set('carrier_id', carrierId);
    const str = params.toString();
    return str ? `?${str}` : '';
  }, [startDate, endDate, carrierId]);

  const loadReport = useCallback(async () => {
    if (isDesignPreview) {
      setLoading(false);
      return;
    }
    if (!activeOrg) return;

    setLoading(true);
    setError(null);
    try {
      const qs = buildQueryString();
      const [reportRes, carriersRes] = await Promise.all([
        apiRequest<{ report: FinancialReportData }>(`/api/reports/financial${qs}`, {
          organizationId: activeOrg.id,
        }),
        carriers.length === 0
          ? apiRequest<{ carriers: Carrier[] }>('/api/carriers')
          : Promise.resolve({ carriers }),
      ]);
      setReport(reportRes.report);
      if (carriers.length === 0) setCarriers(carriersRes.carriers ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load financial reports.');
    } finally {
      setLoading(false);
    }
  }, [activeOrg, buildQueryString, carriers, isDesignPreview]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const handleExportCsv = async () => {
    if (!activeOrg || isDesignPreview) return;
    setError(null);
    setExporting(true);
    try {
      const qs = buildQueryString();
      const dateStamp = new Date().toISOString().slice(0, 10);
      await downloadAuthenticatedFile(
        `/api/reports/export.csv${qs}`,
        `clearport-financial-report-${dateStamp}.csv`,
        { organizationId: activeOrg.id }
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export CSV report.');
    } finally {
      setExporting(false);
    }
  };

  if (isDesignPreview) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8">
        <h1 className="text-xl font-semibold text-[#0B1F3A]">Financial Reports</h1>
        <p className="text-sm text-slate-600 mt-2">
          Financial reporting and CSV exports require an authenticated organization session.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#0B1F3A] tracking-tight">Financial Reports</h1>
          <p className="text-sm text-slate-500 mt-1">
            Executive reconciliation of billed carrier charges, confirmed audit discrepancies, disputes, and verified recoveries
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadReport()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportCsv()}
            disabled={exporting || loading || !report}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded-md disabled:opacity-50"
          >
            <Download size={15} />
            <span>{exporting ? 'Exporting...' : 'Export CSV'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* Filter Bar */}
      <section className="bg-white border border-slate-200 rounded-lg p-4">
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 pb-2">
            <Filter size={14} />
            <span>Filters</span>
          </div>
          <div>
            <label htmlFor="report-start-date" className="block text-xs font-medium text-slate-700 mb-1">
              From Date
            </label>
            <input
              id="report-start-date"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label htmlFor="report-end-date" className="block text-xs font-medium text-slate-700 mb-1">
              To Date
            </label>
            <input
              id="report-end-date"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div className="min-w-[200px]">
            <label htmlFor="report-carrier" className="block text-xs font-medium text-slate-700 mb-1">
              Ocean Carrier
            </label>
            <select
              id="report-carrier"
              value={carrierId}
              onChange={(e) => setCarrierId(e.target.value)}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
            >
              <option value="">All Carriers</option>
              {carriers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.scac})
                </option>
              ))}
            </select>
          </div>
          {(startDate || endDate || carrierId) && (
            <button
              type="button"
              onClick={() => {
                setStartDate('');
                setEndDate('');
                setCarrierId('');
              }}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
            >
              Clear Filters
            </button>
          )}
        </div>
      </section>

      {loading && !report ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-600">
          Generating financial report...
        </div>
      ) : report ? (
        <>
          {/* Summary KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-5">
              <p className="text-xs font-medium text-slate-500">Total Billed D&amp;D</p>
              <p className="mt-2 text-2xl font-semibold text-[#0B1F3A] tabular-nums">
                {formatCurrencyFromCents(report.summary.totalBilledCents)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {report.summary.totalInvoicesCount} invoices ({report.summary.auditedInvoicesCount} audited)
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5">
              <p className="text-xs font-medium text-slate-500">Confirmed Discrepancies</p>
              <p className="mt-2 text-2xl font-semibold text-rose-700 tabular-nums">
                {formatCurrencyFromCents(report.summary.confirmedDiscrepancyCents)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                + {formatCurrencyFromCents(report.summary.potentialRegulatoryCents)} regulatory flagged
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5">
              <p className="text-xs font-medium text-slate-500">Verified Recoveries</p>
              <p className="mt-2 text-2xl font-semibold text-[#0F766E] tabular-nums">
                {formatCurrencyFromCents(report.summary.verifiedTotalRecoveryCents)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {formatCurrencyFromCents(report.summary.verifiedCashRefundCents)} cash ·{' '}
                {formatCurrencyFromCents(report.summary.verifiedNonCashSavingsCents)} non-cash
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5">
              <p className="text-xs font-medium text-slate-500">Recovery Yield Rate</p>
              <p className="mt-2 text-2xl font-semibold text-[#0B1F3A] tabular-nums">
                {report.summary.recoveryRatePct !== null ? `${report.summary.recoveryRatePct}%` : '—'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {formatCurrencyFromCents(report.summary.pendingRecoveryCents)} pending verification
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Carrier Breakdown */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
                <BarChart3 size={16} className="text-[#0D9488]" />
                <h2 className="text-sm font-semibold text-[#0B1F3A]">Breakdown by Ocean Carrier</h2>
              </div>
              {report.byCarrier.length === 0 ? (
                <div className="p-6 text-sm text-slate-500">No carrier billing records match the selected filters.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500 uppercase">
                      <tr>
                        <th className="py-2.5 px-4 font-medium">Carrier</th>
                        <th className="py-2.5 px-3 font-medium text-right">Invoices</th>
                        <th className="py-2.5 px-3 font-medium text-right">Billed</th>
                        <th className="py-2.5 px-3 font-medium text-right">Discrepancy</th>
                        <th className="py-2.5 px-4 font-medium text-right">Verified</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {report.byCarrier.map((c) => (
                        <tr key={c.carrierId ?? 'unassigned'}>
                          <td className="py-2.5 px-4 font-medium text-slate-900">
                            {c.carrierName}
                            {c.carrierScac ? <span className="ml-1.5 text-xs text-slate-500">({c.carrierScac})</span> : null}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-slate-700">{c.invoiceCount}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-slate-900">
                            {formatCurrencyFromCents(c.billedCents)}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-rose-700">
                            {formatCurrencyFromCents(c.discrepancyCents)}
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums font-medium text-[#0F766E]">
                            {formatCurrencyFromCents(c.verifiedRecoveryCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Monthly Trend */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200">
                <h2 className="text-sm font-semibold text-[#0B1F3A]">Monthly Financial Summary</h2>
              </div>
              {report.monthlyTrend.length === 0 ? (
                <div className="p-6 text-sm text-slate-500">No monthly billing activity in the selected range.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500 uppercase">
                      <tr>
                        <th className="py-2.5 px-4 font-medium">Month</th>
                        <th className="py-2.5 px-3 font-medium text-right">Billed</th>
                        <th className="py-2.5 px-3 font-medium text-right">Discrepancy</th>
                        <th className="py-2.5 px-3 font-medium text-right">Cash</th>
                        <th className="py-2.5 px-4 font-medium text-right">Non-Cash</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {report.monthlyTrend.map((m) => (
                        <tr key={m.month}>
                          <td className="py-2.5 px-4 font-medium text-slate-900 tabular-nums">{m.month}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-slate-900">
                            {formatCurrencyFromCents(m.billedCents)}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-rose-700">
                            {formatCurrencyFromCents(m.discrepancyCents)}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-emerald-700">
                            {formatCurrencyFromCents(m.verifiedCashCents)}
                          </td>
                          <td className="py-2.5 px-4 text-right tabular-nums text-teal-700">
                            {formatCurrencyFromCents(m.verifiedNonCashCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          {/* Invoice-to-Recovery Reconciliation Ledger */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#0B1F3A]">Invoice-to-Recovery Ledger</h2>
              <span className="text-xs text-slate-500">{report.ledgerRows.length} records</span>
            </div>
            {report.ledgerRows.length === 0 ? (
              <div className="p-6 text-sm text-slate-500">No invoices match the current filter criteria.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500 uppercase">
                    <tr>
                      <th className="py-2.5 px-4 font-medium">Invoice</th>
                      <th className="py-2.5 px-3 font-medium">Carrier</th>
                      <th className="py-2.5 px-3 font-medium">Status</th>
                      <th className="py-2.5 px-3 font-medium text-right">Billed</th>
                      <th className="py-2.5 px-3 font-medium text-right">Confirmed Gap</th>
                      <th className="py-2.5 px-3 font-medium">Dispute</th>
                      <th className="py-2.5 px-3 font-medium text-right">Cash</th>
                      <th className="py-2.5 px-4 font-medium text-right">Non-Cash</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.ledgerRows.map((row) => (
                      <tr key={row.invoiceId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4">
                          <p className="font-medium text-slate-900">{row.invoiceNumber}</p>
                          <p className="text-xs text-slate-500">{row.invoiceDate ?? 'Date pending'}</p>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">{row.carrierName}</td>
                        <td className="py-2.5 px-3">
                          <StatusBadge status={row.status} />
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-900">
                          {formatCurrencyFromCents(row.totalBilledCents)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-rose-700">
                          {formatCurrencyFromCents(row.confirmedDiscrepancyCents)}
                        </td>
                        <td className="py-2.5 px-3 text-xs text-slate-700">
                          {row.disputeCaseNumber ? (
                            <span>
                              {row.disputeCaseNumber} ({formatCurrencyFromCents(row.disputedCents)})
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-emerald-700 font-medium">
                          {formatCurrencyFromCents(row.verifiedCashCents)}
                        </td>
                        <td className="py-2.5 px-4 text-right tabular-nums text-teal-700 font-medium">
                          {formatCurrencyFromCents(row.verifiedNonCashCents)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
