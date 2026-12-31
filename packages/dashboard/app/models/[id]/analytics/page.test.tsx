import { beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
const mocks = vi.hoisted(() => ({
  role: 'model',
  analytics: vi.fn(),
  viral: vi.fn(),
  viralInsightSchedule: vi.fn(),
  viralPatternSharing: vi.fn(),
  playbookGuidelines: vi.fn(),
  uiLocale: vi.fn(),
}));
vi.mock('@/lib/api', () => ({
  getSession: async () => ({ user: { role: mocks.role } }),
  api: {
    models: {
      analytics: mocks.analytics,
      viral: mocks.viral,
      viralInsightSchedule: mocks.viralInsightSchedule,
      viralPatternSharing: mocks.viralPatternSharing,
      playbookGuidelines: mocks.playbookGuidelines,
    },
    uiLocale: { get: mocks.uiLocale },
  },
}));
vi.mock('@/components/GenerateViralInsightButton', () => ({
  default: () => <div data-testid="generate-viral-insight" />,
}));
vi.mock('@/components/ViralInsightScheduleControl', () => ({
  default: () => <div data-testid="viral-insight-schedule" />,
}));
vi.mock('@/components/ViralPatternSharingControl', () => ({
  default: () => <div data-testid="viral-pattern-sharing" />,
}));
import Page from './page';
beforeEach(() => {
  mocks.role = 'model';
  mocks.analytics.mockReset();
  mocks.viral.mockReset();
  mocks.viralInsightSchedule.mockReset();
  mocks.viralPatternSharing.mockReset().mockResolvedValue({ data: { enabled: false } });
  mocks.playbookGuidelines.mockReset();
  mocks.uiLocale.mockReset().mockResolvedValue({ data: { locale: 'en' } });
});
it.each(['model', 'content_creator'])(
  'keeps all assigned analytics destinations for %s',
  async (role) => {
    mocks.role = role;
    mocks.analytics.mockResolvedValue({
      data: {
        totals: { views: 10, likes: 2, shares: 0, comments: 1 },
        windowDays: 30,
        perPlatform: [],
        daily: [],
      },
    });
    mocks.viral.mockResolvedValue({ data: { totalExemplars: 0 } });
    mocks.playbookGuidelines.mockResolvedValue({
      data: [
        {
          id: 'guideline-1',
          modelId: 'assigned',
          platform: 'instagram',
          optimalTimes: ['18:00'],
          cadencePerWeek: 3,
          upsellStrategy: 'Approved approach',
          revision: 4,
          updatedAt: '2030-01-01T00:00:00.000Z',
        },
      ],
    });
    const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: 'assigned' }) }));
    expect(mocks.analytics).toHaveBeenCalledWith('assigned', 30);
    expect(mocks.viral).toHaveBeenCalledWith('assigned');
    expect(mocks.playbookGuidelines).toHaveBeenCalledWith('assigned');
    expect(html).toContain('/api/v1/models/assigned/reports/monthly');
    expect(html).toContain('No verified published exemplars yet');
    expect(html).toContain('relative engagement, not conversions');
    expect(html).toContain('Playbook guidance context');
    expect(html).toContain('instagram · Revision 4');
    expect(html).toContain('Cadence target: 3 posts/week.');
    expect(html).toContain('Approved approach');
  },
);
it('fails closed when playbook context is unavailable without hiding analytics', async () => {
  mocks.analytics.mockResolvedValue({
    data: {
      totals: { views: 10, likes: 2, shares: 0, comments: 1 },
      windowDays: 30,
      perPlatform: [],
      daily: [],
    },
  });
  mocks.viral.mockResolvedValue({ data: { totalExemplars: 0 } });
  mocks.playbookGuidelines.mockRejectedValue(new Error('unavailable'));
  const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: 'assigned' }) }));
  expect(html).toContain('Playbook guidance could not be loaded');
  expect(html).toContain('10');
});
it('renders localized labels and locale-aware metrics', async () => {
  mocks.uiLocale.mockResolvedValue({ data: { locale: 'es' } });
  mocks.analytics.mockResolvedValue({
    data: {
      totals: { views: 12345, likes: 2, shares: 0, comments: 1 },
      windowDays: 30,
      perPlatform: [
        {
          platform: 'instagram',
          views: 12345,
          likes: 2,
          shares: 0,
          comments: 1,
          engagementRate: 0.125,
        },
      ],
      daily: [{ day: '2026-09-15', views: 12345, likes: 2 }],
    },
  });
  mocks.viral.mockResolvedValue({ data: { totalExemplars: 0 } });
  mocks.playbookGuidelines.mockResolvedValue({ data: [] });
  const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: 'assigned' }) }));
  expect(html).toContain('Rendimiento');
  expect(html).toContain('Descargar PDF mensual');
  expect(html).toContain('Por plataforma');
  expect(html).toContain('12.345');
  expect(html).toContain(
    new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeZone: 'UTC' }).format(
      new Date('2026-09-15T00:00:00Z'),
    ),
  );
  expect(html).not.toContain('2026-09-15');
  expect(html).toContain('últimos 30 días');
});
it.each(['2026-02-30', 'not-a-day', '2028-02-29T00:00:00Z'])('keeps summary visible but withholds an unverified daily trend date: %s', async (unverifiedDay) => {
  mocks.analytics.mockResolvedValue({ data: {
    windowDays: 30, totals: { views: 42, likes: 2, shares: 0, comments: 1 }, perPlatform: [],
    daily: [{ day: '2028-02-29', views: 1, likes: 1 }, { day: unverifiedDay, views: 987654, likes: 20 }],
  } });
  mocks.viral.mockResolvedValue({ data: { totalExemplars: 0 } });
  mocks.playbookGuidelines.mockResolvedValue({ data: [] });
  const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: 'assigned' }) }));
  expect(html).toContain('Daily trend dates could not be verified.');
  expect(html).toContain('role="alert"');
  expect(html).toContain('>42<');
  expect(html).toContain('Published post performance');
  expect(html).not.toContain('987,654');
  expect(html).not.toContain('<table>');
});

