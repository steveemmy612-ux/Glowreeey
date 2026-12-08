import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAndValidateStagingConfig,
  redactSecrets,
  runCloudStagingMigrationsAndTests,
  type DbClientLike,
} from './lib/cloudDbRunner.ts';

function baseStagingEnv(overrides: Partial<NodeJS.ProcessEnv> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'development',
    STAGING_DATABASE_URL:
      'postgresql://postgres.abcd1234efgh5678:super-secret-db-pass@aws-0-us-west-1.pooler.supabase.com:5432/postgres?sslmode=require',
    STAGING_EXPECTED_PROJECT_REF: 'abcd1234efgh5678',
    SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_service_role_key_value',
    SUPABASE_ANON_KEY: 'sb_publishable_anon_key_value',
    GEMINI_API_KEY: 'AIzaTestGeminiSecret',
    ...overrides,
  };
}

test('parseAndValidateStagingConfig requires explicit staging confirmation and STAGING_DATABASE_URL', () => {
  assert.throws(
    () => parseAndValidateStagingConfig({ confirmStaging: false, env: baseStagingEnv() }),
    /Explicit staging confirmation is required/
  );

  assert.throws(
    () =>
      parseAndValidateStagingConfig({
        confirmStaging: true,
        env: baseStagingEnv({ STAGING_DATABASE_URL: undefined }),
      }),
    /STAGING_DATABASE_URL is not set/
  );
});

test('parseAndValidateStagingConfig enforces TLS rejectUnauthorized=true and rejects insecure sslmode or transaction pooler', () => {
  const parsed = parseAndValidateStagingConfig({ confirmStaging: true, env: baseStagingEnv() });
  assert.equal(parsed.projectRef, 'abcd1234efgh5678');
  assert.equal(parsed.connectionMode, 'session_pooler');
  assert.deepEqual(parsed.clientConfig.ssl, {
    rejectUnauthorized: true,
    servername: 'aws-0-us-west-1.pooler.supabase.com',
  });
  assert.equal('connectionString' in parsed.clientConfig, false);

  assert.throws(
    () =>
      parseAndValidateStagingConfig({
        confirmStaging: true,
        env: baseStagingEnv({
          STAGING_DATABASE_URL:
            'postgresql://postgres.abcd1234efgh5678:pass@aws-0-us-west-1.pooler.supabase.com:5432/postgres?sslmode=no-verify',
        }),
      }),
    /insecure sslmode/
  );

  assert.throws(
    () =>
      parseAndValidateStagingConfig({
        confirmStaging: true,
        env: baseStagingEnv({
          STAGING_DATABASE_URL:
            'postgresql://postgres.abcd1234efgh5678:pass@aws-0-us-west-1.pooler.supabase.com:6543/postgres',
        }),
      }),
    /Transaction Pooler port 6543/
  );
});

test('parseAndValidateStagingConfig rejects service-role API key or JWT reused as DB password', () => {
  assert.throws(
    () =>
      parseAndValidateStagingConfig({
        confirmStaging: true,
        env: baseStagingEnv({
          STAGING_DATABASE_URL:
            'postgresql://postgres.abcd1234efgh5678:sb_secret_service_role_key_value@aws-0-us-west-1.pooler.supabase.com:5432/postgres',
        }),
      }),
    /do not reuse a Supabase service-role\/anon API key/
  );

  assert.throws(
    () =>
      parseAndValidateStagingConfig({
        confirmStaging: true,
        env: baseStagingEnv({
          STAGING_DATABASE_URL:
            'postgresql://postgres.abcd1234efgh5678:eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig1234567890@aws-0-us-west-1.pooler.supabase.com:5432/postgres',
        }),
      }),
    /do not reuse a Supabase service-role\/anon API key/
  );
});

test('parseAndValidateStagingConfig rejects production environments, production refs, and mismatched project refs', () => {
  assert.throws(
    () =>
      parseAndValidateStagingConfig({
        confirmStaging: true,
        env: baseStagingEnv({ NODE_ENV: 'production' }),
      }),
    /NODE_ENV=production/
  );

  assert.throws(
    () =>
      parseAndValidateStagingConfig({
        confirmStaging: true,
        env: baseStagingEnv({ PRODUCTION_SUPABASE_PROJECT_REF: 'abcd1234efgh5678' }),
      }),
    /PRODUCTION_SUPABASE_PROJECT_REF/
  );

  assert.throws(
    () =>
      parseAndValidateStagingConfig({
        confirmStaging: true,
        env: baseStagingEnv({ STAGING_EXPECTED_PROJECT_REF: 'differentref9999' }),
      }),
    /Staging target mismatch/
  );

  assert.throws(
    () =>
      parseAndValidateStagingConfig({
        confirmStaging: true,
        env: baseStagingEnv({ STAGING_EXPECTED_PROJECT_REF: undefined }),
      }),
    /Expected staging project ref must be specified/
  );

  assert.throws(
    () =>
      parseAndValidateStagingConfig({
        confirmStaging: true,
        env: baseStagingEnv({
          STAGING_DATABASE_URL: 'postgresql://postgres:pass@db.prod.example.com:5432/postgres',
        }),
      }),
    /not a verified Supabase Cloud/
  );
});

