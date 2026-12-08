-- ClearPort Stage 1 Foundation Schema
-- PostgreSQL / Supabase
-- Implements: profiles (Auth-synced email), organizations, organization_members,
-- carriers, shipments, containers, append-only audit_logs, secure onboarding &
-- ownership-transfer RPCs, RBAC helpers, and private storage bucket policies.

create extension if not exists "pgcrypto";

-- =========================================================
-- 1. ENUMS
-- =========================================================
do $$ begin
  create type public.org_member_role as enum ('owner', 'admin', 'analyst', 'viewer');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.org_member_status as enum ('active', 'invited', 'suspended');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.shipment_status as enum ('planned', 'in_transit', 'arrived', 'available', 'completed', 'archived');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.free_time_source as enum ('carrier_tariff', 'service_contract', 'terminal_schedule', 'manual_entry', 'unverified');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.data_verification_status as enum ('verified', 'partial', 'unverified');
exception when duplicate_object then null; end $$;

-- =========================================================
-- 2. CORE STAGE 1 TABLES
-- =========================================================

-- Profiles (1:1 with auth.users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null default '',
  job_title text,
  phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Organizations
create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) >= 2),
  business_email text not null check (business_email ~* '^[^@]+@[^@]+\.[^@]+$'),
  country text not null default 'United States',
  state text not null check (char_length(trim(state)) >= 2),
  business_address text not null check (char_length(trim(business_address)) >= 5),
  website text check (website is null or website ~* '^https?://.+'),
  primary_contact_name text not null check (char_length(trim(primary_contact_name)) >= 2),
  primary_contact_phone text,
  owner_user_id uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Organization Members
create table if not exists public.organization_members (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role public.org_member_role not null default 'analyst',
  status public.org_member_status not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, user_id)
);

-- Ocean Carriers (Reference Table)
create table if not exists public.carriers (
  id uuid primary key default gen_random_uuid(),
  scac text not null unique check (scac ~ '^[A-Z]{2,4}$'),
  name text not null unique,
  website text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Shipments
create table if not exists public.shipments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  shipment_reference text not null check (char_length(trim(shipment_reference)) >= 2),
  bill_of_lading_number text not null check (char_length(trim(bill_of_lading_number)) >= 4),
  carrier_id uuid references public.carriers(id) on delete set null,
  vessel_name text,
  voyage_number text,
  port_of_loading text,
  port_of_discharge text not null check (char_length(trim(port_of_discharge)) >= 2),
  terminal_name text,
  arrival_date date,
  cargo_availability_date date,
  status public.shipment_status not null default 'in_transit',
  notes text,
  archived_at timestamptz,
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, shipment_reference)
);

-- Containers
create table if not exists public.containers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  shipment_id uuid not null references public.shipments(id) on delete cascade,
  carrier_id uuid references public.carriers(id) on delete set null,
  container_number text not null check (container_number ~ '^[A-Z]{4}[0-9]{7}$'),
  container_size_type text not null default '40HC',
  terminal_name text,
  cargo_availability_at timestamptz,
  free_time_allowance_days integer check (
    free_time_allowance_days is null or (free_time_allowance_days >= 0 and free_time_allowance_days <= 90)
  ),
  free_time_source public.free_time_source not null default 'unverified',
  last_free_day date,
  pickup_at timestamptz,
  empty_return_deadline date,
  empty_return_at timestamptz,
  verification_status public.data_verification_status not null default 'unverified',
  notes text,
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, shipment_id, container_number),
  constraint chk_container_return_after_pickup check (
    empty_return_at is null or pickup_at is null or empty_return_at >= pickup_at
  )
);

