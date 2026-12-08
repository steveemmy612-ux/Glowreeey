# ClearPort — Production Deployment & Operations Readiness Guide

This document defines the requirements, configuration checklist, security controls, and operational verification steps required before running ClearPort against a live production Supabase project.

---

## 1. Environment Separation (Staging vs. Production)

- **Staging project (`noniwzbdgloijiyciqzc`)** is reserved strictly for development, automated integration tests, and pre-release QA. Never store real customer financial records or production PII in staging.
- **Production deployment** must use a dedicated, isolated Supabase project and separate Gemini API billing/quota credentials.

---

## 2. Required Production Secrets & Configuration

Set these variables exclusively in your production secrets manager (never commit secrets or `.env` files to source control):

| Variable | Scope | Notes |
| --- | --- | --- |
| `SUPABASE_URL` | Server | Base HTTPS origin only (`https://<prod-ref>.supabase.co`), no `/rest/v1/` or `/auth/v1/` suffix |
| `SUPABASE_ANON_KEY` | Server + Client | Supabase publishable/anon key exposed safely via `/api/config` |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only | Never exposed to browser; used strictly for verified org-scoped server operations & audit logging |
| `GEMINI_API_KEY` | Server only | Used server-side in `server/lib/geminiExtractor.ts` for PDF invoice extraction |
| `VITE_SUPABASE_URL` | Build / Optional fallback | Base HTTPS origin only |
| `VITE_SUPABASE_ANON_KEY` | Build / Optional fallback | Production publishable key |
| `APP_URL` | Server | Exact production origin (`https://app.clearport.example`) for CORS allowlist |
| `NODE_ENV` | Server | `production` |

---

## 3. Production Database Provisioning & Migrations

1. Create a clean production Supabase project in your target US cloud region (e.g., `us-east-1` or `us-west-2`).
2. Apply migrations strictly in sequence:
   - `supabase/migrations/0001_stage1_foundation.sql`
   - `supabase/migrations/0002_stage2_to_6_architecture.sql`
3. Verify schema integrity and RLS enforcement:
   - Run `supabase/tests/0001_0002_security_and_integrity_test.sql` in a pre-release verification database seeded with the exact same migrations before going live.
   - Confirm `ENABLE ROW LEVEL SECURITY` is active on all tenant tables (`profiles`, `organizations`, `organization_members`, `shipments`, `containers`, `audit_logs`, `documents`, `invoices`, `invoice_line_items`, `regulatory_rules`, `audit_runs`, `audit_findings`, `disputes`, `dispute_evidence`, `dispute_events`, `recoveries`, `subscriptions`, `usage_events`, `notifications`).
4. Confirm `storage.buckets` contains private bucket `documents` (`public = false`) with organization-scoped storage policies active.

---

## 4. Supabase Auth & Email (SMTP) Configuration

- Enable Email/Password authentication in Supabase Auth.
- Configure custom SMTP credentials (SPF, DKIM, DMARC verified domain) so confirmation emails, password resets, and team invitations deliver reliably without hitting Supabase's default sandbox rate limit.
- Set Auth Site URL and Redirect URLs to the production domain (`https://<app-domain>/update-password`, `https://<app-domain>/login`).
- Keep email verification enabled for production accounts.

---

## 5. Security & Financial Integrity Controls

- **Tenant Isolation**: Every `/api/*` data endpoint requires valid Supabase JWT authentication (`requireAuth`), active membership validation (`requireOrgContext`), and explicit `.eq('organization_id', req.org.organizationId)` scoping alongside PostgreSQL RLS.
- **Role-Based Access Control (`owner`, `admin`, `analyst`, `viewer`)**:
  - `viewer`: read-only access across workspace modules.
  - `analyst`: manage shipments, containers, upload/review invoices, run deterministic audits, draft disputes, log pending recoveries.
  - `admin`: full workspace control, approve/submit disputes, verify/reject recoveries, invite/manage non-owner teammates.
  - `owner`: all admin controls plus organization ownership transfer (`transfer_organization_ownership()` RPC).
- **Controlled Financial Workflows**:
  - Completed `audit_runs` and `audit_findings` are immutable via PostgreSQL triggers and `complete_audit_run()` RPC.
  - Approved disputes enforce admin sign-off (`approve_dispute()`), and submission locks an immutable snapshot (`submit_dispute()`).
  - Recoveries default to `pending`; only verified records (`verification_status = 'verified'` and `verified_at IS NOT NULL`) with attached PDF proof and non-empty reference numbers contribute to verified recovery KPIs.
- **File & CSV Safeguards**:
  - PDF uploads enforce magic-byte `%PDF-` header checks, 15 MB size limit, private bucket storage under `<org_id>/...`, and signed download URLs.
  - CSV exports neutralize leading formula characters (`=`, `+`, `-`, `@`, `\t`, `\r`) to prevent spreadsheet formula injection.

---

## 6. Backups, Monitoring & Operations

- **Database Backups**: Enable Supabase Point-in-Time Recovery (PITR) and automated daily backups in the production project before onboarding paying customers.
- **Storage Retention**: Configure lifecycle backup/replication for the private `documents` bucket so invoice PDFs, dispute evidence, and recovery proof documents remain durable for regulatory retention (FMC claims).
- **Health & Observability**:
  - Monitor `GET /api/health` (`supabaseConfigured === true` and `geminiConfigured === true`).
  - Ship structured Node.js stdout/stderr logs to your log aggregator; verify zero secrets, JWTs, or database connection strings appear in logs.
  - Alert on elevated HTTP `5xx` responses, Gemini extraction errors, or Supabase Storage upload failures.
- **Performance & Indexing**:
  - Core foreign keys and filters are indexed in `0001` and `0002` (`organization_id`, `invoice_id`, `container_id`, `verification_status`, `notifications` unread index). Monitor `pg_stat_statements` weekly after launch.

---

## 7. Pre-Launch Go-Live Checklist

- [ ] Dedicated production Supabase project provisioned in US region
- [ ] Migrations `0001` and `0002` applied cleanly
- [ ] Security & integrity SQL test suite verified on matching clean staging snapshot
- [ ] Private `documents` bucket verified (`public = false`)
- [ ] Custom SMTP configured for Auth confirmation, password reset, and member invites
- [ ] Production secrets set (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `APP_URL`, `NODE_ENV=production`)
- [ ] `npm test`, `npm run lint`, and `npm run build` pass cleanly on release commit
- [ ] Live smoke test completed on production domain (sign-in -> upload -> extract -> review -> audit -> dispute -> recovery verify -> CSV export -> cross-org isolation check)
- [ ] PITR backups and uptime alerting active on `/api/health`
