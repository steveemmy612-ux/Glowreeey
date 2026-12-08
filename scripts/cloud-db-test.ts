import { Client } from 'pg';
import {
  collectSecretsToRedact,
  redactSecrets,
  runCloudStagingMigrationsAndTests,
  type CloudRunnerOptions,
} from './lib/cloudDbRunner.ts';

function parseCliArgs(argv: string[]): CloudRunnerOptions & { help?: boolean } {
  const opts: CloudRunnerOptions & { help?: boolean } = {
    confirmStaging: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--confirm-staging') {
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

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`ClearPort Cloud PostgreSQL Staging Integration Runner (No Docker / No psql)

Usage:
  npm run test:db:cloud -- --confirm-staging --expected-project-ref <supabase_project_ref>

Required environment variables:
  STAGING_DATABASE_URL            Dedicated Supabase staging PostgreSQL URI (Session Pooler, port 5432)
  STAGING_EXPECTED_PROJECT_REF    Expected Supabase staging project ref (or pass --expected-project-ref)

Optional flags:
  --confirm-staging               Explicitly confirm target is a non-production staging database
  --expected-project-ref <ref>    Override STAGING_EXPECTED_PROJECT_REF
  --expected-database <name>      Expected database name (default: postgres)
  --require-clean                 Fail if ClearPort tables already exist before initial apply
  --allow-nonempty                Allow running if public.organizations already contains rows
`);
    return;
  }

  const result = await runCloudStagingMigrationsAndTests(
    opts,
    (config) => new Client(config)
  );

  console.log(
    `SUCCESS: Cloud staging verification passed on project "${result.projectRef}" (${result.stepsExecuted.length} steps, cleanBeforeRun=${result.cleanBeforeRun}).`
  );
}

main().catch((err) => {
  const secrets = collectSecretsToRedact(process.env);
  const message = err instanceof Error ? err.message : String(err);
  console.error(`ERROR: ${redactSecrets(message, secrets)}`);
  process.exit(1);
});
