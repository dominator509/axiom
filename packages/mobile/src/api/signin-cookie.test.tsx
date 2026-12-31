import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { signIn } from './auth';
import { clearStoredCookie, getStoredCookie, setStoredCookie } from './client';

const user = { id: 'synthetic-user', email: 'person@example.invalid', name: null, role: 'operator', orgId: 'synthetic-org' };
const previous = 'session=synthetic-previous';
const next = 'session=synthetic-new';

function response(body: string, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'application/json', 'set-cookie': `${next}; Path=/; HttpOnly` } });
}

beforeEach(() => {
  let stored: string | null = previous;
  vi.stubGlobal('localStorage', {
    getItem: vi.fn(() => stored),
    setItem: vi.fn((_key: string, value: string) => { stored = value; }),
    removeItem: vi.fn(() => { stored = null; }),
  });
  setStoredCookie(previous);
});

afterEach(() => { vi.unstubAllGlobals(); clearStoredCookie(); });

it.each([
  ['missing token', JSON.stringify({ user })],
  ['blank token', JSON.stringify({ token: ' ', user })],
  ['missing user', JSON.stringify({ token: 'synthetic-token' })],
  ['blank user ID', JSON.stringify({ token: 'synthetic-token', user: { ...user, id: ' ' } })],
  ['invalid JSON', '{'],
] as const)('does not store a cookie from a %s response', async (_label, body) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(body)));
  await expect(signIn('person@example.invalid', 'synthetic-password')).rejects.toThrow();
  expect(getStoredCookie()).toBe(previous);
  expect(globalThis.localStorage.getItem('axiom.session.cookie')).toBe(previous);
});

it('does not store a cookie from a rejected sign-in response', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(JSON.stringify({ message: 'synthetic rejection' }), 401)));
  await expect(signIn('person@example.invalid', 'synthetic-password')).rejects.toThrow();
  expect(getStoredCookie()).toBe(previous);
  expect(globalThis.localStorage.getItem('axiom.session.cookie')).toBe(previous);
});

it('does not store a cookie from an oversized sign-in response', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', {
    status: 200,
    headers: { 'content-type': 'application/json', 'content-length': '1048577', 'set-cookie': `${next}; Path=/` },
  })));
  await expect(signIn('person@example.invalid', 'synthetic-password')).rejects.toThrow();
  expect(getStoredCookie()).toBe(previous);
  expect(globalThis.localStorage.getItem('axiom.session.cookie')).toBe(previous);
});

it('stores the cookie only after a valid synthetic sign-in response', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(JSON.stringify({ token: 'synthetic-token', user }))));
  await expect(signIn('person@example.invalid', 'synthetic-password')).resolves.toEqual({ token: 'synthetic-token', user });
  expect(getStoredCookie()).toBe(next);
  expect(globalThis.localStorage.getItem('axiom.session.cookie')).toBe(next);
});
