import { spawn, type ChildProcessByStdio } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { collectSecretsToRedact, redactSecrets } from '../scripts/lib/cloudDbRunner.ts';

const MAX_BODY_BYTES = 4096;
const MAX_OUTPUT_BYTES = 256 * 1024;
const RUN_TIMEOUT_MS = 180_000;

export const internalDbRunnerRequestSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('status'),
    })
    .strict(),
  z
    .object({
      action: z.literal('run'),
      confirmStaging: z.literal(true),
      expectedProjectRef: z.string().regex(/^[a-z0-9]{10,40}$/),
      expectedDatabase: z
        .string()
        .regex(/^[a-zA-Z0-9_]{1,63}$/)
        .optional(),
      requireClean: z.boolean().optional(),
      allowNonEmpty: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('e2e'),
      confirmStaging: z.literal(true),
      expectedProjectRef: z.literal('noniwzbdgloijiyciqzc'),
    })
    .strict(),
]);

export type InternalDbRunnerRequest = z.infer<typeof internalDbRunnerRequestSchema>;

export interface InternalDbRunnerStatusResponse {
  ok: true;
  nodeEnv: string;
  stagingDatabaseUrlConfigured: boolean;
  expectedProjectRefConfigured: boolean;
  stagingDbCaCertConfigured: boolean;
  running: boolean;
}

export interface InternalDbRunnerRunResponse {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export type SpawnRunnerFn = (
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    shell: false;
    stdio: ['ignore', 'pipe', 'pipe'];
  }
) => ChildProcessByStdio<null, Readable, Readable>;

export interface InternalDbRunnerHandle {
  socketPath: string;
  close: () => Promise<void>;
}

function isConfiguredEnv(val: string | undefined): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  return Boolean(trimmed && !trimmed.startsWith('MY_') && !trimmed.includes('YOUR_'));
}

export function getInternalDbRunnerSocketPath(baseTempDir = os.tmpdir()): string {
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'local';
  return path.join(baseTempDir, `clearport-db-runner-${uid}`, 'runner.sock');
}