-- Security & Operational Audit Logs (Append-Only)
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  actor_user_id uuid references public.profiles(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- =========================================================
-- 3. INDEXES
-- =========================================================
create index if not exists idx_org_members_user on public.organization_members(user_id);
create index if not exists idx_org_members_org on public.organization_members(organization_id);
create index if not exists idx_org_members_org_user_status on public.organization_members(organization_id, user_id, status);
-- Note: single-owner invariant is enforced via triggers so atomic transfers can promote target before demoting previous owner.
drop index if exists public.idx_org_members_single_active_owner;

create index if not exists idx_shipments_org_status on public.shipments(organization_id, status);
create index if not exists idx_shipments_bol on public.shipments(organization_id, bill_of_lading_number);
create index if not exists idx_shipments_carrier on public.shipments(carrier_id);
create index if not exists idx_containers_org_shipment on public.containers(organization_id, shipment_id);
create index if not exists idx_containers_number on public.containers(organization_id, container_number);
create index if not exists idx_containers_lfd on public.containers(organization_id, last_free_day);
create index if not exists idx_containers_carrier on public.containers(carrier_id);
create index if not exists idx_audit_logs_org_created on public.audit_logs(organization_id, created_at desc);

-- =========================================================
-- 4. TRIGGERS & SECURITY HELPERS
-- =========================================================
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists trg_organizations_updated_at on public.organizations;
create trigger trg_organizations_updated_at before update on public.organizations
  for each row execute function public.set_updated_at();

drop trigger if exists trg_org_members_updated_at on public.organization_members;
create trigger trg_org_members_updated_at before update on public.organization_members
  for each row execute function public.set_updated_at();

drop trigger if exists trg_shipments_updated_at on public.shipments;
create trigger trg_shipments_updated_at before update on public.shipments
  for each row execute function public.set_updated_at();

drop trigger if exists trg_containers_updated_at on public.containers;
create trigger trg_containers_updated_at before update on public.containers
  for each row execute function public.set_updated_at();

-- Auth -> Profiles synchronization & identity protection
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.sync_auth_user_email()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.email is distinct from old.email then
    update public.profiles
    set email = coalesce(new.email, '')
    where id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_email_updated on auth.users;
create trigger on_auth_user_email_updated
  after update of email on auth.users
  for each row execute function public.sync_auth_user_email();

-- Prevent users from changing profile email independently of Supabase Auth
create or replace function public.protect_profile_identity()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_auth_email text;
begin
  if new.id is distinct from old.id then
    raise exception 'Profile id is immutable';
  end if;

  if new.created_at is distinct from old.created_at then
    raise exception 'Profile created_at is immutable';
  end if;

  if new.email is distinct from old.email then
    select coalesce(u.email, '') into v_auth_email
    from auth.users u
    where u.id = new.id;

    if not found or new.email is distinct from v_auth_email then
      raise exception 'Profile email must match Supabase Auth email and cannot be changed independently'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_protect_profile_identity on public.profiles;
create trigger trg_protect_profile_identity
  before update on public.profiles
  for each row execute function public.protect_profile_identity();

-- Role-based membership checks (non-recursive SECURITY DEFINER helpers)
create or replace function public.is_org_member(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.organization_members m
    where m.organization_id = p_org_id
      and m.user_id = auth.uid()
      and m.status = 'active'
  );
$$;

create or replace function public.is_org_writer(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.organization_members m
    where m.organization_id = p_org_id
      and m.user_id = auth.uid()
      and m.status = 'active'
      and m.role in ('owner', 'admin', 'analyst')
  );
$$;

create or replace function public.is_org_admin(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.organization_members m
    where m.organization_id = p_org_id
      and m.user_id = auth.uid()
      and m.status = 'active'
      and m.role in ('owner', 'admin')
  );
$$;

create or replace function public.is_org_owner(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.organization_members m
    join public.organizations o on o.id = m.organization_id
    where m.organization_id = p_org_id
      and m.user_id = auth.uid()
      and m.status = 'active'
      and m.role = 'owner'
      and o.owner_user_id = auth.uid()
  );
$$;

revoke all on function public.is_org_member(uuid) from public, anon;
revoke all on function public.is_org_writer(uuid) from public, anon;
revoke all on function public.is_org_admin(uuid) from public, anon;
revoke all on function public.is_org_owner(uuid) from public, anon;

grant execute on function public.is_org_member(uuid) to authenticated, service_role;
grant execute on function public.is_org_writer(uuid) to authenticated, service_role;
grant execute on function public.is_org_admin(uuid) to authenticated, service_role;
grant execute on function public.is_org_owner(uuid) to authenticated, service_role;

-- Safe UUID parser for storage path folder extraction (prevents predicate reordering cast errors)
create or replace function public.try_parse_uuid(p_value text)
returns uuid
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then p_value::uuid
    else null
  end;
$$;

revoke all on function public.try_parse_uuid(text) from public, anon;
grant execute on function public.try_parse_uuid(text) to authenticated, service_role;

-- Secure Organization Onboarding RPC
-- Derives owner strictly from auth.uid(); prevents creating an organization on behalf of another user.
create or replace function public.create_organization(
  p_name text,
  p_business_email text,
  p_country text default 'United States',
  p_state text default '',
  p_business_address text default '',
  p_website text default null,
  p_primary_contact_name text default '',
  p_primary_contact_phone text default null
)
returns public.organizations
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_user_id uuid;
  v_user_email text;
  v_user_full_name text;
  v_website text;
  v_org public.organizations;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'Authentication required to create an organization'
      using errcode = '42501';
  end if;

  select coalesce(u.email, ''), coalesce(u.raw_user_meta_data ->> 'full_name', '')
    into v_user_email, v_user_full_name
  from auth.users u
  where u.id = v_user_id;

  if not found then
    raise exception 'Authenticated user record not found'
      using errcode = '42501';
  end if;

  insert into public.profiles (id, email, full_name)
  values (
    v_user_id,
    v_user_email,
    coalesce(nullif(trim(v_user_full_name), ''), nullif(trim(p_primary_contact_name), ''), '')
  )
  on conflict (id) do nothing;

  v_website := nullif(trim(coalesce(p_website, '')), '');

  insert into public.organizations (
    name,
    business_email,
    country,
    state,
    business_address,
    website,
    primary_contact_name,
    primary_contact_phone,
    owner_user_id
  )
  values (
    trim(p_name),
    trim(p_business_email),
    coalesce(nullif(trim(p_country), ''), 'United States'),
    trim(p_state),
    trim(p_business_address),
    v_website,
    trim(p_primary_contact_name),
    nullif(trim(coalesce(p_primary_contact_phone, '')), ''),
    v_user_id
  )
  returning * into v_org;

  insert into public.organization_members (
    organization_id,
    user_id,
    role,
    status
  )
  values (
    v_org.id,
    v_user_id,
    'owner',
    'active'
  );

  insert into public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    v_org.id,
    v_user_id,
    'organization.created',
    'organization',
    v_org.id,
    jsonb_build_object('name', v_org.name, 'owner_user_id', v_user_id)
  );

  return v_org;
