import type { Metadata } from 'next';
import LoginForm from '@/components/LoginForm';
import LocaleProvider from '@/components/LocaleProvider';
import BrandMark, { BrandWordmark } from '@/components/BrandMark';
import { CATALOGS, LocaleCatalog } from '@axiom/core';
import { getPublicBrand } from '@/lib/brand';
import { brandCopy } from '@/lib/brand-copy';
import { getRequestLocale } from '@/lib/request-locale';

export async function generateMetadata(): Promise<Metadata> {
  const [brand, locale] = await Promise.all([getPublicBrand(), getRequestLocale()]);
  const t = brandCopy(new LocaleCatalog(CATALOGS), locale, brand);
  return { title: { absolute: t('auth.signIn') + ' · ' + brand.name } };
}

export default async function LoginPage({ searchParams }: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const brand = await getPublicBrand();
  const rawReferral = query?.affiliate_ref;
  const affiliateRef = typeof rawReferral === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(rawReferral)
    ? rawReferral
    : undefined;
  const locale = await getRequestLocale();
  const copy = new LocaleCatalog(CATALOGS);
  const t = brandCopy(copy, locale, brand);

  return (
    <LocaleProvider initialLocale={locale} brand={brand}>
    <div className="login-page">
      <section className="login-story" aria-label={t('auth.introduction')}>
        <div className="brand login-brand">
          <BrandMark />
          <span className="brand-copy">
            <BrandWordmark name={brand.name} />
            <small>{t('brand.creatorIntelligence')}</small>
          </span>
        </div>
        <div className="login-story-copy">
          <p className="eyebrow">{t('auth.privateCreatorOs')}</p>
          <h1>
            {t('auth.runWorld')}
            <br />
            <em>{t('auth.beautifully')}</em>
          </h1>
          <p>{t('auth.description')}</p>
        </div>
        <div className="trust-row">
          <span>{t('auth.privateByDesign')}</span>
          <span>{t('auth.selfHosted')}</span>
          <span>{t('auth.alwaysInControl')}</span>
        </div>
      </section>
      <section className="login-panel">
        <div className="login-card">
          <p className="eyebrow">{t('auth.welcomeBack')}</p>
          <h2>{t('auth.enterStudio')}</h2>
          <p className="subtle">{t('auth.signInContinue')}</p>
          <LoginForm allowSignup={process.env.AXIOM_ENABLE_LOCAL_SIGNUP === '1'} affiliateRef={affiliateRef} />
          <p className="login-footnote">{t('auth.protected')}</p>
        </div>
      </section>
    </div>
    </LocaleProvider>
  );
}
