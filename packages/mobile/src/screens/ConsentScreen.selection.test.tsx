import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { URL as NodeURL } from 'node:url';
import { expect, it } from 'vitest';

const source = readFileSync(new NodeURL('./ConsentScreen.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  const selectModel = useCallback(');
const end = source.indexOf('  const changeDraft = useCallback(', start);
if (start < 0 || end <= start) throw new Error('Consent model-selection callback not found');
const code = stripTypeScriptTypes(source.slice(start, end), { mode: 'strip' });

function fixture(locked = false, picking = false) {
  const state = { selected: 'synthetic-a', loading: false, records: ['synthetic-a-record'], statuses: ['synthetic-a-status'] };
  const select = new Function('useCallback', 'uploadIntent', 'pickerActive', 'snapshotGeneration', 'selectedModelId', 'setSelectedModelId', 'setDataLoading', 'setRecords', 'setStatuses', 'setDraft', 'newConsentDraft', 'setSelectedDocument', 'setUploadError', 'setUploadMessage', code + '; return selectModel;')(
    (fn: unknown) => fn, { current: locked ? {} : null }, { current: picking }, { current: 0 }, state.selected,
    (value: string) => { state.selected = value; },
    (value: boolean) => { state.loading = value; },
    (value: string[]) => { state.records = value; },
    (value: string[]) => { state.statuses = value; },
    () => {}, () => ({}), () => {}, () => {}, () => {},
  ) as (modelId: string) => void;
  return { state, select };
}

it('clears prior model data and shows loading immediately on a new model selection', () => {
  const app = fixture();
  app.select('synthetic-b');
  expect(app.state).toEqual({ selected: 'synthetic-b', loading: true, records: [], statuses: [] });
});

it('keeps the current model state when the current model is reselected or an upload is unresolved', () => {
  for (const [locked, selected] of [[false, 'synthetic-a'], [true, 'synthetic-b']] as const) {
    const app = fixture(locked);
    app.select(selected);
    expect(app.state).toEqual({ selected: 'synthetic-a', loading: false, records: ['synthetic-a-record'], statuses: ['synthetic-a-status'] });
  }
});

it('does not change the selected model while a synthetic document picker is pending', () => {
  const app = fixture(false, true);
  app.select('synthetic-b');
  expect(app.state).toEqual({ selected: 'synthetic-a', loading: false, records: ['synthetic-a-record'], statuses: ['synthetic-a-status'] });
});
