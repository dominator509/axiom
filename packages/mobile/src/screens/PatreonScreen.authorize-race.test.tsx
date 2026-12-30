import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { URL as NodeURL } from 'node:url';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new NodeURL('./PatreonScreen.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  async function openPatreonAuthorize()');
const end = source.indexOf('  async function runSync(', start);
if (start < 0 || end <= start) throw new Error('Patreon authorization callback not found');
const code = stripTypeScriptTypes(source.slice(start, end), { mode: 'strip' });

function fixture() {
  const state = { selectedModelId: 'synthetic-a', actionMessage: null as string | null, error: null as string | null };
  let current = { ...state };
  const communityLoadGeneration = { current: 1 };
  let resolve!: () => void;
  let reject!: () => void;
  const openURL = vi.fn(() => new Promise<void>((yes, no) => { resolve = yes; reject = () => no(new Error('synthetic')); }));
  const run = new Function('state', 'setState', 'Linking', 'patreonAuthorizeUrl', 't', 'communityLoadGeneration', code + '; return openPatreonAuthorize;')(
    state, (update: (previous: typeof current) => typeof current) => { current = update(current); },
    { openURL }, (id: string) => `synthetic:${id}`, (key: string) => key, communityLoadGeneration,
  ) as () => Promise<void>;
  return { run, openURL, resolve: () => resolve(), reject: () => reject(), state: () => current,
    switchModel: () => { communityLoadGeneration.current += 1; current.selectedModelId = 'synthetic-b'; } };
}

it.each(['resolve', 'reject'] as const)('does not show a stale authorization %s after switching models', async outcome => {
  const app = fixture();
  const request = app.run();
  expect(app.openURL).toHaveBeenCalledWith('synthetic:synthetic-a');
  app.switchModel();
  app[outcome]();
  await request;
  expect(app.state()).toMatchObject({ selectedModelId: 'synthetic-b', actionMessage: null, error: null });
});

it.each([
  ['resolve', 'actionMessage', 'mobile.patreon.secureOpened'],
  ['reject', 'error', 'mobile.patreon.secureOpenFailed'],
] as const)('shows the current model authorization %s', async (outcome, field, message) => {
  const app = fixture();
  const request = app.run();
  app[outcome]();
  await request;
  expect(app.state()[field]).toBe(message);
});
