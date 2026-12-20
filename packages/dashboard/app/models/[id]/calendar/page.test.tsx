import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import CalendarPage from './page';
const session = vi.hoisted(() => ({ role: 'operator' }));
vi.mock('@/lib/api', async original => ({ ...await original<typeof import('@/lib/api')>(), getSession: async () => ({ user: { role: session.role } }) }));
vi.mock('@/lib/server-locale', () => ({ getServerLocale: async () => ({
  locale: 'en',
  dateTime: () => 'localized calendar time',
  t: (key: string, values?: Record<string, string | number>) => ({
    'calendar.accessUnavailable': 'Calendar access unavailable',
    'calendar.accessDescription': 'Your role does not include this calendar.',
    'calendar.back': 'Back to workspace',
    'calendar.title': 'Content calendar',
    'calendar.unavailable': 'Calendar unavailable',
    'calendar.postsInView': `${values?.count ?? 0} ${values?.noun ?? ''} in this ${values?.view ?? ''}`,
    'calendar.post': 'post',
    'calendar.posts': 'posts',
    'calendar.month': 'month',
    'calendar.week': 'week',
    'calendar.navigation': 'Calendar navigation',
    'calendar.previousMonth': 'Previous month',
    'calendar.nextMonth': 'Next month',
    'calendar.currentMonth': 'Current month',
    'calendar.previousWeek': 'Previous week',
    'calendar.weekOf': `Week of ${values?.date ?? ''} (UTC)`,
    'calendar.nextWeek': 'Next week',
    'calendar.currentWeek': 'Current week',
    'calendar.monthView': 'Month view',
    'calendar.weekView': 'Week view',
    'calendar.monthUtc': 'Month (UTC)',
    'calendar.showMonth': 'Show month',
    'calendar.invalidMonth': 'Invalid or repeated month parameter. Showing the current UTC month.',
    'calendar.invalidWeek': 'Invalid week parameter. Showing the current UTC week.',
    'calendar.invalidView': 'Unknown calendar view. Showing the month view.',
    'calendar.creatorProposalBefore': 'To propose a posting time, stage a saved asset from the ',
    'calendar.mediaLibrary': 'media library',
    'calendar.creatorProposalAfter': ' with a schedule request. An operator must approve it before publication.',
    'calendar.loadFailed': 'Calendar data could not be loaded.',
    'calendar.noScheduledPosts': 'No scheduled posts in the window.',
    'calendar.approveGeneratedBundle': 'Approve a generated bundle to schedule.',
    'calendar.approvedPlansAppear': 'Approved posting plans will appear here.',
    'calendar.postDetails': 'Post details',
    'calendar.utc': 'UTC',
    'calendar.notScheduled': 'not scheduled',
    'calendar.scheduleTimeUnavailable': 'Schedule time unavailable',
    'calendar.reviewDrafts': 'Review drafts',
    'calendar.viewBundlesApprovals': 'View bundles and approvals',
    'playbook.cadenceSectionAria': 'Weekly playbook cadence',
    'playbook.cadenceWeek': `Current week: ${values?.from ?? ''} through ${values?.to ?? ''} (UTC, Monday–Sunday).`,
    'playbook.cadenceAdvisory': 'Advisory only. Pending posts may not publish. Failed, canceled and uncertain posts do not count toward the plan. No schedule is changed automatically.',
    'playbook.cadenceUnavailable': 'Cadence guidance is unavailable. No adherence conclusion can be drawn.',
    'playbook.cadenceEmpty': 'No cadence guidelines saved for this talent.',
    'playbook.cadenceRevision': `Revision ${values?.revision ?? ''}`,
    'playbook.cadenceCounts': `${values?.published ?? 0} published + ${values?.scheduled ?? 0} pending / ${values?.target ?? 0} posts per week.`,
    'playbook.cadenceNoMinimum': 'No weekly minimum configured.',
    'playbook.cadenceDeficitOne': `Under planned cadence by ${values?.deficit ?? 0} post.`,
    'playbook.cadenceDeficitMany': `Under planned cadence by ${values?.deficit ?? 0} posts.`,
    'playbook.cadenceCovered': 'Planned cadence covered; this is not a publication guarantee.',
    'playbook.cadenceSavedTimes': `Saved posting-time guidance: ${values?.times ?? ''}. Confirm the intended timezone before scheduling.`,
    'playbook.reviewGuidelines': 'Review playbook guidelines',
  }[key] ?? key),
}) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

vi.mock('next/headers', () => ({
  cookies: async () => ({ getAll: () => [] }),
  headers: async () => new Headers(),
}));
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); session.role = 'operator'; });

async function render(query: Record<string, string | string[] | undefined> = {}) {
  return renderToStaticMarkup(await CalendarPage({
    params: Promise.resolve({ id: 'calendar-model' }), searchParams: Promise.resolve(query),
  }));
}

