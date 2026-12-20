import { api, getSession } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';
import Link from 'next/link';
import PostScheduleForm from '@/components/PostScheduleForm';
import PostTeamNotes from '@/components/PostTeamNotes';
import PlaybookCadence, { currentUtcWeek } from '@/components/PlaybookCadence';
import CalendarBoard from '@/components/CalendarBoard';
import CalendarOptimalTimes from '@/components/CalendarOptimalTimes';
import type { PerformancePattern } from '@/components/PerformancePatterns';
import { talentDestinationAllowed } from '@/lib/navigation-role';
import { formatNumber } from '@axiom/core';

export const dynamic = 'force-dynamic';

function scheduledForLabel(
  value: string | null,
  dateTime: (value: string | Date) => string,
  t: (key: 'calendar.notScheduled' | 'calendar.scheduleTimeUnavailable' | 'calendar.utc') => string,
): string {
  if (!value) return t('calendar.notScheduled');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t('calendar.scheduleTimeUnavailable');
  return `${dateTime(date)} (${t('calendar.utc')})`;
}

function parseCalendarWeek(value: unknown): ReturnType<typeof currentUtcWeek> | null {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  const bounds = currentUtcWeek(date);
  // Calendar navigation uses the same four-digit year range as the month view.
  return /^[1-9]\d{3}-/.test(bounds.from) && /^[1-9]\d{3}-/.test(bounds.to) ? bounds : null;
}

