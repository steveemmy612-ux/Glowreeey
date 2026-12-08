-- ClearPort Stage 2-6 Architectural Readiness Schema
-- PostgreSQL / Supabase
-- Depends on: 0001_stage1_foundation.sql
-- Implements hardened tables, financial/date validation, cross-organization integrity,
-- immutable completed audit history, append-only dispute history, controlled financial
-- workflows, explicit recovery verification, RBAC policies, and notification privacy.

-- =========================================================
-- 1. TABLES
-- =========================================================

create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  storage_bucket text not null default 'documents' check (storage_bucket = 'documents'),
  storage_path text not null,
  original_filename text not null check (char_length(trim(original_filename)) >= 1),
  mime_type text not null check (char_length(trim(mime_type)) >= 3),
  byte_size bigint not null check (byte_size > 0),
  sha256_hash text,
  document_type text not null default 'invoice',
  processing_status text not null default 'uploaded' check (
    processing_status in ('uploaded', 'processing', 'extracted', 'failed')
  ),
  uploaded_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, storage_path)
);

create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  document_id uuid references public.documents(id) on delete set null,
  shipment_id uuid references public.shipments(id) on delete set null,
  carrier_id uuid references public.carriers(id) on delete set null,
  invoice_number text not null check (char_length(trim(invoice_number)) >= 1),
  invoice_date date,
  due_date date,
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  subtotal_cents bigint check (
    subtotal_cents is null or (subtotal_cents >= 0 and subtotal_cents <= 1000000000000)
  ),
  total_amount_cents bigint not null check (
    total_amount_cents >= 0 and total_amount_cents <= 1000000000000
  ),
  status text not null default 'extracted' check (
    status in ('extracted', 'under_review', 'reviewed', 'audited', 'disputed', 'settled', 'closed', 'void')
  ),
  extraction_confidence numeric(5,4) check (
    extraction_confidence is null or (extraction_confidence >= 0 and extraction_confidence <= 1)
  ),
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, carrier_id, invoice_number),
  constraint chk_invoice_due_after_date check (
    due_date is null or invoice_date is null or due_date >= invoice_date
  )
);

create table if not exists public.invoice_line_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  container_id uuid references public.containers(id) on delete set null,
  container_number text,
  charge_type text not null check (char_length(trim(charge_type)) >= 1),
  description text,
  period_start date,
  period_end date,
  quantity numeric(10,2) not null default 1 check (quantity >= 0 and quantity <= 1000000),
  unit_rate_cents bigint not null default 0 check (unit_rate_cents >= 0 and unit_rate_cents <= 100000000000),
  line_total_cents bigint not null default 0 check (line_total_cents >= 0 and line_total_cents <= 1000000000000),
  created_at timestamptz not null default now(),
  constraint chk_line_item_period_range check (
    period_end is null or period_start is null or period_end >= period_start
  )
);

create table if not exists public.regulatory_rules (
  id uuid primary key default gen_random_uuid(),
  rule_code text not null,
  jurisdiction text not null default 'US_FMC',
  title text not null,
  citation text not null,
  effective_date date not null,
  version text not null,
  description text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (rule_code, version)
);

create table if not exists public.audit_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  engine_version text not null check (char_length(trim(engine_version)) >= 1),
  status text not null default 'running' check (
    status in ('pending', 'running', 'completed', 'failed')
  ),
  findings_count integer not null default 0 check (findings_count >= 0),
  potential_discrepancy_cents bigint not null default 0 check (
    potential_discrepancy_cents >= 0 and potential_discrepancy_cents <= 1000000000000
  ),
  executed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_findings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  audit_run_id uuid not null references public.audit_runs(id) on delete cascade,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  line_item_id uuid references public.invoice_line_items(id) on delete set null,
  regulatory_rule_id uuid references public.regulatory_rules(id) on delete set null,
  finding_category text not null check (char_length(trim(finding_category)) >= 1),
  classification text not null check (
    classification in (
      'confirmed_discrepancy',
      'potential_regulatory_issue',
      'missing_information',
      'unverified_information',
      'no_issue_detected'
    )
  ),
  summary text not null check (char_length(trim(summary)) >= 1),
  explanation text not null check (char_length(trim(explanation)) >= 1),
  potential_impact_cents bigint not null default 0 check (
    potential_impact_cents >= 0 and potential_impact_cents <= 1000000000000
  ),
  resolution_status text not null default 'open' check (
    resolution_status in ('open', 'acknowledged', 'disputed', 'resolved', 'dismissed')
  ),
  created_at timestamptz not null default now()
);

create table if not exists public.disputes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  case_number text not null check (char_length(trim(case_number)) >= 2),
  recipient_name text not null check (char_length(trim(recipient_name)) >= 1),
  recipient_email text,
  subject text not null check (char_length(trim(subject)) >= 1),
  draft_body text not null check (char_length(trim(draft_body)) >= 1),
  claimed_amount_cents bigint not null check (
    claimed_amount_cents >= 0 and claimed_amount_cents <= 1000000000000
  ),
  status text not null default 'draft' check (
    status in ('draft', 'approved', 'submitted', 'in_review', 'settled', 'rejected', 'closed', 'cancelled')
  ),
  approved_by uuid references public.profiles(id) on delete set null,
  approved_at timestamptz,
  submitted_by uuid references public.profiles(id) on delete restrict,
  submitted_at timestamptz,
  submitted_subject text,
  submitted_body text,
  submitted_amount_cents bigint check (
    submitted_amount_cents is null or (submitted_amount_cents >= 0 and submitted_amount_cents <= 1000000000000)
  ),
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, case_number),
  constraint chk_dispute_submitted_after_approved check (
    submitted_at is null or approved_at is null or submitted_at >= approved_at
  ),
  constraint chk_dispute_submission_snapshot check (
    (status in ('draft', 'approved', 'cancelled')
      and submitted_at is null
      and submitted_by is null
      and submitted_subject is null
      and submitted_body is null
      and submitted_amount_cents is null)
    or
    (status in ('submitted', 'in_review', 'settled', 'rejected', 'closed')
      and submitted_at is not null
      and submitted_by is not null
      and submitted_subject is not null
      and submitted_body is not null
      and submitted_amount_cents is not null)
  )
);

create table if not exists public.dispute_evidence (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  dispute_id uuid not null references public.disputes(id) on delete cascade,
  document_id uuid references public.documents(id) on delete set null,
  finding_id uuid references public.audit_findings(id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);

create table if not exists public.dispute_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  dispute_id uuid not null references public.disputes(id) on delete cascade,
  event_type text not null check (char_length(trim(event_type)) >= 1),
  description text not null check (char_length(trim(description)) >= 1),
  actor_user_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.recoveries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  dispute_id uuid references public.disputes(id) on delete set null,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  recovery_type text not null check (recovery_type in ('cash_refund', 'credit_memo', 'waiver', 'mitigation')),
  amount_cents bigint not null check (amount_cents >= 0 and amount_cents <= 1000000000000),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  reference_number text,
  verification_document_id uuid references public.documents(id) on delete set null,
  verification_status text not null default 'pending' check (
    verification_status in ('pending', 'verified', 'rejected')
  ),
  verified_at timestamptz,
  verified_by uuid references public.profiles(id) on delete restrict,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_recovery_verification_integrity check (
    (verification_status = 'verified'
      and verified_at is not null
      and verified_by is not null
      and verification_document_id is not null
      and reference_number is not null
      and char_length(trim(reference_number)) >= 2
      and amount_cents > 0)
    or
    (verification_status in ('pending', 'rejected')
      and verified_at is null
      and verified_by is null)
  )
);

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references public.organizations(id) on delete cascade,
  plan_code text not null default 'trial',
  status text not null default 'active',
  current_period_start timestamptz,
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_subscription_period_range check (
    current_period_end is null or current_period_start is null or current_period_end >= current_period_start
  )
);

create table if not exists public.usage_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  event_type text not null,
  quantity integer not null default 1 check (quantity >= 0),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  category text not null,
  title text not null,
  body text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

-- =========================================================
-- 2. INDEXES
-- =========================================================
create index if not exists idx_documents_org on public.documents(organization_id, created_at desc);
create index if not exists idx_invoices_org_status on public.invoices(organization_id, status);
create index if not exists idx_invoices_shipment on public.invoices(shipment_id);
create index if not exists idx_invoices_document on public.invoices(document_id);
create unique index if not exists idx_invoices_org_num_null_carrier
  on public.invoices(organization_id, invoice_number)
  where carrier_id is null;
create index if not exists idx_line_items_invoice on public.invoice_line_items(organization_id, invoice_id);
create index if not exists idx_line_items_container on public.invoice_line_items(container_id);
create index if not exists idx_audit_runs_invoice on public.audit_runs(organization_id, invoice_id, created_at desc);
create index if not exists idx_audit_findings_run on public.audit_findings(organization_id, audit_run_id);
create index if not exists idx_audit_findings_invoice on public.audit_findings(organization_id, invoice_id);
create index if not exists idx_disputes_org_status on public.disputes(organization_id, status);
create index if not exists idx_disputes_invoice on public.disputes(invoice_id);
create index if not exists idx_dispute_evidence_dispute on public.dispute_evidence(organization_id, dispute_id);
create index if not exists idx_dispute_events_dispute on public.dispute_events(organization_id, dispute_id, created_at desc);
create index if not exists idx_recoveries_org_invoice on public.recoveries(organization_id, invoice_id);
create index if not exists idx_recoveries_org_verified on public.recoveries(organization_id, verification_status, verified_at);
create index if not exists idx_recoveries_dispute on public.recoveries(dispute_id);
create index if not exists idx_usage_events_org_created on public.usage_events(organization_id, created_at desc);
create index if not exists idx_notifications_user_read on public.notifications(organization_id, user_id, read_at, created_at desc);

