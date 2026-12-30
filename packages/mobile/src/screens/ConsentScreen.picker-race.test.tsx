import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { URL as NodeURL } from 'node:url';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new NodeURL('./ConsentScreen.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  const pickDocument = useCallback(');
const end = source.indexOf('  const handleUpload = useCallback(', start);
const uploadEnd = source.indexOf('  const viewProps = useMemo(', end);
if (start < 0 || end <= start || uploadEnd <= end) throw new Error('Consent picker callbacks not found');
const pickerCode = stripTypeScriptTypes(source.slice(start, end).replace("await import('expo-document-picker')", 'await getPicker()'), { mode: 'strip' });
const uploadCode = stripTypeScriptTypes(source.slice(end, uploadEnd), { mode: 'strip' });

function fixture() {
  const active = { current: false };
  const states: boolean[] = [];
  const documents: unknown[] = [];
  let finishPicker!: (result: unknown) => void;
  let failPicker!: (reason: Error) => void;
  const picker = new Promise((resolve, reject) => { finishPicker = resolve; failPicker = reject; });
  const getDocumentAsync = vi.fn(() => picker);
  let finishPrepare!: (result: unknown) => void;
  const preparation = new Promise(resolve => { finishPrepare = resolve; });
  const prepare = vi.fn(() => preparation);
  const pick = new Function('useCallback', 'canManage', 'uploading', 'uploadIntent', 'pickerActive', 'setPicking', 'setUploadError', 'setUploadMessage', 'getPicker', 'validateConsentUploadDocument', 'setSelectedDocument', 'consentText', 'locale', 'prepareConsentUploadDocument', pickerCode + '; return pickDocument;')(
    (fn: unknown) => fn, true, false, { current: null }, active, (value: boolean) => states.push(value),
    () => {}, () => {}, async () => ({ getDocumentAsync }), () => null, (value: unknown) => documents.push(value),
    () => 'synthetic-error', 'en', prepare,
  ) as () => Promise<void>;
  return { active, states, documents, pick, finishPicker, failPicker, finishPrepare, getDocumentAsync, prepare };
}

it('blocks duplicate pickers until synthetic document preparation finishes', async () => {
  const app = fixture();
  const first = app.pick();
  await app.pick();
  expect(app.active.current).toBe(true);
  expect(app.getDocumentAsync).toHaveBeenCalledOnce();
  app.finishPicker({ canceled: false, assets: [{ uri: 'file:///synthetic', name: 'synthetic.pdf' }] });
  await Promise.resolve();
  await Promise.resolve();
  expect(app.prepare).toHaveBeenCalledOnce();
  expect(app.active.current).toBe(true);
  app.finishPrepare({ name: 'synthetic.pdf' });
  await first;
  expect(app.active.current).toBe(false);
  expect(app.states).toEqual([true, false]);
  expect(app.documents).toEqual([{ name: 'synthetic.pdf' }]);
});

it.each(['cancel', 'failure'] as const)('releases the picker lock on %s', async (outcome) => {
  const app = fixture();
  const pending = app.pick();
  if (outcome === 'cancel') app.finishPicker({ canceled: true });
  else app.failPicker(new Error('synthetic picker error'));
  await pending;
  expect(app.active.current).toBe(false);
  expect(app.states).toEqual([true, false]);
});

it('does not start an upload while a picker is pending', async () => {
  const touch = vi.fn();
  const upload = new Function('useCallback', 'canManage', 'selectedModelId', 'uploading', 'pickerActive', 'uploadInFlight', 'setUploadError', 'draft', 'locale', 'selectedDocument', uploadCode + '; return handleUpload;')(
    (fn: unknown) => fn, true, 'synthetic-a', false, { current: true }, { current: false }, touch, {}, 'en', null,
  ) as () => Promise<void>;
  await upload();
  expect(touch).not.toHaveBeenCalled();
});
