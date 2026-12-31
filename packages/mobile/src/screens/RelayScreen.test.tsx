import { beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CATALOGS, LocaleCatalog } from '@axiom/core';
import { getCrashReports, getDigests, type CrashReport, type DigestCard } from '../api/endpoints';

// Only the data layer is stubbed; the Relay surface under test is the real
// mounted component.
vi.mock('../api/endpoints', () => ({
  getDigests: vi.fn(async () => ({ data: [] })),
  getCrashReports: vi.fn(async () => ({ data: [] })),
  getUiLocale: async () => { throw new Error('locale endpoint unavailable'); },
  getOrgSettings: async () => null,
  patchViralSharing: async () => ({}),
  patchUiLocale: async () => ({}),
  generateDigest: async () => ({ jobId: 'job-1' }),
}));

import RelayScreen, { RelayView, loadRelayData } from './RelayScreen';

const catalog = new LocaleCatalog(CATALOGS);
const noop = () => {};

function render(overrides: Partial<React.ComponentProps<typeof RelayView>> = {}) {
  return renderToStaticMarkup(
    <RelayView
      locale="en"
      digests={[]}
      crashReports={[]}
      loading={false}
      refreshing={false}
      error={null}
      onRefresh={noop}
      {...overrides}
    />,
  );
}

const digest = (over: Partial<DigestCard>): DigestCard => ({
  id: 'd1',
  title: 'Week 1',
  description: null,
  channel: 'relay',
  createdAt: '2026-01-02T03:04:05.000Z',
  config: {},
  externalDelivery: 'not-attempted',
  ...over,
});

const report = (over: Partial<CrashReport>): CrashReport => ({
  id: 'c1',
  fingerprint: 'fp',
  service: 'relay-worker',
  message: 'boom',
  count: 1,
  status: 'open',
  lastSeen: '2026-03-04T05:06:07.000Z',
  severity: 'sev-1',
  ...over,
});

beforeEach(() => {
  vi.resetModules();
});

it('mounts the default Relay screen component', () => {
  // The real default export mounts inside a React renderer; it starts in the
  // loading state before its data-loading effect runs.
  const html = renderToStaticMarkup(<RelayScreen locale="en" />);
  expect(html).toContain(catalog.t('en', 'mobile.relayLoading'));
});

it('loads Relay data without depending on the locale endpoint', async () => {
  await expect(loadRelayData()).resolves.toEqual({ digests: [], crashReports: [] });
});

it.each(['digests', 'crashes'])('does not expose %s loader details', async (source) => {
  const loader = source === 'digests' ? getDigests : getCrashReports;
  vi.mocked(loader).mockRejectedValueOnce(new Error('synthetic internal detail'));
  await expect(loadRelayData()).rejects.toThrow('mobile.relayLoadFailed');
});

it.each([
  ['en', 'Relay information could not be loaded.'],
  ['es', 'No se pudo cargar la información de Relay.'],
  ['ja', 'リレーの情報を読み込めませんでした。'],
  ['it', 'Impossibile caricare le informazioni di Relay.'],
  ['pt-BR', 'Não foi possível carregar as informações do Relay.'],
  ['de', 'Relay-Informationen konnten nicht geladen werden.'],
] as const)('announces localized Relay load failure in %s', (locale, message) => {
  const html = render({ locale, error: 'mobile.relayLoadFailed' });
  expect(html).toContain(message);
  expect(html).toContain('role="alert"');
  expect(html).not.toContain('mobile.relayLoadFailed');
  expect(html).not.toContain(catalog.t(locale, 'mobile.noIncidents'));
});

it('uses the session language immediately when Relay mounts', () => {
  const html = renderToStaticMarkup(<RelayScreen locale="es" />);
  expect(html).toContain(catalog.t('es', 'mobile.relayLoading'));
  expect(html).not.toContain(catalog.t('en', 'mobile.relayLoading'));
});