export default async function CalendarPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const session = await getSession();
  const { locale, t, dateTime } = await getServerLocale();
  const role = session?.user?.role;
  if (!talentDestinationAllowed(role, 'calendar')) return <div className="card"><h2>{t('calendar.accessUnavailable')}</h2><p>{t('calendar.accessDescription')}</p><Link href="/">{t('calendar.back')}</Link></div>;
  const showCadence = talentDestinationAllowed(role, 'playbook');
  const showReview = talentDestinationAllowed(role, 'approvals');
  const showTeamNotes = ['owner', 'manager', 'operator', 'analyst', 'agent', 'content_creator'].includes(role ?? '');
  const canEdit = ['owner', 'manager', 'operator'].includes(session?.user?.role ?? '');
  const query = await searchParams;
  const now = new Date();
  const currentMonth = now.toISOString().slice(0, 7);
  const requestedMonth = query?.month;
  const requestedView = query?.view;
  const requestedWeek = query?.week;
  const validMonth = typeof requestedMonth === 'string' &&
    /^(?:[1-9]\d{3})-(?:0[1-9]|1[0-2])$/.test(requestedMonth);
  const view = requestedView === 'week' ? 'week' : 'month';
  const invalidView = requestedView !== undefined && requestedView !== 'month' && requestedView !== 'week';
  const parsedWeek = parseCalendarWeek(requestedWeek);
  const invalidMonth = requestedMonth !== undefined && !validMonth;
  const invalidWeek = requestedWeek !== undefined && parsedWeek === null;
  const month = validMonth ? requestedMonth : currentMonth;
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  const week = currentUtcWeek(now);
  const selectedWeek = parsedWeek ?? week;
  const weekStart = selectedWeek.from.slice(0, 10);
  const from = view === 'week' ? selectedWeek.from : new Date(Date.UTC(year, monthNumber - 1, 1)).toISOString();
  const to = view === 'week' ? selectedWeek.to : new Date(Date.UTC(year, monthNumber, 1) - 1).toISOString();
  const previous = new Date(Date.UTC(year, monthNumber - 2, 1)).toISOString().slice(0, 7);
  const next = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 7);
  const weekStartMs = Date.parse(selectedWeek.from);
  const previousWeek = new Date(weekStartMs - 7 * 86_400_000).toISOString().slice(0, 10);
  const nextWeek = new Date(weekStartMs + 7 * 86_400_000).toISOString().slice(0, 10);
  const calendarPath = `/models/${encodeURIComponent(id)}/calendar`;
  const monthHref = (value: string) => `${calendarPath}?${new URLSearchParams({ month: value })}`;
  const weekHref = (value: string) => `${calendarPath}?${new URLSearchParams({ view: 'week', week: value })}`;
  const monthViewHref = `${calendarPath}?${new URLSearchParams({ view: 'month', month })}`;

  let posts: Awaited<ReturnType<typeof api.models.calendar>>['data'] = [];
  let error: string | null = null;
  try {
    posts = (await api.models.calendar(id, from, to)).data;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  let guidelines: Awaited<ReturnType<typeof api.models.playbookGuidelines>>['data'] = [];
  let weekPosts: typeof posts = [];
  let viralPatterns: { groups: PerformancePattern[]; minimumSample: number } | undefined;
  let cadenceUnavailable = false;
  if (showCadence) {
    const [cadence, evidence] = await Promise.allSettled([
      Promise.all([api.models.playbookGuidelines(id), api.models.calendar(id, week.from, week.to)]),
      api.models.viral(id),
    ]);
    if (cadence.status === 'fulfilled') {
      const [saved, scheduled] = cadence.value;
      if (Array.isArray(saved?.data) && Array.isArray(scheduled?.data)) {
        guidelines = saved.data;
        weekPosts = scheduled.data;
      } else {
        cadenceUnavailable = true;
      }
    } else {
      cadenceUnavailable = true;
    }
    if (evidence.status === 'fulfilled') {
      const candidate = evidence.value?.data as { patterns?: { groups?: PerformancePattern[]; minimumSample?: number } } | null | undefined;
      const patterns = candidate?.patterns;
      const minimumSample = patterns?.minimumSample;
      if (patterns && Array.isArray(patterns.groups) && typeof minimumSample === 'number'
        && Number.isSafeInteger(minimumSample) && minimumSample > 0
        && patterns.groups.every(group => group && typeof group.platform === 'string' && typeof group.context === 'string'
          && Number.isSafeInteger(group.sampleSize) && group.sampleSize >= 0 && Number.isFinite(group.meanScore))) {
        viralPatterns = { groups: patterns.groups, minimumSample };
      }
    }
  }

  const viewLabel = t(view === 'month' ? 'calendar.month' : 'calendar.week');
  const stateLabels: Record<string, string> = {
    pending: t('calendar.state.pending'),
    published: t('calendar.state.published'),
    failed: t('calendar.state.failed'),
    canceled: t('calendar.state.canceled'),
    handed_off: t('calendar.state.handed_off'),
  };
  const stateLabel = (state: string) => stateLabels[state] ?? state;

  return (
    <div className="page-stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{t('calendar.title')}</h2>
        <span style={{ color: 'var(--muted)' }}>{error ? t('calendar.unavailable') : t('calendar.postsInView', { count: formatNumber(posts.length, locale), noun: t(posts.length === 1 ? 'calendar.post' : 'calendar.posts'), view: viewLabel })}</span>
      </div>
      <nav className="row" aria-label={t('calendar.navigation')}>
        {view === 'month' ? <>
          {year > 1000 || monthNumber > 1 ? <Link href={monthHref(previous)}>{t('calendar.previousMonth')}</Link> : null}
          <strong>{month} ({t('calendar.utc')})</strong>
          {year < 9999 || monthNumber < 12 ? <Link href={monthHref(next)}>{t('calendar.nextMonth')}</Link> : null}
          {month !== currentMonth && <Link href={calendarPath}>{t('calendar.currentMonth')}</Link>}
        </> : <>
          {parseCalendarWeek(previousWeek) && <Link href={weekHref(previousWeek)}>{t('calendar.previousWeek')}</Link>}
          <strong>{t('calendar.weekOf', { date: weekStart })}</strong>
          {parseCalendarWeek(nextWeek) && <Link href={weekHref(nextWeek)}>{t('calendar.nextWeek')}</Link>}
          <Link href={weekHref(now.toISOString().slice(0, 10))}>{t('calendar.currentWeek')}</Link>
        </>}
        <Link href={monthViewHref}>{t('calendar.monthView')}</Link>
        <Link href={weekHref(weekStart)}>{t('calendar.weekView')}</Link>
      </nav>
      {view === 'month' && <form action={calendarPath} className="row">
        <label>{t('calendar.monthUtc')} <input type="month" name="month" defaultValue={month} min="1000-01" max="9999-12" required /></label>
        <button className="btn secondary" type="submit">{t('calendar.showMonth')}</button>
      </form>}
      {invalidMonth && <p role="alert">{t('calendar.invalidMonth')}</p>}
      {invalidWeek && <p role="alert">{t('calendar.invalidWeek')}</p>}
      {invalidView && <p role="alert">{t('calendar.invalidView')}</p>}
      {showCadence && <PlaybookCadence modelId={id} guidelines={guidelines} posts={weekPosts} {...week} unavailable={cadenceUnavailable} locale={locale} t={t} />}
      {showCadence && <CalendarOptimalTimes modelId={id} patterns={viralPatterns} />}
      {role === 'content_creator' && <p>{t('calendar.creatorProposalBefore')}<Link href={`/models/${encodeURIComponent(id)}/media`}>{t('calendar.mediaLibrary')}</Link>{t('calendar.creatorProposalAfter')}</p>}
      {error && (
        <div className="card" style={{ color: 'var(--bad)' }}>
          {t('calendar.loadFailed')}
        </div>
      )}
      {posts.length === 0 && !error && (
        <div className="card">
          <p style={{ color: 'var(--muted)', margin: 0 }}>
            {t('calendar.noScheduledPosts')} {canEdit ? t('calendar.approveGeneratedBundle') : t('calendar.approvedPlansAppear')}
          </p>
        </div>
      )}
      <CalendarBoard posts={posts} year={year} month={monthNumber} view={view} weekStart={weekStart} canEdit={canEdit} />
      <h3>{t('calendar.postDetails')}</h3>
      <div className="grid">
        {posts.map((p) => (
          <div key={p.id} id={`post-${p.id}`} className="card">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="mono">{p.platform}</span>
              <span
                className={`badge ${p.state === 'published' ? 'good' : p.state === 'failed' ? 'bad' : 'mute'}`}
              >
                {stateLabel(p.state)}
              </span>
            </div>
            <div style={{ marginTop: 8 }}>
              {scheduledForLabel(p.scheduledFor, dateTime, t)}
            </div>
            {p.error && (
              <div style={{ color: 'var(--bad)', marginTop: 6 }} className="mono">
                {p.error}
              </div>
            )}
            {showReview && <Link href={`/models/${encodeURIComponent(id)}/approvals`}>{role === 'content_creator' ? t('calendar.reviewDrafts') : t('calendar.viewBundlesApprovals')}</Link>}
            {showTeamNotes && <PostTeamNotes key={`notes:${p.id}`} modelId={id} postId={p.id} canEdit={canEdit || role === 'content_creator'} />}
            {canEdit && p.state === 'pending' && !p.remoteId && <PostScheduleForm key={`${p.id}:${p.scheduledFor}`} postId={p.id} platform={p.platform} tiktokDeliveryMode={p.providerOptions?.tiktokDeliveryMode} />}
          </div>
        ))}
      </div>
    </div>
  );
}
