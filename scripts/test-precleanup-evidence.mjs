import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { preserveBeforeCleanup } from './precleanup-evidence.mjs';

test('persists and emits evidence before invoking cleanup', () => {
  const operations = [];
  const result = preserveBeforeCleanup('receipt.json', { passed: 2 }, () => { operations.push('cleanup'); return 17; },
    (path, data, options) => { operations.push('write'); assert.equal(path, 'receipt.json'); assert.deepEqual(JSON.parse(data), { passed: 2 }); assert.equal(options.flag, 'wx'); },
    value => { operations.push('emit'); assert.match(value, /AXIOM_PRE_CLEANUP_EVIDENCE/); });
  assert.deepEqual(operations, ['write', 'emit', 'cleanup']);
  assert.equal(result, 17);
});

test('does not clean resources when evidence cannot be saved or emitted', () => {
  for (const failure of ['write', 'emit']) {
    let cleaned = false;
    assert.throws(() => preserveBeforeCleanup('receipt.json', {}, () => { cleaned = true; },
      () => { if (failure === 'write') throw Error('write failed'); },
      () => { if (failure === 'emit') throw Error('emit failed'); }));
    assert.equal(cleaned, false, failure);
  }
});


test('a real exclusive snapshot exists before cleanup, and an existing snapshot is never replaced', () => {
  const parent = resolve('var', 'precleanup-tests');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, 'fixture-'));
  const path = join(directory, 'snapshot.json');
  let cleaned = false;
  preserveBeforeCleanup(path, { passed: 2 }, () => {
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { passed: 2 });
    cleaned = true;
  }, undefined, () => {});
  assert.equal(cleaned, true);
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
  cleaned = false;
  assert.throws(() => preserveBeforeCleanup(path, { passed: 9 }, () => { cleaned = true; }, undefined, () => {}), { code: 'EEXIST' });
  assert.equal(cleaned, false);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { passed: 2 });
});
