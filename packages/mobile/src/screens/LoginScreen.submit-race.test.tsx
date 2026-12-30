import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { URL as NodeURL } from 'node:url';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new NodeURL('./LoginScreen.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const start = source.indexOf('  async function handleSubmit() {');
const end = source.indexOf('  const canSubmit =', start);
if (start < 0 || end <= start) throw new Error('Login submit callback not found');
const code = stripTypeScriptTypes(source.slice(start, end), { mode: 'strip' });

function fixture() {
  const inFlight = { current: false };
  const busyValues: boolean[] = [];
  const errors: (string | null)[] = [];
  const onAuthed = vi.fn();
  let resolve!: (value: { user: { id: string } }) => void;
  let reject!: (error: Error) => void;
  const pending = new Promise<{ user: { id: string } }>((yes, no) => { resolve = yes; reject = no; });
  const signIn = vi.fn(() => pending);
  class SyntheticCatalog { t() { return 'synthetic-error'; } }
  const submit = new Function('busy', 'submitInFlight', 'setBusy', 'setError', 'signIn', 'email', 'password', 'onAuthed', 'LocaleCatalog', 'CATALOGS', 'locale', code + '; return handleSubmit;')(
    false, inFlight, (value: boolean) => busyValues.push(value), (value: string | null) => errors.push(value),
    signIn, 'synthetic@example.invalid', 'synthetic-password', onAuthed, SyntheticCatalog, {}, 'en',
  ) as () => Promise<void>;
  return { submit, signIn, resolve, reject, onAuthed, inFlight, busyValues, errors };
}

it('starts only one sign-in when submit is invoked twice before a rerender', async () => {
  const app = fixture();
  const first = app.submit();
  const second = app.submit();
  expect(app.signIn).toHaveBeenCalledTimes(1);
  app.resolve({ user: { id: 'synthetic-user' } });
  await Promise.all([first, second]);
  expect(app.onAuthed).toHaveBeenCalledTimes(1);
  expect(app.busyValues).toEqual([true, false]);
  expect(app.inFlight.current).toBe(false);
});

it('releases the synchronous guard after a failed sign-in', async () => {
  const app = fixture();
  const first = app.submit();
  app.reject(new Error('synthetic failure'));
  await first;
  expect(app.inFlight.current).toBe(false);
  expect(app.errors).toContain('synthetic-error');
  app.signIn.mockResolvedValueOnce({ user: { id: 'synthetic-user' } });
  await app.submit();
  expect(app.signIn).toHaveBeenCalledTimes(2);
  expect(app.onAuthed).toHaveBeenCalledTimes(1);
  expect(app.busyValues).toEqual([true, false, true, false]);
});
