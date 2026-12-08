export type OrgMemberRole = 'owner' | 'admin' | 'analyst' | 'viewer';
export type ShipmentStatus = 'planned' | 'in_transit' | 'arrived' | 'available' | 'completed' | 'archived';
export type FreeTimeSource =
  | 'carrier_tariff'
  | 'service_contract'
  | 'terminal_schedule'
  | 'manual_entry'
  | 'unverified';
export type DataVerificationStatus = 'verified' | 'partial' | 'unverified';

export interface Carrier {
  id: string;
  scac: string;
  name: string;
  website: string | null;
}

export interface Organization {
  id: string;
  name: string;
  business_email: string;
  country: string;
  state: string;
  business_address: string;
  website: string | null;
  primary_contact_name: string;
  primary_contact_phone: string | null;
  owner_user_id: string;
  created_at: string;
  updated_at: string;
  owner?: {
    id: string;
    full_name: string;
    email: string;
  } | null;
}

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  job_title: string | null;
  phone: string | null;
}

export interface MembershipItem {
  role: OrgMemberRole;
  status: string;
  organization: Organization;
}

export interface Shipment {
  id: string;
  organization_id: string;
  shipment_reference: string;
  bill_of_lading_number: string;
  carrier_id: string | null;
  carrier?: Carrier | null;
  vessel_name: string | null;
  voyage_number: string | null;
  port_of_loading: string | null;
  port_of_discharge: string;
  terminal_name: string | null;
  arrival_date: string | null;
  cargo_availability_date: string | null;
  status: ShipmentStatus;
  notes: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  containers?: ContainerRecord[];
  container_count?: number;
}

