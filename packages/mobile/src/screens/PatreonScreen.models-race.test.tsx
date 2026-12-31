import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { URL as NodeURL } from 'node:url';
import { expect, it, vi } from 'vitest';
import { selectVisibleModel } from '../patreon/presentation';

const source = readFileSync(new NodeURL('./PatreonScreen.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const start = source.indexOf('  const loadModels = useCallback(');
const end = source.indexOf('  useEffect(() => {\n    void loadModels();', start);
if (start < 0 || end <= start) throw new Error('Patreon model-load callback not found');
const code = stripTypeScriptTypes(source.slice(start, end), { mode: 'strip' });

function fixture() {
  let state = { selectedModelId: 'synthetic-b', models: [] as { id: string }[], modelsLoading: false, error: null as string | null,
    communityLoading: true, connectionId: 'synthetic-connection' as string | null, status: { synthetic: true } as object | null,
    records: { campaign: ['synthetic'], members: [], posts: [] } as Record<string, string[]>, actionMessage: 'synthetic-old' as string | null };
  const selectedModelRef = { current: 'synthetic-b' as string | null };
  const communityLoadGeneration = { current: 5 };
  const EMPTY_RECORDS = { campaign: [], members: [], posts: [] };
  let resolvePage!: (page: { data: { id: string }[] }) => void;
  const page = new Promise<{ data: { id: string }[] }>(resolve => { resolvePage = resolve; });
  const loadCommunity = vi.fn();
  const load = new Function('useCallback', 'setState', 'getModels', 'selectVisibleModel', 'loadCommunity', 't', 'selectedModelRef', 'modelLoadGeneration', 'communityLoadGeneration', 'EMPTY_RECORDS', code + '; return loadModels;')(
    (fn: unknown) => fn, (update: (previous: typeof state) => typeof state) => { state = update(state); },
    () => page, selectVisibleModel, loadCommunity, (key: string) => key, selectedModelRef, { current: 0 }, communityLoadGeneration, EMPTY_RECORDS,
  ) as () => Promise<void>;
  return { load, resolvePage, selectedModelRef, loadCommunity, communityLoadGeneration, state: () => state };
}

it('retains the most recent selected model when a model-list reload finishes', async () => {
  const app = fixture();
  app.selectedModelRef.current = 'synthetic-a';
  const request = app.load();
  app.selectedModelRef.current = 'synthetic-b';
  app.resolvePage({ data: [{ id: 'synthetic-a' }, { id: 'synthetic-b' }] });
  await request;
  expect(app.state().selectedModelId).toBe('synthetic-b');
  expect(app.loadCommunity).toHaveBeenCalledWith('synthetic-b');
});

it('falls back to the first model if the selected model is no longer visible', async () => {
  const app = fixture();
  const request = app.load();
  app.resolvePage({ data: [{ id: 'synthetic-a' }] });
  await request;
  expect(app.state().selectedModelId).toBe('synthetic-a');
  expect(app.loadCommunity).toHaveBeenCalledWith('synthetic-a');
});

it('clears selection without loading community data when no models remain', async () => {
  const app = fixture();
  const request = app.load();
  app.resolvePage({ data: [] });
  await request;
  expect(app.state().selectedModelId).toBeNull();
  expect(app.selectedModelRef.current).toBeNull();
  expect(app.loadCommunity).not.toHaveBeenCalled();
  expect(app.communityLoadGeneration.current).toBe(6);
  expect(app.state()).toMatchObject({ communityLoading: false, connectionId: null, status: null,
    records: { campaign: [], members: [], posts: [] }, actionMessage: null });
});

function overlappingFixture() {
  let state = { selectedModelId: null as string | null, models: [] as { id: string }[], modelsLoading: false, error: null as string | null };
  const selectedModelRef = { current: null as string | null };
  const modelLoadGeneration = { current: 0 };
  const pending: { resolve: (page: { data: { id: string }[] }) => void; reject: (error: Error) => void }[] = [];
  const getModels = () => new Promise<{ data: { id: string }[] }>((resolve, reject) => { pending.push({ resolve, reject }); });
  const loadCommunity = vi.fn();
  const load = new Function('useCallback', 'setState', 'getModels', 'selectVisibleModel', 'loadCommunity', 't', 'selectedModelRef', 'modelLoadGeneration', 'communityLoadGeneration', 'EMPTY_RECORDS', code + '; return loadModels;')(
    (fn: unknown) => fn, (update: (previous: typeof state) => typeof state) => { state = update(state); },
    getModels, selectVisibleModel, loadCommunity, (key: string) => key, selectedModelRef, modelLoadGeneration,
    { current: 0 }, { campaign: [], members: [], posts: [] },
  ) as () => Promise<void>;
  return { load, pending, loadCommunity, modelLoadGeneration, state: () => state };
}

it('does not let an older model-list response replace a newer list', async () => {
  const app = overlappingFixture();
  const older = app.load();
  const newer = app.load();
  app.pending[1]!.resolve({ data: [{ id: 'synthetic-new' }] });
  await newer;
  app.pending[0]!.resolve({ data: [{ id: 'synthetic-old' }] });
  await older;
  expect(app.state()).toMatchObject({ selectedModelId: 'synthetic-new', models: [{ id: 'synthetic-new' }], error: null });
  expect(app.loadCommunity).toHaveBeenCalledTimes(1);
  expect(app.loadCommunity).toHaveBeenCalledWith('synthetic-new');
});

it('does not show an older model-list error after a newer load succeeds', async () => {
  const app = overlappingFixture();
  const older = app.load();
  const newer = app.load();
  app.pending[1]!.resolve({ data: [{ id: 'synthetic-new' }] });
  await newer;
  app.pending[0]!.reject(new Error('synthetic failure'));
  await older;
  expect(app.state()).toMatchObject({ selectedModelId: 'synthetic-new', error: null, modelsLoading: false });
});

it('ignores a model-list response after its effect is invalidated', async () => {
  const app = overlappingFixture();
  const pending = app.load();
  app.modelLoadGeneration.current += 1;
  app.pending[0]!.resolve({ data: [{ id: 'synthetic-old' }] });
  await pending;
  expect(app.state().models).toEqual([]);
  expect(app.loadCommunity).not.toHaveBeenCalled();
});
