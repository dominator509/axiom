import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const runner = readFileSync(new URL('./migrate.sh', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const start = runner.indexOf('stream_migration_without_transaction_control() {');
const end = runner.indexOf('\n}', start);
assert.ok(start >= 0 && end > start, 'migration stream function exists');
const fn = runner.slice(start, end + 2);

test('legacy role grants are translated without changing unrelated SQL', () => {
  const input = [
    'BEGIN;',
    'GRANT SELECT ON one TO axiom;',
    'GRANT SELECT ON two TO axiom_app, axiom;',
    'GRANT UPDATE ON three TO axiom_app, another_role;',
    "SELECT ', axiom;' AS literal;",
    'COMMIT;',
    '',
  ].join('\n');
  const result = spawnSync('sh', ['-c', `${fn}\nstream_migration_without_transaction_control /dev/stdin`], { input, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, [
    'GRANT SELECT ON one TO axiom_app;',
    'GRANT SELECT ON two TO axiom_app;',
    'GRANT UPDATE ON three TO axiom_app, another_role;',
    "SELECT ', axiom;' AS literal;",
    '',
  ].join('\n'));
});

test('a distinct existing legacy role retains multi-role, single-role and dynamic grants', () => {
  const input = [
    'GRANT SELECT ON example TO axiom_app, axiom;',
    'GRANT SELECT ON another TO axiom;',
    "EXECUTE format('GRANT SELECT ON %I TO axiom', target);",
    '',
  ].join('\n');
  const result = spawnSync('sh', ['-c', `legacy_role_exists=t\n${fn}\nstream_migration_without_transaction_control /dev/stdin`], { input, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, input);
});
