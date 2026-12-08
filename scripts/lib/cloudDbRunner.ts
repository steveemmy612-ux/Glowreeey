import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import type { ClientConfig } from 'pg';

export interface CloudRunnerOptions {
  confirmStaging: boolean;
  expectedProjectRef?: string;
  expectedDatabase?: string;
  requireClean?: boolean;
  allowNonEmpty?: boolean;
  rootDir?: string;
  env?: NodeJS.ProcessEnv;
  logger?: (line: string) => void;
}

export interface ParsedStagingTarget {
  clientConfig: ClientConfig;
  projectRef: string;
  database: string;
  host: string;
  port: number;
  connectionMode: 'session_pooler' | 'direct';
  secretsToRedact: string[];
}

export interface DbClientLike {
  connect(): Promise<unknown>;
  query(
    sql: string
  ): Promise<{ rows: Array<Record<string, unknown>> } | Array<{ rows: Array<Record<string, unknown>> }>>;
  end(): Promise<void>;
  on(event: 'notice', listener: (msg: { message?: string }) => void): void;
}

export type DbClientFactory = (config: ClientConfig) => DbClientLike;

export interface CloudRunnerResult {
  projectRef: string;
  database: string;
  connectionMode: 'session_pooler' | 'direct';
  cleanBeforeRun: boolean;
  sslActive: boolean | null;
  stepsExecuted: string[];
  testNoticeVerified: boolean;
}

const PROD_NAME_PATTERN = /(^|[._-])(prod|production|live)([._-]|$)/i;
const JWT_PATTERN = /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/;
const SUPABASE_KEY_PREFIX_PATTERN = /^(sb_secret_|sb_publishable_)/i;
const DISALLOWED_SSLMODES = new Set(['disable', 'allow', 'prefer', 'no-verify']);
const EXPECTED_TEST_COMPLETION_NOTICE =
  'All ClearPort PostgreSQL security, ownership, audit, dispute, recovery, and FK assertions passed.';

export function collectSecretsToRedact(
  env: NodeJS.ProcessEnv,
  extra: Array<string | undefined | null> = []
): string[] {
  const candidates = [
    env.STAGING_DATABASE_URL,
    env.PRODUCTION_DATABASE_URL,
    env.DATABASE_URL,
    env.SUPABASE_DB_URL,
    env.TEST_DATABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY,
    env.SUPABASE_ANON_KEY,
    env.VITE_SUPABASE_ANON_KEY,
    env.GEMINI_API_KEY,
    env.STAGING_DB_CA_CERT,
    ...extra,
  ];
  const unique = new Set<string>();
  for (const raw of candidates) {
    if (!raw) continue;
    const trimmed = raw.trim();
    if (trimmed.length >= 4) {
      unique.add(trimmed);
    }
    if (trimmed.startsWith('postgres://') || trimmed.startsWith('postgresql://')) {
      try {
        const parsedUrl = new URL(trimmed);
        if (parsedUrl.password && parsedUrl.password.length >= 4) {
          unique.add(parsedUrl.password);
          try {
            const decoded = decodeURIComponent(parsedUrl.password);
            if (decoded.length >= 4) unique.add(decoded);
          } catch {
            // ignore malformed URI escape
          }
        }
      } catch {
        // ignore unparseable URI
      }
    }
  }
  return [...unique].sort((a, b) => b.length - a.length);
}

export function redactSecrets(input: string, secrets: string[]): string {
  let out = input;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join('[REDACTED]');
  }
  // Always scrub generic PostgreSQL URI credentials even if partially transformed
  out = out.replace(
    /postgres(?:ql)?:\/\/([^:\s/@]+):([^@\s/]+)@([^\s/]+)/gi,
    'postgresql://[REDACTED]:[REDACTED]@$3'
  );
  return out;
}

