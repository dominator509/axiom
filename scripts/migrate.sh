#!/usr/bin/env bash
# ============================================================================
# migrate.sh — Apply database migrations in order
#
# Requires a dedicated MIGRATOR_DATABASE_URL and records immutable checksums in
# public.axiom_schema_migrations. The runner owns the transaction: historical
# migration files may contain their old BEGIN/COMMIT wrappers, but those
# top-level wrappers are removed from the stream executed below. Use --baseline
# only for a database whose schema was already restored/applied and independently
# verified.
# ============================================================================
set -eu
if [ -n "${BASH_VERSION:-}" ]; then set -o pipefail; fi

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_ROOT"

MIGRATIONS_DIR="packages/db/migrations"
DRY_RUN=false
BASELINE=false

# Parse arguments
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
    --baseline) BASELINE=true ;;
    *) echo "Unknown argument: $arg"; exit 1 ;;
  esac
done

# Resolve the owner/migrator URL. Never fall back to the runtime application
# role: doing so encourages granting DDL privileges to the serving process.
if [ "$DRY_RUN" != true ] && [ -z "${MIGRATOR_DATABASE_URL:-}" ]; then
  if [ -r ".env" ]; then
    while IFS='=' read -r key value; do
      if [ "$key" = "MIGRATOR_DATABASE_URL" ]; then
        MIGRATOR_DATABASE_URL="$value"
      fi
    done <<EOF
$(grep -v '^#' .env)
EOF
  fi
fi

if [ "$DRY_RUN" != true ] && [ -z "${MIGRATOR_DATABASE_URL:-}" ]; then
  echo "ERROR: MIGRATOR_DATABASE_URL is required (the runtime DATABASE_URL is never used for DDL)"
  echo "Usage: MIGRATOR_DATABASE_URL=postgresql://... ./scripts/migrate.sh [--baseline]"
  exit 1
fi

if [ ! -d "$MIGRATIONS_DIR" ]; then
  echo "ERROR: Migrations directory '$MIGRATIONS_DIR' not found"
  exit 1
fi

echo "=== migrate.sh ==="
if [ "$DRY_RUN" = true ]; then
  echo "  Migrator URL: not required for dry-run"
else
  echo "  Migrator URL: configured (value suppressed)"
fi
echo "  Migrations:   $MIGRATIONS_DIR"
echo "  Dry-run:      $DRY_RUN"
echo "  Baseline:     $BASELINE"
echo ""

