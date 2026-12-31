import { beforeEach, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  clearPersistedCookie: vi.fn(),
  getStoredCookie: vi.fn(),
  restoreStoredCookie: vi.fn(),
}));
vi.mock('./client', () => client);
import { getSession, parseSessionUser, restoreSession, signIn } from './auth';

const user = { id: 'synthetic-user', email: 'person@example.invalid', name: null, role: 'operator', orgId: 'synthetic-org' };

beforeEach(() => { vi.resetAllMocks(); });

it.each(['', ' ', '\t'])('rejects a blank user identifier (%j)', value => {
  expect(() => parseSessionUser({ ...user, id: value })).toThrow('sign-in response missing user.id or user.email');
});

it.each(['', ' ', '\t'])('rejects a blank user email (%j)', value => {
  expect(() => parseSessionUser({ ...user, email: value })).toThrow('sign-in response missing user.id or user.email');
});

it('does not accept a synthetic sign-in response with a blank token', async () => {
  client.apiFetch.mockResolvedValue({ token: ' ', user });
  await expect(signIn('person@example.invalid', 'synthetic-password')).rejects.toThrow('sign-in response missing token');
});

it('does not accept a synthetic restored session with a blank user identifier', async () => {
  client.apiFetch.mockResolvedValue({ user: { ...user, id: '' } });
  await expect(getSession()).rejects.toThrow('sign-in response missing user.id or user.email');
});

it('preserves valid synthetic user fields', () => {
  expect(parseSessionUser(user)).toEqual(user);
});

it('continues to accept valid synthetic sign-in and session responses', async () => {
  client.apiFetch.mockResolvedValueOnce({ token: 'synthetic-token', user }).mockResolvedValueOnce({ user });
  client.getStoredCookie.mockReturnValue('session=synthetic');
  await expect(signIn('person@example.invalid', 'synthetic-password')).resolves.toEqual({ token: 'synthetic-token', user });
  await expect(getSession()).resolves.toEqual({ user, token: 'session=synthetic' });
});

it('preserves a newer cookie if an older storage restore fails', async () => {
  client.getStoredCookie.mockReturnValueOnce('session=synthetic-old').mockReturnValue('session=synthetic-new');
  client.restoreStoredCookie.mockRejectedValue(new Error('synthetic storage failure'));
  await expect(restoreSession()).resolves.toBeNull();
  expect(client.clearPersistedCookie).not.toHaveBeenCalled();
});
