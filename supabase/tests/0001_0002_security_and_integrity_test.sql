-- ClearPort PostgreSQL Security, Integrity & Workflow Verification Suite
-- Target: Disposable/staging Supabase PostgreSQL with migrations 0001_stage1_foundation.sql
--         and 0002_stage2_to_6_architecture.sql applied.
-- Execution: psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/0001_0002_security_and_integrity_test.sql
-- Wrapped in BEGIN / ROLLBACK so all test fixtures and assertions roll back cleanly.

begin;

do $$
declare
  v_owner_a uuid := gen_random_uuid();
  v_admin_a uuid := gen_random_uuid();
  v_analyst_a uuid := gen_random_uuid();
  v_viewer_a uuid := gen_random_uuid();
  v_invited_a uuid := gen_random_uuid();
  v_user_b uuid := gen_random_uuid();

  -- Static bcrypt placeholder hash so seeding auth.users does not depend on pgcrypto schema search_path
  v_pw_hash text := '$2a$10$7EqJtq98hPqEX7fNZaFWoOHiH6z6k5e3J8f0r7p1uX2vY4wZ6aB8e';

  v_org_a public.organizations;
  v_org_b public.organizations;

  v_ship_a uuid;
  v_ship_b uuid;
  v_cont_a uuid;
  v_cont_b uuid;
  v_cont_draft uuid;
  v_doc_a uuid;
  v_doc_draft uuid;
  v_doc_ver_a uuid;
  v_doc_b uuid;
  v_inv_a uuid;
  v_inv_draft uuid;
  v_inv_b uuid;
  v_item_a uuid;
  v_item_a2 uuid;
  v_item_draft uuid;
  v_run_a uuid;
  v_run_a2 uuid;
  v_run_b uuid;
  v_finding_a uuid;
  v_disp_a uuid;
  v_disp_draft uuid;
  v_disp_b uuid;
  v_evid_a uuid;
  v_rec_a uuid;
  v_rec_pending uuid;
  v_rec_rejected uuid;
  v_rec_draft uuid;
  v_notif_personal_a uuid;

  v_count bigint;
  v_sum bigint;
  v_text text;
  v_bool boolean;
  v_sqlstate text;
  v_err_msg text;
