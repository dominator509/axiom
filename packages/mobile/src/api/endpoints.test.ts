import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearStoredCookie } from './client';
import {
  getConsentRecords,
  getConsentStatus,
  getModels,
  getPatreonData,
  getPatreonStatus,
  getSocialConnections,
  getUiLocale,
  parseMobileConsentRecord,
  parseMobileConsentStatus,
  parseMobilePatreonRecord,
  parseMobilePatreonStatus,
  parseUiLocaleSnapshot,
  patchUiLocale,
  syncPatreon,
} from './endpoints';

const snapshot = {
  locale: 'de',
  source: 'user',
  userLocale: 'de',
  orgLocale: 'es',
  supportedLocales: ['en', 'es', 'ja', 'it', 'pt-BR', 'de'],
  canSetOrg: false,
} as const;

describe('mobile F-89 locale endpoints', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    clearStoredCookie();
    vi.stubGlobal('fetch', fetchMock);
  });

  it('validates all six supported locale choices and precedence metadata', () => {
    expect(parseUiLocaleSnapshot(snapshot)).toEqual(snapshot);
    expect(() => parseUiLocaleSnapshot({ ...snapshot, locale: 'fr' })).toThrow('unsupported ui locale');
  });

  it('rejects duplicated locale choices while allowing any complete ordering', () => {
    const locales = [...snapshot.supportedLocales];
    expect(parseUiLocaleSnapshot({ ...snapshot, supportedLocales: [...locales].reverse() }).supportedLocales)
      .toEqual([...locales].reverse());
    for (let i = 0; i < locales.length; i += 1) {
      const duplicated = [...locales];
      duplicated[i] = locales[(i + 1) % locales.length]!;
      expect(() => parseUiLocaleSnapshot({ ...snapshot, supportedLocales: duplicated }), locales[i])
        .toThrow('invalid supported ui locales');
    }
  });

  it('requires the resolved locale and source to agree with stored preferences', () => {
    const valid = [
      snapshot,
      { ...snapshot, locale: 'es', source: 'org', userLocale: null, orgLocale: 'es' },
      { ...snapshot, locale: 'ja', source: 'accept-language', userLocale: null, orgLocale: null },
      { ...snapshot, locale: 'en', source: 'default', userLocale: null, orgLocale: null },
    ];
    for (const value of valid) expect(parseUiLocaleSnapshot(value)).toMatchObject(value);
    expect(parseUiLocaleSnapshot({ ...snapshot, locale: 'de-DE', orgLocale: 'es-ES' }))
      .toMatchObject(snapshot);
    const inconsistent = [
      { ...snapshot, locale: 'ja' },
      { ...snapshot, userLocale: null },
      { ...snapshot, source: 'org', locale: 'es' },
      { ...snapshot, source: 'org', userLocale: null, locale: 'ja' },
      { ...snapshot, source: 'org', userLocale: null, orgLocale: null },
      { ...snapshot, source: 'accept-language', userLocale: null },
      { ...snapshot, source: 'default', orgLocale: null },
      { ...snapshot, source: 'default', locale: 'ja', userLocale: null, orgLocale: null },
    ];
    for (const value of inconsistent) {
      expect(() => parseUiLocaleSnapshot(value)).toThrow('inconsistent ui locale');
    }
  });

  it('loads the persisted mobile locale', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: snapshot }), { status: 200 }));
    await expect(getUiLocale()).resolves.toMatchObject({ locale: 'de', userLocale: 'de', orgLocale: 'es' });
    expect(fetchMock.mock.calls[0]?.[0]).toContain('/api/v1/ui-locale');
  });

  it('persists one user selection with a reusable idempotency key', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: { ...snapshot, locale: 'it', userLocale: 'it' } }), { status: 200 }));
    await patchUiLocale('it', 'user', 'mobile-locale-intent');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toBeInstanceOf(Headers);
    expect((init.headers as Headers).get('Idempotency-Key')).toBe('mobile-locale-intent');
    expect(JSON.parse(String(init.body))).toEqual({ scope: 'user', locale: 'it' });
  });
});

