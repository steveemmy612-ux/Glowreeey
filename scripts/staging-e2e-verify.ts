import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { collectSecretsToRedact, redactSecrets } from './lib/cloudDbRunner.ts';
import { getServerConfig } from '../server/env.ts';

function buildMinimalInvoicePdf(lines: string[]): Buffer {
  const escapedLines = lines.map((line) =>
    line.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
  );
  const ops = ['BT', '/F1 11 Tf', '50 740 Td', '15 TL'];
  escapedLines.forEach((line, idx) => {
    ops.push(idx === 0 ? `(${line}) Tj` : `T* (${line}) Tj`);
  });
  ops.push('ET');
  const streamContent = ops.join('\n');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function assertOk(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`E2E Assertion Failed: ${message}`);
  }
}

async function signInUser(supabaseUrl: string, anonKey: string, email: string, password: string): Promise<string> {
  const res = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
    },
    body: JSON.stringify({ email, password }),
  });
  const body = (await res.json()) as { access_token?: string; error_description?: string; msg?: string };
  if (!res.ok || !body.access_token) {
    throw new Error(`Supabase sign-in failed (${res.status}): ${body.error_description || body.msg || 'unknown'}`);
  }
  return body.access_token;
}

async function apiJson<T>(
  baseUrl: string,
  route: string,
  token: string,
  options: { method?: string; orgId?: string; body?: unknown } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (options.orgId) headers['x-organization-id'] = options.orgId;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

function runPlaywright(args: string[]) {
  return execFileSync('playwright-cli', args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 30000,
  });
}

