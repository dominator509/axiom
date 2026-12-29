import * as SecureStore from 'expo-secure-store';

const COOKIE_KEY = 'axiom.session.cookie';
let pendingWrite: Promise<void> = Promise.resolve();

function queueWrite(write: () => Promise<void>): Promise<void> {
  const operation = pendingWrite.then(write);
  // A failed write must reach its caller without blocking later operations.
  pendingWrite = operation.catch(() => undefined);
  return operation;
}

export async function loadSessionCookie(): Promise<string | null> {
  await pendingWrite;
  return SecureStore.getItemAsync(COOKIE_KEY);
}

export async function saveSessionCookie(cookie: string): Promise<void> {
  await queueWrite(() => SecureStore.setItemAsync(COOKIE_KEY, cookie));
}

export async function removeSessionCookie(): Promise<void> {
  await queueWrite(() => SecureStore.deleteItemAsync(COOKIE_KEY));
}