-- =========================================================
-- 3. UPDATED_AT & CROSS-ORG INTEGRITY TRIGGERS
-- =========================================================
drop trigger if exists trg_documents_updated_at on public.documents;
create trigger trg_documents_updated_at before update on public.documents
  for each row execute function public.set_updated_at();

drop trigger if exists trg_invoices_updated_at on public.invoices;
create trigger trg_invoices_updated_at before update on public.invoices
  for each row execute function public.set_updated_at();

drop trigger if exists trg_disputes_updated_at on public.disputes;
create trigger trg_disputes_updated_at before update on public.disputes
  for each row execute function public.set_updated_at();

drop trigger if exists trg_recoveries_updated_at on public.recoveries;
create trigger trg_recoveries_updated_at before update on public.recoveries
  for each row execute function public.set_updated_at();

drop trigger if exists trg_subscriptions_updated_at on public.subscriptions;
create trigger trg_subscriptions_updated_at before update on public.subscriptions
  for each row execute function public.set_updated_at();

-- Helper: returns true when an invoice is locked after review or completed audit
create or replace function public.is_invoice_financially_locked(p_invoice_id uuid)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.invoices i
    where i.id = p_invoice_id
      and (
        i.reviewed_at is not null
        or i.status in ('reviewed', 'audited', 'disputed', 'settled', 'closed')
        or exists (
          select 1
          from public.audit_runs r
          where r.invoice_id = i.id
            and r.status = 'completed'
        )
      )
  );
$$;

-- Documents: strict org folder scope, immutable metadata, protected from deleting active evidence
create or replace function public.protect_documents_integrity()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null and new.uploaded_by is distinct from auth.uid() then
      raise exception 'uploaded_by must match the authenticated user'
        using errcode = '42501';
    end if;

    if new.storage_bucket <> 'documents'
       or new.storage_path not like (new.organization_id::text || '/%')
       or char_length(new.storage_path) <= 37
       or new.storage_path ~ '(^|/)\.\.(/|$)' then
      raise exception 'Document storage_path must be scoped within the owning organization_id folder';
    end if;

    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id then
      raise exception 'Document id is immutable';
    end if;
    if new.organization_id is distinct from old.organization_id then
      raise exception 'organization_id is immutable and cannot be changed';
    end if;
    if new.storage_bucket is distinct from old.storage_bucket then
      raise exception 'Document storage_bucket is immutable';
    end if;
    if new.storage_path is distinct from old.storage_path then
      raise exception 'Document storage_path is immutable';
    end if;
    if new.uploaded_by is distinct from old.uploaded_by then
      raise exception 'uploaded_by is immutable';
    end if;
    if new.created_at is distinct from old.created_at then
      raise exception 'Document created_at is immutable';
    end if;

    return new;
  end if;

  if tg_op = 'DELETE' then
    if not exists (select 1 from public.organizations where id = old.organization_id) then
      return old;
    end if;

    if exists (
      select 1 from public.invoices i
      where i.document_id = old.id
        and (
          i.reviewed_at is not null
          or i.status in ('reviewed', 'audited', 'disputed', 'settled', 'closed')
          or exists (select 1 from public.audit_runs r where r.invoice_id = i.id and r.status = 'completed')
        )
    ) then
      raise exception 'Document referenced by a reviewed or audited invoice cannot be deleted';
    end if;

    if exists (
      select 1
      from public.dispute_evidence de
      join public.disputes d on d.id = de.dispute_id
      where de.document_id = old.id
        and d.status in ('submitted', 'in_review', 'settled', 'rejected', 'closed')
    ) then
      raise exception 'Document attached to a submitted dispute cannot be deleted';
    end if;

    if exists (
      select 1 from public.recoveries r
      where r.verification_document_id = old.id
        and r.verification_status = 'verified'
    ) then
      raise exception 'Document verifying a recovery cannot be deleted';
    end if;

    return old;
  end if;

  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_validate_document_storage_path on public.documents;
drop trigger if exists trg_protect_documents_integrity on public.documents;
create trigger trg_protect_documents_integrity
  before insert or update or delete on public.documents
  for each row execute function public.protect_documents_integrity();

-- Invoices: cross-org integrity, actor/review protection, financial lock after review/audit
create or replace function public.protect_invoices_integrity()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_ref_org uuid;
  v_is_locked boolean;
  v_review_rpc boolean;
  v_correction_rpc boolean;
  v_audit_rpc boolean;
  v_dispute_rpc boolean;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.organizations where id = old.organization_id) then
      return old;
    end if;

    if old.reviewed_at is not null
       or old.status in ('reviewed', 'audited', 'disputed', 'settled', 'closed')
       or exists (select 1 from public.audit_runs r where r.invoice_id = old.id and r.status = 'completed')
       or exists (select 1 from public.disputes d where d.invoice_id = old.id and d.status in ('approved', 'submitted', 'in_review', 'settled', 'rejected', 'closed'))
       or exists (select 1 from public.recoveries rec where rec.invoice_id = old.id and rec.verification_status = 'verified') then
      raise exception 'Reviewed, audited, disputed, or recovery-linked invoices cannot be deleted';
    end if;

    return old;
  end if;

  -- Cross-organization FK validation
  if new.document_id is not null then
    select organization_id into v_ref_org from public.documents where id = new.document_id;
    if v_ref_org is null or v_ref_org <> new.organization_id then
      raise exception 'Invoice document_id must belong to the same organization';
    end if;
    if not exists (
      select 1 from public.documents d
      where d.id = new.document_id
        and d.storage_path like (new.organization_id::text || '/%')
        and char_length(d.storage_path) > 37
        and d.storage_path !~ '(^|/)\.\.(/|$)'
    ) then
      raise exception 'Invoice document storage_path must be scoped to the same organization';
    end if;
  end if;

  if new.shipment_id is not null then
    select organization_id into v_ref_org from public.shipments where id = new.shipment_id;
    if v_ref_org is null or v_ref_org <> new.organization_id then
      raise exception 'Invoice shipment_id must belong to the same organization';
    end if;
  end if;

  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      if new.created_by is distinct from auth.uid() then
        raise exception 'created_by must match the authenticated user'
          using errcode = '42501';
      end if;
      if new.reviewed_by is not null or new.reviewed_at is not null then
        raise exception 'Invoice review metadata must be recorded via mark_invoice_reviewed()'
          using errcode = '42501';
      end if;
      if new.status not in ('extracted', 'under_review') then
        raise exception 'New invoices must start in extracted or under_review status';
      end if;
    end if;
    return new;
  end if;

  -- UPDATE rules
  if new.id is distinct from old.id then
    raise exception 'Invoice id is immutable';
  end if;
  if new.organization_id is distinct from old.organization_id then
    raise exception 'organization_id is immutable and cannot be changed';
  end if;
  if new.created_by is distinct from old.created_by then
    raise exception 'created_by is immutable';
  end if;
  if new.created_at is distinct from old.created_at then
    raise exception 'Invoice created_at is immutable';
  end if;

  v_review_rpc := (coalesce(current_setting('app.clearport_invoice_review', true), '') = 'on');
  v_correction_rpc := (coalesce(current_setting('app.clearport_invoice_correction', true), '') = 'on');
  v_audit_rpc := (coalesce(current_setting('app.clearport_audit_completion', true), '') = 'on');
  v_dispute_rpc := (coalesce(current_setting('app.clearport_dispute_transition', true), '') = 'on');

  if (new.reviewed_by is distinct from old.reviewed_by or new.reviewed_at is distinct from old.reviewed_at)
     and not v_review_rpc then
    -- Permit FK ON DELETE SET NULL only if referenced reviewer profile was deleted
    if not (
      new.reviewed_by is null
      and old.reviewed_by is not null
      and new.reviewed_at is not distinct from old.reviewed_at
      and not exists (select 1 from public.profiles where id = old.reviewed_by)
    ) then
      raise exception 'reviewed_by and reviewed_at can only be set via mark_invoice_reviewed()'
        using errcode = '42501';
    end if;
  end if;

  if new.status is distinct from old.status then
    if new.status = 'reviewed' and not v_review_rpc then
      raise exception 'Use mark_invoice_reviewed() to mark an invoice as reviewed'
        using errcode = '42501';
    end if;
    if new.status = 'audited' and not v_audit_rpc and auth.uid() is not null then
      raise exception 'Use complete_audit_run() to transition invoice status to audited'
        using errcode = '42501';
    end if;
    if new.status = 'disputed' and not v_dispute_rpc and auth.uid() is not null then
      raise exception 'Use submit_dispute() to transition invoice status to disputed'
        using errcode = '42501';
    end if;
  end if;

  v_is_locked := (
    old.reviewed_at is not null
    or old.status in ('reviewed', 'audited', 'disputed', 'settled', 'closed')
    or exists (select 1 from public.audit_runs r where r.invoice_id = old.id and r.status = 'completed')
  );

  if v_is_locked then
    if new.status in ('extracted', 'under_review') then
      raise exception 'Reviewed or audited invoices cannot revert to pre-review status';
    end if;

    -- Permit ON DELETE SET NULL on nullable parent references only when parent row was actually deleted
    if (new.document_id is distinct from old.document_id)
       and not (new.document_id is null and old.document_id is not null and not exists (select 1 from public.documents where id = old.document_id)) then
      raise exception 'Cannot reassign document_id on a reviewed or audited invoice';
    end if;
    if (new.shipment_id is distinct from old.shipment_id)
       and not (new.shipment_id is null and old.shipment_id is not null and not exists (select 1 from public.shipments where id = old.shipment_id)) then
      raise exception 'Cannot reassign shipment_id on a reviewed or audited invoice';
    end if;
    if (new.carrier_id is distinct from old.carrier_id)
       and not (new.carrier_id is null and old.carrier_id is not null and not exists (select 1 from public.carriers where id = old.carrier_id)) then
      raise exception 'Cannot reassign carrier_id on a reviewed or audited invoice';
    end if;

    if (
      new.currency is distinct from old.currency
      or new.subtotal_cents is distinct from old.subtotal_cents
      or new.total_amount_cents is distinct from old.total_amount_cents
      or new.invoice_number is distinct from old.invoice_number
      or new.invoice_date is distinct from old.invoice_date
      or new.due_date is distinct from old.due_date
    ) and not v_correction_rpc then
      raise exception 'Invoice financial fields are locked after review or audit; use correct_invoice_financials() with a reason'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validate_invoice_org_refs on public.invoices;
