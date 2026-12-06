/** Pure fail-closed policy for a verified REST credential registry row.
 * The caller must look up the exact token digest under tenant RLS and load the
 * current subject from trusted database state before invoking this function.
 */
export interface RestGrantRecord {
  orgId: string;
  subjectUserId: string | null;
  scopes: unknown;
  expiresAt: Date | null;
  revokedAt: Date | null;
}
export interface RestGrantSubject {
  id: string;
  orgId: string | null;
  role: unknown;
}
const ROLES = new Set(['owner', 'manager', 'operator', 'analyst', 'agent', 'chatter', 'content_creator', 'model']);
const SCOPES = new Set(['rest:read', 'rest:write']);

export function authorizeRestGrant(
  tokenOrgId: string,
  grant: RestGrantRecord,
  subject: RestGrantSubject | null,
  method: string,
  now: Date,
): { userId: string; orgId: string; role: string } | null {
  if (!subject || !grant.subjectUserId || grant.subjectUserId !== subject.id ||
      !grant.orgId || grant.orgId !== tokenOrgId || subject.orgId !== grant.orgId ||
      typeof subject.role !== 'string' || !ROLES.has(subject.role) || grant.revokedAt !== null ||
      !(grant.expiresAt instanceof Date) || !Number.isFinite(grant.expiresAt.getTime()) ||
      !Number.isFinite(now.getTime()) || grant.expiresAt.getTime() <= now.getTime() ||
      !Array.isArray(grant.scopes) || grant.scopes.length === 0 ||
      !grant.scopes.every(scope => typeof scope === 'string' && SCOPES.has(scope))) return null;
  const scope = method === 'GET' || method === 'HEAD' ? 'rest:read' :
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? 'rest:write' : null;
  if (!scope || !grant.scopes.includes(scope)) return null;
  return { userId: subject.id, orgId: grant.orgId, role: subject.role };
}