test('redactSecrets strips passwords and connection URIs from error output', () => {
  const env = baseStagingEnv();
  const parsed = parseAndValidateStagingConfig({ confirmStaging: true, env });
  const msg = redactSecrets(
    `Failed connecting with ${env.STAGING_DATABASE_URL} password=super-secret-db-pass key=${env.SUPABASE_SERVICE_ROLE_KEY}`,
    parsed.secretsToRedact
  );
  assert.equal(msg.includes('super-secret-db-pass'), false);
  assert.equal(msg.includes('sb_secret_service_role_key_value'), false);
  assert.ok(msg.includes('[REDACTED]'));
});

test('runCloudStagingMigrationsAndTests executes 0001 -> 0002 -> 0001 -> 0002 -> security test and checks notices', async () => {
  const executedQueries: string[] = [];
  let noticeCb: ((msg: { message?: string }) => void) | null = null;
  let ended = false;

  const mockClient: DbClientLike = {
    async connect() {},
    on(event, listener) {
      if (event === 'notice') noticeCb = listener;
    },
    async query(sql: string) {
      executedQueries.push(sql);
      if (sql.includes('current_database()')) {
        return {
          rows: [
            {
              current_db: 'postgres',
              has_auth_users: true,
              has_auth_uid: true,
              has_storage_buckets: true,
              has_storage_objects: true,
              has_organizations: false,
              has_invoices: false,
            },
          ],
        };
      }
      if (sql.includes('pg_stat_ssl')) {
        return { rows: [{ ssl: true }] };
      }
      if (sql.includes('BEGIN') || sql.includes('begin;')) {
        noticeCb?.({
          message:
            'All ClearPort PostgreSQL security, ownership, audit, dispute, recovery, and FK assertions passed.',
        });
      }
      return { rows: [] };
    },
    async end() {
      ended = true;
    },
  };

  const logs: string[] = [];
  const result = await runCloudStagingMigrationsAndTests(
    {
      confirmStaging: true,
      requireClean: true,
      env: baseStagingEnv(),
      logger: (line) => logs.push(line),
    },
    () => mockClient
  );

  assert.equal(ended, true);
  assert.equal(result.cleanBeforeRun, true);
  assert.equal(result.sslActive, true);
  assert.equal(result.testNoticeVerified, true);
  assert.deepEqual(result.stepsExecuted, [
    '0001_stage1_foundation.sql (initial apply)',
    '0002_stage2_to_6_architecture.sql (initial apply)',
    '0001_stage1_foundation.sql (idempotent reapply)',
    '0002_stage2_to_6_architecture.sql (idempotent reapply)',
    '0001_0002_security_and_integrity_test.sql (BEGIN/ROLLBACK suite)',
  ]);
  assert.equal(logs.some((l) => l.includes('super-secret-db-pass')), false);
});

test('runCloudStagingMigrationsAndTests aborts immediately if non-empty org data exists or SQL fails, redacting secrets', async () => {
  const nonEmptyClient: DbClientLike = {
    async connect() {},
    on() {},
    async query(sql: string) {
      if (sql.includes('current_database()')) {
        return {
          rows: [
            {
              current_db: 'postgres',
              has_auth_users: true,
              has_auth_uid: true,
              has_storage_buckets: true,
              has_storage_objects: true,
              has_organizations: true,
              has_invoices: true,
            },
          ],
        };
      }
      if (sql.includes('pg_stat_ssl')) {
        return { rows: [{ ssl: true }] };
      }
      if (sql.includes('count(*)::int as org_count')) {
        return { rows: [{ org_count: 3 }] };
      }
      return { rows: [] };
    },
    async end() {},
  };

  await assert.rejects(
    () =>
      runCloudStagingMigrationsAndTests(
        { confirmStaging: true, env: baseStagingEnv(), logger: () => {} },
        () => nonEmptyClient
      ),
    /already contains 3 organization record/
  );

  let rollbackCalled = false;
  let stepCount = 0;
  const failingTestClient: DbClientLike = {
    async connect() {},
    on() {},
    async query(sql: string) {
      if (sql === 'ROLLBACK') {
        rollbackCalled = true;
        return { rows: [] };
      }
      if (sql.includes('current_database()')) {
        return {
          rows: [
            {
              current_db: 'postgres',
              has_auth_users: true,
              has_auth_uid: true,
              has_storage_buckets: true,
              has_storage_objects: true,
              has_organizations: false,
              has_invoices: false,
            },
          ],
        };
      }
      if (sql.includes('pg_stat_ssl')) {
        return { rows: [{ ssl: true }] };
      }
      stepCount += 1;
      if (stepCount === 5) {
        const err = new Error('Assertion failed for super-secret-db-pass') as Error & {
          code: string;
          position: string;
        };
        err.code = 'P0004';
        err.position = '10';
        throw err;
      }
      return { rows: [] };
    },
    async end() {},
  };

  await assert.rejects(
    async () => {
      await runCloudStagingMigrationsAndTests(
        { confirmStaging: true, env: baseStagingEnv(), logger: () => {} },
        () => failingTestClient
      );
    },
    (err: Error) => {
      assert.match(err.message, /0001_0002_security_and_integrity_test\.sql/);
      assert.match(err.message, /SQLSTATE=P0004/);
      assert.equal(err.message.includes('super-secret-db-pass'), false);
      return true;
    }
  );
  assert.equal(rollbackCalled, true);
});