drop trigger if exists trg_protect_invoices_integrity on public.invoices;
create trigger trg_protect_invoices_integrity
  before insert or update or delete on public.invoices
  for each row execute function public.protect_invoices_integrity();

-- Invoice Line Items: cross-org integrity, authoritative line_total_cents calculation, lock after review/audit
create or replace function public.protect_invoice_line_items_integrity()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_inv_org uuid;
  v_ref_org uuid;
  v_correction_rpc boolean;
begin
  v_correction_rpc := (coalesce(current_setting('app.clearport_invoice_correction', true), '') = 'on');

  if tg_op = 'DELETE' then
    if not exists (select 1 from public.organizations where id = old.organization_id)
       or not exists (select 1 from public.invoices where id = old.invoice_id) then
      return old;
    end if;

    if public.is_invoice_financially_locked(old.invoice_id) and not v_correction_rpc then
      raise exception 'Line items on a reviewed or audited invoice cannot be deleted';
    end if;

    return old;
  end if;

  select organization_id into v_inv_org from public.invoices where id = new.invoice_id;
  if v_inv_org is null or v_inv_org <> new.organization_id then
    raise exception 'Invoice line item invoice_id must belong to the same organization';
  end if;

  if new.container_id is not null then
    select organization_id into v_ref_org from public.containers where id = new.container_id;
    if v_ref_org is null or v_ref_org <> new.organization_id then
      raise exception 'Invoice line item container_id must belong to the same organization';
    end if;
  end if;

  -- Never trust browser-submitted line_total_cents; compute deterministically from quantity * unit_rate_cents
  new.line_total_cents := round(new.quantity * new.unit_rate_cents)::bigint;

  if tg_op = 'INSERT' then
    if public.is_invoice_financially_locked(new.invoice_id) and not v_correction_rpc then
      raise exception 'Cannot add line items to a reviewed or audited invoice directly';
    end if;
    return new;
  end if;

  -- UPDATE rules
  if new.id is distinct from old.id then
    raise exception 'Line item id is immutable';
  end if;
  if new.organization_id is distinct from old.organization_id then
    raise exception 'organization_id is immutable and cannot be changed';
  end if;
  if new.invoice_id is distinct from old.invoice_id then
    raise exception 'Line item invoice_id is immutable';
  end if;
  if new.created_at is distinct from old.created_at then
    raise exception 'Line item created_at is immutable';
  end if;

  -- Allow FK ON DELETE SET NULL on container_id only if container was deleted
  if new.container_id is null and old.container_id is not null
     and not exists (select 1 from public.containers where id = old.container_id) then
    return new;
  end if;

  if public.is_invoice_financially_locked(old.invoice_id) and not v_correction_rpc then
    raise exception 'Line items on a reviewed or audited invoice cannot be modified directly';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validate_line_item_org_refs on public.invoice_line_items;
drop trigger if exists trg_protect_invoice_line_items_integrity on public.invoice_line_items;
create trigger trg_protect_invoice_line_items_integrity
  before insert or update or delete on public.invoice_line_items
  for each row execute function public.protect_invoice_line_items_integrity();

-- Audit Runs: cross-org integrity, authoritative totals on completion, immutability once completed/failed
create or replace function public.protect_audit_runs_integrity()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_inv_org uuid;
  v_count integer;
  v_total_cents bigint;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.organizations where id = old.organization_id)
       or not exists (select 1 from public.invoices where id = old.invoice_id) then
      return old;
    end if;

    if old.status = 'completed' then
      raise exception 'Completed audit runs cannot be deleted';
    end if;

    return old;
  end if;

  select organization_id into v_inv_org from public.invoices where id = new.invoice_id;
  if v_inv_org is null or v_inv_org <> new.organization_id then
    raise exception 'Audit run invoice_id must belong to the same organization';
  end if;

  if tg_op = 'INSERT' then
    if auth.uid() is not null and new.executed_by is distinct from auth.uid() then
      if new.executed_by is null then
        new.executed_by := auth.uid();
      else
        raise exception 'executed_by must match the authenticated user'
          using errcode = '42501';
      end if;
    end if;

    -- Do not trust client-submitted finding counts or totals at run creation
    new.findings_count := 0;
    new.potential_discrepancy_cents := 0;
    return new;
  end if;

  -- UPDATE rules
  if new.id is distinct from old.id then
    raise exception 'Audit run id is immutable';
  end if;
  if new.organization_id is distinct from old.organization_id then
    raise exception 'organization_id is immutable and cannot be changed';
  end if;
  if new.invoice_id is distinct from old.invoice_id then
    raise exception 'Audit run invoice_id is immutable';
  end if;
  if new.engine_version is distinct from old.engine_version then
    raise exception 'Audit run engine_version is immutable';
  end if;
  if new.created_at is distinct from old.created_at then
    raise exception 'Audit run created_at is immutable';
  end if;
  if new.executed_by is distinct from old.executed_by then
    if not (new.executed_by is null and old.executed_by is not null and not exists (select 1 from public.profiles where id = old.executed_by)) then
      raise exception 'Audit run executed_by is immutable';
    end if;
  end if;

  if old.status in ('completed', 'failed') then
    raise exception 'Completed or failed audit runs are immutable; create a new audit run to re-audit';
  end if;

  if new.status = 'completed' then
    select
      count(*)::integer,
      coalesce(sum(potential_impact_cents), 0)::bigint
    into v_count, v_total_cents
    from public.audit_findings
    where audit_run_id = old.id;

    new.findings_count := v_count;
    new.potential_discrepancy_cents := v_total_cents;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validate_audit_run_org_refs on public.audit_runs;
drop trigger if exists trg_protect_audit_runs_integrity on public.audit_runs;
create trigger trg_protect_audit_runs_integrity
  before insert or update or delete on public.audit_runs
  for each row execute function public.protect_audit_runs_integrity();

-- Audit Findings: cross-org & run-invoice consistency, immutable after run completion
create or replace function public.protect_audit_findings_integrity()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_run_org uuid;
  v_run_invoice uuid;
  v_run_status text;
  v_inv_org uuid;
  v_item_org uuid;
  v_item_invoice uuid;
  v_resolution_rpc boolean;
