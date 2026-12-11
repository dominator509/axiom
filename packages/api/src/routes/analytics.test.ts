// ─── Analytics Router (real DB-backed) — Vitest Suite ───
// Covers: post_metric aggregates per platform + daily series + totals.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Hono } from 'hono';
import type { AppBindings } from '../index.js';
import { mockState, mockDbFactory } from './test-utils.js';

vi.mock('@axiom/db', () => mockDbFactory({ postMetric: {}, postTarget: {}, contentBundle: {} }));

import { analyticsRouter } from './analytics.js';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const MODEL_ID = '22222222-2222-4222-8222-222222222222';

function appWithOrg(orgId: string | null) {
  const app = new Hono<AppBindings>();
  app.use('*', async (c, next) => {
    if (orgId) c.set('orgId', orgId);
    c.set('userId', 'user-1');
    c.set('role', 'owner');
    await next();
  });
  app.route('/', analyticsRouter);
  return app;
}

beforeEach(() => {
  mockState.result = [];
  mockState.results = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /models/:modelId/analytics — aggregates', () => {
  it('returns zeroed totals when no metrics exist', async () => {
    mockState.result = [];
    const res = await appWithOrg(ORG_ID).request(`/models/${MODEL_ID}/analytics`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.data.totals.views).toBe(0);
    expect(body.data.totals.likes).toBe(0);
    expect(body.data.windowDays).toBe(30);
    expect(body.data.postsWithMetrics).toBe(0);
    expect(body.data.postPerformance).toEqual([]);
  });

  it('aggregates per-platform totals', async () => {
    mockState.results = [
      [],
      [
        { platform: 'instagram', views: 100, likes: 10, shares: 2, comments: 3, engagementRate: 0.08 },
        { platform: 'x', views: 50, likes: 5, shares: 1, comments: 1, engagementRate: 0.06 },
      ],
      [],
      [{ count: 2 }],
      [],
    ];
    const res = await appWithOrg(ORG_ID).request(`/models/${MODEL_ID}/analytics?days=7`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.data.totals.views).toBe(150);
    expect(body.data.totals.likes).toBe(15);
    expect(body.data.perPlatform).toHaveLength(2);
  });

  it('maps latest-snapshot aggregates and daily observations from the database', async () => {
    // The first result is the RLS set_config statement in withOrgContext;
    // subsequent results are the latest-per-target platform rows, daily rows,
    // the distinct post count, and the latest per-post attribution projection.
    mockState.results = [
      [],
      [
        {
          platform: 'instagram',
          views: 110,
          likes: 11,
          shares: 2,
          comments: 3,
          engagementRate: 0.08,
        },
      ],
      [{ day: '2026-09-09', views: 110, likes: 11 }],
      [{ count: 1 }],
      [{ targetId: '33333333-3333-4333-8333-333333333333', platform: 'instagram',
        publishedAt: '2026-09-08T12:00:00.000Z', collectedAt: '2026-09-09T12:00:00.000Z',
        views: '100', likes: '11', shares: '2', comments: '3', engagementRate: '0.08',
        providerMetrics: { reach: 140, saves: 4, clicks: 30, watch_time: 5.5 },
        linkClicks: '20', subscriptions: '2', ppvPurchases: '1', refunds: '1', revenueByCurrency: { USD: 475 } }],
    ];

    const res = await appWithOrg(ORG_ID).request(`/models/${MODEL_ID}/analytics?days=7`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.data.totals).toEqual({ views: 110, likes: 11, shares: 2, comments: 3 });
    expect(body.data.daily).toEqual([{ day: '2026-09-09', views: 110, likes: 11 }]);
    expect(body.data.postsWithMetrics).toBe(1);
    expect(body.data.postPerformance).toEqual([{
      targetId: '33333333-3333-4333-8333-333333333333', platform: 'instagram',
      publishedAt: '2026-09-08T12:00:00.000Z', collectedAt: '2026-09-09T12:00:00.000Z',
      views: 100, likes: 11, shares: 2, comments: 3, engagementRate: 0.08,
      providerMetrics: { reach: 140, saves: 4, clicks: 30, watch_time: 5.5 },
      linkClicks: 20, linkClickRate: 0.2, subscriptions: 2, ppvPurchases: 1, refunds: 1,
      revenueByCurrency: { USD: 475 },
    }]);
  });

  it('clamps days to the 1..365 window', async () => {
    mockState.result = [];
    const res = await appWithOrg(ORG_ID).request(`/models/${MODEL_ID}/analytics?days=9999`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.data.windowDays).toBe(365);
  });

  it('rejects without org context (401)', async () => {
    const res = await appWithOrg(null).request(`/models/${MODEL_ID}/analytics`);
    expect(res.status).toBe(401);
  });
});