end;
$$;

revoke all on function public.create_organization(text, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.create_organization(text, text, text, text, text, text, text, text) to authenticated, service_role;

-- Secure Organization Ownership Transfer RPC
-- Atomically updates organizations.owner_user_id and membership roles with audit logging.
create or replace function public.transfer_organization_ownership(
  p_organization_id uuid,
  p_new_owner_user_id uuid
)
returns public.organizations
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current_user_id uuid;
  v_org public.organizations;
  v_current_owner_member_id uuid;
  v_target_member_id uuid;
  v_target_previous_role public.org_member_role;
begin
  v_current_user_id := auth.uid();
  if v_current_user_id is null then
    raise exception 'Authentication required to transfer organization ownership'
      using errcode = '42501';
  end if;

  if p_organization_id is null or p_new_owner_user_id is null then
    raise exception 'Organization and target member identifiers are required';
  end if;

  select * into v_org
  from public.organizations
  where id = p_organization_id
  for update;

  if not found then
    raise exception 'Organization not found'
      using errcode = 'P0002';
  end if;

  if v_org.owner_user_id <> v_current_user_id then
    raise exception 'Only the current organization owner can transfer ownership'
      using errcode = '42501';
  end if;

  select id into v_current_owner_member_id
  from public.organization_members
  where organization_id = p_organization_id
    and user_id = v_current_user_id
    and role = 'owner'
    and status = 'active'
  for update;

  if not found then
    raise exception 'Caller must hold an active owner membership'
      using errcode = '42501';
  end if;

  if p_new_owner_user_id = v_current_user_id then
    raise exception 'Target user is already the organization owner';
  end if;

  select id, role into v_target_member_id, v_target_previous_role
  from public.organization_members
  where organization_id = p_organization_id
    and user_id = p_new_owner_user_id
    and status = 'active'
  for update;

  if not found then
    raise exception 'New owner must be an active member of the organization';
  end if;

  perform set_config('app.clearport_ownership_transfer', 'on', true);

  -- Promote target first so organization always retains at least one active owner
  update public.organization_members
  set role = 'owner'
  where id = v_target_member_id;

  update public.organizations
  set owner_user_id = p_new_owner_user_id
  where id = p_organization_id
  returning * into v_org;

  update public.organization_members
  set role = 'admin'
  where id = v_current_owner_member_id;

  perform set_config('app.clearport_ownership_transfer', 'off', true);

  insert into public.audit_logs (
    organization_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    p_organization_id,
    v_current_user_id,
    'organization.ownership_transferred',
    'organization',
    p_organization_id,
    jsonb_build_object(
      'previous_owner_user_id', v_current_user_id,
      'new_owner_user_id', p_new_owner_user_id,
      'target_previous_role', v_target_previous_role
    )
  );

  return v_org;
end;
$$;

revoke all on function public.transfer_organization_ownership(uuid, uuid) from public, anon;
grant execute on function public.transfer_organization_ownership(uuid, uuid) to authenticated, service_role;

-- Enforce shipment & container organization consistency + actor/field immutability
create or replace function public.validate_container_shipment_org()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_shipment_org uuid;
begin
  select organization_id into v_shipment_org
  from public.shipments
  where id = new.shipment_id;

  if v_shipment_org is null then
    raise exception 'Referenced shipment does not exist';
  end if;

  if v_shipment_org <> new.organization_id then
    raise exception 'Container organization_id must match shipment organization_id';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validate_container_org on public.containers;
create trigger trg_validate_container_org
  before insert or update on public.containers
  for each row execute function public.validate_container_shipment_org();

create or replace function public.protect_stage1_actor_fields()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null and new.created_by is distinct from auth.uid() then
      raise exception 'created_by must match the authenticated user'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if new.id is distinct from old.id then
    raise exception 'id is immutable';
  end if;
  if new.organization_id is distinct from old.organization_id then
    raise exception 'organization_id is immutable and cannot be changed';
  end if;
  if new.created_by is distinct from old.created_by then
    raise exception 'created_by is immutable';
  end if;
  if new.created_at is distinct from old.created_at then
    raise exception 'created_at is immutable';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_protect_shipments_actor on public.shipments;
create trigger trg_protect_shipments_actor
  before insert or update on public.shipments
  for each row execute function public.protect_stage1_actor_fields();

drop trigger if exists trg_protect_containers_actor on public.containers;
create trigger trg_protect_containers_actor
  before insert or update on public.containers
  for each row execute function public.protect_stage1_actor_fields();

-- Prevent direct inconsistent edits to organizations.owner_user_id
create or replace function public.protect_organization_owner_column()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'Organization id is immutable';
  end if;

  if new.created_at is distinct from old.created_at then
    raise exception 'Organization created_at is immutable';
  end if;

  if new.owner_user_id is distinct from old.owner_user_id then
    if coalesce(current_setting('app.clearport_ownership_transfer', true), '') <> 'on' then
      raise exception 'Organization ownership must be changed via transfer_organization_ownership()'
        using errcode = '42501';
    end if;

    if not exists (
      select 1
      from public.organization_members m
      where m.organization_id = new.id
        and m.user_id = new.owner_user_id
        and m.status = 'active'
    ) then
      raise exception 'New organization owner must be an active organization member';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_protect_org_owner_column on public.organizations;
create trigger trg_protect_org_owner_column
  before update on public.organizations
  for each row execute function public.protect_organization_owner_column();

-- Enforce ownership consistency across organization_members & always retain >= 1 active owner
create or replace function public.protect_organization_owner_membership()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_transfer boolean;
  v_org_owner uuid;
  v_other_owners integer;
begin
  v_transfer := (coalesce(current_setting('app.clearport_ownership_transfer', true), '') = 'on');

  if tg_op = 'INSERT' then
    select owner_user_id into v_org_owner
    from public.organizations
    where id = new.organization_id;

    if new.role = 'owner' then
      if new.status <> 'active' then
        raise exception 'Organization owner membership must be active';
      end if;
      if not v_transfer and new.user_id is distinct from v_org_owner then
        raise exception 'Owner role can only be assigned through organization creation or ownership transfer'
          using errcode = '42501';
      end if;
      if not v_transfer then
        select count(*) into v_other_owners
        from public.organization_members
        where organization_id = new.organization_id
          and role = 'owner'
          and status = 'active';
        if v_other_owners > 0 then
          raise exception 'Organization already has an active owner; use transfer_organization_ownership()';
        end if;
      end if;
    elsif new.user_id = v_org_owner then
      raise exception 'Organization owner must hold an active owner membership';
    end if;

    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id then
      raise exception 'Membership id is immutable';
    end if;
    if new.organization_id is distinct from old.organization_id then
      raise exception 'organization_id is immutable and cannot be changed';
    end if;
    if new.user_id is distinct from old.user_id then
      raise exception 'Membership user_id is immutable';
    end if;
    if new.created_at is distinct from old.created_at then
      raise exception 'Membership created_at is immutable';
    end if;

    select owner_user_id into v_org_owner
    from public.organizations
    where id = old.organization_id;

    if not v_transfer then
      if new.role = 'owner' and old.role <> 'owner' then
        raise exception 'Use transfer_organization_ownership() to assign organization ownership'
          using errcode = '42501';
      end if;

      if old.role = 'owner' and (new.role <> 'owner' or new.status <> 'active') then
        raise exception 'Organization owner membership cannot be demoted or deactivated directly'
          using errcode = '42501';
      end if;

      if new.user_id = v_org_owner and (new.role <> 'owner' or new.status <> 'active') then
        raise exception 'Organization owner must retain an active owner membership'
          using errcode = '42501';
      end if;
    end if;

    if old.role = 'owner' and old.status = 'active' and (new.role <> 'owner' or new.status <> 'active') then
      select count(*) into v_other_owners
      from public.organization_members
      where organization_id = old.organization_id
        and id <> old.id
        and role = 'owner'
        and status = 'active';
      if v_other_owners = 0 then
        raise exception 'Organization must retain at least one active owner';
      end if;
    end if;

    return new;
  end if;

  if tg_op = 'DELETE' then
    -- Permit cascade cleanup when the parent organization itself is being deleted
    select owner_user_id into v_org_owner
    from public.organizations
    where id = old.organization_id;

    if not found then
      return old;
    end if;

    if old.user_id = v_org_owner or (old.role = 'owner' and old.status = 'active') then
      select count(*) into v_other_owners
      from public.organization_members
      where organization_id = old.organization_id
        and id <> old.id
        and role = 'owner'
        and status = 'active';
      if v_other_owners = 0 or old.user_id = v_org_owner then
        raise exception 'Organization must retain at least one active owner; transfer ownership before removing member';
      end if;
    end if;

    return old;
  end if;

  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_protect_owner_membership on public.organization_members;
create trigger trg_protect_owner_membership
  before insert or update or delete on public.organization_members
  for each row execute function public.protect_organization_owner_membership();

-- Reusable immutability helper for Stage 2+ org-scoped tables
create or replace function public.prevent_organization_id_change()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.organization_id is distinct from old.organization_id then
    raise exception 'organization_id is immutable and cannot be changed';
  end if;
  return new;
end;
$$;

-- Append-only guard for audit_logs
create or replace function public.protect_audit_logs_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' then
    -- Permit PostgreSQL FK ON DELETE SET NULL on actor_user_id only when the profile was deleted
    if new.actor_user_id is null
       and old.actor_user_id is not null
       and not exists (select 1 from public.profiles where id = old.actor_user_id)
       and new.id is not distinct from old.id
       and new.organization_id is not distinct from old.organization_id
       and new.action is not distinct from old.action
       and new.entity_type is not distinct from old.entity_type
       and new.entity_id is not distinct from old.entity_id
       and new.metadata is not distinct from old.metadata
       and new.created_at is not distinct from old.created_at then
      return new;
    end if;
    raise exception 'Audit logs are append-only and cannot be modified';
  end if;

  if tg_op = 'DELETE' then
    if old.organization_id is not null and not exists (
      select 1 from public.organizations where id = old.organization_id
    ) then
      return old;
    end if;
    raise exception 'Audit logs are append-only and cannot be deleted';
  end if;

  return old;
end;
$$;

drop trigger if exists trg_protect_audit_logs_append_only on public.audit_logs;
create trigger trg_protect_audit_logs_append_only
  before update or delete on public.audit_logs
  for each row execute function public.protect_audit_logs_append_only();

-- =========================================================
-- 5. ROW LEVEL SECURITY (RLS)
-- =========================================================
alter table public.profiles enable row level security;
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.carriers enable row level security;
alter table public.shipments enable row level security;
alter table public.containers enable row level security;
alter table public.audit_logs enable row level security;

-- Profiles
drop policy if exists "Users view own profile or org teammates" on public.profiles;
create policy "Users view own profile or org teammates"
  on public.profiles for select
  to authenticated
  using (
    id = auth.uid()
    or exists (
      select 1
      from public.organization_members m1
      join public.organization_members m2 on m1.organization_id = m2.organization_id
      where m1.user_id = auth.uid()
        and m1.status = 'active'
        and m2.user_id = profiles.id
        and m2.status = 'active'
    )
  );

drop policy if exists "Users update own profile" on public.profiles;
create policy "Users update own profile"
  on public.profiles for update
  to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- Organizations (created via create_organization RPC or server service_role)
drop policy if exists "Members view own organizations" on public.organizations;
create policy "Members view own organizations"
  on public.organizations for select
  to authenticated
  using (public.is_org_member(id));

drop policy if exists "Admins update own organizations" on public.organizations;
create policy "Admins update own organizations"
  on public.organizations for update
  to authenticated
  using (public.is_org_admin(id))
  with check (public.is_org_admin(id));

-- Organization Members
drop policy if exists "Members view org roster" on public.organization_members;
create policy "Members view org roster"
  on public.organization_members for select
  to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Admins manage org members" on public.organization_members;
drop policy if exists "Admins insert org members" on public.organization_members;
create policy "Admins insert org members"
  on public.organization_members for insert
  to authenticated
  with check (
    public.is_org_admin(organization_id)
    and role <> 'owner'
  );

drop policy if exists "Admins update org members" on public.organization_members;
create policy "Admins update org members"
  on public.organization_members for update
  to authenticated
  using (
    public.is_org_admin(organization_id)
    and role <> 'owner'
  )
  with check (
    public.is_org_admin(organization_id)
    and role <> 'owner'
  );

drop policy if exists "Admins delete org members" on public.organization_members;
create policy "Admins delete org members"
  on public.organization_members for delete
  to authenticated
  using (
    public.is_org_admin(organization_id)
    and role <> 'owner'
  );

-- Carriers (Read-only reference data)
drop policy if exists "Authenticated users read carriers" on public.carriers;
create policy "Authenticated users read carriers"
  on public.carriers for select
  to authenticated
  using (true);

-- Shipments (Viewers read-only; Analysts/Admins/Owners write; Admins/Owners delete)
drop policy if exists "Members view org shipments" on public.shipments;
create policy "Members view org shipments"
  on public.shipments for select
  to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Members insert org shipments" on public.shipments;
drop policy if exists "Writers insert org shipments" on public.shipments;
create policy "Writers insert org shipments"
  on public.shipments for insert
  to authenticated
  with check (public.is_org_writer(organization_id) and created_by = auth.uid());

drop policy if exists "Members update org shipments" on public.shipments;
drop policy if exists "Writers update org shipments" on public.shipments;
create policy "Writers update org shipments"
  on public.shipments for update
  to authenticated
  using (public.is_org_writer(organization_id))
  with check (public.is_org_writer(organization_id));

drop policy if exists "Admins delete org shipments" on public.shipments;
create policy "Admins delete org shipments"
  on public.shipments for delete
  to authenticated
  using (public.is_org_admin(organization_id));

-- Containers (Viewers read-only; Analysts/Admins/Owners write; Admins/Owners delete)
drop policy if exists "Members view org containers" on public.containers;
create policy "Members view org containers"
  on public.containers for select
  to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists "Members insert org containers" on public.containers;
drop policy if exists "Writers insert org containers" on public.containers;
create policy "Writers insert org containers"
  on public.containers for insert
  to authenticated
  with check (public.is_org_writer(organization_id) and created_by = auth.uid());

drop policy if exists "Members update org containers" on public.containers;
drop policy if exists "Writers update org containers" on public.containers;
create policy "Writers update org containers"
  on public.containers for update
  to authenticated
  using (public.is_org_writer(organization_id))
  with check (public.is_org_writer(organization_id));

drop policy if exists "Admins delete org containers" on public.containers;
create policy "Admins delete org containers"
  on public.containers for delete
  to authenticated
  using (public.is_org_admin(organization_id));

-- Audit Logs (Read-only for org owners/admins)
drop policy if exists "Admins view org audit logs" on public.audit_logs;
create policy "Admins view org audit logs"
  on public.audit_logs for select
  to authenticated
  using (organization_id is not null and public.is_org_admin(organization_id));

-- =========================================================
-- 6. PRIVATE STORAGE BUCKET (STAGE 2 DOCUMENT STORAGE)
-- =========================================================
insert into storage.buckets (id, name, public)
values ('documents', 'documents', false)
on conflict (id) do update set public = false;

drop policy if exists "Org members read org documents" on storage.objects;
create policy "Org members read org documents"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'documents'
    and public.is_org_member(public.try_parse_uuid((storage.foldername(name))[1]))
    and char_length(name) > 37
    and name !~ '(^|/)\.\.(/|$)'
  );