begin
  v_resolution_rpc := (coalesce(current_setting('app.clearport_finding_resolution', true), '') = 'on');

  if tg_op = 'DELETE' then
    if not exists (select 1 from public.organizations where id = old.organization_id)
       or not exists (select 1 from public.audit_runs where id = old.audit_run_id) then
      return old;
    end if;

    select status into v_run_status from public.audit_runs where id = old.audit_run_id;
    if v_run_status = 'completed' then
      raise exception 'Audit findings belonging to a completed audit run cannot be deleted';
    end if;

    return old;
  end if;

  select organization_id, invoice_id, status
    into v_run_org, v_run_invoice, v_run_status
  from public.audit_runs
  where id = new.audit_run_id;

  if v_run_org is null or v_run_org <> new.organization_id then
    raise exception 'Audit finding audit_run_id must belong to the same organization';
  end if;

  select organization_id into v_inv_org from public.invoices where id = new.invoice_id;
  if v_inv_org is null or v_inv_org <> new.organization_id then
    raise exception 'Audit finding invoice_id must belong to the same organization';
  end if;
  if v_run_invoice <> new.invoice_id then
    raise exception 'Audit finding invoice_id must match audit_run invoice_id';
  end if;

  if new.line_item_id is not null then
    select organization_id, invoice_id into v_item_org, v_item_invoice
    from public.invoice_line_items
    where id = new.line_item_id;
    if v_item_org is null or v_item_org <> new.organization_id or v_item_invoice <> new.invoice_id then
      raise exception 'Audit finding line_item_id must belong to the same organization and invoice';
    end if;
  end if;

  if tg_op = 'INSERT' then
    if v_run_status in ('completed', 'failed') then
      raise exception 'Cannot add findings to a completed or failed audit run';
    end if;
    return new;
  end if;

  -- UPDATE rules
  if new.id is distinct from old.id then
    raise exception 'Audit finding id is immutable';
  end if;
  if new.organization_id is distinct from old.organization_id then
    raise exception 'organization_id is immutable and cannot be changed';
  end if;
  if new.audit_run_id is distinct from old.audit_run_id then
    raise exception 'Audit finding audit_run_id is immutable';
  end if;
  if new.invoice_id is distinct from old.invoice_id then
    raise exception 'Audit finding invoice_id is immutable';
  end if;
  if new.created_at is distinct from old.created_at then
    raise exception 'Audit finding created_at is immutable';
  end if;

  -- Permit FK ON DELETE SET NULL for optional links only when target was actually deleted
  if new.line_item_id is null and old.line_item_id is not null
     and not exists (select 1 from public.invoice_line_items where id = old.line_item_id) then
    return new;
  end if;
  if new.regulatory_rule_id is null and old.regulatory_rule_id is not null
     and not exists (select 1 from public.regulatory_rules where id = old.regulatory_rule_id) then
    return new;
  end if;

  if v_run_status = 'completed' then
    if not v_resolution_rpc then
      raise exception 'Completed audit findings cannot be edited directly; use resolve_audit_finding() for resolution status'
        using errcode = '42501';
    end if;

    if new.line_item_id is distinct from old.line_item_id
       or new.regulatory_rule_id is distinct from old.regulatory_rule_id
       or new.finding_category is distinct from old.finding_category
       or new.classification is distinct from old.classification
       or new.summary is distinct from old.summary
       or new.explanation is distinct from old.explanation
       or new.potential_impact_cents is distinct from old.potential_impact_cents then
      raise exception 'Completed audit finding evidence and financial details are immutable';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validate_audit_finding_org_refs on public.audit_findings;
drop trigger if exists trg_protect_audit_findings_integrity on public.audit_findings;
create trigger trg_protect_audit_findings_integrity
  before insert or update or delete on public.audit_findings
  for each row execute function public.protect_audit_findings_integrity();

-- Disputes: preserve submitted snapshot, approval/submission history, and prevent deletion of submitted disputes
create or replace function public.protect_disputes_integrity()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_inv_org uuid;
  v_transition_rpc boolean;
begin
  v_transition_rpc := (coalesce(current_setting('app.clearport_dispute_transition', true), '') = 'on');

  if tg_op = 'DELETE' then
    if not exists (select 1 from public.organizations where id = old.organization_id)
       or not exists (select 1 from public.invoices where id = old.invoice_id) then
      return old;
    end if;

    if old.status not in ('draft', 'cancelled') then
      raise exception 'Approved or submitted disputes cannot be deleted';
    end if;

    return old;
  end if;

  select organization_id into v_inv_org from public.invoices where id = new.invoice_id;
  if v_inv_org is null or v_inv_org <> new.organization_id then
    raise exception 'Dispute invoice_id must belong to the same organization';
  end if;

  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      if new.created_by is distinct from auth.uid() then
        raise exception 'created_by must match the authenticated user'
          using errcode = '42501';
      end if;
      if new.status <> 'draft'
         or new.approved_by is not null
         or new.approved_at is not null
         or new.submitted_by is not null
         or new.submitted_at is not null
         or new.submitted_subject is not null
         or new.submitted_body is not null
         or new.submitted_amount_cents is not null then
        raise exception 'New disputes must start in draft status without pre-populated approval or submission fields'
          using errcode = '42501';
      end if;
    end if;
    return new;
  end if;

  -- UPDATE rules
  if new.id is distinct from old.id then
    raise exception 'Dispute id is immutable';
  end if;
  if new.organization_id is distinct from old.organization_id then
    raise exception 'organization_id is immutable and cannot be changed';
  end if;
  if new.invoice_id is distinct from old.invoice_id then
    raise exception 'Dispute invoice_id is immutable';
  end if;
  if new.created_by is distinct from old.created_by then
    raise exception 'created_by is immutable';
  end if;
  if new.created_at is distinct from old.created_at then
    raise exception 'Dispute created_at is immutable';
  end if;

  -- Protect approval and submission history fields from direct modification
  if not v_transition_rpc then
    if new.approved_by is distinct from old.approved_by
       and not (new.approved_by is null and old.approved_by is not null and not exists (select 1 from public.profiles where id = old.approved_by)) then
      raise exception 'approved_by can only be set via approve_dispute()'
        using errcode = '42501';
    end if;

    if new.approved_at is distinct from old.approved_at then
      raise exception 'approved_at can only be set via approve_dispute()'
        using errcode = '42501';
    end if;

    if new.submitted_by is distinct from old.submitted_by
       or new.submitted_at is distinct from old.submitted_at
       or new.submitted_subject is distinct from old.submitted_subject
       or new.submitted_body is distinct from old.submitted_body
       or new.submitted_amount_cents is distinct from old.submitted_amount_cents then
      raise exception 'Submission history and snapshot fields can only be set via submit_dispute()'
        using errcode = '42501';
    end if;

    if new.status is distinct from old.status and new.status in ('approved', 'submitted') then
      raise exception 'Use approve_dispute() or submit_dispute() for dispute approval and submission'
        using errcode = '42501';
    end if;
  end if;

  -- Preserve submitted version and forbid reverting submitted/settled disputes
  if old.status in ('submitted', 'in_review', 'settled', 'rejected', 'closed') then
    if new.status in ('draft', 'approved', 'cancelled') then
      raise exception 'Submitted disputes cannot revert to draft, approved, or cancelled status';
    end if;

    if new.case_number is distinct from old.case_number
       or new.recipient_name is distinct from old.recipient_name
       or new.recipient_email is distinct from old.recipient_email
       or new.subject is distinct from old.subject
       or new.draft_body is distinct from old.draft_body
       or new.claimed_amount_cents is distinct from old.claimed_amount_cents then
      raise exception 'Submitted dispute content and claimed amount are immutable';
    end if;

    if new.approved_by is distinct from old.approved_by and not (new.approved_by is null and not exists (select 1 from public.profiles where id = old.approved_by)) then
      raise exception 'Dispute approval history cannot be altered after submission';
    end if;
    if new.approved_at is distinct from old.approved_at then
      raise exception 'Dispute approval timestamp cannot be altered after submission';
    end if;
    if new.submitted_by is distinct from old.submitted_by
       or new.submitted_at is distinct from old.submitted_at
       or new.submitted_subject is distinct from old.submitted_subject
       or new.submitted_body is distinct from old.submitted_body
       or new.submitted_amount_cents is distinct from old.submitted_amount_cents then
      raise exception 'Submitted dispute snapshot cannot be overwritten';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validate_dispute_org_refs on public.disputes;
drop trigger if exists trg_protect_disputes_integrity on public.disputes;
create trigger trg_protect_disputes_integrity
  before insert or update or delete on public.disputes
  for each row execute function public.protect_disputes_integrity();

-- Dispute Evidence: cross-org validation & immutability once dispute is submitted
create or replace function public.protect_dispute_evidence_integrity()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_ref_org uuid;
  v_disp_status text;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.organizations where id = old.organization_id)
       or not exists (select 1 from public.disputes where id = old.dispute_id) then
      return old;
    end if;

    select status into v_disp_status from public.disputes where id = old.dispute_id;
    if v_disp_status in ('submitted', 'in_review', 'settled', 'rejected', 'closed') then
      raise exception 'Evidence on submitted disputes cannot be deleted';
    end if;
    return old;
  end if;

  select organization_id, status into v_ref_org, v_disp_status
  from public.disputes where id = new.dispute_id;
  if v_ref_org is null or v_ref_org <> new.organization_id then
    raise exception 'Dispute evidence dispute_id must belong to the same organization';
  end if;

  if new.document_id is not null then
    select organization_id into v_ref_org from public.documents where id = new.document_id;
    if v_ref_org is null or v_ref_org <> new.organization_id then
      raise exception 'Dispute evidence document_id must belong to the same organization';
    end if;
  end if;

  if new.finding_id is not null then
    select organization_id into v_ref_org from public.audit_findings where id = new.finding_id;
    if v_ref_org is null or v_ref_org <> new.organization_id then
      raise exception 'Dispute evidence finding_id must belong to the same organization';
    end if;
  end if;

  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id
       or new.organization_id is distinct from old.organization_id
       or new.dispute_id is distinct from old.dispute_id
       or new.created_at is distinct from old.created_at then
      raise exception 'Dispute evidence ownership and identifiers are immutable';
    end if;

    -- Allow FK ON DELETE SET NULL when target document/finding was deleted on unsubmitted dispute
    if new.document_id is null and old.document_id is not null
       and not exists (select 1 from public.documents where id = old.document_id) then
      return new;
    end if;
    if new.finding_id is null and old.finding_id is not null
       and not exists (select 1 from public.audit_findings where id = old.finding_id) then
      return new;
    end if;

    if v_disp_status in ('submitted', 'in_review', 'settled', 'rejected', 'closed') then
      raise exception 'Submitted dispute evidence links cannot be modified';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validate_dispute_evidence_org_refs on public.dispute_evidence;