export interface ContainerRecord {
  id: string;
  organization_id: string;
  shipment_id: string;
  carrier_id: string | null;
  carrier?: Carrier | null;
  shipment?: Pick<
    Shipment,
    'id' | 'shipment_reference' | 'bill_of_lading_number' | 'port_of_discharge' | 'terminal_name'
  > | null;
  container_number: string;
  container_size_type: string;
  terminal_name: string | null;
  cargo_availability_at: string | null;
  free_time_allowance_days: number | null;
  free_time_source: FreeTimeSource;
  last_free_day: string | null;
  pickup_at: string | null;
  empty_return_deadline: string | null;
  empty_return_at: string | null;
  verification_status: DataVerificationStatus;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface DashboardSummary {
  kpis: {
    totalInvoices: number;
    invoicesUnderReview: number;
    potentialFindings: number;
    confirmedDiscrepancyUsd?: number;
    activeDisputes: number;
    verifiedRecoveriesUsd: number;
    verifiedCashRecoveriesUsd?: number;
    verifiedNonCashRecoveriesUsd?: number;
    outstandingCases: number;
  };
  operations: {
    activeShipments: number;
    trackedContainers: number;
    unverifiedContainers: number;
    pastLfdContainers: number;
  };
  recentInvoices: Array<{
    id: string;
    invoice_number: string;
    total_amount_cents: number;
    status: string;
    created_at: string;
  }>;
  recentDisputes: Array<{
    id: string;
    case_number: string;
    subject: string;
    claimed_amount_cents: number;
    status: string;
    created_at: string;
  }>;
  recentActivity: Array<{
    id: string;
    entityType: 'shipment' | 'container' | 'organization' | 'invoice' | 'audit' | 'dispute' | 'recovery';
    title: string;
    detail: string;
    timestamp: string;
  }>;
}

export type DocumentProcessingStatus = 'uploaded' | 'processing' | 'extracted' | 'failed';

export type InvoiceStatus =
  | 'extracted'
  | 'under_review'
  | 'reviewed'
  | 'audited'
  | 'disputed'
  | 'settled'
  | 'closed'
  | 'void';

export interface DocumentRecord {
  id: string;
  organization_id?: string;
  original_filename: string;
  mime_type: string;
  byte_size: number;
  processing_status: DocumentProcessingStatus;
  storage_path: string;
  created_at: string;
  invoices?: Array<{
    id: string;
    invoice_number: string;
    status: InvoiceStatus;
  }>;
}

export interface InvoiceLineItem {
  id: string;
  organization_id: string;
  invoice_id: string;
  container_id: string | null;
  container_number: string | null;
  charge_type: string;
  description: string | null;
  period_start: string | null;
  period_end: string | null;
  quantity: number;
  unit_rate_cents: number;
  line_total_cents: number;
  created_at: string;
  updated_at?: string;
  container?: {
    id: string;
    container_number: string;
    verification_status: DataVerificationStatus;
    last_free_day: string | null;
  } | null;
}

export interface InvoiceRecord {
  id: string;
  organization_id: string;
  document_id: string | null;
  shipment_id: string | null;
  carrier_id: string | null;
  invoice_number: string;
  invoice_date: string | null;
  due_date: string | null;
  currency: string;
  subtotal_cents: number | null;
  total_amount_cents: number;
  status: InvoiceStatus;
  extraction_confidence: number | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  document?: DocumentRecord | null;
  carrier?: Carrier | null;
  shipment?: Pick<
    Shipment,
    'id' | 'shipment_reference' | 'bill_of_lading_number' | 'port_of_discharge' | 'terminal_name'
  > | null;
  line_items_count?: number;
}

export interface NormalizedExtractionLineItem {
  container_id: string | null;
  container_number: string | null;
  charge_type: string;
  description: string | null;
  period_start: string | null;
  period_end: string | null;
  quantity: number;
  unit_rate_cents: number;
  printed_line_total_cents: number | null;
  computed_line_total_cents: number;
}

export interface InvoiceExtractionSummary {
  isValidInvoice: boolean;
  rejectionReason: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  currency: string | null;
  subtotalCents: number | null;
  totalAmountCents: number | null;
  carrierId: string | null;
  carrierNameExtracted: string | null;
  carrierScacExtracted: string | null;
  billOfLadingExtracted: string | null;
  shipmentReferenceExtracted: string | null;
  shipmentId: string | null;
  extractionConfidence: number | null;
  fieldConfidences: {
    invoice_number: number | null;
    total_amount: number | null;
    dates: number | null;
    carrier: number | null;
    line_items: number | null;
  };
  lineItems: NormalizedExtractionLineItem[];
  computedLineItemsTotalCents: number;
  missingFields: string[];
  warnings: string[];
  needsReview: boolean;
}

export interface InvoiceAuditLog {
  id: string;
  action: string;
  actor_user_id: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

// =========================================================
// STAGE 3: AUDITS
// =========================================================

export interface RegulatoryRule {
  id: string;
  rule_code: string;
  jurisdiction: string;
  title: string;
  citation: string;
  effective_date: string;
  version: string;
  description: string;
  is_active: boolean;
  created_at: string;
}

export type AuditRunStatus = 'pending' | 'running' | 'completed' | 'failed';
export type FindingClassification =
  | 'confirmed_discrepancy'
  | 'potential_regulatory_issue'
  | 'missing_information'
  | 'unverified_information'
  | 'no_issue_detected';
export type FindingResolutionStatus = 'open' | 'acknowledged' | 'disputed' | 'resolved' | 'dismissed';

export interface AuditFindingRecord {
  id: string;
  organization_id: string;
  audit_run_id: string;
  invoice_id: string;
  line_item_id: string | null;
  regulatory_rule_id: string | null;
  finding_category: string;
  classification: FindingClassification;
  summary: string;
  explanation: string;
  potential_impact_cents: number;
  resolution_status: FindingResolutionStatus;
  created_at: string;
  regulatory_rule?: RegulatoryRule | null;
  line_item?: Pick<
    InvoiceLineItem,
    'id' | 'container_number' | 'charge_type' | 'period_start' | 'period_end' | 'quantity' | 'unit_rate_cents' | 'line_total_cents'
  > | null;
}

export interface AuditRunRecord {
  id: string;
  organization_id: string;
  invoice_id: string;
  engine_version: string;
  status: AuditRunStatus;
  findings_count: number;
  potential_discrepancy_cents: number;
  executed_by: string | null;
  created_at: string;
  invoice?: Pick<
    InvoiceRecord,
    'id' | 'invoice_number' | 'invoice_date' | 'total_amount_cents' | 'currency' | 'status' | 'carrier_id' | 'shipment_id'
  > & {
    carrier?: Carrier | null;
  };
  findings?: AuditFindingRecord[];
}

// =========================================================
// STAGE 4: DISPUTES
// =========================================================

export type DisputeStatus =
  | 'draft'
  | 'approved'
  | 'submitted'
  | 'in_review'
  | 'settled'
  | 'rejected'
  | 'closed'
  | 'cancelled';

export interface DisputeEvidenceRecord {
  id: string;
  organization_id: string;
  dispute_id: string;
  document_id: string | null;
  finding_id: string | null;
  note: string | null;
  created_at: string;
  document?: Pick<DocumentRecord, 'id' | 'original_filename' | 'mime_type' | 'created_at'> | null;
  finding?: Pick<
    AuditFindingRecord,
    'id' | 'finding_category' | 'classification' | 'summary' | 'potential_impact_cents' | 'resolution_status'
  > | null;
}

export interface DisputeEventRecord {
  id: string;
  organization_id: string;
  dispute_id: string;
  event_type: string;
  description: string;
  actor_user_id: string | null;
  created_at: string;
  actor?: {
    id: string;
    full_name: string | null;
    email: string;
  } | null;
}

export interface DisputeRecord {
  id: string;
  organization_id: string;
  invoice_id: string;
  case_number: string;
  recipient_name: string;
  recipient_email: string | null;
  subject: string;
  draft_body: string;
  claimed_amount_cents: number;
  status: DisputeStatus;
  approved_by: string | null;
  approved_at: string | null;
  submitted_by: string | null;
  submitted_at: string | null;
  submitted_subject: string | null;
  submitted_body: string | null;
  submitted_amount_cents: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  invoice?: Pick<
    InvoiceRecord,
    'id' | 'invoice_number' | 'invoice_date' | 'total_amount_cents' | 'currency' | 'status' | 'carrier_id'
  > & {
    carrier?: Carrier | null;
  };
  evidence?: DisputeEvidenceRecord[];
  events?: DisputeEventRecord[];
  evidence_count?: number;
}

// =========================================================
// STAGE 5: RECOVERIES
// =========================================================

export type RecoveryType = 'cash_refund' | 'credit_memo' | 'waiver' | 'mitigation';
export type RecoveryVerificationStatus = 'pending' | 'verified' | 'rejected';

export interface RecoveryRecord {
  id: string;
  organization_id: string;
  dispute_id: string | null;
  invoice_id: string;
  recovery_type: RecoveryType;
  amount_cents: number;
  currency: string;
  reference_number: string | null;
  verification_document_id: string | null;
  verification_status: RecoveryVerificationStatus;
  verified_at: string | null;
  verified_by: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  invoice?: Pick<InvoiceRecord, 'id' | 'invoice_number' | 'total_amount_cents' | 'currency'> & {
    carrier?: Carrier | null;
  };
  dispute?: Pick<DisputeRecord, 'id' | 'case_number' | 'status' | 'claimed_amount_cents'> | null;
  verification_document?: Pick<DocumentRecord, 'id' | 'original_filename' | 'created_at'> | null;
  history?: InvoiceAuditLog[];
}

export interface RecoverySummaryMetrics {
  verifiedCashCents: number;
  verifiedCreditMemoCents: number;
  verifiedWaiverCents: number;
  verifiedMitigationCents: number;
  verifiedNonCashCents: number;
  verifiedTotalCents: number;
  pendingCents: number;
  rejectedCents: number;
  verifiedCount: number;
  pendingCount: number;
  rejectedCount: number;
}

// =========================================================
// STAGE 6: TEAM, REPORTS & NOTIFICATIONS
// =========================================================

export interface OrganizationMemberDetail {
  id: string;
  organization_id: string;
  user_id: string;
  role: OrgMemberRole;
  status: 'active' | 'invited' | 'suspended';
  created_at: string;
  profile: UserProfile | null;
}

export interface FinancialReportData {
  generatedAt: string;
  filters: {
    startDate: string | null;
    endDate: string | null;
    carrierId: string | null;
  };
  summary: {
    totalInvoicesCount: number;
    auditedInvoicesCount: number;
    totalBilledCents: number;
    auditedBilledCents: number;
    confirmedDiscrepancyCents: number;
    potentialRegulatoryCents: number;
    totalIdentifiedSavingsOpportunityCents: number;
    activeDisputedCents: number;
    totalDisputesCount: number;
    verifiedCashRefundCents: number;
    verifiedNonCashSavingsCents: number;
    verifiedTotalRecoveryCents: number;
    pendingRecoveryCents: number;
    recoveryRatePct: number | null;
  };
  byCarrier: Array<{
    carrierId: string | null;
    carrierName: string;
    carrierScac: string | null;
    invoiceCount: number;
    billedCents: number;
    discrepancyCents: number;
    disputedCents: number;
    verifiedRecoveryCents: number;
  }>;
  monthlyTrend: Array<{
    month: string;
    billedCents: number;
    discrepancyCents: number;
    verifiedCashCents: number;
    verifiedNonCashCents: number;
  }>;
  ledgerRows: Array<{
    invoiceId: string;
    invoiceNumber: string;
    invoiceDate: string | null;
    carrierName: string;
    status: InvoiceStatus;
    totalBilledCents: number;
    confirmedDiscrepancyCents: number;
    disputeCaseNumber: string | null;
    disputedCents: number;
    verifiedCashCents: number;
    verifiedNonCashCents: number;
  }>;
}

export interface NotificationRecord {
  id: string;
  organization_id: string;
  user_id: string | null;
  category: string;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
}