describe('mobile F-91 Patreon endpoints', () => {
  const fetchMock = vi.fn();
  const connection = {
    id: 'connection-1',
    modelId: 'model-1',
    platform: 'patreon',
    displayName: 'Patreon community',
    capabilities: ['read'],
    status: 'connected',
    connectedAt: 'safe-date',
  };

  beforeEach(() => {
    fetchMock.mockReset();
    clearStoredCookie();
    vi.stubGlobal('fetch', fetchMock);
  });

  it('requests the 100-model limit used by mobile selectors', async () => {
    const models = Array.from({ length: 75 }, (_, index) => ({
      id: `synthetic-model-${index}`, displayName: `Synthetic ${index}`, handle: '', isActive: true,
    }));
    fetchMock.mockImplementationOnce(async (input: string) => {
      const requested = new URL(input).searchParams.get('limit');
      const limit = requested === null ? 50 : Number(requested);
      return new Response(JSON.stringify({
        data: models.slice(0, limit),
        meta: { total: Math.min(limit, models.length), limit, next_cursor: limit < models.length ? 'synthetic-next' : null },
      }), { status: 200 });
    });
    const page = await getModels();
    expect(page.data).toHaveLength(75);
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get('limit')).toBe('100');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    { resource: 'posts', nextCursor: null },
    { resource: 'posts', count: -1, nextCursor: null },
    { resource: 'members', count: 1, nextCursor: null },
  ])('rejects an invalid or mismatched sync receipt: %j', async data => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data }), { status: 200 }));
    await expect(syncPatreon('synthetic-connection', 'posts', null, 'synthetic-key')).rejects.toThrow('response shape:');
  });

  it('keeps model selection and connection parsing bounded to server data', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      data: [{ id: 'model-1', displayName: 'D James', handle: 'djames', isActive: true }],
      meta: { total: 1, limit: 50, next_cursor: null },
    }), { status: 200 }));
    await expect(getModels()).resolves.toMatchObject({ data: [{ id: 'model-1', displayName: 'D James' }] });

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: [connection], meta: { total: 1 } }), { status: 200 }));
    await expect(getSocialConnections('model-1')).resolves.toHaveLength(1);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('modelId=model-1');
  });

  it('rejects a social connection list containing another model', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      data: [connection, { ...connection, id: 'synthetic-other', modelId: 'synthetic-other-model' }],
    }), { status: 200 }));
    await expect(getSocialConnections('model-1')).rejects.toThrow('response shape: social connection model does not match request');
  });

  it('accepts an empty social connection list', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    await expect(getSocialConnections('model-1')).resolves.toEqual([]);
  });

  it('represents disconnected, connected and forbidden-action states without secrets', () => {
    expect(() => parseMobilePatreonStatus({ connection, counts: { campaigns: 1, members: 2, posts: 3 }, sync: [], deniedActions: ['publish'] })).not.toThrow();
    expect(parseMobilePatreonStatus({ connection, counts: { campaigns: 1, members: 2, posts: 3 }, sync: [{ resource: 'members', lastError: 'provider detail must not reach mobile' }], lastWebhook: null, deniedActions: ['publish'] })).toMatchObject({
      counts: { campaigns: 1, members: 2, posts: 3 },
      sync: [{ resource: 'members', hasError: true }],
      hasWebhook: false,
      deniedActions: ['publish'],
    });
    const record = parseMobilePatreonRecord({ id: 'row-1', providerMemberId: 'provider-secret-like-value', tierTitle: 'Supporter', status: 'active', syncedAt: 'safe-date' }, 'members');
    expect(record).toMatchObject({ id: 'row-1', title: 'Supporter', detail: 'active', providerRef: 'prov…alue' });
    expect(record).not.toHaveProperty('providerMemberId');
  });

  it.each(['x'.repeat(513), 123, '', ' cursor '])('rejects invalid status cursor case %#', cursor => {
    const status = { connection, counts: {}, sync: [{ resource: 'members', nextCursor: cursor }] };
    expect(() => parseMobilePatreonStatus(status)).toThrow('response shape: Patreon cursor');
  });

  it.each(['x'.repeat(513), 123, '', ' cursor '])('rejects invalid sync cursor case %#', async cursor => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: { resource: 'members', count: 0, nextCursor: cursor } }), { status: 200 }));
    await expect(syncPatreon('connection-1', 'members', null, 'synthetic-key')).rejects.toThrow('response shape: Patreon cursor');
  });

  it('preserves a maximum-length cursor exactly and accepts a null cursor', async () => {
    const cursor = 'x'.repeat(512);
    expect(parseMobilePatreonStatus({ connection, sync: [{ resource: 'members', nextCursor: cursor }] }).sync[0]?.nextCursor).toBe(cursor);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: { resource: 'members', count: 0, nextCursor: cursor } }), { status: 200 }));
    await expect(syncPatreon('connection-1', 'members', null, 'synthetic-key')).resolves.toMatchObject({ nextCursor: cursor });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: { resource: 'members', count: 0, nextCursor: null } }), { status: 200 }));
    await expect(syncPatreon('connection-1', 'members', null, 'synthetic-key')).resolves.toMatchObject({ nextCursor: null });
  });

  it('loads the redacted Patreon status contract for a selected connection', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: { connection, counts: { campaigns: 1, members: 2, posts: 3 }, sync: [], lastWebhook: null, deniedActions: ['publish'] } }), { status: 200 }));
    await expect(getPatreonStatus('connection-1')).resolves.toMatchObject({ counts: { campaigns: 1, members: 2, posts: 3 }, hasWebhook: false });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('connectionId=connection-1');
  });

  it('rejects Patreon status for a different connection', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: {
      connection: { ...connection, id: 'synthetic-other-connection' },
      counts: { campaigns: 1, members: 2, posts: 3 }, sync: [], lastWebhook: null,
    } }), { status: 200 }));
    await expect(getPatreonStatus('connection-1')).rejects.toThrow('response shape: Patreon status connection does not match request');
  });

  it('loads normalized records and retries sync with an idempotency key', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'row-1', providerPostId: 'post-12345678', title: 'Welcome', isPublic: true, syncedAt: 'safe-date' }], meta: { bounded: true, limit: 100 } }), { status: 200 }));
    await expect(getPatreonData('connection-1', 'posts')).resolves.toMatchObject([{ title: 'Welcome', isPublic: true }]);

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: { resource: 'posts', count: 1, nextCursor: 'cursor-2', replay: false } }), { status: 200 }));
    await expect(syncPatreon('connection-1', 'posts', 'cursor-1', 'patreon-sync-intent')).resolves.toMatchObject({ count: 1, nextCursor: 'cursor-2' });
    const [, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect((init.headers as Headers).get('Idempotency-Key')).toBe('patreon-sync-intent');
    expect(JSON.parse(String(init.body))).toEqual({ resource: 'posts', cursor: 'cursor-1' });
  });

  it('rejects malformed provider records and unsupported resource states', () => {
    expect(() => parseMobilePatreonRecord({ id: 'row-1' }, 'posts')).not.toThrow();
    expect(() => parseMobilePatreonStatus({ connection: { ...connection, platform: 'instagram' }, counts: {}, sync: [] })).toThrow('expected Patreon connection');
  });
});

