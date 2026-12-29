import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('./DashboardScreen.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  async function handleToggleViralSharing(');
const end = source.indexOf('  async function handleSaveLocale(', start);
assert.ok(start >= 0 && end > start, 'actual sharing handler must be present');
const code = stripTypeScriptTypes(source.slice(start, end), { mode: 'strip' });

function fixture(patch) {
  const state = { togglingViral: false, settings: { viralSharing: false }, error: null, actionMessage: null };
  const setState = update => Object.assign(state, update(state));
  const handler = new Function('state', 'setState', 'patchViralSharing', 't', code + '; return handleToggleViralSharing;')(
    state, setState, patch, key => `localized:${key}`,
  );
  return { state, handler };
}

test('an uncertain update shows localized guidance instead of internal details', async () => {
  const app = fixture(async () => { throw new Error('synthetic internal detail'); });
  await app.handler(true);
  assert.equal(app.state.error, 'localized:mobile.viralUpdateUnconfirmed');
  assert.equal(app.state.settings.viralSharing, false);
  assert.equal(app.state.actionMessage, null);
  assert.equal(app.state.togglingViral, false);
});

test('a confirmed update preserves the returned setting and success message', async () => {
  const app = fixture(async next => ({ viralSharing: next }));
  await app.handler(true);
  assert.equal(app.state.settings.viralSharing, true);
  assert.equal(app.state.actionMessage, 'localized:mobile.viralSharing localized:mobile.on');
  assert.equal(app.state.error, null);
  assert.equal(app.state.togglingViral, false);
});
