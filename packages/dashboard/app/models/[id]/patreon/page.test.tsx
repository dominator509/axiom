import { beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CATALOGS, LocaleCatalog } from '@axiom/core';

const state = vi.hoisted(() => ({ role: 'owner', locale: 'es' as const, accounts: [] as Array<Record<string, string>>, list: vi.fn() }));

vi.mock('@/lib/api', () => ({
  getSession: async () => ({ user: { role: state.role } }),
  api: { social: { list: state.list } },
}));
vi.mock('@/lib/server-locale', () => ({
  getServerLocale: async () => ({
    locale: state.locale,
    t: (key: string, values?: Record<string, string | number>) => catalog.t(state.locale, key, values),
  }),
}));
vi.mock('@/components/PatreonManager', () => ({ default: () => <div>patreon-manager</div> }));

import PatreonPage from './page';

const catalog = new LocaleCatalog(CATALOGS);

beforeEach(() => {
  state.role = 'owner';
  state.locale = 'es';
  state.accounts = [];
  state.list.mockReset().mockResolvedValue({ data: state.accounts });
});

it('localizes the disconnected Patreon onboarding surface', async () => {
  const html = renderToStaticMarkup(await PatreonPage({ params: Promise.resolve({ id: 'model-1' }) }));
  expect(html).toContain(catalog.t('es', 'patreon.title'));
  expect(html).toContain(catalog.t('es', 'patreon.scopeDescription'));
  expect(html).toContain(catalog.t('es', 'patreon.connectAction'));
  expect(html).not.toContain(catalog.t('en', 'patreon.title'));
});

it('keeps Patreon connection onboarding role-gated', async () => {
  state.role = 'viewer';
  const html = renderToStaticMarkup(await PatreonPage({ params: Promise.resolve({ id: 'model-1' }) }));
  expect(html).toContain(catalog.t('es', 'patreon.connectRequiresRole'));
  expect(html).not.toContain('api/v1/connectors/patreon/authorize');
});

it.each(['owner', 'viewer'])('shows localized retry instead of onboarding when loading accounts fails for %s', async role => {
  state.role = role;
  state.list.mockRejectedValue(new Error('synthetic internal account error'));
  const html = renderToStaticMarkup(await PatreonPage({ params: Promise.resolve({ id: 'model-1' }) }));
  expect(html).toContain('role="alert"');
  expect(html).toContain(catalog.t('es', 'network.accountsLoadFailed'));
  expect(html).toContain(catalog.t('es', 'action.retry'));
  expect(html).toContain('href="/models/model-1/patreon"');
  expect(html).toContain('href="/models/model-1/network"');
  expect(html).not.toContain(catalog.t('es', 'patreon.connectTitle'));
  expect(html).not.toContain('api/v1/connectors/patreon/authorize');
  expect(html).not.toContain('patreon-manager');
  expect(html).not.toContain('synthetic internal account error');
});

it('does not treat a malformed listing response as a verified empty list', async () => {
  state.list.mockResolvedValue({ data: null });
  const html = renderToStaticMarkup(await PatreonPage({ params: Promise.resolve({ id: 'model-1' }) }));
  expect(html).toContain(catalog.t('es', 'network.accountsLoadFailed'));
  expect(html).not.toContain(catalog.t('es', 'patreon.connectTitle'));
  expect(html).not.toContain('api/v1/connectors/patreon/authorize');
});

it.each([
  ['missing platform', {}],
  ['invalid platform spelling', { platform: 'Patreon' }],
  ['missing Patreon connection fields', { platform: 'patreon' }],
  ['invalid Patreon connection ID', { platform: 'patreon', id: 'not-an-id', modelId: 'model-1', displayName: 'Creator Patreon', status: 'active' }],
  ['Patreon connection under a different model', { platform: 'patreon', id: '33333333-3333-4333-8333-333333333333', modelId: 'other', displayName: 'Creator Patreon', status: 'active' }],
])('withholds both branches when a successful response has %s', async (_reason, row) => {
  state.list.mockResolvedValue({ data: [row] });
  const html = renderToStaticMarkup(await PatreonPage({ params: Promise.resolve({ id: 'model-1' }) }));
  expect(html).toContain(catalog.t('es', 'network.accountsLoadFailed'));
  expect(html).not.toContain(catalog.t('es', 'patreon.connectTitle'));
  expect(html).not.toContain('api/v1/connectors/patreon/authorize');
  expect(html).not.toContain('patreon-manager');
});

it('preserves the owner onboarding state when all verified rows are for other platforms', async () => {
  state.list.mockResolvedValue({ data: [{ platform: 'instagram' }, { platform: 'fanvue' }] });
  const html = renderToStaticMarkup(await PatreonPage({ params: Promise.resolve({ id: 'model-1' }) }));
  expect(html).toContain(catalog.t('es', 'patreon.connectTitle'));
  expect(html).toContain('api/v1/connectors/patreon/authorize');
  expect(html).not.toContain(catalog.t('es', 'network.accountsLoadFailed'));
});

it('renders the connected manager without changing the provider contract', async () => {
  state.accounts = [{ id: '33333333-3333-4333-8333-333333333333', modelId: 'model-1', platform: 'patreon', displayName: 'Creator Patreon', status: 'active' }];
  state.list.mockResolvedValue({ data: state.accounts });
  const html = renderToStaticMarkup(await PatreonPage({ params: Promise.resolve({ id: 'model-1' }) }));
  expect(html).toContain('Creator Patreon');
  expect(html).toContain('patreon-manager');
  expect(state.list).toHaveBeenCalledWith('model-1');
});
