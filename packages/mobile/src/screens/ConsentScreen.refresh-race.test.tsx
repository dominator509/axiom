import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { URL as NodeURL } from 'node:url';
import { expect, it } from 'vitest';

const source = readFileSync(new NodeURL('./ConsentScreen.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const start = source.indexOf('  const handleUpload = useCallback(');
const end = source.indexOf('  const viewProps = useMemo(', start);
if (start < 0 || end <= start) throw new Error('Consent upload callback not found');
const code = stripTypeScriptTypes(source.slice(start, end), { mode: 'strip' });

function fixture() {
  let records = [{ id: 'synthetic-old' }];
  let statuses = ['synthetic-old'];
  let refreshKey = 0;
  let finishSnapshot!: (snapshot: { records: { id: string }[]; statuses: string[] }) => void;
  const snapshot = new Promise<{ records: { id: string }[]; statuses: string[] }>(resolve => { finishSnapshot = resolve; });
  const uploadIntent = { current: { modelId: 'synthetic-a', input: {}, idempotencyKey: 'synthetic-key' } as unknown };
  const upload = new Function('useCallback', 'canManage', 'selectedModelId', 'uploading', 'pickerActive', 'uploadInFlight', 'setUploadError', 'setUploadMessage', 'uploadIntent', 'consentDraftError', 'draft', 'selectedDocument', 'consentText', 'locale', 'createIdempotencyKey', 'setUploadPending', 'setUploading', 'uploadConsentRecord', 'setRecords', 'setSelectedDocument', 'setDraft', 'newConsentDraft', 'loadConsentSnapshot', 'setStatuses', 'ApiError', 'setSnapshotRefreshKey', 'snapshotGeneration', code + '; return handleUpload;')(
    (fn: unknown) => fn, true, 'synthetic-a', false, { current: false }, { current: false }, () => {}, () => {}, uploadIntent,
    () => null, {}, {}, (key: string) => key, 'en', () => 'synthetic-key', () => {}, () => {},
    async () => ({ id: 'synthetic-saved' }),
    (update: typeof records | ((previous: typeof records) => typeof records)) => { records = typeof update === 'function' ? update(records) : update; },
    () => {}, () => {}, () => ({}), () => snapshot,
    (value: string[]) => { statuses = value; }, class SyntheticApiError extends Error {},
    (update: (previous: number) => number) => { refreshKey = update(refreshKey); }, { current: 0 },
  ) as () => Promise<void>;
  return { upload, finishSnapshot, switchModel: () => { records = [{ id: 'synthetic-b' }]; statuses = ['synthetic-b']; },
    current: () => ({ records, statuses, refreshKey }) };
}

it('does not apply an old post-upload snapshot after changing models', async () => {
  const app = fixture();
  await app.upload();
  app.switchModel();
  app.finishSnapshot({ records: [{ id: 'synthetic-a-late' }], statuses: ['synthetic-a-late'] });
  await Promise.resolve();
  await Promise.resolve();
  expect(app.current().records).toEqual([{ id: 'synthetic-b' }]);
  expect(app.current().statuses).toEqual(['synthetic-b']);
});

it('requests an effect-scoped refresh after a confirmed upload', async () => {
  const app = fixture();
  await app.upload();
  expect(app.current().refreshKey).toBe(1);
});

it.each(['success', 'failure'] as const)('ignores an invalidated snapshot %s before effect cleanup', async (outcome) => {
  const effectStart = source.indexOf('  useEffect(() => {\n    if (!selectedModelId) {');
  const effectEnd = source.indexOf('  const retry = useCallback(', effectStart);
  expect(effectStart).toBeGreaterThanOrEqual(0);
  expect(effectEnd).toBeGreaterThan(effectStart);
  const effect = stripTypeScriptTypes(source.slice(effectStart, effectEnd), { mode: 'strip' });
  let resolve!: (value: { records: string[]; statuses: string[] }) => void;
  let reject!: (reason: Error) => void;
  const request = new Promise<{ records: string[]; statuses: string[] }>((yes, no) => { resolve = yes; reject = no; });
  const generation = { current: 0 };
  const changes: string[] = [];
  new Function('useEffect', 'selectedModelId', 'reloadKey', 'snapshotRefreshKey', 'snapshotGeneration', 'setRecords', 'setStatuses', 'setDataLoading', 'setError', 'loadConsentSnapshot', effect)(
    (fn: () => void) => fn(), 'synthetic-a', 0, 0, generation,
    () => changes.push('records'), () => changes.push('statuses'),
    (value: boolean) => changes.push(`loading:${value}`), (value: boolean) => changes.push(`error:${value}`), () => request,
  );
  generation.current += 1;
  if (outcome === 'success') resolve({ records: ['stale'], statuses: ['stale'] });
  else reject(new Error('synthetic failure'));
  await Promise.resolve();
  await Promise.resolve();
  expect(changes).toEqual(['loading:true', 'error:false']);
});