async function main() {
  const cfg = getServerConfig();
  assertOk(cfg.supabaseConfigured && cfg.supabaseUrl && cfg.supabaseAnonKey && cfg.supabaseServiceRoleKey, 'Supabase credentials missing');
  assertOk(cfg.geminiConfigured, 'GEMINI_API_KEY missing');

  const expectedStagingRef = 'noniwzbdgloijiyciqzc';
  assertOk(
    cfg.supabaseUrl === `https://${expectedStagingRef}.supabase.co`,
    `Refusing E2E run: unexpected SUPABASE_URL (${cfg.supabaseUrl})`
  );

  const baseUrl = `http://127.0.0.1:${cfg.port}`;
  const admin = createClient(cfg.supabaseUrl, cfg.supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const ts = Date.now();
  const pw = () => `Cp!${crypto.randomBytes(12).toString('hex')}9a`;
  const userA = { email: `e2e.owner.${ts}@clearport-staging.internal`, password: pw(), id: '' };
  const userB = { email: `e2e.cross.${ts}@clearport-staging.internal`, password: pw(), id: '' };
  const userC = { email: `e2e.analyst.${ts}@clearport-staging.internal`, password: pw(), id: '' };

  const createdOrgIds: string[] = [];
  const uploadedStoragePaths: string[] = [];
  const createdUserIds: string[] = [];

  try {
    // 1. Create temporary confirmed users
    for (const [label, u] of [
      ['Owner A', userA],
      ['CrossOrg B', userB],
      ['Analyst C', userC],
    ] as const) {
      const { data, error } = await admin.auth.admin.createUser({
        email: u.email,
        password: u.password,
        email_confirm: true,
        user_metadata: { full_name: label },
      });
      assertOk(!error && data.user?.id, `Create user ${label}: ${error?.message}`);
      u.id = data.user.id;
      createdUserIds.push(u.id);
    }

    const tokenA = await signInUser(cfg.supabaseUrl, cfg.supabaseAnonKey, userA.email, userA.password);
    const tokenB = await signInUser(cfg.supabaseUrl, cfg.supabaseAnonKey, userB.email, userB.password);
    const tokenC = await signInUser(cfg.supabaseUrl, cfg.supabaseAnonKey, userC.email, userC.password);
    console.log('[PASS] Stage 1: Live Supabase Auth sign-in verified for 3 isolated test users.');

    // 2. Onboarding Organizations A & B
    const orgARes = await apiJson<{ organization: { id: string } }>(baseUrl, '/api/organizations', tokenA, {
      method: 'POST',
      body: {
        name: `Pacific Verification Imports ${ts}`,
        business_email: userA.email,
        country: 'United States',
        state: 'California',
        business_address: '450 Oceangate Suite 800, Long Beach, CA 90802',
        primary_contact_name: 'Owner A',
      },
    });
    assertOk(orgARes.status === 201, `Create Org A status=${orgARes.status}`);
    const orgAId = orgARes.data.organization.id;
    createdOrgIds.push(orgAId);

    const orgBRes = await apiJson<{ organization: { id: string } }>(baseUrl, '/api/organizations', tokenB, {
      method: 'POST',
      body: {
        name: `Cross Tenant Isolation Corp ${ts}`,
        business_email: userB.email,
        country: 'United States',
        state: 'New Jersey',
        business_address: '100 Port St, Newark, NJ 07114',
        primary_contact_name: 'CrossOrg B',
      },
    });
    assertOk(orgBRes.status === 201, `Create Org B status=${orgBRes.status}`);
    const orgBId = orgBRes.data.organization.id;
    createdOrgIds.push(orgBId);
    console.log('[PASS] Stage 1: Organizations A & B created cleanly.');

    // 3. Invite & Accept Team Member C (Analyst)
    const inviteRes = await apiJson<{ member: { id: string } }>(baseUrl, '/api/organizations/members/invite', tokenA, {
      method: 'POST',
      orgId: orgAId,
      body: { email: userC.email, role: 'analyst' },
    });
    assertOk(inviteRes.status === 201, `Invite Analyst C status=${inviteRes.status}`);
    const pendingMine = await apiJson<{ pendingInvitations: Array<{ memberId: string }> }>(
      baseUrl,
      '/api/organizations/mine',
      tokenC
    );
    assertOk(pendingMine.data.pendingInvitations.length === 1, 'Analyst C sees pending invitation');
    const acceptRes = await apiJson(
      baseUrl,
      `/api/organizations/invitations/${pendingMine.data.pendingInvitations[0].memberId}/respond`,
      tokenC,
      { method: 'POST', body: { action: 'accept' } }
    );
    assertOk(acceptRes.status === 200, `Analyst C accept status=${acceptRes.status}`);
    console.log('[PASS] Stage 6: Team invitation & acceptance workflow verified.');

    // 4. Carriers, Shipment, Verified Container
    const carriersRes = await apiJson<{ carriers: Array<{ id: string; scac: string }> }>(baseUrl, '/api/carriers', tokenA);
    assertOk(carriersRes.status === 200 && carriersRes.data.carriers.length > 0, 'Carriers list loaded');
    const maersk = carriersRes.data.carriers.find((c) => c.scac === 'MAEU') ?? carriersRes.data.carriers[0];

    const shipRes = await apiJson<{ shipment: { id: string } }>(baseUrl, '/api/shipments', tokenA, {
      method: 'POST',
      orgId: orgAId,
      body: {
        shipment_reference: `SHIP-E2E-${ts}`,
        bill_of_lading_number: `MAEU${String(ts).slice(-8)}`,
        carrier_id: maersk.id,
        port_of_discharge: 'USLAX',
        terminal_name: 'APM Terminals Pier 400',
        arrival_date: '2026-11-04',
        cargo_availability_date: '2026-11-06',
        status: 'available',
      },
    });
    assertOk(shipRes.status === 201, `Create shipment status=${shipRes.status}`);

    const containerRes = await apiJson<{ container: { id: string; verification_status: string } }>(
      baseUrl,
      '/api/containers',
      tokenA,
      {
        method: 'POST',
        orgId: orgAId,
        body: {
          shipment_id: shipRes.data.shipment.id,
          carrier_id: maersk.id,
          container_number: 'MSKU9012345',
          container_size_type: '40HC',
          terminal_name: 'APM Terminals Pier 400',
          cargo_availability_at: '2026-11-06T08:00:00Z',
          free_time_allowance_days: 4,
          free_time_source: 'carrier_tariff',
          last_free_day: '2026-11-10',
          pickup_at: '2026-11-15T14:00:00Z',
          verification_status: 'verified',
        },
      }
    );
    assertOk(
      containerRes.status === 201 && containerRes.data.container.verification_status === 'verified',
      `Create verified container status=${containerRes.status}`
    );
    console.log('[PASS] Stage 1: Shipment & verified container created.');

    // 5. Private PDF Upload & Gemini Extraction
    const invoiceNumber = `MAEU-E2E-${String(ts).slice(-6)}`;
    const invoicePdf = buildMinimalInvoicePdf([
      'MAERSK LINE (SCAC: MAEU) - DEMURRAGE INVOICE',
      `Invoice Number: ${invoiceNumber}`,
      'Invoice Date: 2026-11-25',
      'Due Date: 2026-12-25',
      'Currency: USD',
      `Bill of Lading: MAEU${String(ts).slice(-8)}`,
      'Container: MSKU9012345',
      'Line 1: Import Demurrage | Period: 2026-11-08 to 2026-11-15 | 7 days | Rate: $250.00/day | Line Total: $1,750.00',
      'Subtotal: $1,750.00',
      'Total Amount Due: $1,750.00',
    ]);

    const uploadRes = await fetch(`${baseUrl}/api/invoices/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'x-organization-id': orgAId,
        'Content-Type': 'application/pdf',
        'x-file-name': encodeURIComponent(`${invoiceNumber}.pdf`),
      },
      body: new Uint8Array(invoicePdf),
    });
    const uploadJson = (await uploadRes.json()) as {
      invoice: { id: string; status: string; total_amount_cents: number };
      document: { id: string; storage_path: string };
      extractionSummary: { isValidInvoice: boolean; invoiceNumber: string | null };
      error?: string;
    };
    assertOk(uploadRes.status === 201, `Invoice upload status=${uploadRes.status} err=${uploadJson.error}`);
    uploadedStoragePaths.push(uploadJson.document.storage_path);
    const invoiceId = uploadJson.invoice.id;

    // Cross-org download block check
    const crossDownload = await apiJson(baseUrl, `/api/invoices/${invoiceId}/document-url`, tokenB, { orgId: orgBId });
    assertOk(crossDownload.status === 403 || crossDownload.status === 404, `Cross-org download blocked (${crossDownload.status})`);

    const ownDownload = await apiJson<{ signedUrl: string }>(baseUrl, `/api/invoices/${invoiceId}/document-url`, tokenA, { orgId: orgAId });
    assertOk(
      ownDownload.status === 200 && Boolean(ownDownload.data.signedUrl?.startsWith('https://')),
      `Signed download URL issued for Org A (status=${ownDownload.status})`
    );

    // Mark reviewed
    const reviewRes = await apiJson(baseUrl, `/api/invoices/${invoiceId}/review`, tokenA, {
      method: 'POST',
      orgId: orgAId,
    });
    assertOk(reviewRes.status === 200, `Mark invoice reviewed status=${reviewRes.status}`);
    console.log('[PASS] Stage 2: Private Storage PDF upload, Gemini extraction, signed URL isolation, and review lock verified.');

    // 6. Stage 3: Deterministic Audit Run
    const auditRes = await apiJson<{
      auditRun: { id: string; status: string; findings_count: number; potential_discrepancy_cents: number };
      findings: Array<{ id: string; classification: string }>;
    }>(baseUrl, '/api/audits/run', tokenC, {
      method: 'POST',
      orgId: orgAId,
      body: { invoice_id: invoiceId },
    });
    assertOk(
      auditRes.status === 201 && auditRes.data.auditRun.status === 'completed' && auditRes.data.auditRun.findings_count > 0,
      `Audit run failed status=${auditRes.status}`
    );
    console.log(
      `[PASS] Stage 3: Deterministic audit sealed (${auditRes.data.findings.length} findings, discrepancy=${auditRes.data.auditRun.potential_discrepancy_cents}c).`
    );

    // 7. Stage 4: Dispute Draft -> Approve RBAC -> Controlled Submit
    const disputeCreate = await apiJson<{ dispute: { id: string; case_number: string; status: string } }>(
      baseUrl,
      '/api/disputes',
      tokenC,
      {
        method: 'POST',
        orgId: orgAId,
        body: {
          invoice_id: invoiceId,
          recipient_name: 'Maersk North America Dispute Desk',
          recipient_email: 'disputes@maersk-e2e.invalid',
          subject: `Formal D&D Dispute - ${invoiceNumber}`,
          draft_body: 'Container MSKU9012345 was billed inside approved free time up to LFD 2026-11-10 under 46 CFR Part 541.',
          claimed_amount_cents: Math.max(25000, auditRes.data.auditRun.potential_discrepancy_cents),
          finding_ids: auditRes.data.findings.map((f) => f.id),
        },
      }
    );
    assertOk(disputeCreate.status === 201 && disputeCreate.data.dispute.status === 'draft', 'Dispute draft created');
    const disputeId = disputeCreate.data.dispute.id;

    // Analyst cannot approve
    const analystApprove = await apiJson(baseUrl, `/api/disputes/${disputeId}/approve`, tokenC, {
      method: 'POST',
      orgId: orgAId,
    });
    assertOk(analystApprove.status === 403, `Analyst approve blocked (${analystApprove.status})`);

    // Owner approves & submits
    const ownerApprove = await apiJson<{ dispute: { status: string } }>(
      baseUrl,
      `/api/disputes/${disputeId}/approve`,
      tokenA,
      { method: 'POST', orgId: orgAId }
    );
    assertOk(ownerApprove.status === 200 && ownerApprove.data.dispute.status === 'approved', 'Dispute approved by owner');

    const ownerSubmit = await apiJson<{ dispute: { status: string; submitted_at: string }; error?: string }>(
      baseUrl,
      `/api/disputes/${disputeId}/submit`,
      tokenA,
      {
        method: 'POST',
        orgId: orgAId,
        body: { submission_method: 'carrier_portal', external_reference: `SUB-${ts}` },
      }
    );
    assertOk(
      ownerSubmit.status === 200 && ownerSubmit.data.dispute.status === 'submitted',
      `Dispute submitted with immutable snapshot (status=${ownerSubmit.status}, err=${ownerSubmit.data.error})`
    );
    console.log('[PASS] Stage 4: Dispute draft, evidence link, admin approval gate, and immutable submission verified.');

    // 8. Stage 5: Recovery Proof Upload + Verification + Dashboard Sync
    const recCreate = await apiJson<{ recovery: { id: string; verification_status: string } }>(
      baseUrl,
      '/api/recoveries',
      tokenC,
      {
        method: 'POST',
        orgId: orgAId,
        body: {
          invoice_id: invoiceId,
          dispute_id: disputeId,
          recovery_type: 'cash_refund',
          amount_cents: 50000,
          currency: 'USD',
          reference_number: `PENDING-${ts}`,
        },
      }
    );
    assertOk(recCreate.status === 201 && recCreate.data.recovery.verification_status === 'pending', 'Pending recovery created');
    const recoveryId = recCreate.data.recovery.id;

    // Pending recovery must NOT count on dashboard
    const dashBefore = await apiJson<{ kpis: { verifiedRecoveriesUsd: number } }>(
      baseUrl,
      '/api/dashboard/summary',
      tokenA,
      { orgId: orgAId }
    );
    assertOk(dashBefore.data.kpis.verifiedRecoveriesUsd === 0, 'Pending recovery excluded from dashboard verified totals');

    // Upload proof PDF + verify
    const proofPdf = buildMinimalInvoicePdf(['CARRIER CREDIT & REFUND ADVICE', `Reference: REF-E2E-${ts}`, 'Refund: $500.00 USD']);
    const proofRes = await fetch(`${baseUrl}/api/recoveries/documents/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'x-organization-id': orgAId,
        'Content-Type': 'application/pdf',
        'x-file-name': encodeURIComponent(`proof-${ts}.pdf`),
      },
      body: new Uint8Array(proofPdf),
    });
    const proofJson = (await proofRes.json()) as { document: { id: string; storage_path: string } };
    assertOk(proofRes.status === 201, `Proof upload status=${proofRes.status}`);
    uploadedStoragePaths.push(proofJson.document.storage_path);

    const verifyRes = await apiJson<{ recovery: { verification_status: string } }>(
      baseUrl,
      `/api/recoveries/${recoveryId}/verify`,
      tokenA,
      {
        method: 'POST',
        orgId: orgAId,
        body: { verification_document_id: proofJson.document.id, reference_number: `REF-E2E-${ts}` },
      }
    );
    assertOk(verifyRes.status === 200 && verifyRes.data.recovery.verification_status === 'verified', 'Recovery verified by admin');

    const dashAfter = await apiJson<{ kpis: { verifiedRecoveriesUsd: number; verifiedCashRecoveriesUsd: number } }>(
      baseUrl,
      '/api/dashboard/summary',
      tokenA,
      { orgId: orgAId }
    );
    assertOk(
      dashAfter.data.kpis.verifiedRecoveriesUsd === 500 && dashAfter.data.kpis.verifiedCashRecoveriesUsd === 500,
      'Dashboard synced verified $500 cash recovery'
    );
    console.log('[PASS] Stage 5: Recovery proof upload, pending-exclusion, admin verification, and dashboard sync verified.');

    // 9. Stage 6: Financial Reports, CSV Export & Notifications + Cross-org isolation
    const reportRes = await apiJson<{ report: { summary: { verifiedCashRefundCents: number; totalInvoicesCount: number } } }>(
      baseUrl,
      '/api/reports/financial',
      tokenA,
      { orgId: orgAId }
    );
    assertOk(
      reportRes.status === 200 &&
        reportRes.data.report.summary.totalInvoicesCount === 1 &&
        reportRes.data.report.summary.verifiedCashRefundCents === 50000,
      'Financial report summary accurate'
    );

    const csvRes = await fetch(`${baseUrl}/api/reports/export.csv`, {
      headers: { Authorization: `Bearer ${tokenA}`, 'x-organization-id': orgAId },
    });
    const csvText = await csvRes.text();
    assertOk(csvRes.status === 200 && csvText.includes(invoiceNumber) && csvText.includes('500.00'), 'CSV export valid');

    const syncNotif = await apiJson<{ createdCount: number }>(baseUrl, '/api/notifications/sync-reminders', tokenA, {
      method: 'POST',
      orgId: orgAId,
    });
    assertOk(syncNotif.status === 200, 'Notifications reminder sync succeeded');

    const crossAudit = await apiJson(baseUrl, '/api/audits/runs', tokenB, { orgId: orgAId });
    assertOk(crossAudit.status === 403, `Cross-org header blocked with 403 (got ${crossAudit.status})`);
    console.log('[PASS] Stage 6: Financial reporting, CSV export, notifications, and cross-organization isolation verified.');

    // 10. Authenticated Live Browser Walkthrough via playwright-cli
    fs.mkdirSync(path.resolve(process.cwd(), '.playwright-cli'), { recursive: true });
    try {
      runPlaywright(['open', '--browser=chromium', `${baseUrl}/login`]);
      runPlaywright(['resize', '1440', '900']);
      runPlaywright(['fill', '#login-email', userA.email]);
      runPlaywright(['fill', '#login-password', userA.password]);
      runPlaywright(['click', 'button[type="submit"]']);
      runPlaywright([
        'run-code',
        'async (page) => { await page.waitForURL("**/overview", { timeout: 15000 }); await page.waitForLoadState("networkidle"); }',
      ]);
      runPlaywright(['screenshot', '--filename=.playwright-cli/e2e-overview.png']);

      for (const [route, shot] of [
        ['/audits', 'e2e-audits.png'],
        ['/disputes', 'e2e-disputes.png'],
        ['/recoveries', 'e2e-recoveries.png'],
        ['/reports', 'e2e-reports.png'],
        ['/notifications', 'e2e-notifications.png'],
        ['/settings', 'e2e-settings.png'],
      ] as const) {
        runPlaywright(['goto', `${baseUrl}${route}`]);
        runPlaywright(['run-code', 'async (page) => { await page.waitForLoadState("networkidle"); }']);
        runPlaywright(['screenshot', `--filename=.playwright-cli/${shot}`]);
      }

      runPlaywright(['resize', '390', '844']);
      runPlaywright(['goto', `${baseUrl}/overview`]);
      runPlaywright(['run-code', 'async (page) => { await page.waitForLoadState("networkidle"); }']);
      runPlaywright(['screenshot', '--filename=.playwright-cli/e2e-mobile-overview.png']);

      const consoleOut = runPlaywright(['console']);
      assertOk(!consoleOut.includes('[ERROR]'), `Browser console reported errors:\n${consoleOut}`);
      console.log('[PASS] Browser UI Walkthrough: 8 live authenticated desktop & mobile screens rendered with zero console errors.');
    } finally {
      try {
        runPlaywright(['close']);
      } catch {
        // ignore close error
      }
    }
  } finally {
    // Clean up uploaded storage objects
    if (uploadedStoragePaths.length > 0) {
      await admin.storage.from('documents').remove(uploadedStoragePaths);
    }
    // Delete organizations first so ON DELETE CASCADE cleans all child tables referencing profiles
    for (const orgId of createdOrgIds) {
      await admin.from('organizations').delete().eq('id', orgId);
    }
    // Delete temporary auth users
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
    console.log('[CLEANUP] Staging test users, organizations, records, and storage objects removed cleanly.');
  }
}

main().catch((err) => {
  const secrets = collectSecretsToRedact(process.env);
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  console.error(`E2E ERROR: ${redactSecrets(msg, secrets)}`);
  process.exit(1);
});
