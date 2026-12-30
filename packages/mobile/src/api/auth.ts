// ─── Better Auth client (cookie-session based) ─────────────────────────────
// Talks to the BFF's Better Auth endpoints at /api/auth/*. The session cookie
// captured by apiFetch is what authenticates /api/v1/* calls.

import { apiFetch, clearPersistedCookie, getStoredCookie, restoreStoredCookie } from './client';

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
  role: string | null;
  orgId: string | null;
}

export interface SignInResult {
  token: string;
  user: SessionUser;
}

export interface AuthSession {
  user: SessionUser;
  token?: string;
}

/** Parse a Better Auth user object, throwing when the shape is unusable. */
export function parseSessionUser(value: unknown): SessionUser {
  const record = (value ?? {}) as Record<string, unknown>;
  if (typeof record['id'] !== 'string' || !record['id'].trim()
    || typeof record['email'] !== 'string' || !record['email'].trim()) {
    throw new Error('sign-in response missing user.id or user.email');
  }
  return {
    id: record['id'],
    email: record['email'],
    name: typeof record['name'] === 'string' ? record['name'] : null,
    role: typeof record['role'] === 'string' ? record['role'] : null,
    orgId: typeof record['orgId'] === 'string' ? record['orgId'] : null,
  };
}

function parseSignInResult(body: unknown): SignInResult {
  const record = (body ?? {}) as Record<string, unknown>;
  if (typeof record['token'] !== 'string' || !record['token'].trim()) {
    throw new Error('sign-in response missing token');
  }
  return {
    token: record['token'],
    user: parseSessionUser(record['user']),
  };
}

/** Validate the sign-in response before accepting its session cookie. */
export async function signIn(email: string, password: string): Promise<SignInResult> {
  const body = await apiFetch<unknown>('/api/auth/sign-in/email', {
    method: 'POST',
    body: { email, password },
    validateBeforeCookieCapture: value => { parseSignInResult(value); },
  });
  return parseSignInResult(body);
}

/** POST /api/auth/sign-out — clears the server session and local cookie. */
export async function signOut(): Promise<void> {
  try {
    await apiFetch<unknown>('/api/auth/sign-out', { method: 'POST', body: {} });
  } finally {
    await clearPersistedCookie();
  }
}

/** GET /api/auth/get-session — {user, session} or null when logged out. */
export async function getSession(): Promise<AuthSession | null> {
  const body = await apiFetch<unknown>('/api/auth/get-session');
  if (body === null || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  if (typeof record['user'] !== 'object' || record['user'] === null) return null;
  const token = getStoredCookie() ?? undefined;
  return { user: parseSessionUser(record['user']), token };
}

/** Restore the persisted cookie, then ask the server whether it is still valid. */
export async function restoreSession(): Promise<AuthSession | null> {
  let restoredCookie = getStoredCookie();
  try {
    await restoreStoredCookie();
    restoredCookie = getStoredCookie();
    const session = await getSession();
    // A successful null response is also an expired session. Do not clear a
    // newer cookie that replaced the one whose session was just checked.
    if (!session && restoredCookie !== null && getStoredCookie() === restoredCookie) {
      await clearPersistedCookie();
    }
    return session;
  } catch {
    try {
      if (getStoredCookie() === restoredCookie) await clearPersistedCookie();
    } catch {
      // A storage failure must still fail closed to the login screen.
    }
    return null;
  }
}
