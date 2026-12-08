import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const m1Path = path.resolve(root, 'supabase/migrations/0001_stage1_foundation.sql');
const m2Path = path.resolve(root, 'supabase/migrations/0002_stage2_to_6_architecture.sql');
const testSqlPath = path.resolve(root, 'supabase/tests/0001_0002_security_and_integrity_test.sql');
const runnerPath = path.resolve(root, 'scripts/verify-db-migrations.sh');

const m1 = fs.readFileSync(m1Path, 'utf8');
const m2 = fs.readFileSync(m2Path, 'utf8');
const testSql = fs.readFileSync(testSqlPath, 'utf8');
const runner = fs.readFileSync(runnerPath, 'utf8');

function stripSqlCommentsAndStrings(sql: string): string {
  return sql
    .replace(/--.*$/gm, '')
    .replace(/'(?:''|[^'])*'/g, "''");
}

test('SQL migrations and test suite have balanced dollar-quote blocks and parentheses', () => {
  for (const [name, content] of [
    ['0001_stage1_foundation.sql', m1],
    ['0002_stage2_to_6_architecture.sql', m2],
    ['0001_0002_security_and_integrity_test.sql', testSql],
  ] as const) {
    const dollars = content.match(/\$\$/g) ?? [];
    assert.equal(dollars.length % 2, 0, `${name} has unbalanced $$ dollar-quoted blocks (${dollars.length})`);

    const stripped = stripSqlCommentsAndStrings(content);
    const opens = (stripped.match(/\(/g) ?? []).length;
    const closes = (stripped.match(/\)/g) ?? []).length;
    assert.equal(opens, closes, `${name} has unbalanced parentheses (open=${opens}, close=${closes})`);
  }
});

test('Migrations enforce idempotent DDL conventions and fixed search_path on SECURITY DEFINER functions', () => {
  // Check that every SECURITY DEFINER function defines a fixed search_path
  for (const [name, content] of [
    ['0001_stage1_foundation.sql', m1],
    ['0002_stage2_to_6_architecture.sql', m2],
  ] as const) {
    const fnBlocks = content.split(/create\s+or\s+replace\s+function\s+/i).slice(1);
    assert.ok(fnBlocks.length > 0, `${name} should define functions`);
    for (const block of fnBlocks) {
      const header = block.slice(0, block.indexOf('as $$') !== -1 ? block.indexOf('as $$') : 600);
      assert.match(header, /set\s+search_path\s*=/i, `${name} function missing fixed search_path: ${header.slice(0, 80)}`);
      if (/security\s+definer/i.test(header)) {
        assert.match(
          header,
          /set\s+search_path\s*=\s*public(?:\s*,\s*auth)?\s*,\s*pg_temp/i,
          `${name} SECURITY DEFINER function must include pg_temp in search_path: ${header.slice(0, 80)}`
        );
      }
    }

    // No bare CREATE TRIGGER without preceding DROP TRIGGER IF EXISTS
    const createTriggers = [...content.matchAll(/create\s+trigger\s+([a-z0-9_]+)/gi)];
    for (const m of createTriggers) {
      const trigName = m[1];
      assert.ok(
        new RegExp(`drop\\s+trigger\\s+if\\s+exists\\s+${trigName}\\b`, 'i').test(content),
        `${name} missing idempotent DROP TRIGGER IF EXISTS for ${trigName}`
      );
    }

    // No bare CREATE POLICY without preceding DROP POLICY IF EXISTS
    const createPolicies = [...content.matchAll(/create\s+policy\s+"([^"]+)"/gi)];
    for (const m of createPolicies) {
      const polName = m[1];
      assert.ok(
        content.includes(`drop policy if exists "${polName}"`),
        `${name} missing idempotent DROP POLICY IF EXISTS for "${polName}"`
      );
    }
  }
});

test('SQL test suite uses stacked diagnostics (no blind WHEN OTHERS passes), rolls back, and avoids unqualified pgcrypto', () => {
  assert.match(testSql, /^\s*begin\s*;/im, 'SQL test suite must start with BEGIN');
  assert.match(testSql, /\brollback\s*;\s*$/im, 'SQL test suite must end with ROLLBACK');
  assert.doesNotMatch(testSql, /\bgen_salt\s*\(/i, 'SQL test suite should not rely on unqualified pgcrypto gen_salt()');
  assert.match(testSql, /get\s+stacked\s+diagnostics\s+v_sqlstate/i, 'Negative SQL assertions must capture RETURNED_SQLSTATE');
  assert.doesNotMatch(testSql, /exception\s+when\s+others\s+then\s+v_err\s*:=\s*true/i, 'Do not swallow arbitrary exceptions into v_err boolean');

  for (const requiredScenario of [
    'public.create_organization(',
    'public.transfer_organization_ownership(',
    'public.recalculate_invoice_totals(',
    'public.mark_invoice_reviewed(',
    'public.correct_invoice_financials(',
    'public.complete_audit_run(',
    'public.resolve_audit_finding(',
    'public.approve_dispute(',
    'public.submit_dispute(',
    'public.verify_recovery(',
    'public.reject_recovery(',
    'storage.buckets',
    'storage.objects',
    'ON DELETE SET NULL',
    'delete from public.organizations',
  ]) {
    assert.ok(testSql.includes(requiredScenario), `SQL test suite missing test scenario: ${requiredScenario}`);
  }
});

test('Safe DB test runner checks prerequisites, tests idempotent reapply, and guards non-local URLs', () => {
  assert.match(runner, /ON_ERROR_STOP=1/);
  assert.match(runner, /0001_stage1_foundation\.sql/);
  assert.match(runner, /0002_stage2_to_6_architecture\.sql/);
  assert.match(runner, /Reapplying 0001_stage1_foundation\.sql/);
  assert.match(runner, /Reapplying 0002_stage2_to_6_architecture\.sql/);
  assert.match(runner, /--allow-staging/);
});
