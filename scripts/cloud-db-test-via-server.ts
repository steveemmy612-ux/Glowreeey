import fs from 'node:fs';
import http from 'node:http';
import {
  getInternalDbRunnerSocketPath,
  type InternalDbRunnerRequest,
  type InternalDbRunnerRunResponse,
  type InternalDbRunnerStatusResponse,
} from '../server/internalDbRunner.ts';

interface CliArgs {
  help?: boolean;
  statusOnly?: boolean;
  confirmStaging: boolean;
  expectedProjectRef?: string;
  expectedDatabase?: string;
  requireClean?: boolean;
  allowNonEmpty?: boolean;
}

function parseCliArgs(argv: string[]): CliArgs {
  const opts: CliArgs = { confirmStaging: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--status') {
      opts.statusOnly = true;
    } else if (arg === '--confirm-staging') {
      opts.confirmStaging = true;
    } else if (arg === '--expected-project-ref') {
      opts.expectedProjectRef = argv[++i];
    } else if (arg === '--expected-database') {
      opts.expectedDatabase = argv[++i];
    } else if (arg === '--require-clean') {
      opts.requireClean = true;
    } else if (arg === '--allow-nonempty') {
      opts.allowNonEmpty = true;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  return opts;
}

function postOverUnixSocket<T>(socketPath: string, payload: InternalDbRunnerRequest): Promise<{
  statusCode: number;
  body: T;
}> {
  return new Promise((resolve, reject) => {
    const serialized = JSON.stringify(payload);
    const req = http.request(
      {
        socketPath,
        path: '/internal/cloud-db-test',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(serialized),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({
              statusCode: res.statusCode ?? 500,
              body: JSON.parse(text) as T,
            });
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.write(serialized);
    req.end();
  });
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`ClearPort Server-Environment Cloud DB Runner Client (Unix Domain Socket Only)

Usage:
  npm run test:db:cloud:server -- --status
  npm run test:db:cloud:server -- --confirm-staging --expected-project-ref <supabase_project_ref> [--require-clean]

Security model:
  Connects strictly over a container-local 0600 Unix domain socket opened only by the
  non-production ClearPort server process. No public HTTP route or browser access exists.
`);
    return;
  }

  const socketPath = getInternalDbRunnerSocketPath();
  if (!fs.existsSync(socketPath)) {
    throw new Error(
      `Internal server runner socket not found (${socketPath}). Ensure the non-production dev server is running.`
    );
  }

  if (args.statusOnly) {
    const res = await postOverUnixSocket<InternalDbRunnerStatusResponse>(socketPath, {
      action: 'status',
    });
    console.log(JSON.stringify(res.body, null, 2));
    if (res.statusCode !== 200) {
      process.exit(1);
    }
    return;
  }

  if (!args.confirmStaging) {
    throw new Error('Explicit staging confirmation is required (--confirm-staging).');
  }
  if (!args.expectedProjectRef) {
    throw new Error('Expected staging project ref is required (--expected-project-ref <ref>).');
  }

  const res = await postOverUnixSocket<InternalDbRunnerRunResponse & { error?: string }>(socketPath, {
    action: 'run',
    confirmStaging: true,
    expectedProjectRef: args.expectedProjectRef,
    ...(args.expectedDatabase ? { expectedDatabase: args.expectedDatabase } : {}),
    ...(args.requireClean ? { requireClean: true } : {}),
    ...(args.allowNonEmpty ? { allowNonEmpty: true } : {}),
  });

  if (res.body.stdout) process.stdout.write(res.body.stdout);
  if (res.body.stderr) process.stderr.write(res.body.stderr);
  if (res.body.error && !res.body.stderr) {
    console.error(`ERROR: ${res.body.error}`);
  }

  process.exit(res.body.ok ? 0 : res.body.exitCode || 1);
}

main().catch((err) => {
  console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
