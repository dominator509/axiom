import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { URL as NodeURL } from 'node:url';
import { expect, it } from 'vitest';

const source = readFileSync(new NodeURL('./RelayScreen.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  const load = useCallback(async (refreshing = false) => {');
const end = source.indexOf('  }, []);', start);
if (start < 0 || end <= start) throw new Error('Relay load callback not found');
const code = stripTypeScriptTypes(source.slice(start, end) + '  }, []);', { mode: 'strip' });

function fixture() {
  let state = { digests: ['previous'], crashReports: [], loading: false, refreshing: false, error: 'old error' };
  const pending: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void }> = [];
  const loadGeneration = { current: 0 };
  const load = new Function('useCallback', 'setState', 'loadRelayData', 'loadGeneration', code + '; return load;')(
    (fn: unknown) => fn,
    (update: (value: typeof state) => typeof state) => { state = update(state); },
    () => new Promise((resolve, reject) => { pending.push({ resolve, reject }); }),
    loadGeneration,
  ) as (refreshing?: boolean) => Promise<void>;
  return { load, pending, loadGeneration, state: () => state };
}

it('shows the refresh indicator while retaining prior data until a refresh settles', async () => {
  const app = fixture();
  const request = app.load(true);
  expect(app.state()).toMatchObject({ digests: ['previous'], loading: false, refreshing: true, error: null });
  app.pending[0]!.resolve({ digests: ['new'], crashReports: [] });
  await request;
  expect(app.state()).toMatchObject({ digests: ['new'], loading: false, refreshing: false, error: null });
});

it('does not let an older response overwrite a newer refresh', async () => {
  const app = fixture();
  const older = app.load(true);
  const newer = app.load(true);
  app.pending[1]!.resolve({ digests: ['newest'], crashReports: [] });
  await newer;
  app.pending[0]!.resolve({ digests: ['stale'], crashReports: [] });
  await older;
  expect(app.state()).toMatchObject({ digests: ['newest'], refreshing: false, error: null });
});

it('retains prior data and stops refreshing when the current refresh fails', async () => {
  const app = fixture();
  const request = app.load(true);
  app.pending[0]!.reject(new Error('synthetic failure'));
  await request;
  expect(app.state()).toMatchObject({ digests: ['previous'], loading: false, refreshing: false, error: 'synthetic failure' });
});

it('ignores an older failure after a newer refresh succeeds', async () => {
  const app = fixture();
  const older = app.load(true);
  const newer = app.load(true);
  app.pending[1]!.resolve({ digests: ['newest'], crashReports: [] });
  await newer;
  app.pending[0]!.reject(new Error('stale failure'));
  await older;
  expect(app.state()).toMatchObject({ digests: ['newest'], refreshing: false, error: null });
});

it('ignores an in-flight load after the screen effect is cleaned up', async () => {
  const app = fixture();
  const effectStart = source.indexOf('  useEffect(() => {', end);
  const effectEnd = source.indexOf('  }, [load]);', effectStart);
  expect(effectStart).toBeGreaterThanOrEqual(0);
  expect(effectEnd).toBeGreaterThan(effectStart);
  const effect = stripTypeScriptTypes(source.slice(effectStart, effectEnd) + '  }, [load]);', { mode: 'strip' });
  let cleanup: (() => void) | undefined;
  new Function('useEffect', 'load', 'loadGeneration', effect)(
    (fn: () => () => void) => { cleanup = fn(); }, app.load, app.loadGeneration,
  );
  expect(cleanup).toBeTypeOf('function');
  cleanup!();
  app.pending[0]!.resolve({ digests: ['late'], crashReports: [] });
  await Promise.resolve();
  await Promise.resolve();
  expect(app.state().digests).toEqual(['previous']);
});
