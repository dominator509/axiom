import { beforeEach, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({
  load: vi.fn<() => Promise<string | null>>(),
  save: vi.fn<(value: string) => Promise<void>>(),
  remove: vi.fn<() => Promise<void>>(),
}));
vi.mock('./storage', () => ({
  loadSessionCookie: storage.load,
  saveSessionCookie: storage.save,
  removeSessionCookie: storage.remove,
}));

import { captureSetCookie, clearPersistedCookie, clearStoredCookie, getStoredCookie, restoreStoredCookie } from './client';

beforeEach(() => {
  vi.clearAllMocks();
  clearStoredCookie();
  storage.save.mockResolvedValue(undefined);
  storage.remove.mockResolvedValue(undefined);
});

it('does not replace a newer synthetic cookie with a delayed restore', async () => {
  let finish!: (value: string | null) => void;
  storage.load.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const restoring = restoreStoredCookie();
  await captureSetCookie(new Headers({ 'set-cookie': 'session=synthetic-new; Path=/' }));
  finish('session=synthetic-old');
  await restoring;
  expect(getStoredCookie()).toBe('session=synthetic-new');
});

it('does not restore an old synthetic cookie after sign-out clears it', async () => {
  let finish!: (value: string | null) => void;
  storage.load.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const restoring = restoreStoredCookie();
  await clearPersistedCookie();
  finish('session=synthetic-old');
  await restoring;
  expect(getStoredCookie()).toBeNull();
});

it('uses the later initiated restore when storage reads finish out of order', async () => {
  let finishFirst!: (value: string | null) => void;
  let finishSecond!: (value: string | null) => void;
  storage.load.mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }));
  storage.load.mockReturnValueOnce(new Promise(resolve => { finishSecond = resolve; }));
  const first = restoreStoredCookie();
  const second = restoreStoredCookie();
  finishSecond('session=synthetic-new');
  await second;
  finishFirst('session=synthetic-old');
  await first;
  expect(getStoredCookie()).toBe('session=synthetic-new');
});

it('still restores a synthetic cookie when no newer operation intervenes', async () => {
  storage.load.mockResolvedValueOnce('session=synthetic-valid');
  await restoreStoredCookie();
  expect(getStoredCookie()).toBe('session=synthetic-valid');
});
