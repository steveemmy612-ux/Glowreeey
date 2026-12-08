import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import {
  startInternalDbRunnerServer,
  type SpawnRunnerFn,
} from './internalDbRunner.ts';

function requestSocket(
  socketPath: string,
  method: string,
  reqPath: string,
  body?: unknown
): Promise<{ statusCode: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const serialized = body === undefined ? '' : JSON.stringify(body);
    const req = http.request(
      {
        socketPath,
        method,
        path: reqPath,
        headers: {
          'Content-Type': 'application/json',
          ...(serialized ? { 'Content-Length': Buffer.byteLength(serialized) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 500,
            json: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
          });
        });
      }
    );
    req.on('error', reject);
    if (serialized) req.write(serialized);
    req.end();
  });
}

test('startInternalDbRunnerServer is disabled when NODE_ENV=production', async () => {
  const handle = await startInternalDbRunnerServer({
    env: { NODE_ENV: 'production' },
  });
  assert.equal(handle, null);
});

test('internal runner exposes 0600 unix socket, reports non-secret status, validates inputs, spawns without shell, and redacts secrets', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clearport-runner-test-'));
  const socketPath = path.join(tmpDir, 'sock-dir', 'runner.sock');
  const fakePassword = 'VerySecretStagingPassword99!';
  const fakeDbUrl = `postgresql://postgres.abcd1234efgh5678:${fakePassword}@aws-0-us-west-1.pooler.supabase.com:5432/postgres`;

  let capturedCommand = '';
  let capturedArgs: string[] = [];
  let capturedShellOption: boolean | undefined;

  const fakeSpawn: SpawnRunnerFn = (command, args, opts) => {
    capturedCommand = command;
    capturedArgs = args;
    capturedShellOption = opts.shell;

    const proc = new EventEmitter() as ReturnType<SpawnRunnerFn>;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    (proc as unknown as { stdout: PassThrough }).stdout = stdout;
    (proc as unknown as { stderr: PassThrough }).stderr = stderr;
    (proc as unknown as { kill: () => boolean }).kill = () => true;

    queueMicrotask(() => {
      stdout.end(`Running against ${fakeDbUrl} with pass=${fakePassword}\nSUCCESS\n`);
      stderr.end('');
      proc.emit('close', 0);
    });

    return proc;
  };

  const handle = await startInternalDbRunnerServer({
    rootDir: process.cwd(),
    socketPath,
    env: {
      NODE_ENV: 'development',
      STAGING_DATABASE_URL: fakeDbUrl,
      STAGING_EXPECTED_PROJECT_REF: 'abcd1234efgh5678',
    },
    spawnImpl: fakeSpawn,
  });

  assert.ok(handle);

  try {
    const dirMode = fs.statSync(path.dirname(socketPath)).mode & 0o777;
    const sockMode = fs.statSync(socketPath).mode & 0o777;
    assert.equal(dirMode, 0o700);
    assert.equal(sockMode, 0o600);

    // 1. Status never exposes URL or password
    const statusRes = await requestSocket(socketPath, 'POST', '/internal/cloud-db-test', {
      action: 'status',
    });
    assert.equal(statusRes.statusCode, 200);
    assert.equal(statusRes.json.stagingDatabaseUrlConfigured, true);
    assert.equal(statusRes.json.expectedProjectRefConfigured, true);
    assert.equal(JSON.stringify(statusRes.json).includes(fakePassword), false);
    assert.equal(JSON.stringify(statusRes.json).includes('pooler.supabase.com'), false);

    // 2. Rejects missing confirmStaging or malformed project ref
    const invalidRes = await requestSocket(socketPath, 'POST', '/internal/cloud-db-test', {
      action: 'run',
      confirmStaging: false,
      expectedProjectRef: 'bad;rm -rf /',
    });
    assert.equal(invalidRes.statusCode, 400);

    // 3. Rejects unknown routes on the socket
    const notFoundRes = await requestSocket(socketPath, 'GET', '/api/health');
    assert.equal(notFoundRes.statusCode, 404);

    // 4. Valid run spawns tsx scripts/cloud-db-test.ts with shell=false and redacts secrets
    const runRes = await requestSocket(socketPath, 'POST', '/internal/cloud-db-test', {
      action: 'run',
      confirmStaging: true,
      expectedProjectRef: 'abcd1234efgh5678',
      requireClean: true,
    });
    assert.equal(runRes.statusCode, 200);
    assert.equal(runRes.json.ok, true);
    assert.equal(capturedShellOption, false);
    assert.ok(capturedCommand.endsWith(path.join('node_modules', '.bin', 'tsx')));
    assert.deepEqual(capturedArgs.slice(1), [
      '--confirm-staging',
      '--expected-project-ref',
      'abcd1234efgh5678',
      '--require-clean',
    ]);
    assert.equal(String(runRes.json.stdout).includes(fakePassword), false);
    assert.equal(String(runRes.json.stdout).includes(fakeDbUrl), false);
    assert.ok(String(runRes.json.stdout).includes('[REDACTED]'));
  } finally {
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