drop trigger if exists trg_protect_dispute_evidence_integrity on public.dispute_evidence;
create trigger trg_protect_dispute_evidence_integrity
  before insert or update or delete on public.dispute_evidence
  for each row execute function public.protect_dispute_evidence_integrity();

-- Dispute Events: strictly append-only timeline + cross-org & actor checks
create or replace function public.protect_dispute_events_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_ref_org uuid;
begin
  if tg_op = 'UPDATE' then
    -- Permit PostgreSQL FK ON DELETE SET NULL on actor_user_id only when the profile was deleted
    if new.actor_user_id is null
       and old.actor_user_id is not null
       and not exists (select 1 from public.profiles where id = old.actor_user_id)
       and new.id is not distinct from old.id
       and new.organization_id is not distinct from old.organization_id
       and new.dispute_id is not distinct from old.dispute_id
       and new.event_type is not distinct from old.event_type
       and new.description is not distinct from old.description
       and new.created_at is not distinct from old.created_at then
      return new;
    end if;
    raise exception 'Dispute events are append-only and cannot be updated';
  end if;

  if tg_op = 'DELETE' then
    if not exists (select 1 from public.organizations where id = old.organization_id)
       or not exists (select 1 from public.disputes where id = old.dispute_id) then
      return old;
    end if;
    raise exception 'Dispute events are append-only and cannot be deleted';
  end if;

  select organization_id into v_ref_org from public.disputes where id = new.dispute_id;
  if v_ref_org is null or v_ref_org <> new.organization_id then
    raise exception 'Dispute event dispute_id must belong to the same organization';
  end if;

  if auth.uid() is not null then
    if new.actor_user_id is null then
      new.actor_user_id := auth.uid();
    elsif new.actor_user_id is distinct from auth.uid() then
      raise exception 'actor_user_id must match the authenticated user'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validate_dispute_event_org_refs on public.dispute_events;
drop trigger if exists trg_protect_dispute_events_append_only on public.dispute_events;
create trigger trg_protect_dispute_events_append_only
  before insert or update or delete on public.dispute_events
  for each row execute function public.protect_dispute_events_append_only();

-- Recoveries: cross-org integrity & explicit verification state enforcement
create or replace function public.protect_recoveries_integrity()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_inv_org uuid;
  v_disp_org uuid;
  v_disp_inv uuid;
  v_doc_org uuid;
  v_verify_rpc boolean;
begin
  v_verify_rpc := (coalesce(current_setting('app.clearport_recovery_verification', true), '') = 'on');

  if tg_op = 'DELETE' then
    if not exists (select 1 from public.organizations where id = old.organization_id)
       or not exists (select 1 from public.invoices where id = old.invoice_id) then
      return old;
    end if;

    if old.verification_status = 'verified' then
      raise exception 'Verified recoveries cannot be deleted';
    end if;

    return old;
  end if;

  select organization_id into v_inv_org from public.invoices where id = new.invoice_id;
  if v_inv_org is null or v_inv_org <> new.organization_id then
    raise exception 'Recovery invoice_id must belong to the same organization';
  end if;

  if new.dispute_id is not null then
    select organization_id, invoice_id into v_disp_org, v_disp_inv
    from public.disputes where id = new.dispute_id;
    if v_disp_org is null or v_disp_org <> new.organization_id or v_disp_inv <> new.invoice_id then
      raise exception 'Recovery dispute_id must belong to the same organization and invoice';
    end if;
  end if;

  if new.verification_document_id is not null then
    select organization_id into v_doc_org from public.documents where id = new.verification_document_id;
    if v_doc_org is null or v_doc_org <> new.organization_id then
      raise exception 'Recovery verification_document_id must belong to the same organization';
    end if;
  end if;

  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      if new.created_by is null then
        new.created_by := auth.uid();
      elsif new.created_by is distinct from auth.uid() then
        raise exception 'created_by must match the authenticated user'
          using errcode = '42501';
      end if;

      if new.verification_status <> 'pending'
         or new.verified_at is not null
         or new.verified_by is not null then
        raise exception 'Recoveries must be created in pending state and verified via verify_recovery()'
          using errcode = '42501';
      end if;
    end if;
    return new;
  end if;

  -- UPDATE rules
  if new.id is distinct from old.id then
    raise exception 'Recovery id is immutable';
  end if;
  if new.organization_id is distinct from old.organization_id then
    raise exception 'organization_id is immutable and cannot be changed';
  end if;
  if new.invoice_id is distinct from old.invoice_id then
    raise exception 'Recovery invoice_id is immutable';
  end if;
  if new.created_by is distinct from old.created_by then
    if new.created_by is null
       and old.created_by is not null
       and not exists (select 1 from public.profiles where id = old.created_by)
       and new.dispute_id is not distinct from old.dispute_id
       and new.recovery_type is not distinct from old.recovery_type
       and new.amount_cents is not distinct from old.amount_cents
       and new.currency is not distinct from old.currency
       and new.reference_number is not distinct from old.reference_number
       and new.verification_document_id is not distinct from old.verification_document_id
       and new.verification_status is not distinct from old.verification_status
       and new.verified_at is not distinct from old.verified_at
       and new.verified_by is not distinct from old.verified_by then
      return new;
    end if;
    raise exception 'Recovery created_by is immutable';
  end if;
  if new.created_at is distinct from old.created_at then
    raise exception 'Recovery created_at is immutable';
  end if;

  -- Allow FK ON DELETE SET NULL on dispute_id when draft dispute is deleted, or during parent organization cascade delete
  if new.dispute_id is null and old.dispute_id is not null
     and not exists (select 1 from public.disputes where id = old.dispute_id)
     and (
       old.verification_status <> 'verified'
       or not exists (select 1 from public.organizations where id = old.organization_id)
     )
     and new.amount_cents is not distinct from old.amount_cents
     and new.currency is not distinct from old.currency
     and new.verification_status is not distinct from old.verification_status
     and new.verified_at is not distinct from old.verified_at
     and new.verified_by is not distinct from old.verified_by then
    return new;
  end if;

  if not v_verify_rpc then
    if new.verification_status is distinct from old.verification_status
       or new.verified_at is distinct from old.verified_at
       or new.verified_by is distinct from old.verified_by then
      raise exception 'Recovery verification status must be updated via verify_recovery() or reject_recovery()'
        using errcode = '42501';
    end if;
  end if;

  if old.verification_status = 'verified' then
    raise exception 'Verified recoveries are immutable';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validate_recovery_org_refs on public.recoveries;
drop trigger if exists trg_protect_recoveries_integrity on public.recoveries;
create trigger trg_protect_recoveries_integrity
  before insert or update or delete on public.recoveries
  for each row execute function public.protect_recoveries_integrity();

-- Notifications: enforce org membership for personal notifications & immutable target user_id
create or replace function public.validate_notification_org_user()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then
    raise exception 'Notification target user_id cannot be changed';
  end if;

  if new.user_id is not null and (tg_op = 'INSERT' or new.user_id is distinct from old.user_id) then
    if not exists (
      select 1
      from public.organization_members m
      where m.organization_id = new.organization_id
        and m.user_id = new.user_id
        and m.status = 'active'
    ) then
      raise exception 'Notification user_id must be an active member of the organization';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validate_notification_org_user on public.notifications;
create trigger trg_validate_notification_org_user
  before insert or update on public.notifications
  for each row execute function public.validate_notification_org_user();

-- Organization immutability on remaining Stage 2-6 org-scoped tables
drop trigger if exists trg_prevent_subscriptions_org_change on public.subscriptions;
create trigger trg_prevent_subscriptions_org_change
  before update on public.subscriptions
  for each row execute function public.prevent_organization_id_change();

drop trigger if exists trg_prevent_usage_events_org_change on public.usage_events;
create trigger trg_prevent_usage_events_org_change
  before update on public.usage_events
  for each row execute function public.prevent_organization_id_change();

drop trigger if exists trg_prevent_notifications_org_change on public.notifications;
create trigger trg_prevent_notifications_org_change
  before update on public.notifications
  for each row execute function public.prevent_organization_id_change();

-- Clean up old individual org_id triggers superseded by consolidated integrity triggers
drop trigger if exists trg_prevent_documents_org_change on public.documents;
drop trigger if exists trg_prevent_invoices_org_change on public.invoices;
drop trigger if exists trg_prevent_line_items_org_change on public.invoice_line_items;
drop trigger if exists trg_prevent_audit_runs_org_change on public.audit_runs;
drop trigger if exists trg_prevent_audit_findings_org_change on public.audit_findings;
drop trigger if exists trg_prevent_disputes_org_change on public.disputes;
drop trigger if exists trg_prevent_dispute_evidence_org_change on public.dispute_evidence;
drop trigger if exists trg_prevent_dispute_events_org_change on public.dispute_events;
drop trigger if exists trg_prevent_recoveries_org_change on public.recoveries;

-- =========================================================
-- 4. CONTROLLED WORKFLOW RPC FUNCTIONS
-- =========================================================

