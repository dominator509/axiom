import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { URL as NodeURL } from 'node:url';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new NodeURL('./PatreonScreen.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  async function runSync(');
const end = source.indexOf('\n  return (', start);
if (start < 0 || end <= start) throw new Error('Patreon sync callback not found');
const code = stripTypeScriptTypes(source.slice(start, end), { mode: 'strip' });

function fixture() {
  let current = { selectedModelId: 'synthetic-a', connectionId: 'connection-a',
    busy: null as string | null, error: null as string | null, actionMessage: null as string | null,
    status: { sync: [] as { resource: string; nextCursor: string | null }[] } };
  const state = { ...current };
  const communityLoadGeneration = { current: 1 };
  let resolveSync!: (value: { replay: boolean; count: number }) => void;
  let rejectSync!: (reason: Error) => void;
  const syncPatreon = vi.fn(() => new Promise<{ replay: boolean; count: number }>((resolve, reject) => {
    resolveSync = resolve; rejectSync = reject;
  }));
  const loadCommunity = vi.fn(async (_id: string) => { communityLoadGeneration.current += 1; return true; });
  const run = new Function('state', 'setState', 'syncPatreon', 'loadCommunity', 't', 'resourceTitle', 'formatNumber', 'locale', 'communityLoadGeneration', code + '; return runSync;')(
    state, (update: (previous: typeof current) => typeof current) => { current = update(current); },
    syncPatreon, loadCommunity, (key: string) => key, (resource: string) => resource,
    (value: number) => String(value), 'en', communityLoadGeneration,
  ) as (resource: string) => Promise<void>;
  return { run, state: () => current, switchModel: () => { communityLoadGeneration.current += 1; current.selectedModelId = 'synthetic-b'; },
    resolveSync: () => resolveSync({ replay: false, count: 1 }), rejectSync: () => rejectSync(new Error('synthetic error')), loadCommunity, communityLoadGeneration };
}

it('does not claim an uncertain sync failed', async () => {
  const app = fixture();
  const request = app.run('members');
  app.rejectSync();
  await request;
  expect(app.state().error).toBe('status.error');
});

it('does not reload the previous model or announce its sync after selection changes', async () => {
  const app = fixture();
  const request = app.run('members');
  app.switchModel();
  app.resolveSync();
  await request;
  expect(app.loadCommunity).not.toHaveBeenCalled();
  expect(app.state()).toMatchObject({ selectedModelId: 'synthetic-b', actionMessage: null, error: null, busy: null });
});

it('does not show an old model sync error after selection changes', async () => {
  const app = fixture();
  const request = app.run('members');
  app.switchModel();
  app.rejectSync();
  await request;
  expect(app.state()).toMatchObject({ selectedModelId: 'synthetic-b', actionMessage: null, error: null, busy: null });
});

it('does not announce an old sync if selection changes during its refresh', async () => {
  const app = fixture();
  let resolveRefresh!: (value: boolean) => void;
  app.loadCommunity.mockImplementationOnce(() => {
    app.communityLoadGeneration.current += 1;
    return new Promise<boolean>(resolve => { resolveRefresh = resolve; });
  });
  const request = app.run('members');
  app.resolveSync();
  await Promise.resolve();
  expect(app.loadCommunity).toHaveBeenCalledOnce();
  app.switchModel();
  resolveRefresh(true);
  await request;
  expect(app.state()).toMatchObject({ selectedModelId: 'synthetic-b', actionMessage: null, error: null, busy: null });
});

it('refreshes and confirms a sync when the original model remains selected', async () => {
  const app = fixture();
  const request = app.run('members');
  app.resolveSync();
  await request;
  expect(app.loadCommunity).toHaveBeenCalledWith('synthetic-a');
  expect(app.state()).toMatchObject({ actionMessage: 'mobile.patreon.syncCompleted', error: null, busy: null });
});