describe('mobile F-87 consent endpoints', () => {
  const fetchMock = vi.fn();
  const record = {
    id: 'consent-1', modelId: 'model-1', platform: 'instagram', docKind: '2257',
    granted: true, grantedAt: '2026-01-01T00:00:00.000Z', expiresAt: null, revokedAt: null,
    validFrom: '2026-01-01', validTo: null, hasDocument: true,
    subjectRef: 'private-subject-reference', sha256: 'private-digest',
    documentCiphertext: 'private-ciphertext', blobRef: 'private-blob-reference',
  };

  beforeEach(() => {
    fetchMock.mockReset();
    clearStoredCookie();
    vi.stubGlobal('fetch', fetchMock);
  });

  it('projects only bounded consent metadata and discards subject identifiers and document material', () => {
    const parsed = parseMobileConsentRecord(record);
    expect(parsed).toMatchObject({ id: 'consent-1', docKind: '2257', hasDocument: true, validFrom: '2026-01-01' });
    expect(parsed).not.toHaveProperty('subjectRef');
    expect(parsed).not.toHaveProperty('sha256');
    expect(JSON.stringify(parsed)).not.toContain('private-');
  });

  it.each([
    { validFrom: '2026-02-30' },
    { validTo: '2026-13-01' },
    { validTo: '2025-02-29' },
  ])('rejects an impossible consent calendar date: %j', dates => {
    expect(() => parseMobileConsentRecord({ ...record, ...dates })).toThrow('response shape: consent');
  });

  it('accepts a real leap day in consent dates', () => {
    expect(parseMobileConsentRecord({ ...record, validFrom: '2024-02-29', validTo: '2024-02-29' }))
      .toMatchObject({ validFrom: '2024-02-29', validTo: '2024-02-29' });
  });

  it('rejects an unparseable expiry rather than treating consent as current', () => {
    for (const expiresAt of ['', 'not-a-timestamp']) {
      expect(() => parseMobileConsentRecord({ ...record, expiresAt })).toThrow('consent expiresAt');
    }
    expect(parseMobileConsentRecord({ ...record, expiresAt: '2026-12-31T23:59:59.999Z' }).expiresAt)
      .toBe('2026-12-31T23:59:59.999Z');
    expect(parseMobileConsentRecord({ ...record, expiresAt: null }).expiresAt).toBeNull();
  });

  it('propagates an invalid expiry from the consent records endpoint', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      data: [{ ...record, expiresAt: 'not-a-timestamp' }],
    }), { status: 200 }));
    await expect(getConsentRecords('synthetic-model')).rejects.toThrow('consent expiresAt');
  });

  it('rejects incomplete grant state and normalizes the publish preflight shape', () => {
    expect(() => parseMobileConsentRecord({ ...record, hasDocument: 'yes' })).toThrow('grant/document state');
    expect(parseMobileConsentStatus({ platform: 'instagram', ok: false, missing: ['2257', 'platform_consent:instagram'] }))
      .toEqual({ platform: 'instagram', ok: false, missing: ['2257', 'platform_consent:instagram'] });
    expect(() => parseMobileConsentStatus({ platform: 'instagram', ok: false, missing: [1] })).toThrow('status fields');
  });

  it('rejects consent status responses for a different or missing platform', async () => {
    for (const data of [
      { platform: 'instagram', ok: true, missing: [] },
      { ok: true, missing: [] },
    ]) {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data }), { status: 200 }));
      await expect(getConsentStatus('synthetic-model', 'reddit')).rejects.toThrow('consent status platform');
    }
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      data: { platform: 'reddit', ok: true, missing: [] },
    }), { status: 200 }));
    await expect(getConsentStatus('synthetic-model', 'reddit')).resolves.toEqual({ platform: 'reddit', ok: true, missing: [] });
  });

  it('rejects consent eligibility that contradicts the missing-document list', () => {
    for (const value of [
      { platform: 'reddit', ok: true, missing: ['model_release'] },
      { platform: 'reddit', ok: false, missing: [] },
    ]) expect(() => parseMobileConsentStatus(value)).toThrow('inconsistent consent status');
    expect(parseMobileConsentStatus({ platform: 'reddit', ok: true, missing: [] }).ok).toBe(true);
    expect(parseMobileConsentStatus({ platform: 'reddit', ok: false, missing: ['model_release'] }).ok).toBe(false);
  });

  it('loads model-scoped records and asks the server for the authoritative platform status', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [record], meta: { total: 1 } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { platform: 'reddit', ok: false, missing: ['model_release'] } }), { status: 200 }));
    await expect(getConsentRecords('model/one')).resolves.toMatchObject([{ id: 'consent-1', platform: 'instagram' }]);
    await expect(getConsentStatus('model/one', 'reddit')).resolves.toEqual({ platform: 'reddit', ok: false, missing: ['model_release'] });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/models/model%2Fone/consent-records');
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/models/model%2Fone/consent-status?platform=reddit');
  });
});
