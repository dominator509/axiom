import { and, eq, sql } from 'drizzle-orm';
import type { UserRole } from '@axiom/core';
import { db, schema } from '@axiom/db';
import { parseRestToken } from './rest-token.js';
import { authorizeRestGrant } from './rest-grant.js';

/** Validate the digest and current subject inside the credential tenant RLS context. */
export async function verifyRestBearer(token: string, method: string): Promise<{ userId: string; orgId: string; role: UserRole } | null> {
  const parsed = parseRestToken(token);
  if (!parsed) return null;
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT set_config('app.current_org_id', ${parsed.orgId}, true)`);
    const rows = await tx.select({ grant: schema.apiKey, subject: schema.authUser })
      .from(schema.apiKey)
      .innerJoin(schema.authUser, and(eq(schema.apiKey.subjectUserId, schema.authUser.id), eq(schema.apiKey.orgId, schema.authUser.orgId)))
      .where(and(eq(schema.apiKey.orgId, parsed.orgId), eq(schema.apiKey.keyHash, parsed.digest)))
      .limit(2);
    if (rows.length !== 1) return null;
    const identity = authorizeRestGrant(parsed.orgId, rows[0].grant, rows[0].subject, method, new Date());
    return identity ? { ...identity, role: identity.role as UserRole } : null;
  });
}