function prepareSocketDirectory(socketPath: string): void {
  const dir = path.dirname(socketPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);

  if (fs.existsSync(socketPath)) {
    const stat = fs.lstatSync(socketPath);
    if (!stat.isSocket()) {
      throw new Error(`Refusing to remove non-socket path at ${socketPath}`);
    }
    fs.unlinkSync(socketPath);
  }
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

function appendBounded(current: string, chunk: Buffer): string {
  if (Buffer.byteLength(current, 'utf8') >= MAX_OUTPUT_BYTES) {
    return current;
  }
  const next = current + chunk.toString('utf8');
  if (Buffer.byteLength(next, 'utf8') <= MAX_OUTPUT_BYTES) {
    return next;
  }
  return `${next.slice(0, MAX_OUTPUT_BYTES)}\n[output truncated]`;
}

export async function startInternalDbRunnerServer(options?: {
  rootDir?: string;
  socketPath?: string;
  env?: NodeJS.ProcessEnv;
  spawnImpl?: SpawnRunnerFn;
}): Promise<InternalDbRunnerHandle | null> {
  const env = options?.env ?? process.env;
  if (env.NODE_ENV === 'production') {
    return null;
  }

  const rootDir = options?.rootDir ?? process.cwd();
  const socketPath = options?.socketPath ?? getInternalDbRunnerSocketPath();
  const spawnImpl: SpawnRunnerFn = options?.spawnImpl ?? spawn;

  prepareSocketDirectory(socketPath);

  let activeRun = false;

  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/internal/cloud-db-test') {
      sendJson(res, 404, { ok: false, error: 'Not found.' });
      return;
    }

    let rawBody: unknown;
    try {
      rawBody = await readJsonBody(req);
    } catch (err) {
      const code = err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
      sendJson(res, code, { ok: false, error: 'Invalid request payload.' });
      return;
    }

    const parsed = internalDbRunnerRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      sendJson(res, 400, {
        ok: false,
        error: 'Validation failed: confirmStaging=true and valid expectedProjectRef are required.',
      });
      return;
    }

    if (parsed.data.action === 'status') {
      const statusBody: InternalDbRunnerStatusResponse = {
        ok: true,
        nodeEnv: env.NODE_ENV ?? 'development',
        stagingDatabaseUrlConfigured: isConfiguredEnv(env.STAGING_DATABASE_URL),
        expectedProjectRefConfigured: isConfiguredEnv(env.STAGING_EXPECTED_PROJECT_REF),
        stagingDbCaCertConfigured: isConfiguredEnv(env.STAGING_DB_CA_CERT),
        running: activeRun,
      };
      sendJson(res, 200, statusBody);
      return;
    }

    if (activeRun) {
      sendJson(res, 409, { ok: false, error: 'A staging database test run is already in progress.' });
      return;
    }

    const tsxBin = path.resolve(rootDir, 'node_modules/.bin/tsx');
    const isE2e = parsed.data.action === 'e2e';
    const runnerScript = path.resolve(
      rootDir,
      isE2e ? 'scripts/staging-e2e-verify.ts' : 'scripts/cloud-db-test.ts'
    );
    if (!fs.existsSync(tsxBin) || !fs.existsSync(runnerScript)) {
      sendJson(res, 500, { ok: false, error: 'Database runner executable or script is missing.' });
      return;
    }

    const args = isE2e
      ? [runnerScript]
      : [
          runnerScript,
          '--confirm-staging',
          '--expected-project-ref',
          parsed.data.expectedProjectRef,
        ];
    if (!isE2e && parsed.data.action === 'run') {
      if (parsed.data.expectedDatabase) {
        args.push('--expected-database', parsed.data.expectedDatabase);
      }
      if (parsed.data.requireClean) {
        args.push('--require-clean');
      }
      if (parsed.data.allowNonEmpty) {
        args.push('--allow-nonempty');
      }
    }

    activeRun = true;
    const secrets = collectSecretsToRedact(env);

    try {
      const result = await new Promise<InternalDbRunnerRunResponse>((resolve) => {
        const child = spawnImpl(tsxBin, args, {
          cwd: rootDir,
          env,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        let stdout = '';
        let stderr = '';
        let timedOut = false;

        const timer = setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
          setTimeout(() => child.kill('SIGKILL'), 5000).unref();
        }, RUN_TIMEOUT_MS);

        child.stdout.on('data', (chunk: Buffer) => {
          stdout = appendBounded(stdout, chunk);
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderr = appendBounded(stderr, chunk);
        });

        child.on('error', (err) => {
          clearTimeout(timer);
          resolve({
            ok: false,
            exitCode: 1,
            stdout: redactSecrets(stdout, secrets),
            stderr: redactSecrets(
              `${stderr}\nFailed to start runner: ${err.message}`.trim(),
              secrets
            ),
          });
        });

        child.on('close', (code) => {
          clearTimeout(timer);
          resolve({
            ok: code === 0 && !timedOut,
            exitCode: code,
            stdout: redactSecrets(stdout, secrets),
            stderr: redactSecrets(
              timedOut ? `${stderr}\nRunner timed out after ${RUN_TIMEOUT_MS}ms.`.trim() : stderr,
              secrets
            ),
            ...(timedOut ? { timedOut: true } : {}),
          });
        });
      });

      sendJson(res, result.ok ? 200 : 500, result);
    } finally {
      activeRun = false;
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      fs.chmodSync(socketPath, 0o600);
      resolve();
    });
  });

  return {
    socketPath,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      try {
        if (fs.existsSync(socketPath) && fs.lstatSync(socketPath).isSocket()) {
          fs.unlinkSync(socketPath);
        }
      } catch {
        // ignore cleanup failure
      }
    },
  };
}
