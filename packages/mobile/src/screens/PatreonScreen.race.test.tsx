import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { URL as NodeURL } from 'node:url';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new NodeURL('./PatreonScreen.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  const loadCommunity = useCallback(');
const end = source.indexOf('  }, [t]);', start);
if (start < 0 || end <= start) throw new Error('Patreon load callback not found');
const code = stripTypeScriptTypes(source.slice(start, end) + '  }, [t]);', { mode: 'strip' });

function fixture() {
  let state = { selectedModelId: null as string | null, communityLoading: false, connectionId: null as string | null,
    status: null as unknown, records: {}, error: null as string | null, actionMessage: null as string | null };
  const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const getSocialConnections = vi.fn((model: string) => new Promise((resolve, reject) => { pending.set(model, { resolve, reject }); }));
  const getPatreonStatus = vi.fn(async (id: string) => ({ connection: { id } }));
  const getPatreonData = vi.fn(async () => []);
  const communityLoadGeneration = { current: 0 };
  const load = new Function('useCallback', 'setState', 'getSocialConnections', 'getPatreonStatus', 'getPatreonData', 'EMPTY_RECORDS', 't', 'communityLoadGeneration', 'selectedModelRef', code + '; return loadCommunity;')(
    (fn: unknown) => fn,
    (update: (value: typeof state) => typeof state) => { state = update(state); },
    getSocialConnections, getPatreonStatus, getPatreonData, { campaign: [], members: [], posts: [] },
    (key: string) => key, communityLoadGeneration, { current: null },
  ) as (modelId: string) => Promise<boolean>;
  return { load, pending, state: () => state, getPatreonStatus };
}

it('does not show an older model connection after selecting another model', async () => {
  const app = fixture();
  const old = app.load('synthetic-a');
  const current = app.load('synthetic-b');
  app.pending.get('synthetic-b')!.resolve([{ id: 'connection-b', platform: 'patreon' }]);
  await current;
  app.pending.get('synthetic-a')!.resolve([{ id: 'connection-a', platform: 'patreon' }]);
  await old;
  expect(app.state()).toMatchObject({ selectedModelId: 'synthetic-b', connectionId: 'connection-b' });
  expect(app.getPatreonStatus).not.toHaveBeenCalledWith('connection-a');
});

it('does not replace the current model with an older load error', async () => {
  const app = fixture();
  const old = app.load('synthetic-a');
  const current = app.load('synthetic-b');
  app.pending.get('synthetic-b')!.resolve([]);
  await current;
  app.pending.get('synthetic-a')!.reject(new Error('synthetic failure'));
  await old;
  expect(app.state()).toMatchObject({ selectedModelId: 'synthetic-b', connectionId: null, error: null });
});

it('ignores an older details response after switching models', async () => {
  const app = fixture();
  let resolveOldDetails!: (value: { connection: { id: string } }) => void;
  app.getPatreonStatus.mockImplementationOnce(() => new Promise(resolve => { resolveOldDetails = resolve; }));
  const old = app.load('synthetic-a');
  app.pending.get('synthetic-a')!.resolve([{ id: 'connection-a', platform: 'patreon' }]);
  await Promise.resolve();
  const current = app.load('synthetic-b');
  app.pending.get('synthetic-b')!.resolve([{ id: 'connection-b', platform: 'patreon' }]);
  await current;
  resolveOldDetails({ connection: { id: 'connection-a' } });
  await old;
  expect(app.state()).toMatchObject({ selectedModelId: 'synthetic-b', connectionId: 'connection-b' });
});
