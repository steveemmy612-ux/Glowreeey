import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  FilePlus2,
  Lock,
  MessageSquarePlus,
  Paperclip,
  Plus,
  RefreshCw,
  Scale,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiRequest } from '../lib/api';
import type {
  AuditFindingRecord,
  AuditRunRecord,
  DisputeEventRecord,
  DisputeEvidenceRecord,
  DisputeRecord,
  DocumentRecord,
  InvoiceRecord,
} from '../types/domain';

function formatMoney(cents: number | null | undefined, currency = 'USD'): string {
  if (cents === null || cents === undefined) return '—';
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

export function DisputesPage() {
  const { activeOrg, activeRole, isDesignPreview } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const [disputes, setDisputes] = useState<DisputeRecord[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [auditRuns, setAuditRuns] = useState<AuditRunRecord[]>([]);

  const [selectedDisputeId, setSelectedDisputeId] = useState<string | null>(searchParams.get('id'));
  const [selectedDispute, setSelectedDispute] = useState<DisputeRecord | null>(null);
  const [evidence, setEvidence] = useState<DisputeEvidenceRecord[]>([]);
  const [events, setEvents] = useState<DisputeEventRecord[]>([]);

  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(Boolean(searchParams.get('invoiceId')));

  // Create Draft Form
  const [newInvoiceId, setNewInvoiceId] = useState(searchParams.get('invoiceId') ?? '');
  const [recipientName, setRecipientName] = useState('');
  const [recipientEmail, setRecipientEmail] = useState('');
  const [subject, setSubject] = useState('');
  const [claimedDollars, setClaimedDollars] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [selectedFindingIds, setSelectedFindingIds] = useState<string[]>(() => {
    const raw = searchParams.get('findingIds');
    return raw ? raw.split(',').filter(Boolean) : [];
  });
  const [invoiceFindings, setInvoiceFindings] = useState<AuditFindingRecord[]>([]);

  // Draft Editor Form
  const [editRecipientName, setEditRecipientName] = useState('');
  const [editRecipientEmail, setEditRecipientEmail] = useState('');
  const [editSubject, setEditSubject] = useState('');
  const [editClaimedDollars, setEditClaimedDollars] = useState('');
  const [editBody, setEditBody] = useState('');

  // Submit & Evidence & Correspondence Forms
  const [submitMethod, setSubmitMethod] = useState<'carrier_portal' | 'billing_email' | 'edi_dispute_desk' | 'other'>('billing_email');
  const [submitRef, setSubmitRef] = useState('');
  const [submitNote, setSubmitNote] = useState('');

  const [attachDocId, setAttachDocId] = useState('');
  const [attachNote, setAttachNote] = useState('');
  const [newEventType, setNewEventType] = useState<'carrier_response' | 'correspondence' | 'escalation' | 'internal_note'>('carrier_response');
  const [newEventDesc, setNewEventDesc] = useState('');
  const [nextStatus, setNextStatus] = useState<'in_review' | 'settled' | 'rejected' | 'closed' | 'cancelled'>('in_review');
  const [statusNote, setStatusNote] = useState('');

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const canWrite = activeRole === 'owner' || activeRole === 'admin' || activeRole === 'analyst';
  const isAdmin = activeRole === 'owner' || activeRole === 'admin';

  const loadDisputeDetail = useCallback(
    async (id: string) => {
      if (!activeOrg || isDesignPreview) return;
      setDetailLoading(true);
      try {
        const res = await apiRequest<{
          dispute: DisputeRecord;
          evidence: DisputeEvidenceRecord[];
          events: DisputeEventRecord[];
        }>(`/api/disputes/${id}`, { organizationId: activeOrg.id });

        setSelectedDispute(res.dispute);
        setEvidence(res.evidence);
        setEvents(res.events);
        setEditRecipientName(res.dispute.recipient_name);
        setEditRecipientEmail(res.dispute.recipient_email ?? '');
        setEditSubject(res.dispute.subject);
        setEditClaimedDollars((res.dispute.claimed_amount_cents / 100).toFixed(2));
        setEditBody(res.dispute.draft_body);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to load dispute packet.');
      } finally {
        setDetailLoading(false);
      }
    },
    [activeOrg, isDesignPreview]
  );

  const loadWorkspace = useCallback(async () => {
    if (isDesignPreview) {
      setLoading(false);
      return;
    }
    if (!activeOrg) return;

    setLoading(true);
    setError(null);
    try {
      const [dispRes, invRes, docRes, runsRes] = await Promise.all([
        apiRequest<{ disputes: DisputeRecord[] }>('/api/disputes', { organizationId: activeOrg.id }),
        apiRequest<{ invoices: InvoiceRecord[] }>('/api/invoices', { organizationId: activeOrg.id }),
        apiRequest<{ documents: DocumentRecord[] }>('/api/invoices/documents', { organizationId: activeOrg.id }),
        apiRequest<{ auditRuns: AuditRunRecord[] }>('/api/audits/runs', { organizationId: activeOrg.id }),
      ]);

      setDisputes(dispRes.disputes);
      const validInvoices = invRes.invoices.filter((i) => i.status !== 'void');
      setInvoices(validInvoices);
      setDocuments(docRes.documents);
      setAuditRuns(runsRes.auditRuns);

      setNewInvoiceId((prev) => {
        if (prev && validInvoices.some((i) => i.id === prev)) return prev;
        return validInvoices[0]?.id ?? '';
      });

      const targetId =
        selectedDisputeId && dispRes.disputes.some((d) => d.id === selectedDisputeId)
          ? selectedDisputeId
          : dispRes.disputes[0]?.id ?? null;

      if (targetId) {
        setSelectedDisputeId(targetId);
        await loadDisputeDetail(targetId);
      } else {
        setSelectedDisputeId(null);
        setSelectedDispute(null);
        setEvidence([]);
        setEvents([]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load disputes workspace.');
    } finally {
      setLoading(false);
    }
  }, [activeOrg, isDesignPreview, loadDisputeDetail, selectedDisputeId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  // Pre-populate draft correspondence when selecting an invoice/audit run in Create modal
  useEffect(() => {
    if (!activeOrg || !showCreateForm || !newInvoiceId || isDesignPreview) return;
    const inv = invoices.find((i) => i.id === newInvoiceId);
    if (!inv) return;

    const latestRun =
      auditRuns.find((r) => r.id === searchParams.get('runId') && r.invoice_id === newInvoiceId) ??
      auditRuns.find((r) => r.invoice_id === newInvoiceId);

    if (!latestRun) {
      setInvoiceFindings([]);
      setRecipientName(inv.carrier ? `${inv.carrier.name} Billing Disputes` : '');
      setSubject(`Fee Mitigation & Billing Review Request — Invoice ${inv.invoice_number}`);
      return;
    }

    apiRequest<{ auditRun: AuditRunRecord; findings: AuditFindingRecord[] }>(
      `/api/audits/runs/${latestRun.id}`,
      { organizationId: activeOrg.id }
    )
      .then((res) => {
        setInvoiceFindings(res.findings);
        const paramIds = searchParams.get('findingIds')?.split(',').filter(Boolean) ?? [];
        const preselected =
          paramIds.length > 0
            ? res.findings.filter((f) => paramIds.includes(f.id))
            : res.findings.filter((f) => f.potential_impact_cents > 0);

        setSelectedFindingIds(preselected.map((f) => f.id));
        const totalImpact = preselected.reduce((sum, f) => sum + f.potential_impact_cents, 0);

        setRecipientName((prev) => prev || (inv.carrier ? `${inv.carrier.name} Billing Disputes` : 'Carrier Billing Department'));
        setSubject(
          `Request for Fee Mitigation / Refund Review — Invoice ${inv.invoice_number}`
        );
        setClaimedDollars((totalImpact / 100).toFixed(2));

        const lines = preselected.map((f, idx) => {
          const rulePart = f.regulatory_rule ? ` (${f.regulatory_rule.citation})` : '';
          return `${idx + 1}. ${f.summary}${rulePart}: ${f.explanation} Quantified disputed amount: ${formatMoney(f.potential_impact_cents, inv.currency)}.`;
        });
        setDraftBody(
          [
            `To: ${inv.carrier?.name ?? 'Carrier Billing Team'}`,
            `Re: Invoice ${inv.invoice_number}${inv.shipment?.bill_of_lading_number ? ` · B/L ${inv.shipment.bill_of_lading_number}` : ''}`,
            '',
            `We respectfully request a billing review and fee mitigation/refund in the amount of ${formatMoney(totalImpact, inv.currency)} for the specific itemized discrepancies documented below:`,
            '',
            ...(lines.length > 0
              ? lines
              : ['1. [Specify billing discrepancy, container number, and supporting evidence dates]']),
            '',
            'Supporting container availability/free-time documentation and invoice records are attached to this packet for your review.',
            '',
            `Respectfully submitted,\n${activeOrg.name}`,
          ].join('\n')
        );
      })
      .catch(() => {
        // Ignore lookup error
      });
  }, [activeOrg, auditRuns, invoices, isDesignPreview, newInvoiceId, searchParams, showCreateForm]);

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !canWrite) return;
    setError(null);
    setSuccess(null);

    const parsedAmount = Number(claimedDollars);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      setError('Claimed amount must be a valid non-negative dollar figure.');
      return;
    }

    setBusyAction('create');
    try {
      const res = await apiRequest<{ dispute: DisputeRecord }>('/api/disputes', {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({
          invoice_id: newInvoiceId,
          recipient_name: recipientName.trim(),
          recipient_email: recipientEmail.trim() || null,
          subject: subject.trim(),
          draft_body: draftBody.trim(),
          claimed_amount_cents: Math.round(parsedAmount * 100),
          finding_ids: selectedFindingIds,
        }),
      });
      setShowCreateForm(false);
      setSearchParams({ id: res.dispute.id });
      setSelectedDisputeId(res.dispute.id);
      setSuccess(`Dispute draft ${res.dispute.case_number} created and awaiting explicit review & approval.`);
      await loadWorkspace();
      await loadDisputeDetail(res.dispute.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create dispute draft.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !selectedDispute || !canWrite) return;
    setError(null);
    setSuccess(null);

    const parsedAmount = Number(editClaimedDollars);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      setError('Claimed amount must be valid.');
      return;
    }

    setBusyAction('save');
    try {
      await apiRequest(`/api/disputes/${selectedDispute.id}`, {
        method: 'PATCH',
        organizationId: activeOrg.id,
        body: JSON.stringify({
          recipient_name: editRecipientName.trim(),
          recipient_email: editRecipientEmail.trim() || null,
          subject: editSubject.trim(),
          draft_body: editBody.trim(),
          claimed_amount_cents: Math.round(parsedAmount * 100),
        }),
      });
      setSuccess('Dispute draft changes saved.');
      await loadWorkspace();
      await loadDisputeDetail(selectedDispute.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save dispute draft.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleApprove = async () => {
    if (!activeOrg || !selectedDispute || !isAdmin) return;
    setError(null);
    setSuccess(null);
    setBusyAction('approve');
    try {
      await apiRequest(`/api/disputes/${selectedDispute.id}/approve`, {
        method: 'POST',
        organizationId: activeOrg.id,
      });
      setSuccess(`Dispute ${selectedDispute.case_number} approved for controlled submission.`);
      await loadWorkspace();
      await loadDisputeDetail(selectedDispute.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to approve dispute.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSubmitDispute = async () => {
    if (!activeOrg || !selectedDispute || !canWrite) return;
    setError(null);
    setSuccess(null);
    setBusyAction('submit');
    try {
      await apiRequest(`/api/disputes/${selectedDispute.id}/submit`, {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({
          submission_method: submitMethod,
          external_reference: submitRef.trim() || null,
          submission_note: submitNote.trim() || null,
        }),
      });
      setSubmitRef('');
      setSubmitNote('');
      setSuccess(`Dispute ${selectedDispute.case_number} finalized with an immutable submission snapshot.`);
      await loadWorkspace();
      await loadDisputeDetail(selectedDispute.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to submit dispute.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAttachEvidence = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !selectedDispute || !canWrite) return;
    setError(null);
    setSuccess(null);
    setBusyAction('evidence');
    try {
      await apiRequest(`/api/disputes/${selectedDispute.id}/evidence`, {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({
          document_id: attachDocId || null,
          note: attachNote.trim() || null,
        }),
      });
      setAttachDocId('');
      setAttachNote('');
      setSuccess('Evidence linked to dispute packet.');
      await loadDisputeDetail(selectedDispute.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to attach evidence.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteEvidence = async (evidenceId: string) => {
    if (!activeOrg || !selectedDispute || !isAdmin) return;
    setError(null);
    try {
      await apiRequest(`/api/disputes/${selectedDispute.id}/evidence/${evidenceId}`, {
        method: 'DELETE',
        organizationId: activeOrg.id,
      });
      await loadDisputeDetail(selectedDispute.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove evidence link.');
    }
  };

  const handleAppendEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !selectedDispute || !canWrite) return;
    setError(null);
    setBusyAction('event');
    try {
      await apiRequest(`/api/disputes/${selectedDispute.id}/events`, {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({
          event_type: newEventType,
          description: newEventDesc.trim(),
        }),
      });
      setNewEventDesc('');
      setSuccess('Correspondence / carrier response logged to timeline.');
      await loadDisputeDetail(selectedDispute.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to record correspondence event.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUpdateStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !selectedDispute || !canWrite) return;
    setError(null);
    setBusyAction('status');
    try {
      await apiRequest(`/api/disputes/${selectedDispute.id}/status`, {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({
          status: nextStatus,
          note: statusNote.trim() || null,
        }),
      });
      setStatusNote('');
      setSuccess(`Dispute status updated to ${nextStatus.replace(/_/g, ' ')}.`);
      await loadWorkspace();
      await loadDisputeDetail(selectedDispute.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update dispute status.');
    } finally {
      setBusyAction(null);
    }
  };

  const isLockedSnapshot = Boolean(
    selectedDispute &&
      ['submitted', 'in_review', 'settled', 'rejected', 'closed'].includes(selectedDispute.status)
  );

  const selectedCreateTotal = useMemo(() => {
    return invoiceFindings
      .filter((f) => selectedFindingIds.includes(f.id))
      .reduce((sum, f) => sum + f.potential_impact_cents, 0);
  }, [invoiceFindings, selectedFindingIds]);

  if (isDesignPreview) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-700">
        Evidence-backed disputes require live Supabase authentication and organization records.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#0B1F3A] tracking-tight">Dispute Packets & Correspondence</h1>
          <p className="text-sm text-slate-500 mt-1">
            Editable evidence-backed carrier fee mitigation requests with mandatory approval and immutable submission snapshots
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
              onClick={() => setShowCreateForm((v) => !v)}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded-md whitespace-nowrap"
            >
              <Plus size={15} />
              <span>{showCreateForm ? 'Close Draft Form' : 'New Dispute Draft'}</span>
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

      {/* Create Dispute Draft Form */}
      {showCreateForm && canWrite && (
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div>
              <h2 className="text-base font-semibold text-[#0B1F3A]">Create New Dispute Draft</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                All disputes start in draft status and require explicit admin/owner approval before submission. Outcomes are never guaranteed automatically.
              </p>
            </div>
          </div>

          <form onSubmit={handleCreateDraft} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="disp-inv" className="block text-sm font-medium text-slate-700 mb-1.5">
                  Invoice *
                </label>
                <select
                  id="disp-inv"
                  required
                  value={newInvoiceId}
                  onChange={(e) => setNewInvoiceId(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  {invoices.map((inv) => (
                    <option key={inv.id} value={inv.id}>
                      {inv.invoice_number} · {inv.carrier?.scac ?? '—'} ·{' '}
                      {formatMoney(inv.total_amount_cents, inv.currency)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="disp-claimed" className="block text-sm font-medium text-slate-700 mb-1.5">
                  Claimed Disputed Amount (USD) *
                </label>
                <input
                  id="disp-claimed"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={claimedDollars}
                  onChange={(e) => setClaimedDollars(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>

              <div>
                <label htmlFor="disp-recip" className="block text-sm font-medium text-slate-700 mb-1.5">
                  Recipient / Carrier Desk *
                </label>
                <input
                  id="disp-recip"
                  required
                  value={recipientName}
                  onChange={(e) => setRecipientName(e.target.value)}
                  placeholder="Maersk Billing Disputes Desk"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="disp-email" className="block text-sm font-medium text-slate-700 mb-1.5">
                  Recipient Email
                </label>
                <input
                  id="disp-email"
                  type="email"
                  value={recipientEmail}
                  onChange={(e) => setRecipientEmail(e.target.value)}
                  placeholder="disputes@carrier.example"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            {invoiceFindings.length > 0 && (
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs font-medium text-slate-700">
                  <span>Include Audit Findings as Linked Evidence</span>
                  <span className="font-mono text-[#0F766E]">
                    Selected Total: {formatMoney(selectedCreateTotal)}
                  </span>
                </div>
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {invoiceFindings.map((f) => {
                    const checked = selectedFindingIds.includes(f.id);
                    return (
                      <label key={f.id} className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...selectedFindingIds, f.id]
                              : selectedFindingIds.filter((id) => id !== f.id);
                            setSelectedFindingIds(next);
                          }}
                          className="mt-0.5"
                        />
                        <span>
                          <strong>{f.summary}</strong> ({formatMoney(f.potential_impact_cents)})
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <label htmlFor="disp-subj" className="block text-sm font-medium text-slate-700 mb-1.5">
                Subject Line *
              </label>
              <input
                id="disp-subj"
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label htmlFor="disp-body" className="block text-sm font-medium text-slate-700 mb-1.5">
                Dispute Correspondence Draft *
              </label>
              <textarea
                id="disp-body"
                required
                rows={8}
                value={draftBody}
                onChange={(e) => setDraftBody(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono leading-relaxed"
              />
            </div>

            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction === 'create'}
                className="px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
              >
                {busyAction === 'create' ? 'Creating Draft...' : 'Save Dispute Draft'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Split Workspace */}
      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-600">
          Loading disputes and evidence packets...
        </div>
      ) : disputes.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-2">
          <Scale size={24} className="mx-auto text-slate-400" />
          <p className="text-sm font-medium text-slate-800">No disputes drafted yet</p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Audit an invoice first or click &quot;New Dispute Draft&quot; to prepare an evidence-backed fee mitigation request.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Case List */}
          <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden self-start">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0B1F3A]">Dispute Cases</h2>
              <span className="text-xs text-slate-500">{disputes.length}</span>
            </div>
            <div className="divide-y divide-slate-100 max-h-[680px] overflow-y-auto">
              {disputes.map((d) => {
                const active = d.id === selectedDisputeId;
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => {
                      setSelectedDisputeId(d.id);
                      setSearchParams({ id: d.id });
                      void loadDisputeDetail(d.id);
                    }}
                    className={`w-full text-left px-4 py-3.5 transition-colors ${
                      active ? 'bg-teal-50/70 border-l-2 border-l-[#0D9488]' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-[#0B1F3A] truncate">
                        {d.case_number}
                      </span>
                      <StatusBadge status={d.status} />
                    </div>
                    <div className="mt-1 text-sm font-medium text-slate-800 truncate">{d.subject}</div>
                    <div className="mt-1 flex items-center justify-between text-xs text-slate-500 tabular-nums">
                      <span>{d.invoice?.invoice_number ?? 'Invoice'}</span>
                      <span className="font-mono font-medium text-slate-800">
                        {formatMoney(d.claimed_amount_cents, d.invoice?.currency ?? 'USD')}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Selected Case Detail */}
          <div className="lg:col-span-8 space-y-5">
            {detailLoading || !selectedDispute ? (
              <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-600">
                Loading dispute case details...
              </div>
            ) : (
              <>
                {/* Case Header & Approval / Submission Gates */}
                <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-lg font-semibold text-[#0B1F3A] font-mono">
                          {selectedDispute.case_number}
                        </h2>
                        <StatusBadge status={selectedDispute.status} />
                        {isLockedSnapshot && (
                          <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                            <Lock size={12} /> Submitted Snapshot Locked
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 mt-1">
                        Invoice <span className="font-mono text-slate-700">{selectedDispute.invoice?.invoice_number}</span> ·{' '}
                        {selectedDispute.invoice?.carrier?.name ?? 'Carrier Unlinked'} · Claimed:{' '}
                        <span className="font-mono font-semibold text-[#0B1F3A]">
                          {formatMoney(
                            selectedDispute.submitted_amount_cents ?? selectedDispute.claimed_amount_cents,
                            selectedDispute.invoice?.currency ?? 'USD'
                          )}
                        </span>
                      </p>
                    </div>

                    {/* Controlled Approval / Submission Controls */}
                    <div className="flex flex-wrap items-center gap-2">
                      {selectedDispute.status === 'draft' && isAdmin && (
                        <button
                          type="button"
                          disabled={busyAction === 'approve'}
                          onClick={() => void handleApprove()}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0F766E] hover:bg-[#0D9488] disabled:opacity-50 rounded-md"
                        >
                          <ShieldCheck size={14} />
                          <span>{busyAction === 'approve' ? 'Approving...' : 'Approve for Submission'}</span>
                        </button>
                      )}
                      {selectedDispute.status === 'draft' && !isAdmin && (
                        <span className="text-xs text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded">
                          Awaiting Owner/Admin approval before submission
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Controlled Submission Panel when Approved */}
                  {selectedDispute.status === 'approved' && canWrite && (
                    <div className="rounded-md border border-teal-200 bg-teal-50/60 p-4 space-y-3">
                      <div className="flex items-center gap-2 text-sm font-semibold text-[#0B1F3A]">
                        <CheckCircle2 size={16} className="text-[#0F766E]" />
                        <span>Approved · Ready to Record Controlled Submission</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <select
                          aria-label="Submission Channel"
                          value={submitMethod}
                          onChange={(e) => setSubmitMethod(e.target.value as typeof submitMethod)}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        >
                          <option value="billing_email">Carrier Billing Email</option>
                          <option value="carrier_portal">Carrier / Terminal Portal</option>
                          <option value="edi_dispute_desk">EDI Dispute Desk</option>
                          <option value="other">Other Channel</option>
                        </select>
                        <input
                          type="text"
                          value={submitRef}
                          onChange={(e) => setSubmitRef(e.target.value)}
                          placeholder="Ticket / Portal Confirmation Ref"
                          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="text"
                          value={submitNote}
                          onChange={(e) => setSubmitNote(e.target.value)}
                          placeholder="Optional dispatch note"
                          className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={busyAction === 'submit'}
                          onClick={() => void handleSubmitDispute()}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
                        >
                          <Send size={14} />
                          <span>{busyAction === 'submit' ? 'Locking Snapshot...' : 'Confirm & Record Submission'}</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Draft Editor OR Immutable Snapshot View */}
                  {selectedDispute.status === 'draft' && canWrite ? (
                    <form onSubmit={handleSaveDraft} className="space-y-3.5">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">Recipient</label>
                          <input
                            required
                            value={editRecipientName}
                            onChange={(e) => setEditRecipientName(e.target.value)}
                            className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">Recipient Email</label>
                          <input
                            type="email"
                            value={editRecipientEmail}
                            onChange={(e) => setEditRecipientEmail(e.target.value)}
                            className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">Claimed (USD)</label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            required
                            value={editClaimedDollars}
                            onChange={(e) => setEditClaimedDollars(e.target.value)}
                            className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm font-mono"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">Subject</label>
                        <input
                          required
                          value={editSubject}
                          onChange={(e) => setEditSubject(e.target.value)}
                          className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">Dispute Body</label>
                        <textarea
                          rows={7}
                          required
                          value={editBody}
                          onChange={(e) => setEditBody(e.target.value)}
                          className="w-full rounded border border-slate-300 px-3 py-2 text-sm font-mono leading-relaxed"
                        />
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={busyAction === 'save'}
                          className="px-4 py-2 text-xs font-semibold text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
                        >
                          {busyAction === 'save' ? 'Saving...' : 'Save Draft Changes'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="space-y-3 text-sm">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 border border-slate-200 rounded p-3">
                        <div>
                          <span className="text-slate-500">Recipient:</span>{' '}
                          <span className="font-medium text-slate-900">
                            {selectedDispute.recipient_name}
                            {selectedDispute.recipient_email ? ` (${selectedDispute.recipient_email})` : ''}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500">Submitted At:</span>{' '}
                          <span className="font-mono text-slate-900">
                            {selectedDispute.submitted_at
                              ? new Date(selectedDispute.submitted_at).toLocaleString()
                              : 'Approved (Pending Submission)'}
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-xs font-medium text-slate-500 mb-1">Subject</div>
                        <div className="font-medium text-[#0B1F3A]">
                          {selectedDispute.submitted_subject ?? selectedDispute.subject}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs font-medium text-slate-500 mb-1">Correspondence Packet</div>
                        <pre className="whitespace-pre-wrap rounded border border-slate-200 bg-slate-50 p-3.5 text-xs font-mono text-slate-800 leading-relaxed">
                          {selectedDispute.submitted_body ?? selectedDispute.draft_body}
                        </pre>
                      </div>
                    </div>
                  )}

                  {/* Status Transitions after Approval/Submission */}
                  {canWrite && selectedDispute.status !== 'closed' && selectedDispute.status !== 'cancelled' && (
                    <form
                      onSubmit={handleUpdateStatus}
                      className="pt-3 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center gap-2.5"
                    >
                      <select
                        aria-label="Update Dispute Status"
                        value={nextStatus}
                        onChange={(e) => setNextStatus(e.target.value as typeof nextStatus)}
                        className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      >
                        {isLockedSnapshot ? (
                          <>
                            <option value="in_review">Mark Carrier Review</option>
                            <option value="settled">Mark Settled</option>
                            <option value="rejected">Mark Rejected</option>
                            <option value="closed">Mark Closed</option>
                          </>
                        ) : (
                          isAdmin && <option value="cancelled">Cancel Draft / Approved Dispute</option>
                        )}
                      </select>
                      <input
                        type="text"
                        value={statusNote}
                        onChange={(e) => setStatusNote(e.target.value)}
                        placeholder="Optional status transition note..."
                        className="flex-1 rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={busyAction === 'status'}
                        className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 whitespace-nowrap"
                      >
                        {busyAction === 'status' ? 'Updating...' : 'Update Status'}
                      </button>
                    </form>
                  )}
                </section>

                {/* Attached Evidence Section */}
                <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                  <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                    <h3 className="text-sm font-semibold text-[#0B1F3A] flex items-center gap-2">
                      <Paperclip size={15} className="text-[#0D9488]" />
                      <span>Evidence Packet ({evidence.length})</span>
                    </h3>
                  </div>

                  {evidence.length === 0 ? (
                    <p className="text-xs text-slate-500">No documents or findings attached yet.</p>
                  ) : (
                    <ul className="divide-y divide-slate-100">
                      {evidence.map((ev) => (
                        <li key={ev.id} className="py-2.5 flex items-start justify-between gap-3 text-xs">
                          <div className="space-y-0.5">
                            {ev.document && (
                              <div className="font-medium text-[#0B1F3A] flex items-center gap-1.5">
                                <FilePlus2 size={13} className="text-[#0F766E]" />
                                <span>Document: {ev.document.original_filename}</span>
                              </div>
                            )}
                            {ev.finding && (
                              <div className="font-medium text-[#0B1F3A]">
                                Audit Finding: {ev.finding.summary} ({formatMoney(ev.finding.potential_impact_cents)})
                              </div>
                            )}
                            {ev.note && <div className="text-slate-500">{ev.note}</div>}
                          </div>
                          {!isLockedSnapshot && isAdmin && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteEvidence(ev.id)}
                              className="p-1 text-slate-400 hover:text-rose-700"
                              aria-label="Remove evidence"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}

                  {!isLockedSnapshot && canWrite && (
                    <form onSubmit={handleAttachEvidence} className="pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                      <select
                        value={attachDocId}
                        onChange={(e) => setAttachDocId(e.target.value)}
                        className="sm:col-span-5 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <option value="">Attach organization PDF document (optional)...</option>
                        {documents.map((doc) => (
                          <option key={doc.id} value={doc.id}>
                            {doc.original_filename}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={attachNote}
                        onChange={(e) => setAttachNote(e.target.value)}
                        placeholder="Evidence description or note..."
                        className="sm:col-span-5 rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={busyAction === 'evidence' || (!attachDocId && !attachNote.trim())}
                        className="sm:col-span-2 px-3 py-1.5 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D9488] disabled:opacity-50 rounded"
                      >
                        Attach
                      </button>
                    </form>
                  )}
                </section>

                {/* Append-Only Correspondence & Timeline */}
                <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                  <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                    <h3 className="text-sm font-semibold text-[#0B1F3A] flex items-center gap-2">
                      <MessageSquarePlus size={15} className="text-[#0D9488]" />
                      <span>Append-Only Dispute Timeline & Carrier Responses</span>
                    </h3>
                  </div>

                  {canWrite && (
                    <form onSubmit={handleAppendEvent} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                      <select
                        value={newEventType}
                        onChange={(e) => setNewEventType(e.target.value as typeof newEventType)}
                        className="sm:col-span-3 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <option value="carrier_response">Carrier Response</option>
                        <option value="correspondence">Outbound Follow-Up</option>
                        <option value="escalation">FMC / Mgmt Escalation</option>
                        <option value="internal_note">Internal Note</option>
                      </select>
                      <input
                        type="text"
                        required
                        value={newEventDesc}
                        onChange={(e) => setNewEventDesc(e.target.value)}
                        placeholder="Log carrier response details, credit offer, or correspondence summary..."
                        className="sm:col-span-7 rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={busyAction === 'event'}
                        className="sm:col-span-2 px-3 py-1.5 text-xs font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded"
                      >
                        Log Event
                      </button>
                    </form>
                  )}

                  {events.length === 0 ? (
                    <p className="text-xs text-slate-500">No events recorded yet.</p>
                  ) : (
                    <ol className="space-y-2.5">
                      {events.map((ev) => (
                        <li key={ev.id} className="rounded border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs space-y-1">
                          <div className="flex items-center justify-between text-slate-500">
                            <span className="font-semibold uppercase tracking-wide text-[#0B1F3A]">
                              {ev.event_type.replace(/_/g, ' ')}
                            </span>
                            <span className="font-mono">
                              {ev.actor?.full_name || ev.actor?.email || 'System'} ·{' '}
                              {new Date(ev.created_at).toLocaleString()}
                            </span>
                          </div>
                          <p className="text-slate-700 leading-relaxed">{ev.description}</p>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