function transport(status = 200, count = 1, scheduledFor = '2030-02-20T18:30:00Z') {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: Array.from({ length: count }, (_, index) => ({
    id: `post-${index}`, platform: 'telegram', state: 'published', scheduledFor,
  })) }), { status, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('calendar month navigation', () => {
  it('shows a model calendar without restricted guideline or team-note surfaces', async () => {
    session.role = 'model';
    const fetch = transport();
    const html = await render();
    expect(html).toContain('Content calendar');
    expect(html).toContain('localized calendar time (UTC)');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toContain('/calendar?');
    expect(html).not.toContain('/playbook');
    expect(html).not.toContain('/approvals');
    expect(html).not.toContain('Internal post notes');
    expect(html).not.toContain('Change schedule or cancel');
  });
  it('guides creators to reviewable scheduling without direct publishing controls', async () => {
    session.role = 'content_creator'; transport();
    const html = await render();
    expect(html).toContain('with a schedule request');
    expect(html).toContain('href="/models/calendar-model/media"');
    expect(html).toContain('Review drafts');
    expect(html).toContain('Internal post notes');
    expect(html).not.toContain('Change schedule or cancel');
  });
  it.each(['chatter', 'unknown'])('does not request calendar resources for %s', async role => {
    session.role = role; const fetch = transport();
    expect(await render()).toContain('Calendar access unavailable');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('loads saved model guidelines and compares the complete current UTC week separately from the selected month', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2030-01-01T00:30:00Z'));
    const fetch = vi.fn().mockImplementation(async (url: string) => Response.json({ data: url.includes('playbook-guidelines')
      ? [{ id: 'g', platform: 'x', cadencePerWeek: 3, optimalTimes: ['18:00'], revision: 2 }]
      : [{ id: 'p', platform: 'x', state: 'pending', remoteId: null, scheduledFor: '2030-01-01T18:00:00Z' }] }));
    vi.stubGlobal('fetch', fetch);
    const html = await render({ month: '2030-02' });
    expect(html).toContain('Under planned cadence by 2 posts');
    const urls = fetch.mock.calls.map(([url]) => new URL(url));
    expect(urls.some(url => url.pathname === '/api/v1/models/calendar-model/playbook-guidelines')).toBe(true);
    expect(urls.some(url => url.searchParams.get('from') === '2029-12-31T00:00:00.000Z' && url.searchParams.get('to') === '2030-01-06T23:59:59.999Z')).toBe(true);
  });
  it('exposes editing only to operational roles and pending unpublished posts', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => new Response(JSON.stringify({ data: url.includes('playbook-guidelines') ? [] : [
      { id: 'pending', platform: 'x', state: 'pending', scheduledFor: null, remoteId: null },
      { id: 'handoff', platform: 'x', state: 'pending', scheduledFor: null, remoteId: 'remote' },
      { id: 'published', platform: 'x', state: 'published', scheduledFor: null, remoteId: 'remote' },
    ] }))));
    expect((await render()).match(/Change schedule or cancel/g)).toHaveLength(1);
    session.role = 'viewer';
    expect(await render()).not.toContain('Change schedule or cancel');
  });
  it('loads a distant month through the real API client with UTC bounds', async () => {
    const fetch = transport();
    const html = await render({ month: '2030-02' });
    const url = new URL(fetch.mock.calls[0][0]);
    expect(url.pathname).toBe('/api/v1/models/calendar-model/calendar');
    expect(url.searchParams.get('from')).toBe('2030-02-01T00:00:00.000Z');
    expect(url.searchParams.get('to')).toBe('2030-02-28T23:59:59.999Z');
    expect(html).toContain('month=2030-01');
    expect(html).toContain('month=2030-03');
    expect(html).toContain('Current month');
    expect(html).toContain('1 post in this month');
    expect(html).not.toContain('1 scheduled');
    expect(html).toContain('localized calendar time (UTC)');
    expect(html).not.toContain('2030-02-20T18:30:00.000Z (UTC)');
  });

  it('formats the posts-in-view count in the selected locale', async () => {
    session.role = 'model';
    const fetch = transport(200, 1234);
    const html = await render({ month: '2030-02' });
    expect(html).toContain('1,234 posts in this month');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('handles leap years and year boundaries', async () => {
    const fetch = transport();
    await render({ month: '2028-02' });
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get('to')).toBe('2028-02-29T23:59:59.999Z');
    const html = await render({ month: '2030-01' });
    expect(html).toContain('month=2029-12');
  });

  it.each(['2030-13', 'junk', ['2030-01', '2030-02']])('rejects malformed or ambiguous months: %s', async (month) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-06-01T00:30:00Z'));
    const fetch = transport();
    const html = await render({ month });
    expect(html).toContain('Invalid or repeated month parameter');
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get('from')).toBe('2030-06-01T00:00:00.000Z');
  });

  it('does not report an empty calendar when the API fails', async () => {
    transport(503);
    const html = await render({ month: '2030-02' });
    expect(html).toContain('Calendar unavailable');
    expect(html).not.toContain('0 posts');
    expect(html).not.toContain('No scheduled posts');
    expect(html).toContain('Next month');
  });

  it('renders an unavailable state for a malformed persisted schedule timestamp', async () => {
    transport(200, 1, 'not-a-date');
    const html = await render({ month: '2030-02' });
    expect(html).toContain('Schedule time unavailable');
    expect(html).toContain('1 post in this month');
  });
});