begin
  -- Seed test identities in auth.users (triggers handle_new_user -> public.profiles)
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at)
  values
    (v_owner_a,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner.a@clearport.test',   v_pw_hash, now(), '{"full_name":"Owner A"}'::jsonb,   now(), now()),
    (v_admin_a,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin.a@clearport.test',   v_pw_hash, now(), '{"full_name":"Admin A"}'::jsonb,   now(), now()),
    (v_analyst_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'analyst.a@clearport.test', v_pw_hash, now(), '{"full_name":"Analyst A"}'::jsonb, now(), now()),
    (v_viewer_a,  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'viewer.a@clearport.test',  v_pw_hash, now(), '{"full_name":"Viewer A"}'::jsonb,  now(), now()),
    (v_invited_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'invited.a@clearport.test', v_pw_hash, now(), '{"full_name":"Invited A"}'::jsonb, now(), now()),
    (v_user_b,    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner.b@clearport.test',   v_pw_hash, now(), '{"full_name":"Owner B"}'::jsonb,   now(), now());

  -- =========================================================
  -- 1. ORGANIZATION ONBOARDING & AUTHENTICATION CHECKS
  -- =========================================================
  set local role anon;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '{"role":"anon"}'::text, true);

  v_sqlstate := null; v_err_msg := null;
  begin
    perform public.create_organization('Anon Org', 'anon@test.example', 'United States', 'CA', '100 Main St, LA, CA', null, 'Anon', null);
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = '42501', format('anon must fail create_organization with 42501, got %s (%s)', v_sqlstate, v_err_msg);
  reset role;

  -- Authenticated Owner A creates Org A
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_a::text, 'role', 'authenticated')::text, true);
  v_org_a := public.create_organization('Pacific Imports LLC', 'ops@pacific.test', 'United States', 'California', '450 Oceangate, Long Beach, CA', 'https://pacific.test', 'Owner A', null);
  assert v_org_a.owner_user_id = v_owner_a, 'Org A owner must match auth.uid()';

  select count(*) into v_count from public.organization_members
  where organization_id = v_org_a.id and user_id = v_owner_a and role = 'owner' and status = 'active';
  assert v_count = 1, 'create_organization must assign active owner membership to auth.uid()';

  -- Authenticated Owner B creates Org B
  perform set_config('request.jwt.claim.sub', v_user_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_user_b::text, 'role', 'authenticated')::text, true);
  v_org_b := public.create_organization('Atlantic Freight Corp', 'ops@atlantic.test', 'United States', 'New Jersey', '200 Port St, Newark, NJ', 'https://atlantic.test', 'Owner B', null);
  assert v_org_b.owner_user_id = v_user_b, 'Org B owner must match auth.uid()';

  -- Owner A adds Admin A, Analyst A, Viewer A, and an Invited user
  perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_a::text, 'role', 'authenticated')::text, true);
  insert into public.organization_members (organization_id, user_id, role, status)
  values
    (v_org_a.id, v_admin_a,   'admin',   'active'),
    (v_org_a.id, v_analyst_a, 'analyst', 'active'),
    (v_org_a.id, v_viewer_a,  'viewer',  'active'),
    (v_org_a.id, v_invited_a, 'admin',   'invited');

  -- =========================================================
  -- 2. UNAUTHORIZED ACCESS, RBAC & PROFILE EMAIL PROTECTION
  -- =========================================================
  perform set_config('request.jwt.claim.sub', v_viewer_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_viewer_a::text, 'role', 'authenticated')::text, true);
  select count(*) into v_count from public.organizations where id = v_org_a.id;
  assert v_count = 1, 'Viewer must read own organization';

  v_sqlstate := null; v_err_msg := null;
  begin
    insert into public.shipments (organization_id, shipment_reference, bill_of_lading_number, port_of_discharge, created_by)
    values (v_org_a.id, 'VIEW-FAIL', 'BOL1234', 'USLAX', v_viewer_a);
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = '42501', format('Viewer shipment insert must fail RLS with 42501, got %s (%s)', v_sqlstate, v_err_msg);

  -- Analyst A cannot administer memberships or read audit_logs
  perform set_config('request.jwt.claim.sub', v_analyst_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_analyst_a::text, 'role', 'authenticated')::text, true);
  v_sqlstate := null; v_err_msg := null;
  begin
    insert into public.organization_members (organization_id, user_id, role, status)
    values (v_org_a.id, v_user_b, 'viewer', 'active');
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = '42501', format('Analyst membership insert must fail with 42501, got %s (%s)', v_sqlstate, v_err_msg);

  select count(*) into v_count from public.audit_logs where organization_id = v_org_a.id;
  assert v_count = 0, 'Analyst must not read organization audit_logs';

  -- Profile email cannot be altered independently of auth.users
  v_sqlstate := null; v_err_msg := null;
  begin
    update public.profiles set email = 'spoofed@evil.test' where id = v_analyst_a;
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = '42501' and v_err_msg like '%Supabase Auth email%',
    format('Profile email spoof must fail with 42501, got %s (%s)', v_sqlstate, v_err_msg);

  -- =========================================================
  -- 3. NOTIFICATION PRIVACY
  -- =========================================================
  perform set_config('request.jwt.claim.sub', v_admin_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_a::text, 'role', 'authenticated')::text, true);
  v_notif_personal_a := gen_random_uuid();
  insert into public.notifications (id, organization_id, user_id, category, title, body)
  values (v_notif_personal_a, v_org_a.id, v_analyst_a, 'dispute', 'Personal Notice', 'Assigned to Analyst A');

  select count(*) into v_count from public.notifications where id = v_notif_personal_a;
  assert v_count = 0, 'Admin must not read another user personal notification';

  perform set_config('request.jwt.claim.sub', v_viewer_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_viewer_a::text, 'role', 'authenticated')::text, true);
  select count(*) into v_count from public.notifications where id = v_notif_personal_a;
  assert v_count = 0, 'Viewer must not read another user personal notification';

  update public.notifications set read_at = now() where id = v_notif_personal_a;
  get diagnostics v_count = row_count;
  assert v_count = 0, 'Other org members must not update Analyst A personal notification';

  perform set_config('request.jwt.claim.sub', v_analyst_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_analyst_a::text, 'role', 'authenticated')::text, true);
  select count(*) into v_count from public.notifications where id = v_notif_personal_a;
  assert v_count = 1, 'Intended recipient must read own personal notification';

  -- =========================================================
  -- 4. OWNERSHIP TRANSFER, UNAUTHORIZED CHANGES & SOLE OWNER PROTECTION
  -- =========================================================
  perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_a::text, 'role', 'authenticated')::text, true);

  -- Direct owner_user_id update blocked
  v_sqlstate := null; v_err_msg := null;
  begin
    update public.organizations set owner_user_id = v_admin_a where id = v_org_a.id;
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = '42501' and v_err_msg like '%transfer_organization_ownership%',
    format('Direct owner_user_id update must fail with 42501, got %s (%s)', v_sqlstate, v_err_msg);

  -- Direct promotion of member to owner blocked
  v_sqlstate := null; v_err_msg := null;
  begin
    update public.organization_members set role = 'owner' where organization_id = v_org_a.id and user_id = v_admin_a;
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = '42501', format('Direct promotion to owner must fail with 42501, got %s (%s)', v_sqlstate, v_err_msg);

  -- Direct INSERT of a second owner membership blocked
  v_sqlstate := null; v_err_msg := null;
  begin
    insert into public.organization_members (organization_id, user_id, role, status)
    values (v_org_a.id, v_user_b, 'owner', 'active');
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = '42501', format('Direct INSERT with owner role must fail with 42501, got %s (%s)', v_sqlstate, v_err_msg);

  -- Cannot transfer ownership to non-member or invited member
  v_sqlstate := null; v_err_msg := null;
  begin
    perform public.transfer_organization_ownership(v_org_a.id, v_user_b);
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = 'P0001' and v_err_msg like '%active member%',
    format('Transfer to non-member must fail with P0001, got %s (%s)', v_sqlstate, v_err_msg);

  v_sqlstate := null; v_err_msg := null;
  begin
    perform public.transfer_organization_ownership(v_org_a.id, v_invited_a);
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = 'P0001' and v_err_msg like '%active member%',
    format('Transfer to invited member must fail with P0001, got %s (%s)', v_sqlstate, v_err_msg);

  -- Non-owner Admin cannot call transfer_organization_ownership
  perform set_config('request.jwt.claim.sub', v_admin_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_a::text, 'role', 'authenticated')::text, true);
  v_sqlstate := null; v_err_msg := null;
  begin
    perform public.transfer_organization_ownership(v_org_a.id, v_admin_a);
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = '42501', format('Admin must not transfer ownership, got %s (%s)', v_sqlstate, v_err_msg);

  -- Valid ownership transfer from Owner A -> Admin A
  perform set_config('request.jwt.claim.sub', v_owner_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner_a::text, 'role', 'authenticated')::text, true);
  v_org_a := public.transfer_organization_ownership(v_org_a.id, v_admin_a);
  assert v_org_a.owner_user_id = v_admin_a, 'Ownership transfer must update organizations.owner_user_id';

  select count(*) into v_count from public.organization_members
  where organization_id = v_org_a.id and user_id = v_admin_a and role = 'owner' and status = 'active';
  assert v_count = 1, 'New owner must hold active owner role';

  select count(*) into v_count from public.organization_members
  where organization_id = v_org_a.id and user_id = v_owner_a and role = 'admin' and status = 'active';
  assert v_count = 1, 'Previous owner must be demoted to admin';

  -- Demoted previous owner can no longer transfer ownership
  v_sqlstate := null; v_err_msg := null;
  begin
    perform public.transfer_organization_ownership(v_org_a.id, v_owner_a);
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = '42501', format('Demoted owner must fail transfer with 42501, got %s (%s)', v_sqlstate, v_err_msg);

  -- Sole active owner cannot be deleted, demoted, or suspended (via RLS and via privileged trigger check)
  perform set_config('request.jwt.claim.sub', v_admin_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_a::text, 'role', 'authenticated')::text, true);

  delete from public.organization_members where organization_id = v_org_a.id and user_id = v_admin_a;
  get diagnostics v_count = row_count;
  assert v_count = 0, 'RLS must block deleting active owner membership';

  update public.organization_members set status = 'suspended' where organization_id = v_org_a.id and user_id = v_admin_a;
  get diagnostics v_count = row_count;
  assert v_count = 0, 'RLS must block suspending active owner membership';

  -- Verify trigger protection even when bypassing RLS as table owner
  reset role;
  v_sqlstate := null; v_err_msg := null;
  begin
    update public.organization_members set status = 'suspended' where organization_id = v_org_a.id and user_id = v_admin_a;
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = '42501' and v_err_msg like '%demoted or deactivated%',
    format('Trigger must block suspending sole active owner, got %s (%s)', v_sqlstate, v_err_msg);

  v_sqlstate := null; v_err_msg := null;
  begin
    delete from public.organization_members where organization_id = v_org_a.id and user_id = v_admin_a;
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = 'P0001' and v_err_msg like '%retain at least one active owner%',
    format('Trigger must block deleting sole active owner, got %s (%s)', v_sqlstate, v_err_msg);

  set local role authenticated;

  -- =========================================================
  -- 5. SEED ORG A & ORG B RECORDS + CROSS-ORG & STORAGE ISOLATION
  -- =========================================================
  perform set_config('request.jwt.claim.sub', v_analyst_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_analyst_a::text, 'role', 'authenticated')::text, true);

  insert into public.shipments (organization_id, shipment_reference, bill_of_lading_number, port_of_discharge, created_by)
  values (v_org_a.id, 'IMP-A-1', 'MAEU100001', 'Los Angeles, CA', v_analyst_a)
  returning id into v_ship_a;

  insert into public.containers (organization_id, shipment_id, container_number, created_by)
  values
    (v_org_a.id, v_ship_a, 'CSQU3054383', v_analyst_a),
    (v_org_a.id, v_ship_a, 'CSQU3054384', v_analyst_a);

  select id into v_cont_a from public.containers where organization_id = v_org_a.id and container_number = 'CSQU3054383';
  select id into v_cont_draft from public.containers where organization_id = v_org_a.id and container_number = 'CSQU3054384';

  insert into public.documents (organization_id, storage_path, original_filename, mime_type, byte_size, uploaded_by)
  values (v_org_a.id, v_org_a.id::text || '/inv-a.pdf', 'inv-a.pdf', 'application/pdf', 1024, v_analyst_a)
  returning id into v_doc_a;

  insert into public.documents (organization_id, storage_path, original_filename, mime_type, byte_size, uploaded_by)
  values (v_org_a.id, v_org_a.id::text || '/draft-doc-a.pdf', 'draft-doc-a.pdf', 'application/pdf', 512, v_analyst_a)
  returning id into v_doc_draft;

  insert into public.documents (organization_id, storage_path, original_filename, mime_type, byte_size, uploaded_by)
  values (v_org_a.id, v_org_a.id::text || '/credit-memo-a.pdf', 'credit-memo-a.pdf', 'application/pdf', 2048, v_analyst_a)
  returning id into v_doc_ver_a;

  perform set_config('request.jwt.claim.sub', v_user_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_user_b::text, 'role', 'authenticated')::text, true);

  insert into public.shipments (organization_id, shipment_reference, bill_of_lading_number, port_of_discharge, created_by)
  values (v_org_b.id, 'IMP-B-1', 'MSCU200002', 'Newark, NJ', v_user_b)
  returning id into v_ship_b;

  insert into public.containers (organization_id, shipment_id, container_number, created_by)
  values (v_org_b.id, v_ship_b, 'MSCU1234567', v_user_b)
  returning id into v_cont_b;

  insert into public.documents (organization_id, storage_path, original_filename, mime_type, byte_size, uploaded_by)
  values (v_org_b.id, v_org_b.id::text || '/inv-b.pdf', 'inv-b.pdf', 'application/pdf', 1024, v_user_b)
  returning id into v_doc_b;

  insert into public.invoices (organization_id, document_id, shipment_id, invoice_number, total_amount_cents, created_by)
  values (v_org_b.id, v_doc_b, v_ship_b, 'INV-B-001', 50000, v_user_b)
  returning id into v_inv_b;

  insert into public.audit_runs (organization_id, invoice_id, engine_version, status, executed_by)
  values (v_org_b.id, v_inv_b, 'v1.0.0', 'running', v_user_b)
  returning id into v_run_b;

  insert into public.disputes (organization_id, invoice_id, case_number, recipient_name, subject, draft_body, claimed_amount_cents, created_by)
  values (v_org_b.id, v_inv_b, 'CASE-B-001', 'MSC Billing', 'Detention Overcharge', 'Draft B', 20000, v_user_b)
  returning id into v_disp_b;

  -- Path traversal and wrong-org document paths must fail
  v_sqlstate := null; v_err_msg := null;
  begin
    insert into public.documents (organization_id, storage_path, original_filename, mime_type, byte_size, uploaded_by)
    values (v_org_b.id, v_org_b.id::text || '/../' || v_org_a.id::text || '/steal.pdf', 'steal.pdf', 'application/pdf', 100, v_user_b);
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = 'P0001' and v_err_msg like '%storage_path%',
    format('Document path traversal must fail, got %s (%s)', v_sqlstate, v_err_msg);

  -- Storage bucket is private and enforces org isolation (storage.buckets is hidden from authenticated by RLS)
  reset role;
  select public into v_bool from storage.buckets where id = 'documents';
  assert v_bool is false, 'storage.buckets documents must remain private (public = false)';
  set local role authenticated;

  -- Viewer cannot upload to storage.objects
  perform set_config('request.jwt.claim.sub', v_viewer_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_viewer_a::text, 'role', 'authenticated')::text, true);
  v_sqlstate := null; v_err_msg := null;
  begin
    insert into storage.objects (bucket_id, name) values ('documents', v_org_a.id::text || '/viewer-denied.pdf');
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = '42501', format('Viewer must be blocked from uploading to storage.objects, got %s (%s)', v_sqlstate, v_err_msg);

  -- Analyst A CAN upload to Org A folder and read it, CANNOT upload to Org B folder
  perform set_config('request.jwt.claim.sub', v_analyst_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_analyst_a::text, 'role', 'authenticated')::text, true);
  insert into storage.objects (bucket_id, name) values ('documents', v_org_a.id::text || '/inv-a.pdf');

  select count(*) into v_count from storage.objects where bucket_id = 'documents' and name = v_org_a.id::text || '/inv-a.pdf';
  assert v_count = 1, 'Org A member must read own org storage object';

  v_sqlstate := null; v_err_msg := null;
  begin
    insert into storage.objects (bucket_id, name) values ('documents', v_org_b.id::text || '/forged.pdf');
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_err_msg = message_text;
  end;
  assert v_sqlstate = '42501', format('Org A user upload to Org B folder must fail with 42501, got %s (%s)', v_sqlstate, v_err_msg);

  -- Org B cannot read or update Org A storage object (direct DELETE is globally blocked by storage.protect_delete)
  perform set_config('request.jwt.claim.sub', v_user_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_user_b::text, 'role', 'authenticated')::text, true);
  select count(*) into v_count from storage.objects where bucket_id = 'documents' and name = v_org_a.id::text || '/inv-a.pdf';
  assert v_count = 0, 'Org B user must not read Org A storage objects';

  update storage.objects set metadata = '{}'::jsonb where bucket_id = 'documents' and name = v_org_a.id::text || '/inv-a.pdf';
  get diagnostics v_count = row_count;
  assert v_count = 0, 'Org B user must not update Org A storage objects';

  -- Cross-org FK checks across Stage 1 & Stage 2 tables
  perform set_config('request.jwt.claim.sub', v_analyst_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_analyst_a::text, 'role', 'authenticated')::text, true);

  v_sqlstate := null;
  begin
    insert into public.containers (organization_id, shipment_id, container_number, created_by)
    values (v_org_a.id, v_ship_b, 'MSKU9999999', v_analyst_a);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Cross-org container->shipment reference must fail';

  v_sqlstate := null;
  begin
    insert into public.invoices (organization_id, document_id, invoice_number, total_amount_cents, created_by)
    values (v_org_a.id, v_doc_b, 'INV-CROSS-1', 10000, v_analyst_a);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Cross-org invoice->document reference must fail';

  v_sqlstate := null;
  begin
    insert into public.invoice_line_items (organization_id, invoice_id, container_id, charge_type, quantity, unit_rate_cents)
    values (v_org_a.id, v_inv_b, v_cont_a, 'demurrage', 1, 1000);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Cross-org line_item->invoice reference must fail';

  v_sqlstate := null;
  begin
    insert into public.audit_runs (organization_id, invoice_id, engine_version, status, executed_by)
    values (v_org_a.id, v_inv_b, 'v1.0.0', 'running', v_analyst_a);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Cross-org audit_run->invoice reference must fail';

  v_sqlstate := null;
  begin
    insert into public.disputes (organization_id, invoice_id, case_number, recipient_name, subject, draft_body, claimed_amount_cents, created_by)
    values (v_org_a.id, v_inv_b, 'CASE-CROSS', 'MSC', 'Cross', 'Cross', 1000, v_analyst_a);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Cross-org dispute->invoice reference must fail';

  v_sqlstate := null;
  begin
    insert into public.dispute_events (organization_id, dispute_id, event_type, description)
    values (v_org_a.id, v_disp_b, 'note', 'Cross-org event');
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Cross-org dispute_event->dispute reference must fail';

  v_sqlstate := null;
  begin
    insert into public.recoveries (organization_id, dispute_id, invoice_id, recovery_type, amount_cents)
    values (v_org_a.id, v_disp_b, v_inv_b, 'credit_memo', 1000);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Cross-org recovery reference must fail';

  -- Changing organization_id on existing shipment fails
  v_sqlstate := null;
  begin
    update public.shipments set organization_id = v_org_b.id where id = v_ship_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate in ('42501', 'P0001'), 'Changing organization_id must fail';

  -- =========================================================
  -- 6. FINANCIAL VALIDATION, RECALCULATION, CORRECTIONS & AUDIT IMMUTABILITY
  -- =========================================================
  insert into public.invoices (organization_id, document_id, shipment_id, invoice_number, invoice_date, due_date, currency, subtotal_cents, total_amount_cents, extraction_confidence, created_by)
  values (v_org_a.id, v_doc_a, v_ship_a, 'INV-A-001', '2026-11-20', '2026-12-20', 'USD', 100, 100, 0.9600, v_analyst_a)
  returning id into v_inv_a;

  -- Check constraints on currency, extraction_confidence, unit_rate_cents, and date ranges
  v_sqlstate := null;
  begin
    insert into public.invoices (organization_id, invoice_number, currency, total_amount_cents, created_by)
    values (v_org_a.id, 'INV-BAD-CUR', 'usd', 100, v_analyst_a);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = '23514', 'Lowercase currency must fail CHECK constraint 23514';

  v_sqlstate := null;
  begin
    insert into public.invoices (organization_id, invoice_number, extraction_confidence, total_amount_cents, created_by)
    values (v_org_a.id, 'INV-BAD-CONF', 1.2500, 100, v_analyst_a);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = '23514', 'Confidence > 1 must fail CHECK constraint 23514';

  v_sqlstate := null;
  begin
    insert into public.invoices (organization_id, invoice_number, invoice_date, due_date, total_amount_cents, created_by)
    values (v_org_a.id, 'INV-BAD-DATE', '2026-11-20', '2026-11-10', 100, v_analyst_a);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = '23514', 'due_date < invoice_date must fail CHECK constraint 23514';

  v_sqlstate := null;
  begin
    insert into public.invoice_line_items (organization_id, invoice_id, charge_type, quantity, unit_rate_cents)
    values (v_org_a.id, v_inv_a, 'demurrage', 1, -500);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = '23514', 'Negative unit_rate_cents must fail CHECK constraint 23514';

  -- Client-tampered line_total_cents overridden by DB calculation + recalculate_invoice_totals
  insert into public.invoice_line_items (organization_id, invoice_id, container_id, charge_type, quantity, unit_rate_cents, line_total_cents)
  values (v_org_a.id, v_inv_a, v_cont_a, 'demurrage', 3, 15000, 1)
  returning id into v_item_a;

  insert into public.invoice_line_items (organization_id, invoice_id, container_id, charge_type, quantity, unit_rate_cents, line_total_cents)
  values (v_org_a.id, v_inv_a, v_cont_a, 'detention', 2, 10000, 1)
  returning id into v_item_a2;

  select line_total_cents into v_count from public.invoice_line_items where id = v_item_a;
  assert v_count = 45000, 'line_total_cents must be computed server-side from quantity * unit_rate_cents';

  perform public.recalculate_invoice_totals(v_inv_a);
  select subtotal_cents, total_amount_cents into v_sum, v_count from public.invoices where id = v_inv_a;
  assert v_sum = 65000 and v_count = 65000, 'recalculate_invoice_totals must sum database line items (45000 + 20000)';

  -- Mark reviewed via RPC -> locks line items & direct invoice edits
  perform public.mark_invoice_reviewed(v_inv_a);
  select status into v_text from public.invoices where id = v_inv_a;
  assert v_text = 'reviewed', 'mark_invoice_reviewed must set status = reviewed';

  v_sqlstate := null;
  begin
    perform public.recalculate_invoice_totals(v_inv_a);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'recalculate_invoice_totals must fail after invoice is reviewed';

  v_sqlstate := null;
  begin
    insert into public.invoice_line_items (organization_id, invoice_id, charge_type, quantity, unit_rate_cents)
    values (v_org_a.id, v_inv_a, 'storage', 1, 5000);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Cannot add line items directly once invoice is reviewed';

  -- Audit run + finding + complete_audit_run
  insert into public.audit_runs (organization_id, invoice_id, engine_version, status, findings_count, potential_discrepancy_cents, executed_by)
  values (v_org_a.id, v_inv_a, 'v1.0.0', 'running', 99, 999999, v_analyst_a)
  returning id into v_run_a;

  insert into public.audit_findings (organization_id, audit_run_id, invoice_id, line_item_id, finding_category, classification, summary, explanation, potential_impact_cents)
  values (v_org_a.id, v_run_a, v_inv_a, v_item_a, 'free_time_overlap', 'confirmed_discrepancy', 'Billed inside free time', 'Container billed before LFD expiry', 15000)
  returning id into v_finding_a;

  -- Cross-org / mismatched finding->invoice rejected
  v_sqlstate := null;
  begin
    insert into public.audit_findings (organization_id, audit_run_id, invoice_id, finding_category, classification, summary, explanation, potential_impact_cents)
    values (v_org_a.id, v_run_b, v_inv_a, 'bad', 'missing_information', 'Cross', 'Cross', 0);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Cross-org audit finding must fail';

  perform public.complete_audit_run(v_run_a);
  select findings_count, potential_discrepancy_cents into v_count, v_sum from public.audit_runs where id = v_run_a;
  assert v_count = 1 and v_sum = 15000, 'Completed audit run must recompute findings_count & potential_discrepancy_cents';

  -- Cannot re-complete completed audit run or insert findings into completed run
  v_sqlstate := null;
  begin
    perform public.complete_audit_run(v_run_a);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Re-completing finalized audit run must fail';

  v_sqlstate := null;
  begin
    insert into public.audit_findings (organization_id, audit_run_id, invoice_id, finding_category, classification, summary, explanation, potential_impact_cents)
    values (v_org_a.id, v_run_a, v_inv_a, 'extra', 'missing_information', 'Late', 'Late', 100);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Cannot add findings to completed audit run';

  -- Controlled finding resolution logs audit trail (verified as org owner/admin since analysts cannot read audit_logs)
  perform public.resolve_audit_finding(v_finding_a, 'disputed', 'Confirmed overlapping demurrage charges');
  perform set_config('request.jwt.claim.sub', v_admin_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_a::text, 'role', 'authenticated')::text, true);
  select count(*) into v_count from public.audit_logs
  where organization_id = v_org_a.id and action = 'audit_finding.resolution_updated';
  assert v_count = 1, 'resolve_audit_finding must record an audit log entry';
  perform set_config('request.jwt.claim.sub', v_analyst_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_analyst_a::text, 'role', 'authenticated')::text, true);

  -- Completed audit run & finding immutability (verify both RLS and triggers)
  update public.audit_runs set potential_discrepancy_cents = 0 where id = v_run_a;
  get diagnostics v_count = row_count;
  assert v_count = 0, 'RLS must prevent updating completed audit run';

  update public.audit_findings set potential_impact_cents = 0 where id = v_finding_a;
  get diagnostics v_count = row_count;
  assert v_count = 0, 'RLS must prevent editing completed audit findings directly';

  reset role;
  v_sqlstate := null;
  begin
    update public.audit_runs set potential_discrepancy_cents = 0 where id = v_run_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Trigger must keep completed audit run immutable';

  v_sqlstate := null;
  begin
    update public.audit_findings set potential_impact_cents = 0 where id = v_finding_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = '42501', 'Trigger must block direct edits to completed audit findings';

  v_sqlstate := null;
  begin
    delete from public.audit_findings where id = v_finding_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Trigger must block deleting completed audit findings';
  set local role authenticated;

  -- Rerunning audit creates a new audit run
  insert into public.audit_runs (organization_id, invoice_id, engine_version, status, executed_by)
  values (v_org_a.id, v_inv_a, 'v1.0.1', 'running', v_analyst_a)
  returning id into v_run_a2;
  assert v_run_a2 <> v_run_a, 'Rerunning audit must create a new audit run';

  -- Audited invoice financial values locked against direct edit & analyst correction
  v_sqlstate := null;
  begin
    update public.invoices set total_amount_cents = 1000 where id = v_inv_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = '42501', 'Audited invoice financial fields must be locked against direct edits';

  v_sqlstate := null;
  begin
    perform public.correct_invoice_financials(v_inv_a, 'Analyst attempt', 30000, 30000, 'USD');
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = '42501', 'Analyst must not execute correct_invoice_financials';

  -- Admin correction with reason succeeds before dispute submission and writes audit trail
  perform set_config('request.jwt.claim.sub', v_admin_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_a::text, 'role', 'authenticated')::text, true);
  perform public.correct_invoice_financials(v_inv_a, 'Carrier issued revised billing subtotal', 30000, 30000, 'USD');

  select count(*) into v_count from public.audit_logs
  where organization_id = v_org_a.id and action = 'invoice.financials_corrected' and entity_id = v_inv_a;
  assert v_count = 1, 'correct_invoice_financials must write audit log';

  -- =========================================================
  -- 7. DISPUTE APPROVAL, SUBMISSION SNAPSHOTS & APPEND-ONLY EVENTS
  -- =========================================================
  perform set_config('request.jwt.claim.sub', v_analyst_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_analyst_a::text, 'role', 'authenticated')::text, true);

  insert into public.disputes (organization_id, invoice_id, case_number, recipient_name, subject, draft_body, claimed_amount_cents, created_by)
  values (v_org_a.id, v_inv_a, 'CASE-A-001', 'Maersk Billing', 'Demurrage Overcharge', 'Please review LFD overlap on CSQU3054383.', 15000, v_analyst_a)
  returning id into v_disp_a;

  insert into public.dispute_evidence (organization_id, dispute_id, document_id, finding_id, note)
  values (v_org_a.id, v_disp_a, v_doc_a, v_finding_a, 'Primary invoice PDF')
  returning id into v_evid_a;

  -- Direct submission without approval fails; analyst cannot approve
  v_sqlstate := null;
  begin
    update public.disputes set status = 'submitted' where id = v_disp_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = '42501', 'Direct dispute status transition to submitted must fail';

  v_sqlstate := null;
  begin
    perform public.approve_dispute(v_disp_a);
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = '42501', 'Analyst must not approve disputes';

  -- Admin approves, Writer submits -> snapshots preserved & events appended
  perform set_config('request.jwt.claim.sub', v_admin_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_a::text, 'role', 'authenticated')::text, true);
  perform public.approve_dispute(v_disp_a);

  perform set_config('request.jwt.claim.sub', v_analyst_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_analyst_a::text, 'role', 'authenticated')::text, true);
  perform public.submit_dispute(v_disp_a);

  select count(*) into v_count from public.disputes
  where id = v_disp_a
    and status = 'submitted'
    and approved_by = v_admin_a
    and approved_at is not null
    and submitted_by = v_analyst_a
    and submitted_at is not null
    and submitted_subject = 'Demurrage Overcharge'
    and submitted_body = 'Please review LFD overlap on CSQU3054383.'
    and submitted_amount_cents = 15000;
  assert v_count = 1, 'submit_dispute must freeze immutable submission snapshot and approval/submission actors';

  -- Once a dispute is submitted, invoice financial values can no longer be corrected
  perform set_config('request.jwt.claim.sub', v_admin_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_a::text, 'role', 'authenticated')::text, true);
  v_sqlstate := null;
  begin
    perform public.correct_invoice_financials(v_inv_a, 'Late attempt after dispute submission', 25000, 25000, 'USD');
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'correct_invoice_financials must fail once a dispute is submitted';

  -- Submitted dispute content, evidence, and events are immutable / append-only
  perform set_config('request.jwt.claim.sub', v_analyst_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_analyst_a::text, 'role', 'authenticated')::text, true);
  v_sqlstate := null;
  begin
    update public.disputes set claimed_amount_cents = 99999 where id = v_disp_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Submitted dispute claimed amount must be immutable';

  v_sqlstate := null;
  begin
    update public.dispute_evidence set note = 'Tampered note' where id = v_evid_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Submitted dispute evidence must be immutable';

  select count(*) into v_count from public.dispute_events where dispute_id = v_disp_a;
  assert v_count = 2, 'approve_dispute + submit_dispute must append 2 dispute_events';

  reset role;
  v_sqlstate := null;
  begin
    update public.dispute_events set description = 'tampered' where dispute_id = v_disp_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'dispute_events must reject updates';

  v_sqlstate := null;
  begin
    delete from public.dispute_events where dispute_id = v_disp_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'dispute_events must reject deletes';

  v_sqlstate := null;
  begin
    delete from public.disputes where id = v_disp_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Submitted disputes must not be deletable';
  set local role authenticated;

  -- =========================================================
  -- 8. RECOVERY VERIFICATION & DASHBOARD AGGREGATION PARITY
  -- =========================================================
  perform set_config('request.jwt.claim.sub', v_analyst_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_analyst_a::text, 'role', 'authenticated')::text, true);

  v_sqlstate := null;
  begin
    insert into public.recoveries (organization_id, dispute_id, invoice_id, recovery_type, amount_cents, verification_status, verified_at, verified_by, verification_document_id, reference_number)
    values (v_org_a.id, v_disp_a, v_inv_a, 'credit_memo', 15000, 'verified', now(), v_analyst_a, v_doc_ver_a, 'CM-99');
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = '42501', 'Recovery cannot be inserted directly as verified';

  insert into public.recoveries (organization_id, dispute_id, invoice_id, recovery_type, amount_cents)
  values (v_org_a.id, v_disp_a, v_inv_a, 'credit_memo', 15000)
  returning id into v_rec_a;

  insert into public.recoveries (organization_id, dispute_id, invoice_id, recovery_type, amount_cents)
  values (v_org_a.id, v_disp_a, v_inv_a, 'waiver', 25000)
  returning id into v_rec_pending;

  insert into public.recoveries (organization_id, dispute_id, invoice_id, recovery_type, amount_cents)
  values (v_org_a.id, v_disp_a, v_inv_a, 'cash_refund', 10000)
  returning id into v_rec_rejected;

  -- Analyst cannot verify or reject recovery
  v_sqlstate := null;
  begin
    perform public.verify_recovery(v_rec_a, v_doc_ver_a, 'CM-2026-01');
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = '42501', 'Analyst must not verify financial recoveries';

  -- Admin cannot verify using cross-org document
  perform set_config('request.jwt.claim.sub', v_admin_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_a::text, 'role', 'authenticated')::text, true);
  v_sqlstate := null;
  begin
    perform public.verify_recovery(v_rec_a, v_doc_b, 'CM-2026-01');
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'verify_recovery must reject cross-org verification document';

  -- Admin verifies v_rec_a and rejects v_rec_rejected; leaves v_rec_pending pending
  perform public.verify_recovery(v_rec_a, v_doc_ver_a, 'CM-2026-01');
  perform public.reject_recovery(v_rec_rejected, 'Carrier disputed credit memo duplicate');

  -- Dashboard verified recovery calculation parity (matches server/routes/dashboard.ts)
  select coalesce(sum(amount_cents) filter (where verification_status = 'verified' and verified_at is not null), 0)::bigint
    into v_sum
  from public.recoveries
  where organization_id = v_org_a.id;
  assert v_sum = 15000, format('Dashboard verified recovery total must include only verified recoveries (expected 15000, got %s)', v_sum);

  -- Verification document & verified recovery are protected
  v_sqlstate := null;
  begin
    delete from public.documents where id = v_doc_ver_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Document verifying a recovery must not be deletable';

  reset role;
  v_sqlstate := null;
  begin
    update public.recoveries set amount_cents = 1 where id = v_rec_a;
  exception when others then get stacked diagnostics v_sqlstate = returned_sqlstate; end;
  assert v_sqlstate = 'P0001', 'Verified recovery must be immutable';
  set local role authenticated;

  -- =========================================================
  -- 9. FOREIGN-KEY DELETION & ON DELETE SET NULL / CASCADE BEHAVIOR
  -- =========================================================
  perform set_config('request.jwt.claim.sub', v_admin_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_a::text, 'role', 'authenticated')::text, true);

  -- Create unreviewed draft invoice + line item + draft dispute + pending recovery to verify ON DELETE SET NULL
  insert into public.invoices (organization_id, document_id, shipment_id, invoice_number, total_amount_cents, created_by)
  values (v_org_a.id, v_doc_draft, v_ship_a, 'INV-DRAFT-NULL', 5000, v_admin_a)
  returning id into v_inv_draft;

  insert into public.invoice_line_items (organization_id, invoice_id, container_id, charge_type, quantity, unit_rate_cents)
  values (v_org_a.id, v_inv_draft, v_cont_draft, 'demurrage', 1, 5000)
  returning id into v_item_draft;

  insert into public.disputes (organization_id, invoice_id, case_number, recipient_name, subject, draft_body, claimed_amount_cents, created_by)
  values (v_org_a.id, v_inv_draft, 'CASE-DRAFT-NULL', 'Carrier', 'Draft', 'Draft body', 5000, v_admin_a)
  returning id into v_disp_draft;

  insert into public.dispute_evidence (organization_id, dispute_id, document_id, note)
  values (v_org_a.id, v_disp_draft, v_doc_draft, 'Draft evidence');

  insert into public.dispute_events (organization_id, dispute_id, event_type, description)
  values (v_org_a.id, v_disp_draft, 'draft_created', 'Draft created');

  insert into public.recoveries (organization_id, dispute_id, invoice_id, recovery_type, amount_cents)
  values (v_org_a.id, v_disp_draft, v_inv_draft, 'mitigation', 5000)
  returning id into v_rec_draft;

  -- Deleting draft document sets unreviewed invoice.document_id -> NULL cleanly
  delete from public.documents where id = v_doc_draft;
  select count(*) into v_count from public.invoices where id = v_inv_draft and document_id is null;
  assert v_count = 1, 'Deleting unreferenced/draft document must ON DELETE SET NULL invoices.document_id cleanly';

  -- Deleting container sets invoice_line_items.container_id -> NULL cleanly
  delete from public.containers where id = v_cont_draft;
  select count(*) into v_count from public.invoice_line_items where id = v_item_draft and container_id is null;
  assert v_count = 1, 'Deleting container must ON DELETE SET NULL invoice_line_items.container_id cleanly';

  -- Deleting shipment referenced even by audited/disputed invoice sets invoices.shipment_id -> NULL cleanly
  delete from public.shipments where id = v_ship_a;
  select count(*) into v_count from public.invoices where id = v_inv_a and shipment_id is null;
  assert v_count = 1, 'Deleting shipment must ON DELETE SET NULL invoices.shipment_id cleanly without trigger failure';

  -- Deleting draft dispute cascades evidence/events and sets pending recovery.dispute_id -> NULL
  delete from public.disputes where id = v_disp_draft;
  select count(*) into v_count from public.recoveries where id = v_rec_draft and dispute_id is null;
  assert v_count = 1, 'Deleting draft dispute must ON DELETE SET NULL recoveries.dispute_id cleanly';

  -- Organization cascade delete cleanup on Org B (privileged owner/service context)
  reset role;
  delete from public.organizations where id = v_org_b.id;
  select count(*) into v_count from public.invoices where organization_id = v_org_b.id;
  assert v_count = 0, 'Deleting organization must cascade-clean invoices';
  select count(*) into v_count from public.audit_logs where organization_id = v_org_b.id;
  assert v_count = 0, 'Deleting organization must cascade-clean audit_logs';

  raise notice 'All ClearPort PostgreSQL security, ownership, audit, dispute, recovery, and FK assertions passed.';
end $$;

rollback;
