import { Hono } from 'hono';
import { z } from 'zod';
import { and, eq, isNull } from 'drizzle-orm';
import { createRestToken } from '@axiom/auth';
import { schema } from '@axiom/db';
import type { AppBindings } from '../index.js';
import { readBoundedJson, RequestBodyTooLargeError } from '../webhook-body.js';
import { apiError, statusTitle, withOrgContext, writeAudit } from './helpers.js';

const router = new Hono<AppBindings>();
const issueBody = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(['rest:read', 'rest:write'])).min(1).max(2).refine(x => new Set(x).size === x.length),
  ttlSeconds: z.number().int().min(60).max(900).default(900),
}).strict();

// Credential management requires a real browser session. An existing REST
// credential may never mint or revoke a credential, even if it has write scope.
router.use('/rest-credentials/*', async (c, next) => {
  if (c.req.header('Authorization')) return apiError(c, 403, statusTitle(403), 'session required');
  await next();
});

router.post('/rest-credentials', async c => {
  const orgId = c.get('orgId');
  const userId = c.get('userId');
  if (!orgId || !userId) return apiError(c, 401, statusTitle(401), 'session required');
  let raw: unknown;
  try { raw = await readBoundedJson(c.req.raw, 4096); }
  catch (e) { return apiError(c, e instanceof RequestBodyTooLargeError ? 413 : 400, statusTitle(e instanceof RequestBodyTooLargeError ? 413 : 400), 'invalid credential request'); }
  const body = issueBody.safeParse(raw);
  if (!body.success) return apiError(c, 400, statusTitle(400), 'invalid credential request');
  const issued = createRestToken(orgId);
  const expiresAt = new Date(Date.now() + body.data.ttlSeconds * 1000);
  const row = await withOrgContext(orgId, async tx => {
    const [created] = await tx.insert(schema.apiKey).values({ orgId, subjectUserId: userId, name: body.data.name, keyPrefix: 'ftrest_v1', keyHash: issued.digest, scopes: body.data.scopes, expiresAt }).returning({ id: schema.apiKey.id });
    if (!created) throw new Error('credential issuance failed');
    await writeAudit(tx, orgId, userId, 'rest.credential.create', created.id, { scopes: body.data.scopes, expiresAt: expiresAt.toISOString() });
    return created;
  });
  c.header('Cache-Control', 'no-store');
  return c.json({ data: { id: row.id, token: issued.token, scopes: body.data.scopes, expiresAt: expiresAt.toISOString() } }, 201);
});

router.post('/rest-credentials/:id/revoke', async c => {
  const orgId = c.get('orgId');
  const userId = c.get('userId');
  const id = c.req.param('id');
  if (!orgId || !userId) return apiError(c, 401, statusTitle(401), 'session required');
  if (!z.string().uuid().safeParse(id).success) return apiError(c, 404, statusTitle(404), 'credential not found');
  const revoked = await withOrgContext(orgId, async tx => {
    const [row] = await tx.update(schema.apiKey).set({ revokedAt: new Date() }).where(and(eq(schema.apiKey.id, id), eq(schema.apiKey.orgId, orgId), eq(schema.apiKey.subjectUserId, userId), isNull(schema.apiKey.revokedAt))).returning({ id: schema.apiKey.id });
    if (row) await writeAudit(tx, orgId, userId, 'rest.credential.revoke', id, {});
    return row;
  });
  if (!revoked) return apiError(c, 404, statusTitle(404), 'credential not found');
  c.header('Cache-Control', 'no-store');
  return c.json({ data: { id: revoked.id, revoked: true } });
});

export { router as restCredentialsRouter };