it('renders the Relay surface in the persisted Spanish locale', () => {
  const html = render({ locale: 'es' });
  expect(html).toContain(catalog.t('es', 'mobile.relayTitle'));
  expect(html).toContain(catalog.t('es', 'mobile.relayEyebrow'));
  expect(html).toContain(catalog.t('es', 'mobile.relaySubtitle'));
  expect(html).toContain(catalog.t('es', 'mobile.incidents'));
  expect(html).toContain(catalog.t('es', 'mobile.digestCards'));
  expect(html).not.toContain(catalog.t('en', 'mobile.relayTitle'));
});

it('renders the Relay surface in Japanese', () => {
  const html = render({ locale: 'ja' });
  expect(html).toContain(catalog.t('ja', 'mobile.relayTitle'));
  expect(html).toContain(catalog.t('ja', 'mobile.incidents'));
  expect(html).toContain(catalog.t('ja', 'mobile.digestCards'));
  expect(html).not.toContain(catalog.t('en', 'mobile.relayTitle'));
});

it('localizes the Relay loading state', () => {
  const html = render({ locale: 'de', loading: true });
  expect(html).toContain(catalog.t('de', 'mobile.relayLoading'));
  expect(html).not.toContain(catalog.t('en', 'mobile.relayLoading'));
});

it('shows truthful empty states rather than fabricated data', () => {
  const html = render({ locale: 'de' });
  expect(html).toContain(catalog.t('de', 'mobile.noIncidents'));
  expect(html).toContain(catalog.t('de', 'mobile.noDigestCards'));
});

it('formats incident dates and counts with the selected locale, not the host default', () => {
  const html = render({ locale: 'de', crashReports: [report({ count: 12345 })] });
  const expectedDate = new Intl.DateTimeFormat('de', { timeZone: 'UTC' }).format(
    new Date('2026-03-04T05:06:07.000Z'),
  );
  // de groups the count with a dot (12.345); the host default would be 12,345.
  expect(html).toContain(new Intl.NumberFormat('de').format(12345));
  expect(html).toContain(expectedDate);
});

it('formats Japanese dates with the selected locale', () => {
  const html = render({ locale: 'ja', digests: [digest({})] });
  const expectedDate = new Intl.DateTimeFormat('ja', { timeZone: 'UTC' }).format(
    new Date('2026-01-02T03:04:05.000Z'),
  );
  expect(html).toContain(expectedDate);
});

it.each(['en', 'es', 'ja', 'it', 'pt-BR', 'de'] as const)(
  'renders unavailable dates without crashing Relay in %s', (locale) => {
    const html = render({
      locale,
      crashReports: [report({ lastSeen: 'not-a-timestamp' })],
      digests: [digest({ createdAt: 'not-a-timestamp' })],
    });
    expect(html.split(catalog.t(locale, 'relay.card.dateUnavailable'))).toHaveLength(3);
    expect(html).toContain(catalog.t(locale, 'mobile.incidents'));
    expect(html).toContain(catalog.t(locale, 'mobile.digestCards'));
  },
);

it('keeps digest delivery states truthful from the API field', () => {
  const html = render({
    locale: 'en',
    digests: [
      digest({ id: 'a', externalDelivery: 'not-attempted' }),
      digest({ id: 'b', externalDelivery: 'attempted' }),
      digest({ id: 'c', externalDelivery: 'unknown', channel: null }),
    ],
  });
  expect(html).toContain(catalog.t('en', 'mobile.storedOnly'));
  expect(html).toContain(catalog.t('en', 'mobile.dispatchAttempted'));
  expect(html).toContain(catalog.t('en', 'mobile.outcomeUnknown'));
  expect(html).toContain(catalog.t('en', 'mobile.unknownChannel'));
});

it('surfaces load failure rather than disguising it as an empty relay', () => {
  const html = render({ locale: 'en', error: 'relay down' });
  expect(html).toContain('relay down');
});

it('keeps creator-authored service and message text untranslated', () => {
  const html = render({
    locale: 'ja',
    crashReports: [report({ service: 'Creator Service', message: 'Provider said no' })],
  });
  expect(html).toContain('Creator Service');
  expect(html).toContain('Provider said no');
  expect(html).toContain(catalog.t('ja', 'mobile.incidents'));
});