function independentCalendarTransport(failing: 'performance' | 'guidelines' | 'none', groups: unknown[]) {
  const fetch = vi.fn(async (request: string) => {
    const url = new URL(request);
    if (url.pathname.endsWith('/viral')) {
      return failing === 'performance' ? Response.json({ error: 'unavailable' }, { status: 503 })
        : Response.json({ data: { patterns: { groups, minimumSample: 3 } } });
    }
    if (url.pathname.endsWith('/playbook-guidelines')) {
      return failing === 'guidelines' ? Response.json({ error: 'unavailable' }, { status: 503 })
        : Response.json({ data: [{ id: 'saved-guideline', platform: 'x', cadencePerWeek: 3, optimalTimes: [], revision: 2 }] });
    }
    const outsideFixtureWeek = url.searchParams.get('from') === '2030-02-01T00:00:00.000Z';
    return Response.json({ data: outsideFixtureWeek ? [] : [{ id: 'post-fixture', platform: 'x', state: 'pending', remoteId: null, scheduledFor: '2030-01-01T18:00:00Z' }] });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const verifiedTimeRow = { platform: 'x', arm: 'short:question', context: 'learn-v1:scheduled-utc-3', sampleSize: 9, meanScore: 1.2 };

describe('calendar independent read states', () => {
  it('keeps available cadence advice and reports a performance outage distinctly from no evidence', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
    const fetch = independentCalendarTransport('performance', []);
    const html = await render({ month: '2030-02' });
    expect(html).toContain('Under planned cadence by 2 posts');
    expect(html).not.toContain('Cadence guidance is unavailable');
    expect(html).toContain('Viral insights could not be loaded');
    expect(html).not.toContain('No verified time window');
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('keeps observed timing evidence when cadence guidelines cannot be fetched', async () => {
    const fetch = independentCalendarTransport('guidelines', [verifiedTimeRow]);
    const html = await render({ month: '2030-02' });
    expect(html).toContain('Cadence guidance is unavailable');
    expect(html).toContain('9 verified exemplars');
    expect(html).not.toContain('Viral insights could not be loaded');
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('treats malformed optional evidence as unavailable without losing cadence', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
    independentCalendarTransport('none', [null]);
    const html = await render({ month: '2030-02' });
    expect(html).toContain('Under planned cadence by 2 posts');
    expect(html).toContain('Viral insights could not be loaded');
    expect(html).not.toContain('No verified time window');
  });

  it('continues to distinguish a successful empty evidence result', async () => {
    independentCalendarTransport('none', []);
    const html = await render({ month: '2030-02' });
    expect(html).toContain('No verified time window');
    expect(html).not.toContain('Viral insights could not be loaded');
  });
});

describe('calendar weekly date integrity', () => {
  it.each(['2030-02-30', '2030-04-31', '0099-12-29', '1000-01-01', '9999-12-31'])('does not silently request another week for %s', async week => {
    session.role = 'model';
    vi.useFakeTimers(); vi.setSystemTime(new Date('2030-06-01T12:00:00Z'));
    const fetch = transport(200, 0);
    const html = await render({ view: 'week', week });
    expect(html).toContain('Invalid week parameter. Showing the current UTC week.');
    const requested = new URL(fetch.mock.calls[0][0]);
    expect(requested.searchParams.get('from')).toBe('2030-05-27T00:00:00.000Z');
    expect(requested.searchParams.get('to')).toBe('2030-06-02T23:59:59.999Z');
  });

  it('keeps a real leap day in its UTC Monday to Sunday week', async () => {
    session.role = 'model';
    const fetch = transport(200, 0);
    const html = await render({ view: 'week', week: '2028-02-29' });
    expect(html).not.toContain('Invalid week parameter');
    const requested = new URL(fetch.mock.calls[0][0]);
    expect(requested.searchParams.get('from')).toBe('2028-02-28T00:00:00.000Z');
    expect(requested.searchParams.get('to')).toBe('2028-03-05T23:59:59.999Z');
  });

  it.each([
    ['1000-01-06', 'Previous week', 'Next week'],
    ['9999-12-20', 'Next week', 'Previous week'],
  ])('does not link to an unsupported adjacent week from %s', async (week, missing, available) => {
    session.role = 'model'; transport(200, 0);
    const html = await render({ view: 'week', week });
    expect(html).not.toContain('Invalid week parameter');
    expect(html).not.toContain(missing);
    expect(html).toContain(available);
  });
});