drop policy if exists "Org members upload org documents" on storage.objects;
drop policy if exists "Org writers upload org documents" on storage.objects;
create policy "Org writers upload org documents"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'documents'
    and public.is_org_writer(public.try_parse_uuid((storage.foldername(name))[1]))
    and char_length(name) > 37
    and name !~ '(^|/)\.\.(/|$)'
  );

drop policy if exists "Org admins update org documents" on storage.objects;
create policy "Org admins update org documents"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'documents'
    and public.is_org_admin(public.try_parse_uuid((storage.foldername(name))[1]))
    and char_length(name) > 37
    and name !~ '(^|/)\.\.(/|$)'
  )
  with check (
    bucket_id = 'documents'
    and public.is_org_admin(public.try_parse_uuid((storage.foldername(name))[1]))
    and char_length(name) > 37
    and name !~ '(^|/)\.\.(/|$)'
  );

drop policy if exists "Org admins delete org documents" on storage.objects;
create policy "Org admins delete org documents"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'documents'
    and public.is_org_admin(public.try_parse_uuid((storage.foldername(name))[1]))
    and char_length(name) > 37
    and name !~ '(^|/)\.\.(/|$)'
  );

-- =========================================================
-- 7. SEED MAJOR OCEAN CARRIERS
-- =========================================================
insert into public.carriers (scac, name, website) values
  ('MAEU', 'Maersk', 'https://www.maersk.com'),
  ('MSCU', 'Mediterranean Shipping Company (MSC)', 'https://www.msc.com'),
  ('CMDU', 'CMA CGM', 'https://www.cma-cgm.com'),
  ('COSU', 'COSCO Shipping', 'https://lines.coscoshipping.com'),
  ('HLCU', 'Hapag-Lloyd', 'https://www.hapag-lloyd.com'),
  ('ONEY', 'Ocean Network Express (ONE)', 'https://www.one-line.com'),
  ('EGLV', 'Evergreen Line', 'https://www.evergreen-line.com'),
  ('YMLU', 'Yang Ming Marine Transport', 'https://www.yangming.com'),
  ('ZIMU', 'ZIM Integrated Shipping', 'https://www.zim.com'),
  ('HDMU', 'HMM', 'https://www.hmm21.com')
on conflict (scac) do nothing;
