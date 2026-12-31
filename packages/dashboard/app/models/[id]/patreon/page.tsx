import Link from 'next/link';
import { PLATFORM_IDS } from '@axiom/core';
import PatreonManager from '@/components/PatreonManager';
import { api, getSession } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';

export const dynamic = 'force-dynamic';

const socialPlatforms = new Set<string>([...PLATFORM_IDS, 'patreon']);
const connectionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const nonblank = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

export default async function PatreonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  const { t } = await getServerLocale();
  const canManage = ['owner', 'manager', 'operator'].includes(session?.user?.role ?? '');
  let patreon: Awaited<ReturnType<typeof api.social.list>>['data'][number] | undefined;
  let accountsUnavailable = false;
  try {
    const { data: accounts } = await api.social.list(id);
    if (!Array.isArray(accounts) || accounts.some(account =>
      !account || typeof account !== 'object' || !socialPlatforms.has(account.platform) ||
      (account.platform === 'patreon' && (
        !nonblank(account.id) || !connectionIdPattern.test(account.id) || account.modelId !== id ||
        !nonblank(account.displayName) || !nonblank(account.status)
      ))
    )) accountsUnavailable = true;
    else patreon = accounts.find(account => account.platform === 'patreon');
  } catch {
    accountsUnavailable = true;
  }
  const modelPath = `/models/${encodeURIComponent(id)}`;

  return (
    <div className="page-stack">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div><h1>{t('patreon.title')}</h1><p className="subtle">{t('patreon.description')}</p></div>
        <Link className="btn secondary" href={`${modelPath}/network`}>{t('patreon.backToNetwork')}</Link>
      </div>
      {accountsUnavailable ? <section className="card stack" role="alert">
        <p>{t('network.accountsLoadFailed')}</p>
        <a className="btn secondary" href={`${modelPath}/patreon`}>{t('action.retry')}</a>
      </section> : !patreon ? <section className="card stack">
        <h2>{t('patreon.connectTitle')}</h2>
        <p>{t('patreon.scopeDescription')}</p>
        {canManage ? <a className="btn" href={`/api/v1/connectors/patreon/authorize?modelId=${encodeURIComponent(id)}`}>{t('patreon.connectAction')}</a> : <p className="subtle">{t('patreon.connectRequiresRole')}</p>}
      </section> : <section className="card stack">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}><h2>{patreon.displayName}</h2><span className="badge good">{patreon.status}</span></div>
        <PatreonManager connectionId={patreon.id} />
      </section>}
    </div>
  );
}
