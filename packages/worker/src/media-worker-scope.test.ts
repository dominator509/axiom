import { describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { claimExactMediaJob, claimNextModelMediaJob, resolveMediaWorkerScope } from './claim.js';
const orgId = '11111111-1111-4111-8111-111111111111';
const modelId = '22222222-2222-4222-8222-222222222222';
describe('explicit media worker scope', () => {
  it('keeps normal worker selection only when neither setting exists', () => {
    expect(resolveMediaWorkerScope({})).toBeUndefined();
    expect(resolveMediaWorkerScope({ WORKER_MEDIA_ORG_ID: orgId, WORKER_MEDIA_MODEL_ID: modelId }))
      .toEqual({ orgId, modelId });
  });
  it.each([
    { WORKER_MEDIA_ORG_ID: orgId }, { WORKER_MEDIA_MODEL_ID: modelId },
    { WORKER_MEDIA_ORG_ID: '', WORKER_MEDIA_MODEL_ID: '' },
    { WORKER_MEDIA_ORG_ID: orgId, WORKER_MEDIA_MODEL_ID: '*' },
  ])('rejects incomplete or broad scope instead of falling back to global claims: %j', env => {
    expect(() => resolveMediaWorkerScope(env)).toThrow('Both valid');
  });
  it.each(['media.generate', 'media.transform'])('records a stable start time when claiming %s', async kind => {
    const jobId = '33333333-3333-4333-8333-333333333333';
    const bundleId = '44444444-4444-4444-8444-444444444444';
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const claimed = { id: jobId, org_id: orgId, kind, state: 'running' };
    const execute = vi.fn(async query => {
      const statement = new PgDialect().sqlToQuery(query);
      queries.push(statement);
      if (/UPDATE job j SET state/.test(statement.sql)) return { rows: [claimed] };
      if (/SELECT j.id, b.id AS bundle_id/.test(statement.sql))
        return { rows: kind === 'media.generate' ? [{ id: jobId, bundle_id: bundleId }] : [] };
      return { rows: [] };
    });
    expect(await claimNextModelMediaJob({ execute }, 'worker', { orgId, modelId }))
      .toEqual({ job: claimed, empty: false });
    const update = queries.find(query => /UPDATE job j SET state/.test(query.sql))!;
    expect(update.sql).toMatch(/started_at\s*=\s*now\(\)/);
    expect(update.sql).toMatch(/locked_at\s*=\s*now\(\)/);
    expect(update.sql).toMatch(/FOR UPDATE OF j SKIP LOCKED/);
    expect(update.sql).toMatch(/j\.attempts\s*=\s*0/);
    expect(update.params).toEqual(expect.arrayContaining([orgId, modelId, 'worker']));
    expect(queries.every(query => !/claim_job\(/.test(query.sql))).toBe(true);
  });
  it('stamps started_at for a direct exact-job claim with all target IDs bound', async () => {
    const jobId = '33333333-3333-4333-8333-333333333333';
    const bundleId = '44444444-4444-4444-8444-444444444444';
    const claimed = { id: jobId, org_id: orgId, kind: 'media.generate', state: 'running' };
    const execute = vi.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [claimed] });
    expect(await claimExactMediaJob({ execute }, 'exact-worker', { orgId, modelId, bundleId, jobId }))
      .toEqual({ job: claimed, empty: false });
    expect(execute).toHaveBeenCalledTimes(2);
    const dialect = new PgDialect();
    const scope = dialect.sqlToQuery(execute.mock.calls[0][0]);
    expect(scope.sql).toContain("set_config('app.current_org_id'");
    expect(scope.params).toEqual([orgId]);
    const claim = dialect.sqlToQuery(execute.mock.calls[1][0]);
    expect(claim.sql).toMatch(/started_at\s*=\s*now\(\)/);
    expect(claim.sql).toMatch(/locked_at\s*=\s*now\(\)/);
    expect(claim.sql).toContain("j.state = 'ready' AND j.attempts = 0");
    expect(claim.sql).toContain('FOR UPDATE OF j SKIP LOCKED');
    expect(claim.params).toEqual([jobId, orgId, bundleId, modelId, 'exact-worker']);
  });
  it('rejects invalid direct scope before database access', async () => {
    const execute = vi.fn();
    await expect(claimNextModelMediaJob({ execute }, 'worker', { orgId, modelId: '*' })).rejects.toThrow('Both valid');
    expect(execute).not.toHaveBeenCalled();
  });
});
