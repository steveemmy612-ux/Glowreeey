import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  DollarSign,
  FileCheck2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiRequest, uploadBinaryFile } from '../lib/api';
import type {
  DisputeRecord,
  DocumentRecord,
  InvoiceRecord,
  RecoveryRecord,
  RecoverySummaryMetrics,
  RecoveryType,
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

export function RecoveriesPage() {
  const { activeOrg, activeRole, isDesignPreview } = useAuth();

  const [recoveries, setRecoveries] = useState<RecoveryRecord[]>([]);
  const [summary, setSummary] = useState<RecoverySummaryMetrics | null>(null);
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [disputes, setDisputes] = useState<DisputeRecord[]>([]);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);

  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);

  // Create Recovery Form
  const [invoiceId, setInvoiceId] = useState('');
  const [disputeId, setDisputeId] = useState('');
  const [recoveryType, setRecoveryType] = useState<RecoveryType>('cash_refund');
  const [amountDollars, setAmountDollars] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [note, setNote] = useState('');

  // Verify / Reject Modal state per recovery row
  const [activeVerifyId, setActiveVerifyId] = useState<string | null>(null);
  const [verifyDocId, setVerifyDocId] = useState('');
  const [verifyRef, setVerifyRef] = useState('');
  const [activeRejectId, setActiveRejectId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const [uploadingProof, setUploadingProof] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const canWrite = activeRole === 'owner' || activeRole === 'admin' || activeRole === 'analyst';
  const isAdmin = activeRole === 'owner' || activeRole === 'admin';

  const loadWorkspace = useCallback(async () => {
    if (isDesignPreview) {
      setLoading(false);
      return;
    }
    if (!activeOrg) return;

    setLoading(true);
    setError(null);
    try {
      const [recRes, invRes, dispRes, docRes] = await Promise.all([
        apiRequest<{ recoveries: RecoveryRecord[]; summary: RecoverySummaryMetrics }>(
          '/api/recoveries',
          { organizationId: activeOrg.id }
        ),
        apiRequest<{ invoices: InvoiceRecord[] }>('/api/invoices', { organizationId: activeOrg.id }),
        apiRequest<{ disputes: DisputeRecord[] }>('/api/disputes', { organizationId: activeOrg.id }),
        apiRequest<{ documents: DocumentRecord[] }>('/api/invoices/documents', {
          organizationId: activeOrg.id,
        }),
      ]);

      setRecoveries(recRes.recoveries);
      setSummary(recRes.summary);
      const validInvoices = invRes.invoices.filter((i) => i.status !== 'void');
      setInvoices(validInvoices);
      setDisputes(dispRes.disputes);
      setDocuments(docRes.documents);

      setInvoiceId((prev) => {
        if (prev && validInvoices.some((i) => i.id === prev)) return prev;
        return validInvoices[0]?.id ?? '';
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load recoveries workspace.');
    } finally {
      setLoading(false);
    }
  }, [activeOrg, isDesignPreview]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const handleUploadProofPdf = async (file: File) => {
    if (!activeOrg || !canWrite) return;
    setError(null);
    setUploadingProof(true);
    try {
      const res = await uploadBinaryFile<{ document: DocumentRecord }>(
        '/api/recoveries/documents/upload',
        file,
        { organizationId: activeOrg.id }
      );
      setDocuments((prev) => [res.document, ...prev]);
      setVerifyDocId(res.document.id);
      setSuccess(`Supporting document "${res.document.original_filename}" uploaded to private organization storage.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload supporting PDF.');
    } finally {
      setUploadingProof(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !canWrite) return;
    setError(null);
    setSuccess(null);

    const parsedAmount = Number(amountDollars);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError('Recovery amount must be greater than zero.');
      return;
    }

    const inv = invoices.find((i) => i.id === invoiceId);
    setBusyAction('create');
    try {
      await apiRequest('/api/recoveries', {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({
          invoice_id: invoiceId,
          dispute_id: disputeId || null,
          recovery_type: recoveryType,
          amount_cents: Math.round(parsedAmount * 100),
          currency: inv?.currency ?? 'USD',
          reference_number: referenceNumber.trim() || null,
          note: note.trim() || null,
        }),
      });
      setShowCreate(false);
      setAmountDollars('');
      setReferenceNumber('');
      setNote('');
      setDisputeId('');
      setSuccess(
        'Recovery logged in pending verification state. It will count toward verified totals only after admin document verification.'
      );
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create recovery record.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !activeVerifyId || !isAdmin) return;
    setError(null);
    setSuccess(null);
    setBusyAction('verify');
    try {
      await apiRequest(`/api/recoveries/${activeVerifyId}/verify`, {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({
          verification_document_id: verifyDocId,
          reference_number: verifyRef.trim(),
        }),
      });
      setActiveVerifyId(null);
      setVerifyDocId('');
      setVerifyRef('');
      setSuccess('Recovery verified and included in realized financial totals.');
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to verify recovery.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !activeRejectId || !isAdmin) return;
    setError(null);
    setSuccess(null);
    setBusyAction('reject');
    try {
      await apiRequest(`/api/recoveries/${activeRejectId}/reject`, {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({ reason: rejectReason.trim() }),
      });
      setActiveRejectId(null);
      setRejectReason('');
      setSuccess('Recovery marked rejected and excluded from totals.');
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reject recovery.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeletePending = async (id: string) => {
    if (!activeOrg || !isAdmin) return;
    setError(null);
    try {
      await apiRequest(`/api/recoveries/${id}`, {
        method: 'DELETE',
        organizationId: activeOrg.id,
      });
      setSuccess('Unverified recovery removed.');
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete recovery.');
    }
  };

  const linkedDisputesForSelectedInvoice = disputes.filter((d) => d.invoice_id === invoiceId);

  if (isDesignPreview) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-700">
        Financial recovery verification and document-backed ledger totals require a live Supabase organization workspace.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#0B1F3A] tracking-tight">Financial Recoveries</h1>
          <p className="text-sm text-slate-500 mt-1">
            Track cash refunds separately from credit memos, waivers, and mitigation savings — verified only with supporting proof
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
          >
            <RefreshCw size={15} />
            <span>Refresh</span>
          </button>
          {canWrite && (
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded-md whitespace-nowrap"
            >
              <Plus size={15} />
              <span>{showCreate ? 'Close Form' : 'Record Recovery'}</span>
            </button>
          )}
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

      {/* Financial Summary Cards */}
      {summary && (
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="text-xs font-medium text-slate-500">Verified Cash Refunds</div>
            <div className="mt-2 text-2xl font-semibold text-emerald-700 font-mono tabular-nums">
              {formatMoney(summary.verifiedCashCents)}
            </div>
            <div className="mt-1 text-xs text-slate-500">Hard cash returned via ACH / check / wire</div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="text-xs font-medium text-slate-500">Verified Credits, Waivers &amp; Mitigation</div>
            <div className="mt-2 text-2xl font-semibold text-[#0F766E] font-mono tabular-nums">
              {formatMoney(summary.verifiedNonCashCents)}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              Non-cash invoice reductions ({formatMoney(summary.verifiedCreditMemoCents)} credits ·{' '}
              {formatMoney(summary.verifiedWaiverCents + summary.verifiedMitigationCents)} waivers/mitigation)
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="text-xs font-medium text-slate-500">Total Verified Realized Value</div>
            <div className="mt-2 text-2xl font-semibold text-[#0B1F3A] font-mono tabular-nums">
              {formatMoney(summary.verifiedTotalCents)}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {summary.verifiedCount} verified recovery record(s)
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="text-xs font-medium text-slate-500">Pending Verification (Excluded)</div>
            <div className="mt-2 text-2xl font-semibold text-amber-700 font-mono tabular-nums">
              {formatMoney(summary.pendingCents)}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {summary.pendingCount} pending · {summary.rejectedCount} rejected (never counted)
            </div>
          </div>
        </section>
      )}

      {/* Create Pending Recovery Form */}
      {showCreate && canWrite && (
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="border-b border-slate-200 pb-3">
            <h2 className="text-base font-semibold text-[#0B1F3A]">Log Pending Financial Recovery</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Recoveries enter in &quot;Pending&quot; status and do not affect financial totals until an owner/admin verifies them with a reference number and supporting document.
            </p>
          </div>

          <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label htmlFor="rec-inv" className="block text-sm font-medium text-slate-700 mb-1.5">
                Invoice *
              </label>
              <select
                id="rec-inv"
                required
                value={invoiceId}
                onChange={(e) => {
                  setInvoiceId(e.target.value);
                  setDisputeId('');
                }}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {invoices.map((inv) => (
                  <option key={inv.id} value={inv.id}>
                    {inv.invoice_number} · {formatMoney(inv.total_amount_cents, inv.currency)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="rec-disp" className="block text-sm font-medium text-slate-700 mb-1.5">
                Linked Dispute (optional)
              </label>
              <select
                id="rec-disp"
                value={disputeId}
                onChange={(e) => setDisputeId(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                <option value="">Direct / Non-dispute recovery</option>
                {linkedDisputesForSelectedInvoice.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.case_number} · {formatMoney(d.claimed_amount_cents)} ({d.status})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="rec-type" className="block text-sm font-medium text-slate-700 mb-1.5">
                Recovery Classification *
              </label>
              <select
                id="rec-type"
                value={recoveryType}
                onChange={(e) => setRecoveryType(e.target.value as RecoveryType)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                <option value="cash_refund">Cash Refund (Wire / ACH / Check)</option>
                <option value="credit_memo">Carrier Credit Memo</option>
                <option value="waiver">Fee Waiver (Cancelled Charge)</option>
                <option value="mitigation">Mitigation Savings (Reduced Rate)</option>
              </select>
            </div>

            <div>
              <label htmlFor="rec-amt" className="block text-sm font-medium text-slate-700 mb-1.5">
                Recovery Amount (USD) *
              </label>
              <input
                id="rec-amt"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amountDollars}
                onChange={(e) => setAmountDollars(e.target.value)}
                placeholder="150.00"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>

            <div>
              <label htmlFor="rec-ref" className="block text-sm font-medium text-slate-700 mb-1.5">
                Credit Memo / Payment Reference (optional while pending)
              </label>
              <input
                id="rec-ref"
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder="CM-2026-4410"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>

            <div>
              <label htmlFor="rec-note" className="block text-sm font-medium text-slate-700 mb-1.5">
                Audit Note (optional)
              </label>
              <input
                id="rec-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Issued after carrier settlement call"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3 flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction === 'create' || !invoiceId}
                className="px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
              >
                {busyAction === 'create' ? 'Recording...' : 'Save Pending Recovery'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Verification Modal Card */}
      {activeVerifyId && isAdmin && (
        <section className="bg-white border-2 border-[#0D9488] rounded-lg p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h2 className="text-base font-semibold text-[#0B1F3A] flex items-center gap-2">
              <ShieldCheck size={17} className="text-[#0D9488]" />
              <span>Verify Recovery with Supporting Evidence</span>
            </h2>
            <button
              type="button"
              onClick={() => setActiveVerifyId(null)}
              className="text-xs text-slate-500 hover:text-slate-900"
            >
              Cancel
            </button>
          </div>

          <form onSubmit={handleVerify} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  Payment / Credit Reference Number *
                </label>
                <input
                  required
                  minLength={2}
                  value={verifyRef}
                  onChange={(e) => setVerifyRef(e.target.value)}
                  placeholder="ACH-2026-9918 or CM-8821"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  Supporting Verification Document (PDF) *
                </label>
                <select
                  required
                  value={verifyDocId}
                  onChange={(e) => setVerifyDocId(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">Select uploaded document...</option>
                  {documents.map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.original_filename} ({new Date(doc.created_at).toLocaleDateString()})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <label className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-[#0B1F3A] bg-slate-100 hover:bg-slate-200 rounded cursor-pointer">
                <Upload size={14} />
                <span>{uploadingProof ? 'Uploading PDF...' : 'Upload New Proof PDF'}</span>
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  disabled={uploadingProof}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleUploadProofPdf(f);
                    e.currentTarget.value = '';
                  }}
                />
              </label>

              <button
                type="submit"
                disabled={busyAction === 'verify' || !verifyDocId || verifyRef.trim().length < 2}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#0D9488] disabled:opacity-50 rounded-md"
              >
                <CheckCircle2 size={15} />
                <span>{busyAction === 'verify' ? 'Verifying...' : 'Confirm Verification'}</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Reject Recovery Card */}
      {activeRejectId && isAdmin && (
        <section className="bg-white border-2 border-rose-300 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-rose-900">Reject Pending Recovery</h2>
            <button
              type="button"
              onClick={() => setActiveRejectId(null)}
              className="text-xs text-slate-500 hover:text-slate-800"
            >
              Cancel
            </button>
          </div>
          <form onSubmit={handleReject} className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              required
              minLength={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Explain why credit/refund claim was denied or unverified..."
              className="flex-1 rounded border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={busyAction === 'reject'}
              className="px-4 py-2 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-md"
            >
              {busyAction === 'reject' ? 'Rejecting...' : 'Confirm Rejection'}
            </button>
          </form>
        </section>
      )}

      {/* Recoveries Ledger Table */}
      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-600">
          Loading recoveries ledger...
        </div>
      ) : recoveries.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-2">
          <DollarSign size={24} className="mx-auto text-slate-400" />
          <p className="text-sm font-medium text-slate-800">No recoveries recorded yet</p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Log carrier refunds, credit memos, fee waivers, or mitigation savings as settlements are confirmed.
          </p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs text-slate-500">
                  <th className="py-3 px-4 font-medium">Type</th>
                  <th className="py-3 px-4 font-medium">Invoice / Dispute</th>
                  <th className="py-3 px-4 font-medium text-right">Amount</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium">Reference &amp; Proof</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recoveries.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-50/60">
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <StatusBadge status={rec.recovery_type} />
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-mono font-medium text-[#0B1F3A]">
                        {rec.invoice?.invoice_number ?? 'Invoice'}
                      </div>
                      <div className="text-xs text-slate-500">
                        {rec.invoice?.carrier?.name ?? '—'}
                        {rec.dispute ? ` · Case ${rec.dispute.case_number}` : ''}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono font-semibold tabular-nums text-[#0B1F3A] whitespace-nowrap">
                      {formatMoney(rec.amount_cents, rec.currency)}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <StatusBadge status={rec.verification_status} />
                      {rec.verified_at && (
                        <div className="text-[11px] text-slate-400 mt-0.5 font-mono">
                          {new Date(rec.verified_at).toLocaleDateString()}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600">
                      <div className="font-mono">{rec.reference_number || 'Pending ref'}</div>
                      {rec.verification_document ? (
                        <div className="inline-flex items-center gap-1 text-[#0F766E] mt-0.5">
                          <FileCheck2 size={12} />
                          <span>{rec.verification_document.original_filename}</span>
                        </div>
                      ) : (
                        <span className="text-slate-400">No verification PDF linked</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      {rec.verification_status === 'pending' && isAdmin && (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setActiveVerifyId(rec.id);
                              setVerifyDocId(rec.verification_document_id ?? '');
                              setVerifyRef(rec.reference_number ?? '');
                              setActiveRejectId(null);
                            }}
                            className="px-2.5 py-1 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D9488] rounded"
                          >
                            Verify
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveRejectId(rec.id);
                              setRejectReason('');
                              setActiveVerifyId(null);
                            }}
                            className="p-1.5 text-rose-700 hover:bg-rose-50 rounded"
                            aria-label="Reject recovery"
                          >
                            <XCircle size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeletePending(rec.id)}
                            className="p-1.5 text-slate-400 hover:text-rose-700 rounded"
                            aria-label="Delete pending recovery"
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      )}
                      {rec.verification_status === 'rejected' && isAdmin && (
                        <button
                          type="button"
                          onClick={() => void handleDeletePending(rec.id)}
                          className="p-1.5 text-slate-400 hover:text-rose-700 rounded"
                          aria-label="Delete rejected recovery"
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                      {rec.verification_status === 'verified' && (
                        <span className="text-xs text-emerald-700 font-medium">Locked</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