it('renders a verified leap day without implying sparse observations are consecutive', async () => {
  mocks.analytics.mockResolvedValue({ data: {
    windowDays: 30, totals: { views: 42, likes: 2, shares: 0, comments: 1 }, perPlatform: [],
    daily: [{ day: '2028-02-25', views: 2, likes: 1 }, { day: '2028-02-29', views: 4, likes: 1 }],
  } });
  mocks.viral.mockResolvedValue({ data: { totalExemplars: 0 } });
  mocks.playbookGuidelines.mockResolvedValue({ data: [] });
  const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: 'assigned' }) }));
  expect(html).toContain(new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date('2028-02-29T00:00:00.000Z')));
  expect(html).toContain('<h3>Daily trend</h3>');
  expect(html).not.toContain('last 2 days');
  expect(html).toContain('<table>');
  expect(html).not.toContain('Daily trend dates could not be verified.');
});

it('formats remaining analytics counts and scores in the selected locale', async () => {
  mocks.uiLocale.mockResolvedValue({ data: { locale: 'es' } });
  mocks.analytics.mockResolvedValue({
    data: {
      totals: { views: 1, likes: 2, shares: 0, comments: 1 },
      windowDays: 12345,
      perPlatform: [],
      daily: Array.from({ length: 14 }, (_, index) => ({ day: `2026-09-${String(index + 1).padStart(2, '0')}`, views: 1, likes: 1 })),
    },
  });
  mocks.viral.mockResolvedValue({ data: {
    totalExemplars: 1,
    byLabel: [],
    byPlatform: [],
    top: [{ id: 'top', platform: 'instagram', label: 'viral', perfScore: 12.345 }],
  } });
  mocks.playbookGuidelines.mockResolvedValue({ data: [{
    id: 'guideline', modelId: 'assigned', platform: 'instagram', optimalTimes: [], cadencePerWeek: 12345,
    upsellStrategy: '', revision: 12345, updatedAt: '2030-01-01T00:00:00.000Z',
  }] });
  const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: 'assigned' }) }));
  expect(html).toContain(new Intl.NumberFormat('es').format(12345));
  expect(html).toContain('Revisión 12.345');
  expect(html).toContain(new Intl.NumberFormat('es', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(12.345));
});
it('renders observed provider dimensions and first-party post attribution', async () => {
  mocks.analytics.mockResolvedValue({ data: {
    totals: { views: 100, likes: 5, shares: 1, comments: 2 }, windowDays: 30,
    perPlatform: [], daily: [], postsWithMetrics: 1,
    postPerformance: [{
      targetId: '33333333-3333-4333-8333-333333333333', platform: 'instagram',
      publishedAt: '2026-09-08T12:00:00.000Z', collectedAt: '2026-09-09T12:00:00.000Z',
      views: 100, likes: 5, shares: 1, comments: 2, engagementRate: 0.08,
      providerMetrics: { reach: 140, saves: 4, clicks: 30, watch_time: 5.5 },
      linkClicks: 20, linkClickRate: 0.2, subscriptions: 2, ppvPurchases: 1, refunds: 1,
      revenueByCurrency: { USD: 475 },
    }],
  } });
  mocks.viral.mockResolvedValue({ data: { totalExemplars: 0 } });
  mocks.playbookGuidelines.mockResolvedValue({ data: [] });
  const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: 'assigned' }) }));
  expect(html).toContain('Published post performance');
  expect(html).toContain('Tracked link clicks');
  expect(html).toContain('instagram · 33333333');
  expect(html).toContain(new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(4.75));
  expect(html).toContain('Repeat clicks count; unique visitors are not collected.');
});
it.each(['chatter', 'unknown'])('does not request analytics for %s', async (role) => {
  mocks.role = role;
  expect(
    renderToStaticMarkup(await Page({ params: Promise.resolve({ id: 'assigned' }) })),
  ).toContain('Analytics access unavailable');
  expect(mocks.analytics).not.toHaveBeenCalled();
  expect(mocks.viral).not.toHaveBeenCalled();
  expect(mocks.playbookGuidelines).not.toHaveBeenCalled();
});
