import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorizeRestGrant } from './rest-grant.ts';
const now = new Date('2026-01-01T00:00:00Z');
const grant = () => ({ orgId: 'org-a', subjectUserId: 'user-a', scopes: ['rest:read'], expiresAt: new Date('2026-01-01T00:01:00Z'), revokedAt: null });
const subject = () => ({ id: 'user-a', orgId: 'org-a', role: 'operator' });
const authorize = (g, s, method = 'GET', org = 'org-a', time = now) => authorizeRestGrant(org, g, s, method, time);
test('valid read returns current trusted identity', () => assert.deepEqual(authorize(grant(), subject()), {userId:'user-a', orgId:'org-a', role:'operator'}));
test('cross-workspace and subject mismatch fail closed', () => {
  assert.equal(authorize(grant(), subject(), 'GET', 'org-b'), null);
  assert.equal(authorize(grant(), {...subject(), orgId:'org-b'}), null);
  assert.equal(authorize(grant(), {...subject(), id:'user-b'}), null);
  assert.equal(authorize({...grant(), subjectUserId:null}, subject()), null);
});
test('revoked and expired grants fail closed', () => {
  assert.equal(authorize({...grant(), revokedAt:now}, subject()), null);
  assert.equal(authorize({...grant(), expiresAt:now}, subject()), null);
  assert.equal(authorize({...grant(), expiresAt:null}, subject()), null);
});
test('unknown roles and absent subjects fail closed', () => {
  assert.equal(authorize(grant(), {...subject(), role:'admin'}), null);
  assert.equal(authorize(grant(), null), null);
});
test('scope controls method and malformed scopes fail closed', () => {
  assert.equal(authorize(grant(), subject(), 'POST'), null);
  assert.ok(authorize({...grant(), scopes:['rest:write']}, subject(), 'POST'));
  for (const scopes of [[], ['*'], ['rest:read', 'other'], null]) assert.equal(authorize({...grant(), scopes}, subject()), null);
  assert.equal(authorize(grant(), subject(), 'TRACE'), null);
});
test('current role is returned instead of a stale role snapshot', () => assert.equal(authorize(grant(), {...subject(), role:'analyst'}).role, 'analyst'));