function decodePassword(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function decodeUsername(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function extractProjectRefFromUrl(
  hostname: string,
  username: string
): { projectRef: string; mode: 'session_pooler' | 'direct' } {
  const lowerHost = hostname.toLowerCase();

  // Supabase Direct connection: db.<project-ref>.supabase.co
  const directMatch = /^db\.([a-z0-9]{10,40})\.supabase\.(?:co|in)$/i.exec(lowerHost);
  if (directMatch) {
    return { projectRef: directMatch[1], mode: 'direct' };
  }

  // Supabase Session Pooler: aws-0-<region>.pooler.supabase.com with username postgres.<project-ref>
  if (lowerHost.endsWith('.pooler.supabase.com')) {
    const userMatch = /^[^.]+\.([a-z0-9]{10,40})$/i.exec(username);
    if (!userMatch) {
      throw new Error(
        'Cannot verify Supabase project ref from pooler username. Expected username format "postgres.<project_ref>".'
      );
    }
    return { projectRef: userMatch[1], mode: 'session_pooler' };
  }

  throw new Error(
    `Refusing connection: host "${hostname}" is not a verified Supabase Cloud direct or session pooler host.`
  );
}

function normalizePemCertificate(raw: string): string {
  const unescaped = raw.replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();
  if (unescaped.includes('\n')) {
    return `${unescaped}\n`;
  }
  const match = /^-----BEGIN ([A-Z0-9 ]+)-----\s*([A-Za-z0-9+/=\s]+?)\s*-----END ([A-Z0-9 ]+)-----$/.exec(
    unescaped
  );
  if (!match) {
    return unescaped;
  }
  const body = match[2].replace(/\s+/g, '');
  const wrapped = body.match(/.{1,64}/g)?.join('\n') ?? body;
  return `-----BEGIN ${match[1]}-----\n${wrapped}\n-----END ${match[3]}-----\n`;
}

function resolveOptionalCaCert(env: NodeJS.ProcessEnv): string | undefined {
  const inline = env.STAGING_DB_CA_CERT?.trim();
  if (inline) {
    return normalizePemCertificate(inline);
  }
  const caPath = env.STAGING_DB_CA_CERT_PATH?.trim();
  if (caPath) {
    if (!fs.existsSync(caPath)) {
      throw new Error(`STAGING_DB_CA_CERT_PATH does not exist: ${caPath}`);
    }
    return normalizePemCertificate(fs.readFileSync(caPath, 'utf8'));
  }
  return undefined;
}

export function parseAndValidateStagingConfig(options: CloudRunnerOptions): ParsedStagingTarget {
  const env = options.env ?? process.env;

  if (!options.confirmStaging && env.CLEARPORT_CONFIRM_STAGING !== 'YES_STAGING_PROJECT') {
    throw new Error(
      'Explicit staging confirmation is required. Re-run with --confirm-staging (or CLEARPORT_CONFIRM_STAGING=YES_STAGING_PROJECT).'
    );
  }

  if (env.NODE_ENV === 'production') {
    throw new Error('Refusing to run PostgreSQL migration tests when NODE_ENV=production.');
  }

  const rawUrl = env.STAGING_DATABASE_URL?.trim();
  if (!rawUrl) {
    throw new Error(
      'STAGING_DATABASE_URL is not set. Configure STAGING_DATABASE_URL with your Supabase staging Session Pooler PostgreSQL connection string.'
    );
  }

  if (rawUrl.startsWith('MY_') || rawUrl.includes('YOUR_')) {
    throw new Error('STAGING_DATABASE_URL still contains a placeholder value.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('STAGING_DATABASE_URL is not a valid PostgreSQL connection URI.');
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error('STAGING_DATABASE_URL must use the postgresql:// or postgres:// scheme.');
  }

  const username = decodeUsername(parsed.username);
  const password = decodePassword(parsed.password);
  const database = parsed.pathname.replace(/^\/+/, '');
  const port = parsed.port ? Number(parsed.port) : 5432;

  if (!parsed.hostname || !username || !password || !database) {
    throw new Error(
      'STAGING_DATABASE_URL must include hostname, username, password, and database name.'
    );
  }

  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('STAGING_DATABASE_URL has an invalid port.');
  }

  if (port === 6543) {
    throw new Error(
      'Refusing Transaction Pooler port 6543. Use Supabase Session Pooler (port 5432) so migrations and transactional SQL tests execute safely.'
    );
  }

  const secretsToRedact = collectSecretsToRedact(env, [
    rawUrl,
    parsed.password,
    password,
  ]);

  // Never allow reusing Supabase API keys or Gemini keys as database passwords
  const apiKeys = [
    env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
    env.SUPABASE_ANON_KEY?.trim(),
    env.VITE_SUPABASE_ANON_KEY?.trim(),
    env.GEMINI_API_KEY?.trim(),
  ].filter((v): v is string => Boolean(v));

  if (
    apiKeys.includes(password) ||
    SUPABASE_KEY_PREFIX_PATTERN.test(password) ||
    JWT_PATTERN.test(password)
  ) {
    throw new Error(
      'Invalid STAGING_DATABASE_URL password: do not reuse a Supabase service-role/anon API key or JWT as the database password.'
    );
  }

  // Enforce strict TLS/SSL certificate verification
  const sslMode = parsed.searchParams.get('sslmode')?.trim().toLowerCase();
  if (sslMode && DISALLOWED_SSLMODES.has(sslMode)) {
    throw new Error(
      `Refusing insecure sslmode="${sslMode}". TLS certificate verification (rejectUnauthorized=true) is mandatory.`
    );
  }

  const { projectRef, mode } = extractProjectRefFromUrl(parsed.hostname, username);

  if (
    PROD_NAME_PATTERN.test(parsed.hostname) ||
    PROD_NAME_PATTERN.test(database) ||
    PROD_NAME_PATTERN.test(username) ||
    PROD_NAME_PATTERN.test(projectRef)
  ) {
    throw new Error(
      'Refusing connection: target database identifiers appear to reference a production database.'
    );
  }

  const prodProjectRef = env.PRODUCTION_SUPABASE_PROJECT_REF?.trim();
  if (prodProjectRef && prodProjectRef === projectRef) {
    throw new Error(
      `Refusing connection: project ref "${projectRef}" matches PRODUCTION_SUPABASE_PROJECT_REF.`
    );
  }

  if (env.PRODUCTION_DATABASE_URL?.trim()) {
    try {
      const prodParsed = new URL(env.PRODUCTION_DATABASE_URL.trim());
      if (
        prodParsed.hostname.toLowerCase() === parsed.hostname.toLowerCase() &&
        decodeUsername(prodParsed.username) === username &&
        prodParsed.pathname === parsed.pathname
      ) {
        throw new Error('Refusing connection: STAGING_DATABASE_URL matches PRODUCTION_DATABASE_URL.');
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Refusing connection:')) {
        throw err;
      }
    }
  }

  const expectedProjectRef =
    options.expectedProjectRef?.trim() || env.STAGING_EXPECTED_PROJECT_REF?.trim();
  if (!expectedProjectRef) {
    throw new Error(
      'Expected staging project ref must be specified via --expected-project-ref <ref> or STAGING_EXPECTED_PROJECT_REF.'
    );
  }

  if (expectedProjectRef !== projectRef) {
    throw new Error(
      `Staging target mismatch: STAGING_DATABASE_URL connects to project "${projectRef}", expected "${expectedProjectRef}".`
    );
  }

  const expectedDatabase =
    options.expectedDatabase?.trim() || env.STAGING_EXPECTED_DATABASE?.trim() || 'postgres';
  if (database !== expectedDatabase) {
    throw new Error(
      `Staging database mismatch: STAGING_DATABASE_URL targets database "${database}", expected "${expectedDatabase}".`
    );
  }

  const caCert = resolveOptionalCaCert(env);

  // Use discrete fields instead of connectionString so pg never overrides ssl.rejectUnauthorized
  const clientConfig: ClientConfig = {
    host: parsed.hostname,
    port,
    database,
    user: username,
    password,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 120_000,
    ssl: {
      rejectUnauthorized: true,
      servername: parsed.hostname,
      ...(caCert ? { ca: [...tls.rootCertificates, caCert] } : {}),
    },
  };

  return {
    clientConfig,
    projectRef,
    database,
    host: parsed.hostname,
    port,
    connectionMode: mode,
    secretsToRedact,
  };
}

function getLineNumberFromPosition(sql: string, position: unknown): number | null {
  const posNum = typeof position === 'string' ? Number(position) : typeof position === 'number' ? position : NaN;
  if (!Number.isFinite(posNum) || posNum <= 0) return null;
  return sql.slice(0, posNum - 1).split('\n').length;
}

export function formatPgFailure(
  stepName: string,
  sql: string,
  err: unknown,
  secrets: string[]
): Error {
  const pgErr = err as {
    message?: string;
    code?: string;
    severity?: string;
    detail?: string;
    hint?: string;
    where?: string;
    position?: string | number;
  };
  const line = getLineNumberFromPosition(sql, pgErr?.position);
  const parts = [`Step "${stepName}" failed`];
  if (pgErr?.code) parts.push(`SQLSTATE=${pgErr.code}`);
  if (pgErr?.severity) parts.push(`severity=${pgErr.severity}`);
  if (line !== null) parts.push(`line=${line}`);
  if (pgErr?.message) parts.push(`message="${pgErr.message}"`);
  if (pgErr?.detail) parts.push(`detail="${pgErr.detail}"`);
  if (pgErr?.hint) parts.push(`hint="${pgErr.hint}"`);
  if (pgErr?.where) parts.push(`where="${pgErr.where}"`);

  const sanitized = redactSecrets(parts.join(' | '), secrets);
  return new Error(sanitized);
}

function normalizeRows<T extends Record<string, unknown>>(
  res: { rows: Array<Record<string, unknown>> } | Array<{ rows: Array<Record<string, unknown>> }>
): T[] {
  if (Array.isArray(res)) {
    return (res[res.length - 1]?.rows ?? []) as T[];
  }
  return (res.rows ?? []) as T[];
}

export async function runCloudStagingMigrationsAndTests(
  options: CloudRunnerOptions,
  clientFactory: DbClientFactory
): Promise<CloudRunnerResult> {
  const rootDir = options.rootDir ?? process.cwd();
  const log = options.logger ?? ((line: string) => console.log(line));
  const target = parseAndValidateStagingConfig(options);

  const migration1Path = path.resolve(rootDir, 'supabase/migrations/0001_stage1_foundation.sql');
  const migration2Path = path.resolve(rootDir, 'supabase/migrations/0002_stage2_to_6_architecture.sql');
  const testSqlPath = path.resolve(rootDir, 'supabase/tests/0001_0002_security_and_integrity_test.sql');

  for (const filePath of [migration1Path, migration2Path, testSqlPath]) {
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing required SQL file: ${filePath}`);
    }
  }

  const sql1 = fs.readFileSync(migration1Path, 'utf8');
  const sql2 = fs.readFileSync(migration2Path, 'utf8');
  const sqlTest = fs.readFileSync(testSqlPath, 'utf8');

  const client = clientFactory(target.clientConfig);
  const capturedNotices: string[] = [];
  client.on('notice', (msg) => {
    if (msg?.message) {
      capturedNotices.push(redactSecrets(msg.message, target.secretsToRedact));
    }
  });

  log(
    `Connecting over TLS (rejectUnauthorized=true) to Supabase staging project "${target.projectRef}" (${target.connectionMode}, db="${target.database}")...`
  );

  try {
    await client.connect();
  } catch (err) {
    throw formatPgFailure('connect', '', err, target.secretsToRedact);
  }

  const stepsExecuted: string[] = [];

  try {
    // 1. Pre-flight verification of database identity, TLS, Supabase schemas, and clean/non-empty status
    const preflightRes = await client.query(`
      select
        current_database() as current_db,
        to_regclass('auth.users') is not null as has_auth_users,
        to_regprocedure('auth.uid()') is not null as has_auth_uid,
        to_regclass('storage.buckets') is not null as has_storage_buckets,
        to_regclass('storage.objects') is not null as has_storage_objects,
        to_regclass('public.organizations') is not null as has_organizations,
        to_regclass('public.invoices') is not null as has_invoices;
    `);
    const meta = normalizeRows<{
      current_db: string;
      has_auth_users: boolean;
      has_auth_uid: boolean;
      has_storage_buckets: boolean;
      has_storage_objects: boolean;
      has_organizations: boolean;
      has_invoices: boolean;
    }>(preflightRes)[0];
    if (!meta || meta.current_db !== target.database) {
      throw new Error(
        `Connected database verification failed: expected "${target.database}", got "${meta?.current_db ?? 'unknown'}".`
      );
    }

    if (!meta.has_auth_users || !meta.has_auth_uid || !meta.has_storage_buckets || !meta.has_storage_objects) {
      throw new Error(
        'Target database is missing required Supabase auth/storage schemas (auth.users, auth.uid(), storage.buckets, storage.objects).'
      );
    }

    const stream = (
      client as unknown as {
        connection?: { stream?: { encrypted?: boolean; authorized?: boolean } };
      }
    ).connection?.stream;
    if (stream && (!stream.encrypted || !stream.authorized)) {
      throw new Error(
        'Refusing execution: client socket TLS/SSL encryption or certificate authorization failed.'
      );
    }

    let sslActive: boolean | null = stream ? Boolean(stream.encrypted && stream.authorized) : null;
    try {
      const sslRes = await client.query(
        'select ssl from pg_stat_ssl where pid = pg_backend_pid();'
      );
      const sslRow = normalizeRows<{ ssl: boolean }>(sslRes)[0];
      if (sslRow && typeof sslRow.ssl === 'boolean') {
        if (target.connectionMode === 'direct') {
          sslActive = sslRow.ssl;
          if (!sslActive) {
            throw new Error(
              'Refusing execution: PostgreSQL server reports TLS/SSL is not active on this session.'
            );
          }
        } else if (sslActive === null) {
          // For Supavisor session_pooler, client->pooler TLS is verified by TLSSocket (rejectUnauthorized=true),
          // while pg_stat_ssl reflects the internal pooler->PostgreSQL VPC hop.
          sslActive = true;
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Refusing execution:')) {
        throw err;
      }
      // pg_stat_ssl may be restricted on some roles; client TLS rejectUnauthorized=true already verified the server cert
    }

    const cleanBeforeRun = !meta.has_organizations && !meta.has_invoices;
    if (options.requireClean && !cleanBeforeRun) {
      throw new Error(
        'Refusing execution (--require-clean): ClearPort tables already exist on this staging database.'
      );
    }

    if (meta.has_organizations && !options.allowNonEmpty) {
      const countRes = await client.query(
        'select count(*)::int as org_count from public.organizations;'
      );
      const orgCount = Number(normalizeRows<{ org_count: number }>(countRes)[0]?.org_count ?? 0);
      if (orgCount > 0) {
        throw new Error(
          `Refusing execution: target database already contains ${orgCount} organization record(s). Use an empty staging database or pass --allow-nonempty only for disposable staging data.`
        );
      }
    }

    log(
      `Pre-flight verified: project="${target.projectRef}", db="${meta.current_db}", cleanBeforeRun=${cleanBeforeRun}, sslActive=${sslActive ?? 'verified_client_tls'}`
    );

    const sequence: Array<{ label: string; sql: string; isTest?: boolean }> = [
      { label: '0001_stage1_foundation.sql (initial apply)', sql: sql1 },
      { label: '0002_stage2_to_6_architecture.sql (initial apply)', sql: sql2 },
      { label: '0001_stage1_foundation.sql (idempotent reapply)', sql: sql1 },
      { label: '0002_stage2_to_6_architecture.sql (idempotent reapply)', sql: sql2 },
      { label: '0001_0002_security_and_integrity_test.sql (BEGIN/ROLLBACK suite)', sql: sqlTest, isTest: true },
    ];

    for (const step of sequence) {
      log(`[RUN] ${step.label}...`);
      try {
        await client.query(step.sql);
      } catch (err) {
        if (step.isTest) {
          await client.query('ROLLBACK').catch(() => {});
        }
        throw formatPgFailure(step.label, step.sql, err, target.secretsToRedact);
      }
      stepsExecuted.push(step.label);
      log(`[OK]  ${step.label}`);
    }

    const testNoticeVerified = capturedNotices.some((n) =>
      n.includes(EXPECTED_TEST_COMPLETION_NOTICE)
    );
    if (!testNoticeVerified) {
      throw new Error(
        'Security test suite finished without emitting expected completion notice; aborting as unverified.'
      );
    }

    return {
      projectRef: target.projectRef,
      database: target.database,
      connectionMode: target.connectionMode,
      cleanBeforeRun,
      sslActive,
      stepsExecuted,
      testNoticeVerified,
    };
  } finally {
    await client.end().catch(() => {});
  }
}
