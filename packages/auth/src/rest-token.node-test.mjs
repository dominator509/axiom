import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRestToken, digestRestToken, parseRestToken } from './rest-token.ts';

const org = '1e1e7fd6-0b4a-4121-96b1-fe8e74507c63';
test('generated credentials parse with the same digest', () => {
  const issued = createRestToken(org);
  assert.deepEqual(parseRestToken(issued.token), { orgId: org, digest: issued.digest });
  assert.match(issued.digest, /^[0-9a-f]{64}$/);
});
test('each issuance uses a new random credential', () => {
  assert.notEqual(createRestToken(org).token, createRestToken(org).token);
});
test('invalid organization identifiers are rejected', () => {
  assert.throws(() => createRestToken('not-an-org'));
});
test('malformed and oversized credentials are rejected', () => {
  for (const value of ['', 'Bearer x', `ftrest_v1.${org}.short`, 'x'.repeat(4096)]) assert.equal(parseRestToken(value), null);
});
test('token digest binds the organization and token bytes', () => {
  const issued = createRestToken(org);
  assert.notEqual(issued.digest, digestRestToken(issued.token.replace(org, '2e1e7fd6-0b4a-4121-96b1-fe8e74507c63')));
});
test('noncanonical base64url encoding is rejected', () => {
  assert.equal(parseRestToken(`ftrest_v1.${org}.${'A'.repeat(42)}B`), null);
});