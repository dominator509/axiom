import { createHash, randomBytes } from 'node:crypto';

const TOKEN_PATTERN = /^ftrest_v1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;

/** Create a tenant-routable random credential; persist only its SHA-256 digest. */
export function createRestToken(orgId: string): { token: string; digest: string } {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(orgId)) throw new Error('invalid organization id');
  const token = `ftrest_v1.${orgId}.${randomBytes(32).toString('base64url')}`;
  return { token, digest: digestRestToken(token) };
}

export function digestRestToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Parse syntax only. A tenant id in a token is untrusted until database verification. */
export function parseRestToken(token: string): { orgId: string; digest: string } | null {
  const match = TOKEN_PATTERN.exec(token);
  if (!match || Buffer.from(match[2], 'base64url').toString('base64url') !== match[2]) return null;
  return { orgId: match[1], digest: digestRestToken(token) };
}