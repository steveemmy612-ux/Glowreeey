import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  FileSearch,
  Lock,
  Play,
  RefreshCw,
  Scale,
} from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiRequest } from '../lib/api';
import type {
  AuditFindingRecord,
  AuditRunRecord,
  FindingClassification,
  FindingResolutionStatus,
  InvoiceRecord,
  RegulatoryRule,
} from '../types/domain';

function formatMoney(cents: number, currency = 'USD'): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: /^[A-Z]{3}$/.test(currency) ? currency : 'USD',
      minimumFractionDigits: 2,
    }).format(cents / 100);
  } catch {
    return `${currency} ${(cents / 100).toFixed(2)}`;
  }
}

export function AuditsPage() {
  const { activeOrg, activeRole, isDesignPreview } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [runs, setRuns] = useState<AuditRunRecord[]>([]);
  const [rules, setRules] = useState<RegulatoryRule[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(searchParams.get('runId'));
  const [selectedRun, setSelectedRun] = useState<AuditRunRecord | null>(null);
  const [findings, setFindings] = useState<AuditFindingRecord[]>([]);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string>(searchParams.get('invoiceId') ?? '');
  const [classificationFilter, setClassificationFilter] = useState<FindingClassification | 'all'>('all');

  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [runningAudit, setRunningAudit] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolutionNotes, setResolutionNotes] = useState<Record<string, string>>({});
  const [showRulesDrawer, setShowRulesDrawer] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const canWrite = activeRole === 'owner' || activeRole === 'admin' || activeRole === 'analyst';

  const loadRunDetails = useCallback(
    async (runId: string) => {
      if (!activeOrg || isDesignPreview) return;
      setDetailLoading(true);
      try {
        const res = await apiRequest<{ auditRun: AuditRunRecord; findings: AuditFindingRecord[] }>(
          `/api/audits/runs/${runId}`,
          { organizationId: activeOrg.id }
        );
        setSelectedRun(res.auditRun);
        setFindings(res.findings);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to load audit run findings.');
      } finally {
        setDetailLoading(false);
      }
    },
    [activeOrg, isDesignPreview]
  );

  const loadOverview = useCallback(async () => {
    if (isDesignPreview) {
      setLoading(false);
      return;
    }
    if (!activeOrg) return;

    setLoading(true);
    setError(null);
    try {
      const [invRes, runsRes, rulesRes] = await Promise.all([
        apiRequest<{ invoices: InvoiceRecord[] }>('/api/invoices', { organizationId: activeOrg.id }),
        apiRequest<{ auditRuns: AuditRunRecord[] }>('/api/audits/runs', { organizationId: activeOrg.id }),
        apiRequest<{ rules: RegulatoryRule[] }>('/api/audits/rules', { organizationId: activeOrg.id }),
      ]);

      const nonVoidInvoices = invRes.invoices.filter((i) => i.status !== 'void');
      setInvoices(nonVoidInvoices);
      setRuns(runsRes.auditRuns);
      setRules(rulesRes.rules);

      setSelectedInvoiceId((prev) => {
        if (prev && nonVoidInvoices.some((i) => i.id === prev)) return prev;
        return nonVoidInvoices[0]?.id ?? '';
      });

      const targetRunId = selectedRunId && runsRes.auditRuns.some((r) => r.id === selectedRunId)
        ? selectedRunId
        : runsRes.auditRuns[0]?.id ?? null;

      if (targetRunId) {
        setSelectedRunId(targetRunId);
        await loadRunDetails(targetRunId);
      } else {
        setSelectedRunId(null);
        setSelectedRun(null);
        setFindings([]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load audits workspace.');
    } finally {
      setLoading(false);
    }
  }, [activeOrg, isDesignPreview, loadRunDetails, selectedRunId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleSelectRun = async (runId: string) => {
    setSelectedRunId(runId);
    setSearchParams({ runId });
    await loadRunDetails(runId);
  };

  const handleRunAudit = async () => {
    if (!activeOrg || !selectedInvoiceId || !canWrite) return;
    setError(null);
    setSuccess(null);
    setRunningAudit(true);
    try {
      const res = await apiRequest<{ auditRun: AuditRunRecord; findings: AuditFindingRecord[] }>(
        '/api/audits/run',
        {
          method: 'POST',
          organizationId: activeOrg.id,
          body: JSON.stringify({ invoice_id: selectedInvoiceId }),
        }
      );
      setSuccess(
        `Audit completed (${res.auditRun.findings_count} finding record(s), ${formatMoney(
          res.auditRun.potential_discrepancy_cents,
          invoices.find((i) => i.id === selectedInvoiceId)?.currency ?? 'USD'
        )} quantified discrepancy).`
      );
      setSelectedRunId(res.auditRun.id);
      setSearchParams({ runId: res.auditRun.id });
      await loadOverview();
      await loadRunDetails(res.auditRun.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to execute invoice audit.');
    } finally {
      setRunningAudit(false);
    }
  };

  const handleResolveFinding = async (findingId: string, resolutionStatus: FindingResolutionStatus) => {
    if (!activeOrg || !canWrite) return;
    setError(null);
    setSuccess(null);
    setResolvingId(findingId);
    try {
      await apiRequest(`/api/audits/findings/${findingId}/resolve`, {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({
          resolution_status: resolutionStatus,
          note: resolutionNotes[findingId]?.trim() || null,
        }),
      });
      setFindings((prev) =>
        prev.map((f) => (f.id === findingId ? { ...f, resolution_status: resolutionStatus } : f))
      );
      setSuccess(`Finding status updated to ${resolutionStatus}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update finding status.');
    } finally {
      setResolvingId(null);
    }
  };

  const filteredFindings = useMemo(() => {
    if (classificationFilter === 'all') return findings;
    return findings.filter((f) => f.classification === classificationFilter);
  }, [classificationFilter, findings]);

  const actionableDiscrepancyIds = useMemo(() => {
    return findings
      .filter(
        (f) =>
          (f.classification === 'confirmed_discrepancy' || f.classification === 'potential_regulatory_issue') &&
          f.resolution_status !== 'dismissed'
      )
      .map((f) => f.id);
  }, [findings]);

  if (isDesignPreview) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-700">
        Deterministic invoice auditing runs against live PostgreSQL invoice, line-item, container, and regulatory rule tables. Sign in with Supabase to run live audits.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#0B1F3A] tracking-tight">Deterministic Invoice Audits</h1>
          <p className="text-sm text-slate-500 mt-1">
            Reproducible arithmetic, duplicate-billing, verified free-time, and US FMC compliance checks
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowRulesDrawer((v) => !v)}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
          >
            <BookOpen size={15} />
            <span>{showRulesDrawer ? 'Hide FMC Rules' : `US FMC Rules (${rules.length})`}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
          >
            <RefreshCw size={15} />
            <span>Refresh</span>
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

      {/* Regulatory Rule Reference Drawer */}
      {showRulesDrawer && (
        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h2 className="text-sm font-semibold text-[#0B1F3A]">
              Active US Federal Maritime Commission (FMC) Reference Rules
            </h2>
            <span className="text-xs text-slate-500">Versioned citations attached to findings</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {rules.map((r) => (
              <div key={r.id} className="rounded-md border border-slate-200 bg-slate-50 p-3.5 space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono font-semibold text-[#0F766E]">{r.citation}</span>
                  <span className="text-slate-500">Effective {r.effective_date} · v{r.version}</span>
                </div>
                <div className="text-sm font-medium text-[#0B1F3A]">{r.title}</div>
                <p className="text-xs text-slate-600 leading-relaxed">{r.description}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Execute New Audit Card */}
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="flex-1 max-w-xl">
            <label htmlFor="audit-invoice-select" className="block text-sm font-medium text-slate-700 mb-1.5">
              Select Invoice to Audit
            </label>
            <select
              id="audit-invoice-select"
              value={selectedInvoiceId}
              onChange={(e) => setSelectedInvoiceId(e.target.value)}
              disabled={invoices.length === 0}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/30"
            >
              {invoices.length === 0 ? (
                <option value="">No active invoices uploaded yet</option>
              ) : (
                invoices.map((inv) => (
                  <option key={inv.id} value={inv.id}>
                    {inv.invoice_number} · {inv.carrier?.scac ?? 'No SCAC'} ·{' '}
                    {formatMoney(inv.total_amount_cents, inv.currency)} · {inv.status}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex items-center gap-3">
            {canWrite ? (
              <button
                type="button"
                disabled={!selectedInvoiceId || runningAudit}
                onClick={() => void handleRunAudit()}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md whitespace-nowrap"
              >
                <Play size={15} />
                <span>{runningAudit ? 'Running Deterministic Audit...' : 'Run Audit'}</span>
              </button>
            ) : (
              <span className="text-xs text-slate-500">Viewer role · read-only</span>
            )}
            <Link
              to="/invoices"
              className="px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
            >
              Manage Invoices
            </Link>
          </div>
        </div>
      </section>

      {/* Main Split View: Run History + Selected Findings */}
      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-600">
          Loading audit runs and regulatory findings...
        </div>
      ) : runs.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-2">
          <FileSearch size={24} className="mx-auto text-slate-400" />
          <p className="text-sm font-medium text-slate-800">No completed audit runs yet</p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Select an invoice above and run ClearPort&apos;s deterministic audit engine to produce an immutable audit run and itemized findings.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Immutable Audit Run History */}
          <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden self-start">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0B1F3A]">Audit Run History</h2>
              <span className="text-xs text-slate-500">{runs.length} runs</span>
            </div>
            <div className="divide-y divide-slate-100 max-h-[620px] overflow-y-auto">
              {runs.map((run) => {
                const isSelected = run.id === selectedRunId;
                return (
                  <button
                    key={run.id}
                    type="button"
                    onClick={() => void handleSelectRun(run.id)}
                    className={`w-full text-left px-4 py-3.5 transition-colors ${
                      isSelected ? 'bg-teal-50/70 border-l-2 border-l-[#0D9488]' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-semibold text-[#0B1F3A] truncate">
                        {run.invoice?.invoice_number ?? 'Invoice'}
                      </span>
                      <StatusBadge status={run.status} />
                    </div>
                    <div className="mt-1 flex items-center justify-between text-xs text-slate-600 tabular-nums">
                      <span>{run.findings_count} finding record(s)</span>
                      <span className="font-mono font-medium text-rose-700">
                        {formatMoney(run.potential_discrepancy_cents, run.invoice?.currency ?? 'USD')}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                      <span>{run.engine_version}</span>
                      <span>{new Date(run.created_at).toLocaleString()}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Findings Detail Pane */}
          <div className="lg:col-span-8 space-y-4">
            {selectedRun && (
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-semibold text-[#0B1F3A] font-mono">
                        {selectedRun.invoice?.invoice_number ?? 'Invoice Audit'}
                      </h2>
                      <StatusBadge status={selectedRun.status} />
                      <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                        <Lock size={12} /> Immutable Run
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      Carrier: {selectedRun.invoice?.carrier?.name ?? 'Unlinked'} · Invoice Total:{' '}
                      <span className="font-mono text-slate-700">
                        {formatMoney(
                          selectedRun.invoice?.total_amount_cents ?? 0,
                          selectedRun.invoice?.currency ?? 'USD'
                        )}
                      </span>{' '}
                      · Quantified Discrepancies:{' '}
                      <span className="font-mono font-semibold text-rose-700">
                        {formatMoney(
                          selectedRun.potential_discrepancy_cents,
                          selectedRun.invoice?.currency ?? 'USD'
                        )}
                      </span>
                    </p>
                  </div>

                  {canWrite && selectedRun.invoice_id && (
                    <button
                      type="button"
                      onClick={() => {
                        const params = new URLSearchParams({
                          invoiceId: selectedRun.invoice_id,
                          runId: selectedRun.id,
                        });
                        if (actionableDiscrepancyIds.length > 0) {
                          params.set('findingIds', actionableDiscrepancyIds.join(','));
                        }
                        navigate(`/disputes?${params.toString()}`);
                      }}
                      className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#0D9488] rounded-md whitespace-nowrap"
                    >
                      <Scale size={14} />
                      <span>Prepare Dispute Draft</span>
                    </button>
                  )}
                </div>

                {/* Filter bar */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {(
                      [
                        ['all', 'All'],
                        ['confirmed_discrepancy', 'Confirmed Discrepancies'],
                        ['potential_regulatory_issue', 'Regulatory Issues'],
                        ['unverified_information', 'Unverified Info'],
                        ['missing_information', 'Missing Info'],
                        ['no_issue_detected', 'Clean Checks'],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setClassificationFilter(val)}
                        className={`px-2.5 py-1 rounded border text-xs font-medium ${
                          classificationFilter === val
                            ? 'bg-[#0B1F3A] text-white border-[#0B1F3A]'
                            : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Findings List */}
                {detailLoading ? (
                  <div className="py-8 text-center text-sm text-slate-500">Loading audit findings...</div>
                ) : filteredFindings.length === 0 ? (
                  <div className="py-8 text-center text-sm text-slate-500">
                    No findings match the selected filter.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredFindings.map((finding) => (
                      <article
                        key={finding.id}
                        className="rounded-md border border-slate-200 p-4 space-y-3 bg-white"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <StatusBadge status={finding.classification} />
                              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                                {finding.finding_category.replace(/_/g, ' ')}
                              </span>
                              <StatusBadge status={finding.resolution_status} />
                            </div>
                            <h3 className="text-sm font-semibold text-[#0B1F3A] flex items-center gap-1.5">
                              {finding.classification === 'confirmed_discrepancy' ? (
                                <AlertTriangle size={15} className="text-rose-600 shrink-0" />
                              ) : finding.classification === 'no_issue_detected' ? (
                                <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                              ) : null}
                              <span>{finding.summary}</span>
                            </h3>
                          </div>

                          <div className="text-right font-mono tabular-nums">
                            <div className="text-xs text-slate-500">Potential Impact</div>
                            <div
                              className={`text-sm font-semibold ${
                                finding.potential_impact_cents > 0 ? 'text-rose-700' : 'text-slate-600'
                              }`}
                            >
                              {formatMoney(
                                finding.potential_impact_cents,
                                selectedRun.invoice?.currency ?? 'USD'
                              )}
                            </div>
                          </div>
                        </div>

                        <p className="text-sm text-slate-700 leading-relaxed">{finding.explanation}</p>

                        {finding.line_item && (
                          <div className="rounded bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-600 flex flex-wrap gap-x-5 gap-y-1 font-mono">
                            <span>Container: {finding.line_item.container_number ?? '—'}</span>
                            <span>Charge: {finding.line_item.charge_type}</span>
                            <span>
                              Period: {finding.line_item.period_start ?? '—'} → {finding.line_item.period_end ?? '—'}
                            </span>
                            <span>Qty: {finding.line_item.quantity}</span>
                            <span>
                              Rate: {formatMoney(finding.line_item.unit_rate_cents, selectedRun.invoice?.currency ?? 'USD')}
                            </span>
                          </div>
                        )}

                        {finding.regulatory_rule && (
                          <div className="rounded bg-teal-50/50 border border-teal-200/70 px-3 py-2 text-xs text-slate-700">
                            <span className="font-mono font-semibold text-[#0F766E]">
                              {finding.regulatory_rule.citation}
                            </span>{' '}
                            · {finding.regulatory_rule.title} (Effective {finding.regulatory_rule.effective_date})
                          </div>
                        )}

                        {canWrite && (
                          <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                            <input
                              type="text"
                              value={resolutionNotes[finding.id] ?? ''}
                              onChange={(e) =>
                                setResolutionNotes((prev) => ({ ...prev, [finding.id]: e.target.value }))
                              }
                              placeholder="Optional resolution note for audit log..."
                              className="flex-1 rounded border border-slate-300 px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                            />
                            <div className="flex flex-wrap items-center gap-1.5">
                              {(['acknowledged', 'disputed', 'resolved', 'dismissed'] as FindingResolutionStatus[]).map(
                                (statusOpt) => (
                                  <button
                                    key={statusOpt}
                                    type="button"
                                    disabled={
                                      resolvingId === finding.id || finding.resolution_status === statusOpt
                                    }
                                    onClick={() => void handleResolveFinding(finding.id, statusOpt)}
                                    className="px-2.5 py-1 text-xs font-medium rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 capitalize"
                                  >
                                    {statusOpt}
                                  </button>
                                )
                              )}
                            </div>
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