# Collect migrations in sorted glob order. These filenames contain no spaces;
# using a shell glob keeps the runner independent of the Windows `find.exe`
# shadowing Git Bash's POSIX find on development workstations.
migrations=""
for f in "$MIGRATIONS_DIR"/*.sql; do
  [ -f "$f" ] || continue
  migrations="$migrations $f"
done

# Convert to array
set -- $migrations
num_migrations=$#

if [ "$num_migrations" -eq 0 ]; then
  echo "No migration files found in $MIGRATIONS_DIR"
  exit 0
fi

echo "Found $num_migrations migration(s) to apply:"
for f in "$@"; do
  echo "  - $(basename "$f")"
done
echo ""

# Historical migration files are checksum-addressed and must not be rewritten.
# Strip only standalone transaction-control statements while streaming a
# migration through the runner's single outer transaction. BEGIN/COMMIT inside
# PL/pgSQL DO/function bodies are intentionally preserved.
stream_migration_without_transaction_control() {
  awk '
    /^[[:space:]]*BEGIN[[:space:]]*;[[:space:]]*$/ { next }
    /^[[:space:]]*COMMIT[[:space:]]*;[[:space:]]*$/ { next }
    /^[[:space:]]*ROLLBACK[[:space:]]*;[[:space:]]*$/ { next }
    { print }
  ' "$1" \
    | if [ "${legacy_role_exists:-f}" = t ]; then
        cat
      else
        sed -e 's/TO axiom;/TO axiom_app;/g' -e "s/TO axiom'/TO axiom_app'/g" \
            -e '/^[[:space:]]*GRANT /s/TO axiom_app, axiom;/TO axiom_app;/g'
      fi
}

if [ "$DRY_RUN" != true ]; then
  psql -X -v ON_ERROR_STOP=1 --single-transaction -d "$MIGRATOR_DATABASE_URL" <<'SQL'
SELECT pg_advisory_xact_lock(73498317846201::bigint);
CREATE TABLE IF NOT EXISTS public.axiom_schema_migrations (
  migration_name text PRIMARY KEY,
  checksum_sha256 text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE public.axiom_schema_migrations FROM PUBLIC;
SQL
  legacy_role_exists=$(psql -X -v ON_ERROR_STOP=1 -Atq -d "$MIGRATOR_DATABASE_URL" \
    -c "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'axiom')")

  # Refuse a changed applied migration before executing any pending migration.
  # The per-file check below remains in place to catch subsequent changes.
  for f in "$@"; do
    name=$(basename "$f")
    case "$name" in
      *[!A-Za-z0-9._-]*)
        echo "ERROR: unsafe migration filename: $name"
        exit 1
        ;;
    esac
    checksum=$(sha256sum "$f" | awk '{print $1}')
    recorded=$(psql -X -v ON_ERROR_STOP=1 -Atq -d "$MIGRATOR_DATABASE_URL" \
      -c "SELECT checksum_sha256 FROM public.axiom_schema_migrations WHERE migration_name = '$name'")
    if [ -n "$recorded" ] && [ "$recorded" != "$checksum" ]; then
      echo "ERROR: checksum mismatch for previously applied migration $name"
      exit 1
    fi
  done
fi

for f in "$@"; do
  name=$(basename "$f")
  checksum=$(sha256sum "$f" | awk '{print $1}')
  case "$name" in
    *[!A-Za-z0-9._-]*)
      echo "ERROR: unsafe migration filename: $name"
      exit 1
      ;;
  esac
  echo ">>> Processing: $name..."
  if [ "$DRY_RUN" = true ]; then
    echo "  [dry-run] checksum=$checksum"
    echo ""
  else
    # Native Windows psql does not parse options after a positional database
    # URL. Use -d so -c is honored on every supported host; otherwise a ledger
    # lookup can silently read empty stdin and appear to find no applied row.
    recorded=$(psql -X -v ON_ERROR_STOP=1 -Atq -d "$MIGRATOR_DATABASE_URL" \
      -c "SELECT checksum_sha256 FROM public.axiom_schema_migrations WHERE migration_name = '$name'")
    if [ -n "$recorded" ]; then
      if [ "$recorded" != "$checksum" ]; then
        echo "ERROR: checksum mismatch for previously applied migration $name"
        exit 1
      fi
      echo "  -> already applied"
      continue
    fi
    {
      # Concurrent runners can both observe a pending file above. Lock and
      # check its ledger row again in the same transaction as its SQL.
      printf '%s\n' 'SELECT pg_advisory_xact_lock(73498317846201::bigint);'
      printf '%s\n' "SELECT NOT EXISTS (SELECT 1 FROM public.axiom_schema_migrations WHERE migration_name = '$name') AS migration_pending, EXISTS (SELECT 1 FROM public.axiom_schema_migrations WHERE migration_name = '$name' AND checksum_sha256 <> '$checksum') AS migration_mismatch \\gset"
      printf '%s\n' '\if :migration_mismatch' "\\echo ERROR: checksum mismatch for previously applied migration $name" 'SELECT 1 / 0;' '\endif' '\if :migration_pending'
      if [ "$BASELINE" != true ]; then
        stream_migration_without_transaction_control "$f"
      fi
      printf '%s\n' "INSERT INTO public.axiom_schema_migrations (migration_name, checksum_sha256) VALUES ('$name', '$checksum');"
      printf '%s\n' '\else' '\echo already applied by another runner' '\endif'
    } | psql -X --echo-errors -v ON_ERROR_STOP=1 --single-transaction \
      -d "$MIGRATOR_DATABASE_URL"
    if [ "$BASELINE" = true ]; then
      echo "  -> baselined"
    else
      echo "  -> done"
    fi
    echo ""
  fi
done

echo "=== migrate.sh: all $num_migrations migration(s) processed ==="
