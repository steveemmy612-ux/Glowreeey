import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Calculator,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiRequest, uploadBinaryFile } from '../lib/api';
import type {
  Carrier,
  DocumentRecord,
  InvoiceAuditLog,
  InvoiceExtractionSummary,
  InvoiceLineItem,
  InvoiceRecord,
  InvoiceStatus,
  Shipment,
} from '../types/domain';

type TabMode = 'invoices' | 'documents';

interface InvoiceHeaderFormState {
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  currency: string;
  carrier_id: string;
  shipment_id: string;
  subtotal_dollars: string;
  total_dollars: string;
}

interface LineItemFormState {
  container_number: string;
  charge_type: string;
  description: string;
  period_start: string;
  period_end: string;
  quantity: string;
  unit_rate_dollars: string;
}

interface ManualFromDocState {
  document: DocumentRecord;
  extraction: InvoiceExtractionSummary | null;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  currency: string;
  carrier_id: string;
  shipment_id: string;
  subtotal_dollars: string;
  total_dollars: string;
  message: string;
}

const EMPTY_LINE_ITEM: LineItemFormState = {
  container_number: '',
  charge_type: 'demurrage',
  description: '',
  period_start: '',
  period_end: '',
  quantity: '1',
  unit_rate_dollars: '0.00',
};

const LOCKED_INVOICE_STATUSES = new Set<InvoiceStatus>([
  'reviewed',
  'audited',
  'disputed',
  'settled',
  'closed',
  'void',
]);