-- Recompute invoice subtotal and total strictly from database line items
create or replace function public.recalculate_invoice_totals(p_invoice_id uuid)
returns public.invoices
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_inv public.invoices;
  v_sum bigint;
begin
  if auth.uid() is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select * into v_inv from public.invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found'
      using errcode = 'P0002';
  end if;

  if not public.is_org_writer(v_inv.organization_id) then
    raise exception 'Insufficient permissions to recalculate invoice totals'
      using errcode = '42501';
  end if;

  if public.is_invoice_financially_locked(p_invoice_id) then
    raise exception 'Reviewed or audited invoices cannot be recalculated directly; use correct_invoice_financials()';
  end if;

  select coalesce(sum(line_total_cents), 0)::bigint into v_sum
  from public.invoice_line_items
  where invoice_id = p_invoice_id;

  update public.invoices
  set subtotal_cents = v_sum,
      total_amount_cents = v_sum
  where id = p_invoice_id
  returning * into v_inv;

  return v_inv;
end;
$$;

-- Mark invoice reviewed (locks financial values against silent direct edits)
create or replace function public.mark_invoice_reviewed(p_invoice_id uuid)
returns public.invoices
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_inv public.invoices;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select * into v_inv from public.invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found'
      using errcode = 'P0002';
  end if;

  if not public.is_org_writer(v_inv.organization_id) then
    raise exception 'Insufficient permissions to review invoice'
      using errcode = '42501';
  end if;

  if v_inv.status not in ('extracted', 'under_review') then
    raise exception 'Invoice is already reviewed or in a downstream workflow state';
  end if;

  perform set_config('app.clearport_invoice_review', 'on', true);

  update public.invoices
  set status = 'reviewed',
      reviewed_by = v_user_id,
      reviewed_at = now()
  where id = p_invoice_id
  returning * into v_inv;

  perform set_config('app.clearport_invoice_review', 'off', true);

  insert into public.audit_logs (
    organization_id, actor_user_id, action, entity_type, entity_id, metadata
  )
  values (
    v_inv.organization_id,
    v_user_id,
    'invoice.reviewed',
    'invoice',
    v_inv.id,
    jsonb_build_object(
      'invoice_number', v_inv.invoice_number,
      'total_amount_cents', v_inv.total_amount_cents,
      'currency', v_inv.currency
    )
  );

  return v_inv;
end;
$$;

-- Controlled financial correction after review/audit with mandatory reason and audit trail
create or replace function public.correct_invoice_financials(
  p_invoice_id uuid,
  p_reason text,
  p_subtotal_cents bigint default null,
  p_total_amount_cents bigint default null,
  p_currency text default null
)
returns public.invoices
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_inv public.invoices;
  v_updated public.invoices;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if char_length(trim(coalesce(p_reason, ''))) < 5 then
    raise exception 'A correction reason of at least 5 characters is required';
  end if;

  select * into v_inv from public.invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found'
      using errcode = 'P0002';
  end if;

  if not public.is_org_admin(v_inv.organization_id) then
    raise exception 'Only organization owners or admins can correct locked invoice financial values'
      using errcode = '42501';
  end if;

  if exists (
    select 1 from public.disputes d
    where d.invoice_id = p_invoice_id
      and d.status in ('submitted', 'in_review', 'settled', 'closed')
  ) then
    raise exception 'Cannot alter invoice financial values after a dispute has been submitted';
  end if;

  perform set_config('app.clearport_invoice_correction', 'on', true);

  update public.invoices
  set subtotal_cents = coalesce(p_subtotal_cents, subtotal_cents),
      total_amount_cents = coalesce(p_total_amount_cents, total_amount_cents),
      currency = coalesce(p_currency, currency)
  where id = p_invoice_id
  returning * into v_updated;

  perform set_config('app.clearport_invoice_correction', 'off', true);

  insert into public.audit_logs (
    organization_id, actor_user_id, action, entity_type, entity_id, metadata
  )
  values (
    v_inv.organization_id,
    v_user_id,
    'invoice.financials_corrected',
    'invoice',
    v_inv.id,
    jsonb_build_object(
      'reason', trim(p_reason),
      'before', jsonb_build_object(
        'subtotal_cents', v_inv.subtotal_cents,
        'total_amount_cents', v_inv.total_amount_cents,
        'currency', v_inv.currency
      ),
      'after', jsonb_build_object(
        'subtotal_cents', v_updated.subtotal_cents,
        'total_amount_cents', v_updated.total_amount_cents,
        'currency', v_updated.currency
      )
    )
  );

  return v_updated;
end;
$$;

-- Complete an audit run deterministically and seal it + its findings
create or replace function public.complete_audit_run(p_audit_run_id uuid)
returns public.audit_runs
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_run public.audit_runs;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select * into v_run from public.audit_runs where id = p_audit_run_id for update;
  if not found then
    raise exception 'Audit run not found'
      using errcode = 'P0002';
  end if;

  if not public.is_org_writer(v_run.organization_id) then
    raise exception 'Insufficient permissions to complete audit run'
      using errcode = '42501';
  end if;

  if v_run.status not in ('pending', 'running') then
    raise exception 'Audit run is already finalized and cannot be re-completed; create a new audit run';
  end if;

  update public.audit_runs
  set status = 'completed'
  where id = p_audit_run_id
  returning * into v_run;

  perform set_config('app.clearport_audit_completion', 'on', true);

  update public.invoices
  set status = 'audited'
  where id = v_run.invoice_id
    and status in ('extracted', 'under_review', 'reviewed');

  perform set_config('app.clearport_audit_completion', 'off', true);

  insert into public.audit_logs (
    organization_id, actor_user_id, action, entity_type, entity_id, metadata
  )
  values (
    v_run.organization_id,
    v_user_id,
    'audit_run.completed',
    'audit_run',
    v_run.id,
    jsonb_build_object(
      'invoice_id', v_run.invoice_id,
      'engine_version', v_run.engine_version,
      'findings_count', v_run.findings_count,
      'potential_discrepancy_cents', v_run.potential_discrepancy_cents
    )
  );

  return v_run;
end;
$$;

-- Controlled finding resolution status update with audit trail
create or replace function public.resolve_audit_finding(
  p_finding_id uuid,
  p_resolution_status text,
  p_note text default null
)
returns public.audit_findings
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_finding public.audit_findings;
  v_old_status text;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if p_resolution_status not in ('open', 'acknowledged', 'disputed', 'resolved', 'dismissed') then
    raise exception 'Invalid resolution_status';
  end if;

  select * into v_finding from public.audit_findings where id = p_finding_id for update;
  if not found then
    raise exception 'Audit finding not found'
      using errcode = 'P0002';
  end if;

  if not public.is_org_writer(v_finding.organization_id) then
    raise exception 'Insufficient permissions to update finding resolution'
      using errcode = '42501';
  end if;

  v_old_status := v_finding.resolution_status;
  perform set_config('app.clearport_finding_resolution', 'on', true);

  update public.audit_findings
  set resolution_status = p_resolution_status
  where id = p_finding_id
  returning * into v_finding;

  perform set_config('app.clearport_finding_resolution', 'off', true);

  insert into public.audit_logs (
    organization_id, actor_user_id, action, entity_type, entity_id, metadata
  )
  values (
    v_finding.organization_id,
    v_user_id,
    'audit_finding.resolution_updated',
    'audit_finding',
    v_finding.id,
    jsonb_build_object(
      'previous_status', v_old_status,
      'new_status', p_resolution_status,
      'note', nullif(trim(coalesce(p_note, '')), '')
    )
  );

  return v_finding;
end;
$$;

-- Approve a draft dispute (admin/owner only) and record append-only history
create or replace function public.approve_dispute(p_dispute_id uuid)
returns public.disputes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_disp public.disputes;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select * into v_disp from public.disputes where id = p_dispute_id for update;
  if not found then
    raise exception 'Dispute not found'
      using errcode = 'P0002';
  end if;

  if not public.is_org_admin(v_disp.organization_id) then
    raise exception 'Only organization owners or admins can approve disputes'
      using errcode = '42501';
  end if;

  if v_disp.status <> 'draft' then
    raise exception 'Only draft disputes can be approved';
  end if;

  perform set_config('app.clearport_dispute_transition', 'on', true);

  update public.disputes
  set status = 'approved',
      approved_by = v_user_id,
      approved_at = now()
  where id = p_dispute_id
  returning * into v_disp;

  perform set_config('app.clearport_dispute_transition', 'off', true);

  insert into public.dispute_events (
    organization_id, dispute_id, event_type, description, actor_user_id
  )
  values (
    v_disp.organization_id,
    v_disp.id,
    'dispute_approved',
    format('Dispute %s approved for submission (%s cents).', v_disp.case_number, v_disp.claimed_amount_cents),
    v_user_id
  );

  insert into public.audit_logs (
    organization_id, actor_user_id, action, entity_type, entity_id, metadata
  )
  values (
    v_disp.organization_id,
    v_user_id,
    'dispute.approved',
    'dispute',
    v_disp.id,
    jsonb_build_object('case_number', v_disp.case_number, 'claimed_amount_cents', v_disp.claimed_amount_cents)
  );

  return v_disp;
end;
$$;

