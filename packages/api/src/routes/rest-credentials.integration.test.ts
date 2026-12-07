import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { and, eq, sql } from 'drizzle-orm';
import { db, pool, schema } from '@axiom/db';
import type { AppBindings } from '../index.js';
import { restCredentialsRouter } from './rest-credentials.js';

const url = process.env.TEST_DATABASE_URL;
const isolated = process.env.AXIOM_ISOLATED_VALIDATION === '1' || (process.env.GITHUB_ACTIONS === 'true' && process.env.CI === 'true');
const orgA = randomUUID(), orgB = randomUUID();
const userA = randomUUID(), userA2 = randomUUID(), userB = randomUUID();
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const scoped = <T>(orgId: string, operation: (tx: Tx) => Promise<T>) => db.transaction(async tx => {
  await tx.execute(sql`SELECT set_config('app.current_org_id', ${orgId}, true)`);
  return operation(tx);
});
function app(orgId: string, userId: string) {
  const route = new Hono<AppBindings>();
  route.use('*', async (c, next) => {
    c.set('orgId', orgId); c.set('userId', userId); c.set('role', 'owner');
    await next();
  });
  route.route('/', restCredentialsRouter);
  return route;
}
function issue(orgId: string, userId: string, key: string, name = 'Synthetic') {
  return app(orgId, userId).request('/rest-credentials', {
    method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ name, scopes: ['rest:read'], ttlSeconds: 300 }),
  });
}
type ResponseBody = { data?: { id: string; token: string }; credentialId?: string };

describe.skipIf(!url || !isolated)('REST credential idempotency in isolated PostgreSQL', () => {
  beforeAll(async () => {
    const target = new URL(url!);
    expect(process.env.DATABASE_URL).toBe(url);
    expect(['localhost', '127.0.0.1']).toContain(target.hostname);
    expect(target.username).toBe('axiom_app');
    expect(target.pathname).toMatch(/^\/(?:axiom_test|axiom_workspace_test_[0-9a-f]{16})$/);
    expect((await pool.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    for (const [org, users] of [[orgA, [userA, userA2]], [orgB, [userB]]] as const) {
      await scoped(org, async tx => {
        await tx.insert(schema.org).values({ id: org, name: 'Synthetic credential test', slug: org });
        for (const id of users) await tx.insert(schema.authUser).values({ id, orgId: org, name: 'Synthetic owner', email: `${id}@example.invalid`, role: 'owner' });
      });
    }
  });
  afterAll(async () => { await pool.end(); });

  it('rejects missing and oversized idempotency keys', async () => {
    expect((await issue(orgA, userA, '')).status).toBe(400);
    expect((await issue(orgA, userA, 'x'.repeat(257))).status).toBe(400);
  });
  it('reconciles a lost success without minting or storing its raw token', async () => {
    const key = randomUUID();
    const first = await issue(orgA, userA, key);
    expect(first.status).toBe(201);
    const issued = (await first.json() as ResponseBody).data!;
    const retry = await issue(orgA, userA, key);
    expect(retry.status).toBe(409);
    const replay = await retry.json() as ResponseBody;
    expect(replay.credentialId).toBe(issued.id);
    expect(JSON.stringify(replay).includes(issued.token)).toBe(false);
    const stored = await scoped(orgA, async tx => {
      const keys = await tx.select().from(schema.apiKey).where(and(eq(schema.apiKey.orgId, orgA), eq(schema.apiKey.subjectUserId, userA)));
      const records = await tx.select().from(schema.apiIdempotency).where(and(eq(schema.apiIdempotency.orgId, orgA), eq(schema.apiIdempotency.route, '/api/v1/rest-credentials')));
      return { keys, records };
    });
    expect(stored.keys).toHaveLength(1);
    expect(stored.keys[0]?.id).toBe(issued.id);
    expect(JSON.stringify(stored.records).includes(issued.token)).toBe(false);
  });
  it('serializes concurrent duplicate issuance', async () => {
    const before = await scoped(orgA, tx => tx.select().from(schema.apiKey).where(and(eq(schema.apiKey.orgId, orgA), eq(schema.apiKey.subjectUserId, userA))));
    const key = randomUUID();
    const results = await Promise.all([issue(orgA, userA, key), issue(orgA, userA, key)]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    const bodies = await Promise.all(results.map(r => r.json() as Promise<ResponseBody>));
    expect(bodies.find(b => b.data)?.data?.id).toBe(bodies.find(b => b.credentialId)?.credentialId);
    const after = await scoped(orgA, tx => tx.select().from(schema.apiKey).where(and(eq(schema.apiKey.orgId, orgA), eq(schema.apiKey.subjectUserId, userA))));
    expect(after).toHaveLength(before.length + 1);
  });
  it('rejects a changed payload for the same subject and key', async () => {
    const key = randomUUID();
    expect((await issue(orgA, userA, key)).status).toBe(201);
    const conflict = await issue(orgA, userA, key, 'Different synthetic');
    expect(conflict.status).toBe(409);
    expect((await conflict.json() as ResponseBody).credentialId).toBeUndefined();
  });
  it('isolates the same key across subjects and organizations', async () => {
    const key = randomUUID();
    const responses = await Promise.all([issue(orgA, userA, key), issue(orgA, userA2, key), issue(orgB, userB, key)]);
    expect(responses.map(r => r.status)).toEqual([201, 201, 201]);
    const ids = await Promise.all(responses.map(async r => (await r.json() as ResponseBody).data!.id));
    expect(new Set(ids).size).toBe(3);
  });
});
