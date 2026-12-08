#!/usr/bin/env bash
set -euo pipefail

# ClearPort Safe PostgreSQL Migration & Security Test Runner
# Never applies migrations to production. Requires either:
#   1. --supabase-local (uses disposable local Docker via Supabase CLI `supabase db reset`), OR
#   2. --database-url <postgres-url> (or TEST_DATABASE_URL env var) pointing to a disposable local/staging DB.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIGRATION_1="$ROOT_DIR/supabase/migrations/0001_stage1_foundation.sql"
MIGRATION_2="$ROOT_DIR/supabase/migrations/0002_stage2_to_6_architecture.sql"
TEST_SQL="$ROOT_DIR/supabase/tests/0001_0002_security_and_integrity_test.sql"

MODE=""
DB_URL="${TEST_DATABASE_URL:-}"
ALLOW_STAGING=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --supabase-local)
      MODE="supabase-local"
      shift
      ;;
    --database-url)
      MODE="database-url"
      DB_URL="${2:-}"
      shift 2
      ;;
    --allow-staging)
      ALLOW_STAGING=true
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Usage:
  scripts/verify-db-migrations.sh --supabase-local
  scripts/verify-db-migrations.sh --database-url "postgresql://..." [--allow-staging]

Safely tests ClearPort migrations on a disposable PostgreSQL/Supabase instance:
  1. Verifies Supabase auth & storage prerequisites exist
  2. Applies 0001_stage1_foundation.sql and 0002_stage2_to_6_architecture.sql cleanly
  3. Reapplies both migrations in order to verify idempotency
  4. Executes supabase/tests/0001_0002_security_and_integrity_test.sql inside BEGIN/ROLLBACK
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [[ -z "$MODE" ]]; then
  if [[ -n "$DB_URL" ]]; then
    MODE="database-url"
  elif command -v supabase >/dev/null 2>&1; then
    MODE="supabase-local"
  else
    echo "ERROR: No target specified and neither TEST_DATABASE_URL nor 'supabase' CLI is available." >&2
    echo "Run with --supabase-local (requires Docker + Supabase CLI) or --database-url <disposable-db-url> (requires psql)." >&2
    exit 1
  fi
fi

for f in "$MIGRATION_1" "$MIGRATION_2" "$TEST_SQL"; do
  if [[ ! -f "$f" ]]; then
    echo "ERROR: Missing required SQL file: $f" >&2
    exit 1
  fi
done

if ! command -v psql >/dev/null 2>&1; then
  echo "ERROR: 'psql' (PostgreSQL client) is not installed in PATH." >&2
  exit 1
fi

if [[ "$MODE" == "supabase-local" ]]; then
  if ! command -v supabase >/dev/null 2>&1; then
    echo "ERROR: 'supabase' CLI is not installed in PATH." >&2
    exit 1
  fi
  if ! command -v docker >/dev/null 2>&1; then
    echo "ERROR: 'docker' is required for local Supabase PostgreSQL testing." >&2
    exit 1
  fi

  echo "[1/4] Resetting disposable local Supabase database (applies 0001 -> 0002 from scratch)..."
  (cd "$ROOT_DIR" && supabase db reset --local --yes)

  DB_URL="$(cd "$ROOT_DIR" && supabase status -o env 2>/dev/null | awk -F= '/^DB_URL=/{gsub(/^"|"$/, "", $2); print $2}')"
  if [[ -z "$DB_URL" ]]; then
    DB_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres"
  fi
else
  if [[ -z "$DB_URL" ]]; then
    echo "ERROR: --database-url or TEST_DATABASE_URL must be set." >&2
    exit 1
  fi

  # Safety guard against accidentally running against production Supabase URLs
  if [[ "$DB_URL" != *"127.0.0.1"* && "$DB_URL" != *"localhost"* && "$ALLOW_STAGING" != true ]]; then
    echo "REFUSED: Target database URL is not localhost/127.0.0.1. Pass --allow-staging ONLY if this is a disposable staging database (never production)." >&2
    exit 2
  fi

  echo "[0/4] Verifying Supabase auth/storage schemas on disposable database..."
  psql "$DB_URL" -v ON_ERROR_STOP=1 -c "
    do \$\$
    begin
      if to_regclass('auth.users') is null or to_regprocedure('auth.uid()') is null then
        raise exception 'Supabase auth schema (auth.users, auth.uid()) is missing. Use Supabase local CLI or a Supabase staging branch.';
      end if;
      if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
        raise exception 'Supabase storage schema (storage.buckets, storage.objects) is missing.';
      end if;
    end \$\$;
  "

  echo "[1/4] Applying 0001_stage1_foundation.sql and 0002_stage2_to_6_architecture.sql..."
  psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$MIGRATION_1"
  psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$MIGRATION_2"
fi

echo "[2/4] Reapplying 0001_stage1_foundation.sql (idempotency check)..."
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$MIGRATION_1"

echo "[3/4] Reapplying 0002_stage2_to_6_architecture.sql (idempotency check)..."
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$MIGRATION_2"

echo "[4/4] Running PostgreSQL security, RBAC, integrity & FK test suite..."
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$TEST_SQL"

echo "SUCCESS: Clean migration apply, idempotent reapply, and all SQL integration assertions passed."