-- Submit an approved dispute, freezing an immutable submitted snapshot & appending dispute_events
create or replace function public.submit_dispute(p_dispute_id uuid)
returns public.disputes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_disp public.disputes;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select * into v_disp from public.disputes where id = p_dispute_id for update;
  if not found then
    raise exception 'Dispute not found'
      using errcode = 'P0002';
  end if;

  if not public.is_org_writer(v_disp.organization_id) then
    raise exception 'Insufficient permissions to submit dispute'
      using errcode = '42501';
  end if;

  if v_disp.status <> 'approved' then
    raise exception 'Dispute must be approved via approve_dispute() before submission';
  end if;

  perform set_config('app.clearport_dispute_transition', 'on', true);

  update public.disputes
  set status = 'submitted',
      submitted_by = v_user_id,
      submitted_at = now(),
      submitted_subject = subject,
      submitted_body = draft_body,
      submitted_amount_cents = claimed_amount_cents
  where id = p_dispute_id
  returning * into v_disp;

  update public.invoices
  set status = 'disputed'
  where id = v_disp.invoice_id
    and status in ('extracted', 'under_review', 'reviewed', 'audited');

  perform set_config('app.clearport_dispute_transition', 'off', true);

  insert into public.dispute_events (
    organization_id, dispute_id, event_type, description, actor_user_id
  )
  values (
    v_disp.organization_id,
    v_disp.id,
    'dispute_submitted',
    format(
      'Dispute %s submitted to %s for %s cents. Subject: %s',
      v_disp.case_number,
      v_disp.recipient_name,
      v_disp.submitted_amount_cents,
      v_disp.submitted_subject
    ),
    v_user_id
  );

  insert into public.audit_logs (
    organization_id, actor_user_id, action, entity_type, entity_id, metadata
  )
  values (
    v_disp.organization_id,
    v_user_id,
    'dispute.submitted',
    'dispute',
    v_disp.id,
    jsonb_build_object(
      'case_number', v_disp.case_number,
      'submitted_amount_cents', v_disp.submitted_amount_cents,
      'recipient_name', v_disp.recipient_name
    )
  );

  return v_disp;
end;
$$;

-- Verify a recovery only when supporting document, reference number, and positive amount are present
create or replace function public.verify_recovery(
  p_recovery_id uuid,
  p_verification_document_id uuid,
  p_reference_number text
)
returns public.recoveries
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_rec public.recoveries;
  v_doc_org uuid;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if p_verification_document_id is null then
    raise exception 'Verification document is required to verify a recovery';
  end if;

  if char_length(trim(coalesce(p_reference_number, ''))) < 2 then
    raise exception 'Reference number (at least 2 characters) is required to verify a recovery';
  end if;

  select * into v_rec from public.recoveries where id = p_recovery_id for update;
  if not found then
    raise exception 'Recovery not found'
      using errcode = 'P0002';
  end if;

  if not public.is_org_admin(v_rec.organization_id) then
    raise exception 'Only organization owners or admins can verify recoveries'
      using errcode = '42501';
  end if;

  if v_rec.verification_status <> 'pending' then
    raise exception 'Only pending recoveries can be verified';
  end if;

  if v_rec.amount_cents <= 0 then
    raise exception 'Verified recovery amount must be greater than zero';
  end if;

  select organization_id into v_doc_org from public.documents where id = p_verification_document_id;
  if v_doc_org is null or v_doc_org <> v_rec.organization_id then
    raise exception 'Verification document must belong to the same organization';
  end if;

  perform set_config('app.clearport_recovery_verification', 'on', true);

  update public.recoveries
  set verification_document_id = p_verification_document_id,
      reference_number = trim(p_reference_number),
      verification_status = 'verified',
      verified_at = now(),
      verified_by = v_user_id
  where id = p_recovery_id
  returning * into v_rec;

  perform set_config('app.clearport_recovery_verification', 'off', true);

  insert into public.audit_logs (
    organization_id, actor_user_id, action, entity_type, entity_id, metadata
  )
  values (
    v_rec.organization_id,
    v_user_id,
    'recovery.verified',
    'recovery',
    v_rec.id,
    jsonb_build_object(
      'amount_cents', v_rec.amount_cents,
      'currency', v_rec.currency,
      'reference_number', v_rec.reference_number,
      'verification_document_id', v_rec.verification_document_id
    )
  );

  return v_rec;
end;
$$;

