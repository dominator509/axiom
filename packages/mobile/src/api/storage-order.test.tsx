import { beforeEach, expect, it, vi } from 'vitest';

const secureStore = vi.hoisted(() => ({
  getItemAsync: vi.fn<(key: string) => Promise<string | null>>(),
  setItemAsync: vi.fn<(key: string, value: string) => Promise<void>>(),
  deleteItemAsync: vi.fn<(key: string) => Promise<void>>(),
}));
vi.mock('expo-secure-store', () => secureStore);
import { loadSessionCookie, removeSessionCookie, saveSessionCookie } from './storage.native';

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

beforeEach(() => { vi.resetAllMocks(); });

it('does not let an older synthetic save finish after a later clear', async () => {
  let value: string | null = null;
  const started = deferred(), blocked = deferred();
  secureStore.setItemAsync.mockImplementation(async (_key, next) => { started.release(); await blocked.promise; value = next; });
  secureStore.deleteItemAsync.mockImplementation(async () => { value = null; });
  const saving = saveSessionCookie('synthetic-old');
  await started.promise;
  const clearing = removeSessionCookie();
  await Promise.resolve();
  blocked.release();
  await Promise.all([saving, clearing]);
  expect(value).toBeNull();
});

it('does not let an older synthetic clear erase a later save', async () => {
  let value: string | null = 'synthetic-old';
  const started = deferred(), blocked = deferred();
  secureStore.deleteItemAsync.mockImplementation(async () => { started.release(); await blocked.promise; value = null; });
  secureStore.setItemAsync.mockImplementation(async (_key, next) => { value = next; });
  const clearing = removeSessionCookie();
  await started.promise;
  const saving = saveSessionCookie('synthetic-new');
  await Promise.resolve();
  blocked.release();
  await Promise.all([clearing, saving]);
  expect(value).toBe('synthetic-new');
});

it('reads after earlier synthetic writes settle', async () => {
  let value: string | null = 'synthetic-old';
  const started = deferred(), blocked = deferred();
  secureStore.setItemAsync.mockImplementation(async (_key, next) => { started.release(); await blocked.promise; value = next; });
  secureStore.getItemAsync.mockImplementation(async () => value);
  const saving = saveSessionCookie('synthetic-new');
  await started.promise;
  const reading = loadSessionCookie();
  await Promise.resolve();
  blocked.release();
  await saving;
  await expect(reading).resolves.toBe('synthetic-new');
});

it('continues queued operations after a synthetic storage failure', async () => {
  secureStore.setItemAsync.mockRejectedValueOnce(new Error('synthetic failure')).mockResolvedValueOnce(undefined);
  const first = saveSessionCookie('synthetic-one');
  const second = saveSessionCookie('synthetic-two');
  await expect(first).rejects.toThrow('synthetic failure');
  await expect(second).resolves.toBeUndefined();
  expect(secureStore.setItemAsync).toHaveBeenCalledTimes(2);
});