function formatMoneyFromCents(cents: number | null | undefined, currency = 'USD'): string {
  if (cents === null || cents === undefined) return '—';
  const amount = cents / 100;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: /^[A-Z]{3}$/.test(currency) ? currency : 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

function centsToDecimalString(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  return (cents / 100).toFixed(2);
}

function parseDecimalToCents(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function InvoicesPage() {
  const { activeOrg, activeRole, isDesignPreview, runtimeConfig } = useAuth();
  const canEdit = activeRole === 'owner' || activeRole === 'admin' || activeRole === 'analyst';
  const isOwnerOrAdmin = activeRole === 'owner' || activeRole === 'admin';

  const [tab, setTab] = useState<TabMode>('invoices');
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [carriers, setCarriers] = useState<Carrier[]>([]);
  const [shipments, setShipments] = useState<Shipment[]>([]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<InvoiceStatus | 'all'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Upload modal state
  const [uploadOpen, setUploadOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadCarrierId, setUploadCarrierId] = useState('');
  const [uploadShipmentId, setUploadShipmentId] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<{
    message: string;
    code?: string;
    existingInvoiceId?: string;
  } | null>(null);
  const [manualFromDoc, setManualFromDoc] = useState<ManualFromDocState | null>(null);
  const [savingManualDoc, setSavingManualDoc] = useState(false);

  // Selected invoice detail / review workspace
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string | null>(null);
  const [detailInvoice, setDetailInvoice] = useState<InvoiceRecord | null>(null);
  const [detailLineItems, setDetailLineItems] = useState<InvoiceLineItem[]>([]);
  const [detailAuditLogs, setDetailAuditLogs] = useState<InvoiceAuditLog[]>([]);
  const [detailExtraction, setDetailExtraction] = useState<InvoiceExtractionSummary | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [headerForm, setHeaderForm] = useState<InvoiceHeaderFormState>({
    invoice_number: '',
    invoice_date: '',
    due_date: '',
    currency: 'USD',
    carrier_id: '',
    shipment_id: '',
    subtotal_dollars: '',
    total_dollars: '0.00',
  });
  const [savingHeader, setSavingHeader] = useState(false);

  // PDF signed URL preview
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null);
  const [pdfPreviewFilename, setPdfPreviewFilename] = useState<string | null>(null);
  const [loadingPdfUrl, setLoadingPdfUrl] = useState(false);

  // Line item modal
  const [lineModalOpen, setLineModalOpen] = useState(false);
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [lineForm, setLineForm] = useState<LineItemFormState>(EMPTY_LINE_ITEM);
  const [savingLine, setSavingLine] = useState(false);

  // Correct financials modal (post-review owner/admin only)
  const [correctModalOpen, setCorrectModalOpen] = useState(false);
  const [correctReason, setCorrectReason] = useState('');
  const [correctSubtotal, setCorrectSubtotal] = useState('');
  const [correctTotal, setCorrectTotal] = useState('');
  const [correctCurrency, setCorrectCurrency] = useState('USD');
  const [savingCorrection, setSavingCorrection] = useState(false);

  // Review / Delete / Retry actions
  const [reviewing, setReviewing] = useState(false);
  const [recalculating, setRecalculating] = useState(false);
  const [retryingDocId, setRetryingDocId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<InvoiceRecord | null>(null);

  const loadListData = useCallback(async () => {
    if (isDesignPreview) {
      setLoading(false);
      return;
    }
    if (!activeOrg) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('q', search.trim());
      if (statusFilter !== 'all') qs.set('status', statusFilter);

      const [invRes, docsRes, carRes, shipRes] = await Promise.all([
        apiRequest<{ invoices: InvoiceRecord[] }>(`/api/invoices?${qs.toString()}`, {
          organizationId: activeOrg.id,
        }),
        apiRequest<{ documents: DocumentRecord[] }>('/api/invoices/documents', {
          organizationId: activeOrg.id,
        }),
        apiRequest<{ carriers: Carrier[] }>('/api/carriers'),
        apiRequest<{ shipments: Shipment[] }>('/api/shipments', {
          organizationId: activeOrg.id,
        }),
      ]);
      setInvoices(invRes.invoices);
      setDocuments(docsRes.documents);
      setCarriers(carRes.carriers);
      setShipments(shipRes.shipments);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load invoices and documents.');
    } finally {
      setLoading(false);
    }
  }, [activeOrg, isDesignPreview, search, statusFilter]);

  useEffect(() => {
    void loadListData();
  }, [loadListData]);

  const syncHeaderFormFromInvoice = (inv: InvoiceRecord) => {
    setHeaderForm({
      invoice_number: inv.invoice_number,
      invoice_date: inv.invoice_date ?? '',
      due_date: inv.due_date ?? '',
      currency: inv.currency,
      carrier_id: inv.carrier_id ?? '',
      shipment_id: inv.shipment_id ?? '',
      subtotal_dollars: centsToDecimalString(inv.subtotal_cents),
      total_dollars: centsToDecimalString(inv.total_amount_cents),
    });
  };

  const openInvoiceDetail = useCallback(
    async (invoiceId: string, extractionSummary?: InvoiceExtractionSummary | null) => {
      if (!activeOrg) return;
      setSelectedInvoiceId(invoiceId);
      setDetailLoading(true);
      setError(null);
      setPdfPreviewUrl(null);
      setPdfPreviewFilename(null);
      if (extractionSummary !== undefined) {
        setDetailExtraction(extractionSummary);
      } else {
        setDetailExtraction(null);
      }

      try {
        const res = await apiRequest<{
          invoice: InvoiceRecord;
          lineItems: InvoiceLineItem[];
          auditLogs: InvoiceAuditLog[];
        }>(`/api/invoices/${invoiceId}`, { organizationId: activeOrg.id });

        setDetailInvoice(res.invoice);
        setDetailLineItems(res.lineItems);
        setDetailAuditLogs(res.auditLogs ?? []);
        syncHeaderFormFromInvoice(res.invoice);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load invoice details.');
      } finally {
        setDetailLoading(false);
      }
    },
    [activeOrg]
  );

  const fetchDocumentSignedUrl = async (params: { invoiceId?: string; documentId?: string }) => {
    if (!activeOrg) return null;
    setLoadingPdfUrl(true);
    setError(null);
    try {
      const endpoint = params.invoiceId
        ? `/api/invoices/${params.invoiceId}/document-url`
        : `/api/invoices/documents/${params.documentId}/download-url`;
      const res = await apiRequest<{ signedUrl: string; filename: string }>(endpoint, {
        organizationId: activeOrg.id,
      });
      return res;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load source PDF.');
      return null;
    } finally {
      setLoadingPdfUrl(false);
    }
  };

  const handleTogglePdfPreview = async () => {
    if (pdfPreviewUrl) {
      setPdfPreviewUrl(null);
      return;
    }
    if (!detailInvoice?.id) return;
    const res = await fetchDocumentSignedUrl({ invoiceId: detailInvoice.id });
    if (res) {
      setPdfPreviewUrl(res.signedUrl);
      setPdfPreviewFilename(res.filename);
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !selectedFile) return;

    if (!selectedFile.name.toLowerCase().endsWith('.pdf') && selectedFile.type !== 'application/pdf') {
      setUploadError({ message: 'Please select a valid PDF (.pdf) invoice file.' });
      return;
    }
    if (selectedFile.size > 15 * 1024 * 1024) {
      setUploadError({ message: 'PDF file exceeds the 15 MB limit.' });
      return;
    }

    setUploading(true);
    setUploadError(null);
    setManualFromDoc(null);
    setSuccess(null);

    try {
      const qs = new URLSearchParams({ filename: selectedFile.name });
      if (uploadCarrierId) qs.set('carrierId', uploadCarrierId);
      if (uploadShipmentId) qs.set('shipmentId', uploadShipmentId);

      const res = await uploadBinaryFile<{
        document: DocumentRecord;
        invoice: InvoiceRecord;
        lineItems: InvoiceLineItem[];
        extraction: InvoiceExtractionSummary;
      }>(`/api/invoices/upload?${qs.toString()}`, selectedFile, {
        organizationId: activeOrg.id,
      });

      setUploadOpen(false);
      setSelectedFile(null);
      setUploadCarrierId('');
      setUploadShipmentId('');
      setSuccess(`Uploaded ${res.document.original_filename} and extracted invoice ${res.invoice.invoice_number}.`);
      await loadListData();
      await openInvoiceDetail(res.invoice.id, res.extraction);
    } catch (err) {
      if (err instanceof ApiError) {
        const doc = err.payload?.document as DocumentRecord | undefined;
        const extraction = err.payload?.extraction as InvoiceExtractionSummary | undefined;
        const existingId = err.payload?.existingInvoiceId as string | undefined;

        if (err.code === 'MISSING_REQUIRED_FIELDS' && doc) {
          setManualFromDoc({
            document: doc,
            extraction: extraction ?? null,
            invoice_number: extraction?.invoiceNumber ?? '',
            invoice_date: extraction?.invoiceDate ?? '',
            due_date: extraction?.dueDate ?? '',
            currency: extraction?.currency ?? 'USD',
            carrier_id: extraction?.carrierId ?? uploadCarrierId ?? '',
            shipment_id: extraction?.shipmentId ?? uploadShipmentId ?? '',
            subtotal_dollars: centsToDecimalString(extraction?.subtotalCents),
            total_dollars: centsToDecimalString(extraction?.totalAmountCents),
            message: err.message,
          });
          await loadListData();
          return;
        }

        setUploadError({
          message: err.message,
          code: err.code,
          existingInvoiceId: existingId,
        });
        await loadListData();
      } else {
        setUploadError({
          message: err instanceof Error ? err.message : 'Upload or extraction failed.',
        });
      }
    } finally {
      setUploading(false);
    }
  };

  const handleSaveManualFromDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !manualFromDoc) return;

    const totalCents = parseDecimalToCents(manualFromDoc.total_dollars);
    if (totalCents === null) {
      setUploadError({ message: 'Please enter a valid non-negative total amount.' });
      return;
    }

    const subtotalCents = manualFromDoc.subtotal_dollars.trim()
      ? parseDecimalToCents(manualFromDoc.subtotal_dollars)
      : null;

    if (manualFromDoc.subtotal_dollars.trim() && subtotalCents === null) {
      setUploadError({ message: 'Please enter a valid non-negative subtotal amount.' });
      return;
    }

    setSavingManualDoc(true);
    setUploadError(null);
    try {
      const payload = {
        document_id: manualFromDoc.document.id,
        invoice_number: manualFromDoc.invoice_number.trim(),
        invoice_date: manualFromDoc.invoice_date || null,
        due_date: manualFromDoc.due_date || null,
        currency: manualFromDoc.currency.trim().toUpperCase(),
        carrier_id: manualFromDoc.carrier_id || null,
        shipment_id: manualFromDoc.shipment_id || null,
        subtotal_cents: subtotalCents,
        total_amount_cents: totalCents,
        extraction_confidence: manualFromDoc.extraction?.extractionConfidence ?? null,
        line_items:
          manualFromDoc.extraction?.lineItems.map((li) => ({
            container_id: li.container_id,
            container_number: li.container_number,
            charge_type: li.charge_type,
            description: li.description,
            period_start: li.period_start,
            period_end: li.period_end,
            quantity: li.quantity,
            unit_rate_cents: li.unit_rate_cents,
          })) ?? [],
      };

      const res = await apiRequest<{ invoice: InvoiceRecord }>('/api/invoices/from-document', {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify(payload),
      });

      const savedExtraction = manualFromDoc.extraction;
      setManualFromDoc(null);
      setUploadOpen(false);
      setSelectedFile(null);
      setSuccess(`Invoice ${res.invoice.invoice_number} saved and linked to document.`);
      await loadListData();
      await openInvoiceDetail(res.invoice.id, savedExtraction);
    } catch (err) {
      if (err instanceof ApiError) {
        setUploadError({
          message: err.message,
          code: err.code,
          existingInvoiceId: err.payload?.existingInvoiceId as string | undefined,
        });
      } else {
        setUploadError({
          message: err instanceof Error ? err.message : 'Unable to save manual invoice.',
        });
      }
    } finally {
      setSavingManualDoc(false);
    }
  };

  const handleRetryDocumentExtraction = async (doc: DocumentRecord) => {
    if (!activeOrg) return;
    setRetryingDocId(doc.id);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiRequest<{
        invoice: InvoiceRecord;
        extraction: InvoiceExtractionSummary;
      }>(`/api/invoices/documents/${doc.id}/extract`, {
        method: 'POST',
        organizationId: activeOrg.id,
      });
      setSuccess(`Extracted invoice ${res.invoice.invoice_number} from ${doc.original_filename}.`);
      await loadListData();
      await openInvoiceDetail(res.invoice.id, res.extraction);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'MISSING_REQUIRED_FIELDS') {
        const extraction = err.payload?.extraction as InvoiceExtractionSummary | undefined;
        setUploadError(null);
        setManualFromDoc({
          document: doc,
          extraction: extraction ?? null,
          invoice_number: extraction?.invoiceNumber ?? '',
          invoice_date: extraction?.invoiceDate ?? '',
          due_date: extraction?.dueDate ?? '',
          currency: extraction?.currency ?? 'USD',
          carrier_id: extraction?.carrierId ?? '',
          shipment_id: extraction?.shipmentId ?? '',
          subtotal_dollars: centsToDecimalString(extraction?.subtotalCents),
          total_dollars: centsToDecimalString(extraction?.totalAmountCents),
          message: err.message,
        });
        setUploadOpen(true);
      } else {
        setError(err instanceof Error ? err.message : 'Retry extraction failed.');
      }
      await loadListData();
    } finally {
      setRetryingDocId(null);
    }
  };

  const handleSaveHeader = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !detailInvoice) return;

    const totalCents = parseDecimalToCents(headerForm.total_dollars);
    if (totalCents === null) {
      setError('Total amount must be a valid non-negative number.');
      return;
    }

    const subtotalCents = headerForm.subtotal_dollars.trim()
      ? parseDecimalToCents(headerForm.subtotal_dollars)
      : null;

    if (headerForm.subtotal_dollars.trim() && subtotalCents === null) {
      setError('Subtotal must be a valid non-negative number.');
      return;
    }

    setSavingHeader(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiRequest<{ invoice: InvoiceRecord }>(`/api/invoices/${detailInvoice.id}`, {
        method: 'PATCH',
        organizationId: activeOrg.id,
        body: JSON.stringify({
          invoice_number: headerForm.invoice_number.trim(),
          invoice_date: headerForm.invoice_date || null,
          due_date: headerForm.due_date || null,
          currency: headerForm.currency.trim().toUpperCase(),
          carrier_id: headerForm.carrier_id || null,
          shipment_id: headerForm.shipment_id || null,
          subtotal_cents: subtotalCents,
          total_amount_cents: totalCents,
        }),
      });
      setDetailInvoice(res.invoice);
      syncHeaderFormFromInvoice(res.invoice);
      setSuccess('Invoice fields updated.');
      await loadListData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save invoice changes.');
    } finally {
      setSavingHeader(false);
    }
  };

  const openAddLineItem = () => {
    setEditingLineId(null);
    setLineForm(EMPTY_LINE_ITEM);
    setError(null);
    setLineModalOpen(true);
  };

  const openEditLineItem = (item: InvoiceLineItem) => {
    setEditingLineId(item.id);
    setLineForm({
      container_number: item.container_number ?? '',
      charge_type: item.charge_type,
      description: item.description ?? '',
      period_start: item.period_start ?? '',
      period_end: item.period_end ?? '',
      quantity: String(item.quantity),
      unit_rate_dollars: centsToDecimalString(item.unit_rate_cents),
    });
    setError(null);
    setLineModalOpen(true);
  };

  const handleSaveLineItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !detailInvoice) return;

    const quantity = Number(lineForm.quantity);
    const rateCents = parseDecimalToCents(lineForm.unit_rate_dollars);
    if (!Number.isFinite(quantity) || quantity < 0) {
      setError('Billed days / quantity must be zero or positive.');
      return;
    }
    if (rateCents === null) {
      setError('Daily rate must be zero or positive.');
      return;
    }

    setSavingLine(true);
    setError(null);
    try {
      const bodyPayload = {
        container_number: lineForm.container_number.trim() || null,
        charge_type: lineForm.charge_type.trim() || 'other',
        description: lineForm.description.trim() || null,
        period_start: lineForm.period_start || null,
        period_end: lineForm.period_end || null,
        quantity,
        unit_rate_cents: rateCents,
      };

      if (editingLineId) {
        await apiRequest(`/api/invoices/${detailInvoice.id}/line-items/${editingLineId}`, {
          method: 'PATCH',
          organizationId: activeOrg.id,
          body: JSON.stringify(bodyPayload),
        });
        setSuccess('Line item updated.');
      } else {
        await apiRequest(`/api/invoices/${detailInvoice.id}/line-items`, {
          method: 'POST',
          organizationId: activeOrg.id,
          body: JSON.stringify(bodyPayload),
        });
        setSuccess('Line item added.');
      }

      setLineModalOpen(false);
      await openInvoiceDetail(detailInvoice.id, detailExtraction);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save line item.');
    } finally {
      setSavingLine(false);
    }
  };

  const handleDeleteLineItem = async (itemId: string) => {
    if (!activeOrg || !detailInvoice) return;
    setError(null);
    try {
      await apiRequest(`/api/invoices/${detailInvoice.id}/line-items/${itemId}`, {
        method: 'DELETE',
        organizationId: activeOrg.id,
      });
      setSuccess('Line item removed.');
      await openInvoiceDetail(detailInvoice.id, detailExtraction);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete line item.');
    }
  };

  const handleRecalculateTotals = async () => {
    if (!activeOrg || !detailInvoice) return;
    setRecalculating(true);
    setError(null);
    setSuccess(null);
    try {
      await apiRequest(`/api/invoices/${detailInvoice.id}/recalculate`, {
        method: 'POST',
        organizationId: activeOrg.id,
      });
      setSuccess('Invoice subtotal and total recalculated from database line items.');
      await openInvoiceDetail(detailInvoice.id, detailExtraction);
      await loadListData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to recalculate totals.');
    } finally {
      setRecalculating(false);
    }
  };

  const handleMarkReviewed = async () => {
    if (!activeOrg || !detailInvoice) return;
    setReviewing(true);
    setError(null);
    setSuccess(null);
    try {
      await apiRequest(`/api/invoices/${detailInvoice.id}/review`, {
        method: 'POST',
        organizationId: activeOrg.id,
      });
      setSuccess(`Invoice ${detailInvoice.invoice_number} marked reviewed and locked for Stage 3 audit.`);
      await openInvoiceDetail(detailInvoice.id, detailExtraction);
      await loadListData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to mark invoice as reviewed.');
    } finally {
      setReviewing(false);
    }
  };

  const openCorrectFinancials = () => {
    if (!detailInvoice) return;
    setCorrectReason('');
    setCorrectSubtotal(centsToDecimalString(detailInvoice.subtotal_cents));
    setCorrectTotal(centsToDecimalString(detailInvoice.total_amount_cents));
    setCorrectCurrency(detailInvoice.currency);
    setError(null);
    setCorrectModalOpen(true);
  };

  const handleCorrectFinancials = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !detailInvoice) return;

    if (correctReason.trim().length < 5) {
      setError('Financial correction reason must be at least 5 characters.');
      return;
    }

    const totalCents = correctTotal.trim() ? parseDecimalToCents(correctTotal) : null;
    const subtotalCents = correctSubtotal.trim() ? parseDecimalToCents(correctSubtotal) : null;
    if (correctTotal.trim() && totalCents === null) {
      setError('Total amount must be non-negative.');
      return;
    }
    if (correctSubtotal.trim() && subtotalCents === null) {
      setError('Subtotal must be non-negative.');
      return;
    }

    setSavingCorrection(true);
    setError(null);
    try {
      await apiRequest(`/api/invoices/${detailInvoice.id}/correct-financials`, {
        method: 'POST',
        organizationId: activeOrg.id,
        body: JSON.stringify({
          reason: correctReason.trim(),
          subtotal_cents: subtotalCents,
          total_amount_cents: totalCents,
          currency: correctCurrency.trim().toUpperCase(),
        }),
      });
      setCorrectModalOpen(false);
      setSuccess('Financial correction applied and logged.');
      await openInvoiceDetail(detailInvoice.id, detailExtraction);
      await loadListData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to apply financial correction.');
    } finally {
      setSavingCorrection(false);
    }
  };

  const handleDeleteInvoice = async () => {
    if (!activeOrg || !deleteTarget) return;
    setError(null);
    try {
      await apiRequest(`/api/invoices/${deleteTarget.id}`, {
        method: 'DELETE',
        organizationId: activeOrg.id,
      });
      const deletedNumber = deleteTarget.invoice_number;
      setDeleteTarget(null);
      if (selectedInvoiceId === deleteTarget.id) {
        setSelectedInvoiceId(null);
        setDetailInvoice(null);
      }
      setSuccess(`Unreviewed invoice ${deletedNumber} deleted.`);
      await loadListData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete invoice.');
      setDeleteTarget(null);
    }
  };

  const lineItemsComputedSumCents = useMemo(
    () => detailLineItems.reduce((sum, item) => sum + (item.line_total_cents || 0), 0),
    [detailLineItems]
  );

  const isLocked = detailInvoice ? LOCKED_INVOICE_STATUSES.has(detailInvoice.status) : false;

  if (isDesignPreview) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold text-[#0B1F3A] tracking-tight">Invoices</h1>
          <p className="text-sm text-slate-500 mt-1">
            Upload carrier PDF invoices, inspect Gemini extraction, and approve financial totals before auditing
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-7 text-sm text-slate-600">
          Invoice upload and server-side Gemini PDF extraction require a connected Supabase & Express workspace session.
        </div>
      </div>
    );
  }

  // Invoice Review Detail Workspace
  if (selectedInvoiceId) {
    return (
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3">
            <button
              type="button"
              onClick={() => {
                setSelectedInvoiceId(null);
                setDetailInvoice(null);
                setPdfPreviewUrl(null);
              }}
              className="mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
            >
              <ArrowLeft size={14} />
              Back to Invoices
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl font-semibold text-[#0B1F3A] font-mono tracking-tight">
                  {detailInvoice ? detailInvoice.invoice_number : 'Loading Invoice...'}
                </h1>
                {detailInvoice && <StatusBadge status={detailInvoice.status} />}
                {detailInvoice?.extraction_confidence !== null &&
                  detailInvoice?.extraction_confidence !== undefined && (
                    <span className="inline-flex items-center px-2 py-0.5 text-xs font-mono rounded bg-slate-100 text-slate-700 border border-slate-200">
                      Confidence: {Math.round(detailInvoice.extraction_confidence * 100)}%
                    </span>
                  )}
              </div>
              {detailInvoice?.document && (
                <p className="text-xs text-slate-500 mt-1">
                  Source PDF: <span className="font-mono">{detailInvoice.document.original_filename}</span> (
                  {formatBytes(detailInvoice.document.byte_size)})
                </p>
              )}
            </div>
          </div>

          {detailInvoice && (
            <div className="flex flex-wrap items-center gap-2">
              {detailInvoice.document_id && (
                <button
                  type="button"
                  onClick={handleTogglePdfPreview}
                  disabled={loadingPdfUrl}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
                >
                  <FileText size={14} />
                  {loadingPdfUrl ? 'Loading PDF...' : pdfPreviewUrl ? 'Hide Source PDF' : 'Inspect Source PDF'}
                </button>
              )}

              {canEdit && !isLocked && (
                <>
                  <button
                    type="button"
                    onClick={handleRecalculateTotals}
                    disabled={recalculating}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
                  >
                    <Calculator size={14} />
                    {recalculating ? 'Recalculating...' : 'Recalculate from Lines'}
                  </button>
                  <button
                    type="button"
                    onClick={handleMarkReviewed}
                    disabled={reviewing}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D655E] rounded-md disabled:opacity-50"
                  >
                    <CheckCircle2 size={14} />
                    {reviewing ? 'Locking Review...' : 'Mark Invoice Reviewed'}
                  </button>
                </>
              )}

              {isOwnerOrAdmin && isLocked && (
                <button
                  type="button"
                  onClick={openCorrectFinancials}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded-md"
                >
                  <Lock size={14} />
                  Correct Financials
                </button>
              )}

              {isOwnerOrAdmin && !isLocked && (
                <button
                  type="button"
                  onClick={() => setDeleteTarget(detailInvoice)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-rose-700 bg-white border border-rose-200 rounded-md hover:bg-rose-50"
                >
                  <Trash2 size={14} />
                  Delete Draft
                </button>
              )}
            </div>
          )}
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

        {detailLoading || !detailInvoice ? (
          <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
            Loading invoice review workspace...
          </div>
        ) : (
          <>
            {isLocked && (
              <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900 flex items-center gap-2.5">
                <Lock size={15} className="shrink-0" />
                <span>
                  This invoice has been reviewed ({detailInvoice.reviewed_at ? new Date(detailInvoice.reviewed_at).toLocaleString() : 'locked'}).
                  Header financials and line items are locked by database integrity triggers.
                  {isOwnerOrAdmin ? ' Organization owners or admins may apply audited adjustments via Correct Financials.' : ''}
                </span>
              </div>
            )}

            {detailExtraction && (detailExtraction.warnings.length > 0 || detailExtraction.missingFields.length > 0) && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-900 uppercase tracking-wider">
                  <AlertTriangle size={15} />
                  Extraction Verification Checks
                </div>
                {detailExtraction.missingFields.length > 0 && (
                  <p className="text-xs text-amber-900">
                    Unmatched or unprinted fields (not invented):{' '}
                    <span className="font-mono font-medium">{detailExtraction.missingFields.join(', ')}</span>
                  </p>
                )}
                {detailExtraction.warnings.length > 0 && (
                  <ul className="list-disc pl-5 text-xs text-amber-900 space-y-1">
                    {detailExtraction.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {detailLineItems.length > 0 &&
              Math.abs(detailInvoice.total_amount_cents - lineItemsComputedSumCents) > 1 && (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex items-center gap-2">
                  <ShieldAlert size={15} className="shrink-0" />
                  <span>
                    Invoice header total ({formatMoneyFromCents(detailInvoice.total_amount_cents, detailInvoice.currency)}) differs from computed sum of line items (
                    {formatMoneyFromCents(lineItemsComputedSumCents, detailInvoice.currency)}). Review or run Recalculate from Lines before marking reviewed.
                  </span>
                </div>
              )}

            {pdfPreviewUrl && (
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-700 font-mono">
                    {pdfPreviewFilename || 'source-invoice.pdf'} (60s signed access)
                  </span>
                  <a
                    href={pdfPreviewUrl}
                    download={pdfPreviewFilename || 'invoice.pdf'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0F766E] hover:underline"
                  >
                    <Download size={13} />
                    Download PDF
                  </a>
                </div>
                <iframe
                  src={pdfPreviewUrl}
                  title="Source PDF Invoice"
                  className="w-full h-[520px] bg-slate-100"
                />
              </div>
            )}

            {/* Header Edit Form */}
            <form
              onSubmit={handleSaveHeader}
              className="bg-white border border-slate-200 rounded-lg p-6 space-y-5"
            >
              <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                <h2 className="text-sm font-semibold text-[#0B1F3A] uppercase tracking-wider">
                  Invoice Header & Linked Entities
                </h2>
                {canEdit && !isLocked && (
                  <button
                    type="submit"
                    disabled={savingHeader}
                    className="px-4 py-1.5 text-xs font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
                  >
                    {savingHeader ? 'Saving...' : 'Save Header Changes'}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <label htmlFor="hdr-inv-num" className="block text-xs font-medium text-slate-600 mb-1">
                    Invoice Number *
                  </label>
                  <input
                    id="hdr-inv-num"
                    required
                    disabled={!canEdit || isLocked}
                    value={headerForm.invoice_number}
                    onChange={(e) => setHeaderForm({ ...headerForm, invoice_number: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label htmlFor="hdr-currency" className="block text-xs font-medium text-slate-600 mb-1">
                    Currency (ISO 3-letter) *
                  </label>
                  <input
                    id="hdr-currency"
                    required
                    maxLength={3}
                    disabled={!canEdit || isLocked}
                    value={headerForm.currency}
                    onChange={(e) => setHeaderForm({ ...headerForm, currency: e.target.value.toUpperCase() })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono uppercase disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label htmlFor="hdr-inv-date" className="block text-xs font-medium text-slate-600 mb-1">
                    Invoice Date
                  </label>
                  <input
                    id="hdr-inv-date"
                    type="date"
                    disabled={!canEdit || isLocked}
                    value={headerForm.invoice_date}
                    onChange={(e) => setHeaderForm({ ...headerForm, invoice_date: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label htmlFor="hdr-due-date" className="block text-xs font-medium text-slate-600 mb-1">
                    Due Date
                  </label>
                  <input
                    id="hdr-due-date"
                    type="date"
                    disabled={!canEdit || isLocked}
                    value={headerForm.due_date}
                    onChange={(e) => setHeaderForm({ ...headerForm, due_date: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label htmlFor="hdr-carrier" className="block text-xs font-medium text-slate-600 mb-1">
                    Carrier
                  </label>
                  <select
                    id="hdr-carrier"
                    disabled={!canEdit || isLocked}
                    value={headerForm.carrier_id}
                    onChange={(e) => setHeaderForm({ ...headerForm, carrier_id: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white disabled:bg-slate-50"
                  >
                    <option value="">Unlinked / Select carrier...</option>
                    {carriers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.scac} — {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="hdr-shipment" className="block text-xs font-medium text-slate-600 mb-1">
                    Linked Shipment (B/L)
                  </label>
                  <select
                    id="hdr-shipment"
                    disabled={!canEdit || isLocked}
                    value={headerForm.shipment_id}
                    onChange={(e) => setHeaderForm({ ...headerForm, shipment_id: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white disabled:bg-slate-50"
                  >
                    <option value="">Unlinked / Select shipment...</option>
                    {shipments.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.shipment_reference} · B/L {s.bill_of_lading_number}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="hdr-subtotal" className="block text-xs font-medium text-slate-600 mb-1">
                    Subtotal ({headerForm.currency || 'USD'})
                  </label>
                  <input
                    id="hdr-subtotal"
                    type="number"
                    step="0.01"
                    min="0"
                    disabled={!canEdit || isLocked}
                    value={headerForm.subtotal_dollars}
                    onChange={(e) => setHeaderForm({ ...headerForm, subtotal_dollars: e.target.value })}
                    placeholder="Optional"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label htmlFor="hdr-total" className="block text-xs font-medium text-slate-600 mb-1">
                    Total Amount ({headerForm.currency || 'USD'}) *
                  </label>
                  <input
                    id="hdr-total"
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    disabled={!canEdit || isLocked}
                    value={headerForm.total_dollars}
                    onChange={(e) => setHeaderForm({ ...headerForm, total_dollars: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono font-semibold text-[#0B1F3A] disabled:bg-slate-50"
                  />
                </div>
              </div>
            </form>

            {/* Line Items Table */}
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold text-[#0B1F3A] uppercase tracking-wider">
                    Extracted Charge Line Items ({detailLineItems.length})
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Line totals are computed authoritatively by PostgreSQL as billed days × daily rate.
                  </p>
                </div>
                {canEdit && !isLocked && (
                  <button
                    type="button"
                    onClick={openAddLineItem}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded-md"
                  >
                    <Plus size={14} />
                    Add Line Item
                  </button>
                )}
              </div>

              {detailLineItems.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  No line items recorded yet. Add charge lines before recalculating totals or marking reviewed.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs uppercase tracking-wider text-slate-500">
                        <th className="py-2.5 px-3 font-semibold">Container #</th>
                        <th className="py-2.5 px-3 font-semibold">Charge Type</th>
                        <th className="py-2.5 px-3 font-semibold">Charge Period</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Billed Days / Qty</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Daily Rate</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Line Total</th>
                        {canEdit && !isLocked && <th className="py-2.5 px-3 font-semibold text-right">Actions</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detailLineItems.map((item) => (
                        <tr key={item.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-3 font-mono text-xs text-[#0B1F3A]">
                            <div>{item.container_number || '—'}</div>
                            {item.container && (
                              <div className="text-[11px] text-[#0F766E]">
                                Linked · LFD: {item.container.last_free_day ?? 'Unrecorded'}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-medium text-slate-900 capitalize">
                              {item.charge_type.replace(/_/g, ' ')}
                            </div>
                            {item.description && (
                              <div className="text-xs text-slate-500 max-w-xs truncate" title={item.description}>
                                {item.description}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                            {item.period_start || item.period_end
                              ? `${item.period_start ?? '?'} → ${item.period_end ?? '?'}`
                              : 'Not printed'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800">
                            {item.quantity}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800">
                            {formatMoneyFromCents(item.unit_rate_cents, detailInvoice.currency)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-[#0B1F3A]">
                            {formatMoneyFromCents(item.line_total_cents, detailInvoice.currency)}
                          </td>
                          {canEdit && !isLocked && (
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => openEditLineItem(item)}
                                className="px-2 py-1 text-xs text-slate-700 hover:bg-slate-100 rounded mr-1"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteLineItem(item.id)}
                                aria-label="Delete line item"
                                className="p-1 text-slate-500 hover:text-rose-700 hover:bg-rose-50 rounded"
                              >
                                <Trash2 size={14} />
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-50 border-t border-slate-200 font-semibold text-xs">
                        <td colSpan={5} className="py-2.5 px-3 text-right text-slate-600 uppercase tracking-wider">
                          Line Items Sum
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-sm text-[#0B1F3A]">
                          {formatMoneyFromCents(lineItemsComputedSumCents, detailInvoice.currency)}
                        </td>
                        {canEdit && !isLocked && <td />}
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>

            {isOwnerOrAdmin && detailAuditLogs.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                <h2 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Invoice Audit Trail
                </h2>
                <ul className="divide-y divide-slate-100 text-xs">
                  {detailAuditLogs.map((log) => (
                    <li key={log.id} className="py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                      <div>
                        <span className="font-mono font-medium text-[#0B1F3A]">{log.action}</span>
                        {log.metadata && typeof log.metadata.reason === 'string' && (
                          <span className="ml-2 text-slate-600">— {log.metadata.reason}</span>
                        )}
                      </div>
                      <span className="font-mono text-slate-400">
                        {new Date(log.created_at).toLocaleString()}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}

        {/* Line Item Modal */}
        {lineModalOpen && (
          <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
            <div role="dialog" aria-modal="true" className="bg-white rounded-lg border border-slate-200 w-full max-w-lg p-6 shadow-xl space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                <h3 className="text-base font-semibold text-[#0B1F3A]">
                  {editingLineId ? 'Edit Charge Line Item' : 'Add Charge Line Item'}
                </h3>
                <button
                  type="button"
                  onClick={() => setLineModalOpen(false)}
                  aria-label="Close line item dialog"
                  className="p-1 text-slate-400 hover:text-slate-700"
                >
                  <X size={18} />
                </button>
              </div>

              <form onSubmit={handleSaveLineItem} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="li-container" className="block text-xs font-medium text-slate-700 mb-1">
                    Container Number
                  </label>
                  <input
                    id="li-container"
                    value={lineForm.container_number}
                    onChange={(e) => setLineForm({ ...lineForm, container_number: e.target.value })}
                    placeholder="MSKU1234567"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono uppercase"
                  />
                </div>

                <div>
                  <label htmlFor="li-type" className="block text-xs font-medium text-slate-700 mb-1">
                    Charge Type *
                  </label>
                  <select
                    id="li-type"
                    value={lineForm.charge_type}
                    onChange={(e) => setLineForm({ ...lineForm, charge_type: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                  >
                    <option value="demurrage">Demurrage</option>
                    <option value="detention">Detention</option>
                    <option value="per_diem">Per Diem</option>
                    <option value="storage">Storage</option>
                    <option value="chassis">Chassis</option>
                    <option value="terminal_handling">Terminal Handling</option>
                    <option value="other">Other</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="li-start" className="block text-xs font-medium text-slate-700 mb-1">
                    Period Start
                  </label>
                  <input
                    id="li-start"
                    type="date"
                    value={lineForm.period_start}
                    onChange={(e) => setLineForm({ ...lineForm, period_start: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label htmlFor="li-end" className="block text-xs font-medium text-slate-700 mb-1">
                    Period End
                  </label>
                  <input
                    id="li-end"
                    type="date"
                    value={lineForm.period_end}
                    onChange={(e) => setLineForm({ ...lineForm, period_end: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label htmlFor="li-qty" className="block text-xs font-medium text-slate-700 mb-1">
                    Billed Days / Quantity *
                  </label>
                  <input
                    id="li-qty"
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={lineForm.quantity}
                    onChange={(e) => setLineForm({ ...lineForm, quantity: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </div>

                <div>
                  <label htmlFor="li-rate" className="block text-xs font-medium text-slate-700 mb-1">
                    Daily Rate ({detailInvoice?.currency || 'USD'}) *
                  </label>
                  <input
                    id="li-rate"
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={lineForm.unit_rate_dollars}
                    onChange={(e) => setLineForm({ ...lineForm, unit_rate_dollars: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="li-desc" className="block text-xs font-medium text-slate-700 mb-1">
                    Description
                  </label>
                  <input
                    id="li-desc"
                    value={lineForm.description}
                    onChange={(e) => setLineForm({ ...lineForm, description: e.target.value })}
                    placeholder="Tier 1 import demurrage..."
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div className="sm:col-span-2 flex justify-end gap-2.5 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setLineModalOpen(false)}
                    className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingLine}
                    className="px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
                  >
                    {savingLine ? 'Saving...' : 'Save Line Item'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Correct Financials Modal */}
        {correctModalOpen && (
          <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
            <div role="dialog" aria-modal="true" className="bg-white rounded-lg border border-slate-200 w-full max-w-md p-6 shadow-xl space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                <h3 className="text-base font-semibold text-[#0B1F3A]">Correct Reviewed Financials</h3>
                <button
                  type="button"
                  onClick={() => setCorrectModalOpen(false)}
                  aria-label="Close financial correction modal"
                  className="p-1 text-slate-400 hover:text-slate-700"
                >
                  <X size={18} />
                </button>
              </div>
              <p className="text-xs text-slate-600">
                Owner/Admin audited override via PostgreSQL <span className="font-mono">correct_invoice_financials()</span>.
                Previous and corrected amounts are permanently recorded in <span className="font-mono">audit_logs</span>.
              </p>

              <form onSubmit={handleCorrectFinancials} className="space-y-3">
                <div>
                  <label htmlFor="cf-reason" className="block text-xs font-medium text-slate-700 mb-1">
                    Audit Reason (min 5 characters) *
                  </label>
                  <textarea
                    id="cf-reason"
                    required
                    minLength={5}
                    rows={2}
                    value={correctReason}
                    onChange={(e) => setCorrectReason(e.target.value)}
                    placeholder="e.g. Verified revised carrier invoice total excluding tax line."
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="cf-sub" className="block text-xs font-medium text-slate-700 mb-1">
                      Subtotal
                    </label>
                    <input
                      id="cf-sub"
                      type="number"
                      step="0.01"
                      min="0"
                      value={correctSubtotal}
                      onChange={(e) => setCorrectSubtotal(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="cf-total" className="block text-xs font-medium text-slate-700 mb-1">
                      Total Amount
                    </label>
                    <input
                      id="cf-total"
                      type="number"
                      step="0.01"
                      min="0"
                      value={correctTotal}
                      onChange={(e) => setCorrectTotal(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="cf-curr" className="block text-xs font-medium text-slate-700 mb-1">
                    Currency (ISO 3-letter)
                  </label>
                  <input
                    id="cf-curr"
                    maxLength={3}
                    value={correctCurrency}
                    onChange={(e) => setCorrectCurrency(e.target.value.toUpperCase())}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono uppercase"
                  />
                </div>

                <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setCorrectModalOpen(false)}
                    className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingCorrection}
                    className="px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
                  >
                    {savingCorrection ? 'Applying...' : 'Apply Correction'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Delete Draft Confirmation Modal */}
        {deleteTarget && (
          <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
            <div role="dialog" aria-modal="true" className="bg-white rounded-lg border border-slate-200 w-full max-w-md p-6 shadow-xl space-y-4">
              <h3 className="text-lg font-semibold text-[#0B1F3A]">Delete Unreviewed Invoice</h3>
              <p className="text-sm text-slate-600">
                Delete unreviewed invoice <span className="font-mono font-medium">{deleteTarget.invoice_number}</span>?
                The source PDF document remains preserved in private organization storage.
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
                  onClick={handleDeleteInvoice}
                  className="px-4 py-2 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-md"
                >
                  Confirm Delete
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Main Invoices & Documents List View
  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#0B1F3A] tracking-tight">Invoices</h1>
          <p className="text-sm text-slate-500 mt-1">
            Upload carrier and terminal demurrage/detention PDF invoices, verify Gemini extraction, and mark invoices reviewed
          </p>
        </div>

        {canEdit && (
          <button
            type="button"
            onClick={() => {
              setUploadError(null);
              setManualFromDoc(null);
              setSelectedFile(null);
              setUploadOpen(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded-md whitespace-nowrap self-start sm:self-auto"
          >
            <Upload size={16} />
            Upload Invoice PDF
          </button>
        )}
      </div>

      {!runtimeConfig?.geminiConfigured && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          Server-side <span className="font-mono">GEMINI_API_KEY</span> is not configured. PDF uploads can still be stored privately and entered manually from uploaded documents.
        </div>
      )}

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

      {/* Tabs + Filters */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="inline-flex border border-slate-200 bg-white rounded-md p-1 self-start">
          <button
            type="button"
            onClick={() => setTab('invoices')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded ${
              tab === 'invoices' ? 'bg-[#0B1F3A] text-white' : 'text-slate-600 hover:text-[#0B1F3A]'
            }`}
          >
            Invoices ({invoices.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('documents')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded ${
              tab === 'documents' ? 'bg-[#0B1F3A] text-white' : 'text-slate-600 hover:text-[#0B1F3A]'
            }`}
          >
            Uploaded PDFs ({documents.length})
          </button>
        </div>

        {tab === 'invoices' && (
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1 md:max-w-xl">
            <div className="relative flex-1">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                aria-label="Search invoices"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search invoice number..."
                className="w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/30"
              />
            </div>

            <select
              aria-label="Filter by invoice status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as InvoiceStatus | 'all')}
              className="rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
            >
              <option value="all">All Statuses</option>
              <option value="extracted">Extracted</option>
              <option value="under_review">Under Review</option>
              <option value="reviewed">Reviewed</option>
              <option value="audited">Audited</option>
              <option value="disputed">Disputed</option>
              <option value="settled">Settled</option>
              <option value="closed">Closed</option>
            </select>
          </div>
        )}
      </div>

      {tab === 'invoices' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading invoices...</div>
          ) : invoices.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm font-medium text-slate-700">No invoices recorded for this organization yet.</p>
              <p className="text-xs text-slate-500">
                Upload a carrier or terminal PDF invoice to store it securely and run Gemini structured extraction.
              </p>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => setUploadOpen(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded-md"
                >
                  <Upload size={15} />
                  Upload Invoice PDF
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs uppercase tracking-wider text-slate-500">
                    <th className="py-3 px-3 font-semibold">Invoice #</th>
                    <th className="py-3 px-3 font-semibold">Carrier</th>
                    <th className="py-3 px-3 font-semibold">Shipment / B/L</th>
                    <th className="py-3 px-3 font-semibold">Dates</th>
                    <th className="py-3 px-3 font-semibold text-right">Lines</th>
                    <th className="py-3 px-3 font-semibold text-right">Total</th>
                    <th className="py-3 px-3 font-semibold text-right">Confidence</th>
                    <th className="py-3 px-3 font-semibold">Status</th>
                    <th className="py-3 px-3 font-semibold text-right">Review</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {invoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-3">
                        <div className="font-mono font-medium text-[#0B1F3A]">{inv.invoice_number}</div>
                        {inv.document && (
                          <div className="text-xs text-slate-500 truncate max-w-[190px]">
                            {inv.document.original_filename}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-slate-700 max-w-[170px] truncate">
                        {inv.carrier ? `${inv.carrier.scac} · ${inv.carrier.name}` : 'Unmatched'}
                      </td>
                      <td className="py-3 px-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                        {inv.shipment ? (
                          <div>
                            <div className="font-medium text-slate-800">{inv.shipment.shipment_reference}</div>
                            <div>B/L {inv.shipment.bill_of_lading_number}</div>
                          </div>
                        ) : (
                          'Unlinked'
                        )}
                      </td>
                      <td className="py-3 px-3 text-xs font-mono text-slate-600 whitespace-nowrap">
                        <div>Inv: {inv.invoice_date ?? '—'}</div>
                        <div>Due: {inv.due_date ?? '—'}</div>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                        {inv.line_items_count ?? 0}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-[#0B1F3A] whitespace-nowrap">
                        {formatMoneyFromCents(inv.total_amount_cents, inv.currency)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-xs text-slate-600">
                        {inv.extraction_confidence !== null && inv.extraction_confidence !== undefined
                          ? `${Math.round(inv.extraction_confidence * 100)}%`
                          : 'Manual'}
                      </td>
                      <td className="py-3 px-3">
                        <StatusBadge status={inv.status} />
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openInvoiceDetail(inv.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0B1F3A] bg-slate-100 hover:bg-slate-200 rounded"
                        >
                          <Eye size={13} />
                          {LOCKED_INVOICE_STATUSES.has(inv.status) ? 'Inspect' : 'Review'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading documents...</div>
          ) : documents.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No PDF documents uploaded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs uppercase tracking-wider text-slate-500">
                    <th className="py-3 px-3 font-semibold">Filename</th>
                    <th className="py-3 px-3 font-semibold text-right">Size</th>
                    <th className="py-3 px-3 font-semibold">Uploaded</th>
                    <th className="py-3 px-3 font-semibold">Processing Status</th>
                    <th className="py-3 px-3 font-semibold">Linked Invoice</th>
                    <th className="py-3 px-3 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {documents.map((doc) => {
                    const linkedInv = doc.invoices?.[0] ?? null;
                    return (
                      <tr key={doc.id} className="hover:bg-slate-50/80">
                        <td className="py-3 px-3 font-mono text-xs text-[#0B1F3A]">{doc.original_filename}</td>
                        <td className="py-3 px-3 text-right font-mono text-xs text-slate-600">
                          {formatBytes(doc.byte_size)}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                          {new Date(doc.created_at).toLocaleDateString()}
                        </td>
                        <td className="py-3 px-3">
                          <StatusBadge status={doc.processing_status} />
                        </td>
                        <td className="py-3 px-3 text-xs">
                          {linkedInv ? (
                            <button
                              type="button"
                              onClick={() => openInvoiceDetail(linkedInv.id)}
                              className="font-mono font-medium text-[#0F766E] hover:underline"
                            >
                              {linkedInv.invoice_number}
                            </button>
                          ) : (
                            <span className="text-slate-400">Not linked</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {canEdit && !linkedInv && (
                              <>
                                <button
                                  type="button"
                                  disabled={retryingDocId === doc.id}
                                  onClick={() => handleRetryDocumentExtraction(doc)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50"
                                >
                                  <RefreshCw size={12} />
                                  {retryingDocId === doc.id ? 'Extracting...' : 'Retry Gemini'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setUploadError(null);
                                    setManualFromDoc({
                                      document: doc,
                                      extraction: null,
                                      invoice_number: '',
                                      invoice_date: '',
                                      due_date: '',
                                      currency: 'USD',
                                      carrier_id: '',
                                      shipment_id: '',
                                      subtotal_dollars: '',
                                      total_dollars: '',
                                      message: 'Enter verified invoice details manually from this uploaded PDF.',
                                    });
                                    setUploadOpen(true);
                                  }}
                                  className="px-2.5 py-1 text-xs font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] rounded"
                                >
                                  Enter Manually
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Upload / Manual Completion Modal */}
      {uploadOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" className="bg-white rounded-lg border border-slate-200 w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h2 className="text-lg font-semibold text-[#0B1F3A]">
                {manualFromDoc ? 'Complete Missing Invoice Fields' : 'Upload PDF Invoice'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setUploadOpen(false);
                  setManualFromDoc(null);
                  setUploadError(null);
                }}
                aria-label="Close upload dialog"
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X size={18} />
              </button>
            </div>

            {uploadError && (
              <div role="alert" className="rounded-md border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900 space-y-2">
                <div>{uploadError.message}</div>
                {uploadError.code === 'DUPLICATE_INVOICE' && uploadError.existingInvoiceId && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = uploadError.existingInvoiceId!;
                      setUploadOpen(false);
                      setUploadError(null);
                      void openInvoiceDetail(targetId);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0B1F3A] rounded"
                  >
                    Open Existing Invoice
                  </button>
                )}
              </div>
            )}

            {manualFromDoc ? (
              <form onSubmit={handleSaveManualFromDoc} className="space-y-4">
                <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  {manualFromDoc.message} ClearPort never guesses or invents missing invoice numbers, currencies, or totals.
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="man-inv-num" className="block text-xs font-medium text-slate-700 mb-1">
                      Invoice Number *
                    </label>
                    <input
                      id="man-inv-num"
                      required
                      value={manualFromDoc.invoice_number}
                      onChange={(e) => setManualFromDoc({ ...manualFromDoc, invoice_number: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="man-curr" className="block text-xs font-medium text-slate-700 mb-1">
                      Currency (ISO 3-letter) *
                    </label>
                    <input
                      id="man-curr"
                      required
                      maxLength={3}
                      value={manualFromDoc.currency}
                      onChange={(e) => setManualFromDoc({ ...manualFromDoc, currency: e.target.value.toUpperCase() })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono uppercase"
                    />
                  </div>
                  <div>
                    <label htmlFor="man-sub" className="block text-xs font-medium text-slate-700 mb-1">
                      Subtotal (optional)
                    </label>
                    <input
                      id="man-sub"
                      type="number"
                      step="0.01"
                      min="0"
                      value={manualFromDoc.subtotal_dollars}
                      onChange={(e) => setManualFromDoc({ ...manualFromDoc, subtotal_dollars: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="man-tot" className="block text-xs font-medium text-slate-700 mb-1">
                      Total Amount *
                    </label>
                    <input
                      id="man-tot"
                      required
                      type="number"
                      step="0.01"
                      min="0"
                      value={manualFromDoc.total_dollars}
                      onChange={(e) => setManualFromDoc({ ...manualFromDoc, total_dollars: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="man-inv-date" className="block text-xs font-medium text-slate-700 mb-1">
                      Invoice Date
                    </label>
                    <input
                      id="man-inv-date"
                      type="date"
                      value={manualFromDoc.invoice_date}
                      onChange={(e) => setManualFromDoc({ ...manualFromDoc, invoice_date: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="man-due-date" className="block text-xs font-medium text-slate-700 mb-1">
                      Due Date
                    </label>
                    <input
                      id="man-due-date"
                      type="date"
                      value={manualFromDoc.due_date}
                      onChange={(e) => setManualFromDoc({ ...manualFromDoc, due_date: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="man-carrier" className="block text-xs font-medium text-slate-700 mb-1">
                      Carrier
                    </label>
                    <select
                      id="man-carrier"
                      value={manualFromDoc.carrier_id}
                      onChange={(e) => setManualFromDoc({ ...manualFromDoc, carrier_id: e.target.value })}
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
                    <label htmlFor="man-ship" className="block text-xs font-medium text-slate-700 mb-1">
                      Linked Shipment
                    </label>
                    <select
                      id="man-ship"
                      value={manualFromDoc.shipment_id}
                      onChange={(e) => setManualFromDoc({ ...manualFromDoc, shipment_id: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                    >
                      <option value="">Select shipment...</option>
                      {shipments.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.shipment_reference} · B/L {s.bill_of_lading_number}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setManualFromDoc(null)}
                    className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={savingManualDoc}
                    className="px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
                  >
                    {savingManualDoc ? 'Saving Invoice...' : 'Create Invoice for Review'}
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleUploadSubmit} className="space-y-4">
                <div>
                  <label htmlFor="pdf-file-input" className="block text-sm font-medium text-slate-700 mb-1.5">
                    PDF Invoice Document (max 15 MB) *
                  </label>
                  <input
                    id="pdf-file-input"
                    type="file"
                    accept="application/pdf,.pdf"
                    required
                    onChange={(e) => {
                      setUploadError(null);
                      setSelectedFile(e.target.files?.[0] ?? null);
                    }}
                    className="block w-full text-sm text-slate-700 file:mr-3 file:py-2 file:px-3.5 file:rounded-md file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50 file:text-[#0B1F3A] hover:file:bg-slate-100"
                  />
                  {selectedFile && (
                    <p className="text-xs text-slate-500 mt-1 font-mono">
                      Selected: {selectedFile.name} ({formatBytes(selectedFile.size)})
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="up-carrier" className="block text-xs font-medium text-slate-700 mb-1">
                      Pre-link Carrier (optional)
                    </label>
                    <select
                      id="up-carrier"
                      value={uploadCarrierId}
                      onChange={(e) => setUploadCarrierId(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                    >
                      <option value="">Auto-detect from PDF</option>
                      {carriers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.scac} — {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="up-ship" className="block text-xs font-medium text-slate-700 mb-1">
                      Pre-link Shipment (optional)
                    </label>
                    <select
                      id="up-ship"
                      value={uploadShipmentId}
                      onChange={(e) => setUploadShipmentId(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
                    >
                      <option value="">Auto-match by B/L</option>
                      {shipments.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.shipment_reference} · B/L {s.bill_of_lading_number}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="rounded-md bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600">
                  The PDF is uploaded to your organization&apos;s private Supabase Storage bucket before Gemini extracts invoice numbers, dates, containers, billed days, and daily rates for your review.
                </div>

                <div className="flex justify-end gap-2.5 pt-2 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setUploadOpen(false)}
                    className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={uploading || !selectedFile}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B1F3A] hover:bg-[#132D52] disabled:opacity-50 rounded-md"
                  >
                    <Upload size={15} />
                    {uploading ? 'Uploading & Extracting...' : 'Upload & Extract'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
