import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { URL as NodeURL } from 'node:url';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new NodeURL('./ConsentScreen.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const start = source.indexOf('  const handleUpload = useCallback(');
const end = source.indexOf('  const viewProps = useMemo(', start);
if (start < 0 || end <= start) throw new Error('Consent upload callback not found');
const code = stripTypeScriptTypes(source.slice(start, end), { mode: 'strip' });

class SyntheticApiError extends Error {
  constructor(readonly status: number, readonly priorAttemptUncertain = false) { super('synthetic API error'); }
}

function fixture(status: number) {
  const intent = { modelId: 'synthetic-model', input: {}, idempotencyKey: 'synthetic-key' };
  const uploadIntent = { current: intent as typeof intent | null };
  const uploadInFlight = { current: false };
  let pending = true;
  let error: string | null = null;
  const uploadConsentRecord = vi.fn().mockRejectedValueOnce(new SyntheticApiError(status))
    .mockResolvedValueOnce({ id: 'synthetic-record' });
  const upload = new Function('useCallback', 'canManage', 'selectedModelId', 'uploading', 'pickerActive', 'uploadInFlight', 'setUploadError', 'setUploadMessage', 'uploadIntent', 'consentDraftError', 'draft', 'selectedDocument', 'consentText', 'locale', 'createIdempotencyKey', 'setUploadPending', 'setUploading', 'uploadConsentRecord', 'setRecords', 'setSelectedDocument', 'setDraft', 'newConsentDraft', 'ApiError', 'setSnapshotRefreshKey', 'snapshotGeneration', code + '; return handleUpload;')(
    (fn: unknown) => fn, true, 'synthetic-model', false, { current: false }, uploadInFlight, (value: string | null) => { error = value; },
    () => {}, uploadIntent, () => null, {}, {}, (_locale: string, key: string) => key, 'en', () => 'new-key',
    (value: boolean) => { pending = value; }, () => {}, uploadConsentRecord, () => {}, () => {}, () => {}, () => ({}),
    SyntheticApiError, () => {}, { current: 0 },
  ) as () => Promise<void>;
  return { upload, uploadIntent, uploadInFlight, intent, uploadConsentRecord, state: () => ({ pending, error }) };
}

it.each([409, 500])('keeps the original intent after an uncertain HTTP %s response and retries with the same key', async (status) => {
  const app = fixture(status);
  await app.upload();
  expect(app.uploadIntent.current).toBe(app.intent);
  expect(app.state()).toEqual({ pending: true, error: 'consent.saveUnconfirmed' });
  await app.upload();
  expect(app.uploadConsentRecord.mock.calls.map(call => call[2])).toEqual(['synthetic-key', 'synthetic-key']);
  expect(app.uploadIntent.current).toBeNull();
  expect(app.state().pending).toBe(false);
});

it.each(['in-progress', 'network'])('keeps the original hold after %s uncertainty followed by a later rejection', async (first) => {
  const app = fixture(409);
  app.uploadConsentRecord.mockReset()
    .mockRejectedValueOnce(first === 'in-progress' ? new SyntheticApiError(409) : new Error('synthetic transport failure'))
    .mockRejectedValueOnce(new SyntheticApiError(401))
    .mockResolvedValueOnce({ id: 'synthetic-record' });
  await app.upload();
  await app.upload();
  expect(app.uploadIntent.current).toBe(app.intent);
  expect(app.state()).toEqual({ pending: true, error: 'consent.saveUnconfirmed' });
  await app.upload();
  expect(app.uploadConsentRecord.mock.calls.map(call => call[2])).toEqual(['synthetic-key', 'synthetic-key', 'synthetic-key']);
  expect(app.uploadIntent.current).toBeNull();
  expect(app.state().pending).toBe(false);
});

it('retains the hold when a rejection follows an internal uncertain transport retry', async () => {
  const app = fixture(409);
  app.uploadConsentRecord.mockReset().mockRejectedValueOnce(new SyntheticApiError(401, true));
  await app.upload();
  expect(app.uploadIntent.current).toBe(app.intent);
  expect(app.state()).toEqual({ pending: true, error: 'consent.saveUnconfirmed' });
});

it('starts only one upload when submit is invoked twice before a rerender', async () => {
  const app = fixture(409);
  let finish!: (value: { id: string }) => void;
  app.uploadConsentRecord.mockReset().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const first = app.upload();
  const second = app.upload();
  expect(app.uploadConsentRecord).toHaveBeenCalledTimes(1);
  finish({ id: 'synthetic-record' });
  await Promise.all([first, second]);
  expect(app.uploadIntent.current).toBeNull();
  expect(app.uploadInFlight.current).toBe(false);
});

it('releases the intent for a definite validation rejection', async () => {
  const app = fixture(422);
  await app.upload();
  expect(app.uploadIntent.current).toBeNull();
  expect(app.state()).toEqual({ pending: false, error: 'consent.saveHttp' });
});
