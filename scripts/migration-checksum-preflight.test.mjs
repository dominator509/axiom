import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('a later checksum mismatch stops earlier pending migrations', () => {
  const shell = `
    psql() {
      case "$*" in
        *--single-transaction*)
          payload=$(cat)
          case "$payload" in *"INSERT INTO public.axiom_schema_migrations"*) echo PENDING_MIGRATION_EXECUTED >&2 ;; esac
          ;;
        *0069_fanvue_lifecycle_linkbio_cost.sql*) printf '%064d\\n' 0 ;;
      esac
    }
    export -f psql
    export MIGRATOR_DATABASE_URL=synthetic-not-a-database
    exec bash scripts/migrate.sh
  `;
  const result = spawnSync('bash', ['-c', shell], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8', input: '',
  });
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /checksum mismatch for previously applied migration 0069_fanvue_lifecycle_linkbio_cost\.sql/);
  assert.doesNotMatch(result.stderr, /PENDING_MIGRATION_EXECUTED/);
});