-- Reject a pending recovery with audit trail
create or replace function public.reject_recovery(
  p_recovery_id uuid,
  p_reason text
)
returns public.recoveries
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_rec public.recoveries;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if char_length(trim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Rejection reason is required';
  end if;

  select * into v_rec from public.recoveries where id = p_recovery_id for update;
  if not found then
    raise exception 'Recovery not found'
      using errcode = 'P0002';
  end if;

  if not public.is_org_admin(v_rec.organization_id) then
    raise exception 'Only organization owners or admins can reject recoveries'
      using errcode = '42501';
  end if;

  if v_rec.verification_status <> 'pending' then
    raise exception 'Only pending recoveries can be rejected';
  end if;

  perform set_config('app.clearport_recovery_verification', 'on', true);

  update public.recoveries
  set verification_status = 'rejected',
      verified_at = null,
      verified_by = null
  where id = p_recovery_id
  returning * into v_rec;

  perform set_config('app.clearport_recovery_verification', 'off', true);

  insert into public.audit_logs (
    organization_id, actor_user_id, action, entity_type, entity_id, metadata
  )
  values (
    v_rec.organization_id,
    v_user_id,
    'recovery.rejected',
    'recovery',
    v_rec.id,
    jsonb_build_object('reason', trim(p_reason))
  );

  return v_rec;
end;
$$;

revoke all on function public.recalculate_invoice_totals(uuid) from public, anon;
revoke all on function public.mark_invoice_reviewed(uuid) from public, anon;
revoke all on function public.correct_invoice_financials(uuid, text, bigint, bigint, text) from public, anon;
revoke all on function public.complete_audit_run(uuid) from public, anon;
revoke all on function public.resolve_audit_finding(uuid, text, text) from public, anon;
revoke all on function public.approve_dispute(uuid) from public, anon;
revoke all on function public.submit_dispute(uuid) from public, anon;
revoke all on function public.verify_recovery(uuid, uuid, text) from public, anon;
revoke all on function public.reject_recovery(uuid, text) from public, anon;

grant execute on function public.recalculate_invoice_totals(uuid) to authenticated, service_role;
grant execute on function public.mark_invoice_reviewed(uuid) to authenticated, service_role;
grant execute on function public.correct_invoice_financials(uuid, text, bigint, bigint, text) to authenticated, service_role;
grant execute on function public.complete_audit_run(uuid) to authenticated, service_role;
grant execute on function public.resolve_audit_finding(uuid, text, text) to authenticated, service_role;
grant execute on function public.approve_dispute(uuid) to authenticated, service_role;
grant execute on function public.submit_dispute(uuid) to authenticated, service_role;
grant execute on function public.verify_recovery(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.reject_recovery(uuid, text) to authenticated, service_role;

-- =========================================================
-- 5. ROW LEVEL SECURITY (RBAC & PRIVACY)
-- =========================================================
alter table public.documents enable row level security;
alter table public.invoices enable row level security;
alter table public.invoice_line_items enable row level security;
alter table public.regulatory_rules enable row level security;
alter table public.audit_runs enable row level security;
alter table public.audit_findings enable row level security;
alter table public.disputes enable row level security;
alter table public.dispute_evidence enable row level security;
alter table public.dispute_events enable row level security;
alter table public.recoveries enable row level security;
alter table public.subscriptions enable row level security;
alter table public.usage_events enable row level security;
alter table public.notifications enable row level security;

-- Documents (Viewers read; Writers insert/update; Admins/Owners delete unreferenced drafts)
drop policy if exists "Org members access documents" on public.documents;
drop policy if exists "Org members view documents" on public.documents;
create policy "Org members view documents" on public.documents
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Org writers insert documents" on public.documents;
create policy "Org writers insert documents" on public.documents
  for insert to authenticated
  with check (public.is_org_writer(organization_id) and uploaded_by = auth.uid());

drop policy if exists "Org writers update documents" on public.documents;
create policy "Org writers update documents" on public.documents
  for update to authenticated
  using (public.is_org_writer(organization_id))
  with check (public.is_org_writer(organization_id));

drop policy if exists "Org admins delete documents" on public.documents;
create policy "Org admins delete documents" on public.documents
  for delete to authenticated
  using (public.is_org_admin(organization_id));

-- Invoices (Viewers read; Writers insert/update unreviewed drafts; Admins/Owners delete unreviewed drafts)
drop policy if exists "Org members access invoices" on public.invoices;
drop policy if exists "Org members view invoices" on public.invoices;
create policy "Org members view invoices" on public.invoices
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Org writers insert invoices" on public.invoices;
create policy "Org writers insert invoices" on public.invoices
  for insert to authenticated
  with check (
    public.is_org_writer(organization_id)
    and created_by = auth.uid()
    and status in ('extracted', 'under_review')
    and reviewed_by is null
    and reviewed_at is null
  );

drop policy if exists "Org writers update invoices" on public.invoices;
create policy "Org writers update invoices" on public.invoices
  for update to authenticated
  using (public.is_org_writer(organization_id))
  with check (public.is_org_writer(organization_id));

drop policy if exists "Org admins delete invoices" on public.invoices;
create policy "Org admins delete invoices" on public.invoices
  for delete to authenticated
  using (
    public.is_org_admin(organization_id)
    and reviewed_at is null
    and status in ('extracted', 'under_review', 'void')
  );

-- Invoice Line Items
drop policy if exists "Org members access invoice line items" on public.invoice_line_items;
drop policy if exists "Org members view invoice line items" on public.invoice_line_items;
create policy "Org members view invoice line items" on public.invoice_line_items
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Org writers insert invoice line items" on public.invoice_line_items;
create policy "Org writers insert invoice line items" on public.invoice_line_items
  for insert to authenticated
  with check (public.is_org_writer(organization_id));

drop policy if exists "Org writers update invoice line items" on public.invoice_line_items;
create policy "Org writers update invoice line items" on public.invoice_line_items
  for update to authenticated
  using (public.is_org_writer(organization_id))
  with check (public.is_org_writer(organization_id));

drop policy if exists "Org admins delete invoice line items" on public.invoice_line_items;
create policy "Org admins delete invoice line items" on public.invoice_line_items
  for delete to authenticated
  using (public.is_org_admin(organization_id));

-- Regulatory Rules (Global read-only reference table)
drop policy if exists "Authenticated users read regulatory rules" on public.regulatory_rules;
create policy "Authenticated users read regulatory rules" on public.regulatory_rules
  for select to authenticated
  using (true);

-- Audit Runs (Completed audit runs cannot be modified or deleted)
drop policy if exists "Org members access audit runs" on public.audit_runs;
drop policy if exists "Org members view audit runs" on public.audit_runs;
create policy "Org members view audit runs" on public.audit_runs
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Org writers insert audit runs" on public.audit_runs;
create policy "Org writers insert audit runs" on public.audit_runs
  for insert to authenticated
  with check (
    public.is_org_writer(organization_id)
    and (executed_by is null or executed_by = auth.uid())
  );

drop policy if exists "Org writers update audit runs" on public.audit_runs;
create policy "Org writers update audit runs" on public.audit_runs
  for update to authenticated
  using (public.is_org_writer(organization_id) and status in ('pending', 'running'))
  with check (public.is_org_writer(organization_id));

drop policy if exists "Org admins delete audit runs" on public.audit_runs;
create policy "Org admins delete audit runs" on public.audit_runs
  for delete to authenticated
  using (public.is_org_admin(organization_id) and status <> 'completed');

-- Audit Findings (Findings on completed runs are sealed; resolution updated via resolve_audit_finding RPC)
drop policy if exists "Org members access audit findings" on public.audit_findings;
drop policy if exists "Org members view audit findings" on public.audit_findings;
create policy "Org members view audit findings" on public.audit_findings
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Org writers insert audit findings" on public.audit_findings;
create policy "Org writers insert audit findings" on public.audit_findings
  for insert to authenticated
  with check (public.is_org_writer(organization_id));

drop policy if exists "Org writers update audit findings" on public.audit_findings;
create policy "Org writers update audit findings" on public.audit_findings
  for update to authenticated
  using (
    public.is_org_writer(organization_id)
    and exists (
      select 1 from public.audit_runs r
      where r.id = audit_findings.audit_run_id
        and r.status in ('pending', 'running')
    )
  )
  with check (public.is_org_writer(organization_id));

drop policy if exists "Org admins delete audit findings" on public.audit_findings;
create policy "Org admins delete audit findings" on public.audit_findings
  for delete to authenticated
  using (
    public.is_org_admin(organization_id)
    and exists (
      select 1 from public.audit_runs r
      where r.id = audit_findings.audit_run_id
        and r.status <> 'completed'
    )
  );

-- Disputes
drop policy if exists "Org members access disputes" on public.disputes;
drop policy if exists "Org members view disputes" on public.disputes;
create policy "Org members view disputes" on public.disputes
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Org writers insert disputes" on public.disputes;
create policy "Org writers insert disputes" on public.disputes
  for insert to authenticated
  with check (
    public.is_org_writer(organization_id)
    and created_by = auth.uid()
    and status = 'draft'
  );

drop policy if exists "Org writers update disputes" on public.disputes;
create policy "Org writers update disputes" on public.disputes
  for update to authenticated
  using (public.is_org_writer(organization_id))
  with check (public.is_org_writer(organization_id));

drop policy if exists "Org admins delete disputes" on public.disputes;
create policy "Org admins delete disputes" on public.disputes
  for delete to authenticated
  using (public.is_org_admin(organization_id) and status in ('draft', 'cancelled'));

-- Dispute Evidence
drop policy if exists "Org members access dispute evidence" on public.dispute_evidence;
drop policy if exists "Org members view dispute evidence" on public.dispute_evidence;
create policy "Org members view dispute evidence" on public.dispute_evidence
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Org writers insert dispute evidence" on public.dispute_evidence;
create policy "Org writers insert dispute evidence" on public.dispute_evidence
  for insert to authenticated
  with check (public.is_org_writer(organization_id));

drop policy if exists "Org writers update dispute evidence" on public.dispute_evidence;
create policy "Org writers update dispute evidence" on public.dispute_evidence
  for update to authenticated
  using (public.is_org_writer(organization_id))
  with check (public.is_org_writer(organization_id));

drop policy if exists "Org admins delete dispute evidence" on public.dispute_evidence;
create policy "Org admins delete dispute evidence" on public.dispute_evidence
  for delete to authenticated
  using (public.is_org_admin(organization_id));

-- Dispute Events (Strictly append-only: SELECT + INSERT only)
drop policy if exists "Org members access dispute events" on public.dispute_events;
drop policy if exists "Org members view dispute events" on public.dispute_events;
create policy "Org members view dispute events" on public.dispute_events
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Org writers insert dispute events" on public.dispute_events;
create policy "Org writers insert dispute events" on public.dispute_events
  for insert to authenticated
  with check (
    public.is_org_writer(organization_id)
    and (actor_user_id is null or actor_user_id = auth.uid())
  );

drop policy if exists "Org writers update dispute events" on public.dispute_events;
drop policy if exists "Org admins delete dispute events" on public.dispute_events;

-- Recoveries (Created as pending; verified/rejected via verify_recovery/reject_recovery RPCs)
drop policy if exists "Org members access recoveries" on public.recoveries;
drop policy if exists "Org members view recoveries" on public.recoveries;
create policy "Org members view recoveries" on public.recoveries
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Org writers insert recoveries" on public.recoveries;
create policy "Org writers insert recoveries" on public.recoveries
  for insert to authenticated
  with check (
    public.is_org_writer(organization_id)
    and (created_by is null or created_by = auth.uid())
    and verification_status = 'pending'
    and verified_at is null
    and verified_by is null
  );

drop policy if exists "Org writers update recoveries" on public.recoveries;
create policy "Org writers update recoveries" on public.recoveries
  for update to authenticated
  using (public.is_org_writer(organization_id) and verification_status <> 'verified')
  with check (public.is_org_writer(organization_id));

drop policy if exists "Org admins delete recoveries" on public.recoveries;
create policy "Org admins delete recoveries" on public.recoveries
  for delete to authenticated
  using (public.is_org_admin(organization_id) and verification_status <> 'verified');

-- Subscriptions & Usage Events (Read-only to org members; mutated only by server service_role)
drop policy if exists "Org members view subscription" on public.subscriptions;
create policy "Org members view subscription" on public.subscriptions
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Org members view usage events" on public.usage_events;
create policy "Org members view usage events" on public.usage_events
  for select to authenticated
  using (public.is_org_member(organization_id));

-- Notifications (Personal notifications strictly isolated to intended user)
drop policy if exists "Org members access notifications" on public.notifications;
drop policy if exists "Users view own or org-wide notifications" on public.notifications;
create policy "Users view own or org-wide notifications" on public.notifications
  for select to authenticated
  using (
    public.is_org_member(organization_id)
    and (user_id is null or user_id = auth.uid())
  );

drop policy if exists "Admins insert org notifications" on public.notifications;
create policy "Admins insert org notifications" on public.notifications
  for insert to authenticated
  with check (
    public.is_org_admin(organization_id)
    and (
      user_id is null
      or exists (
        select 1
        from public.organization_members m
        where m.organization_id = notifications.organization_id
          and m.user_id = notifications.user_id
          and m.status = 'active'
      )
    )
  );

drop policy if exists "Users update own notifications" on public.notifications;
create policy "Users update own notifications" on public.notifications
  for update to authenticated
  using (
    public.is_org_member(organization_id)
    and (
      user_id = auth.uid()
      or (user_id is null and public.is_org_admin(organization_id))
    )
  )
  with check (
    public.is_org_member(organization_id)
    and (
      user_id = auth.uid()
      or (user_id is null and public.is_org_admin(organization_id))
    )
  );

drop policy if exists "Users delete own notifications or admins delete org-wide" on public.notifications;
create policy "Users delete own notifications or admins delete org-wide" on public.notifications
  for delete to authenticated
  using (
    public.is_org_member(organization_id)
    and (
      user_id = auth.uid()
      or (user_id is null and public.is_org_admin(organization_id))
    )
  );
