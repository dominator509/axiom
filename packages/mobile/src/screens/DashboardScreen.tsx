import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';

import { signOut, type SessionUser } from '../api/auth';
import { createIdempotencyKey } from '../api/client';
import { DASHBOARD_LOAD_ERROR, loadDashboard } from '../api/dashboard';
import {
  generateDigest,
  patchViralSharing,
  patchUiLocale,
  type CrashReport,
  type DigestCard,
  type OrgSettings,
  type UiLocaleSnapshot,
} from '../api/endpoints';
import LocaleSelector from '../components/LocaleSelector';
import { beginLocaleIntent, finishLocaleIntent, subscribeLocaleIntent, localeIntentView, type LocaleIntent, type LocaleIntentRef } from './locale-save-intent';
import { CATALOGS, LocaleCatalog, formatDate, formatNumber, type SupportedLocale } from '@axiom/core';
import { palette, surfaceShadow } from '../theme';

/** The product contract renders relay/digest timestamps in UTC; the calendar
 * format follows the selected interface locale. */
const UTC_DATE_TIME: Intl.DateTimeFormatOptions = { timeZone: 'UTC' };

interface DashboardScreenProps {
  user: SessionUser;
  onSignOut: () => void;
  onLocaleChange?: (locale: SupportedLocale) => void;
  localeOwner?: LocaleIntentRef<SupportedLocale>;
}

interface DashboardState {
  settings: OrgSettings | null;
  uiLocale: UiLocaleSnapshot | null;
  digests: DigestCard[] | null;
  crashReports: CrashReport[] | null;
  loading: boolean;
  error: string | null;
  actionMessage: string | null;
  togglingViral: boolean;
  generating: boolean;
  savingLocale: boolean;
  pendingLocale: SupportedLocale | null;
}

export interface DashboardViewProps {
  user: SessionUser;
  settings: OrgSettings | null;
  uiLocale: UiLocaleSnapshot | null;
  digests: DigestCard[] | null;
  crashReports: CrashReport[] | null;
  loading: boolean;
  error: string | null;
  actionMessage: string | null;
  togglingViral: boolean;
  generating: boolean;
  savingLocale: boolean;
  pendingLocale?: SupportedLocale | null;
  onToggleViralSharing: (next: boolean) => void;
  onSaveLocale: (locale: SupportedLocale) => void;
  onGenerateDigest: () => void;
  onSignOut: () => void;
}

/**
 * The real mounted dashboard surface. Every visible string and date renders
 * through the persisted interface locale; creator/provider-authored content is
 * never translated. Exported so the screen's own behaviour can be tested.
 */
export function DashboardView({
  user,
  settings,
  uiLocale,
  digests,
  crashReports,
  loading,
  error,
  actionMessage,
  togglingViral,
  generating,
  savingLocale,
  pendingLocale = null,
  onToggleViralSharing,
  onSaveLocale,
  onGenerateDigest,
  onSignOut,
}: DashboardViewProps) {
  const localeCatalog = useMemo(() => new LocaleCatalog(CATALOGS), []);
  const locale = uiLocale?.locale ?? 'en';
  const t = useCallback((key: string, values?: Record<string, string | number>) => localeCatalog.t(locale, key, values), [locale, localeCatalog]);
  const dateTime = useCallback(
    (value: string | number | Date) => {
      const date = new Date(value);
      return Number.isNaN(date.valueOf())
        ? t('relay.card.dateUnavailable')
        : formatDate(date, locale, UTC_DATE_TIME);
    },
    [locale, t],
  );
  const count = useCallback((value: number) => formatNumber(value, locale), [locale]);

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={palette.rose} />
        <Text style={styles.muted}>{t('mobile.loadingDashboard')}</Text>
      </View>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.headerRow}>
        <View style={styles.headerText}>
          <Text style={styles.eyebrow}>{t('mobile.studioOverview')}</Text>
          <Text style={styles.title}>{t('mobile.greeting', { name: user.email.split('@')[0] })}</Text>
          <Text style={styles.muted}>{t('mobile.privateWorkspace')}</Text>
        </View>
        <Pressable style={styles.signOutButton} onPress={onSignOut}
          accessibilityRole="button" accessibilityLabel={t('mobile.signOut')}>
          <Text style={styles.signOutText}>{t('mobile.signOut')}</Text>
        </Pressable>
      </View>

      {error ? <Text style={styles.error} accessibilityRole="alert">{error === DASHBOARD_LOAD_ERROR ? t(DASHBOARD_LOAD_ERROR) : error}</Text> : null}
      {actionMessage ? <Text style={styles.actionMessage} accessibilityLiveRegion="polite">{actionMessage}</Text> : null}

      {/* Org settings */}
      {user.role === 'owner' ? <>
      <Text style={styles.sectionTitle}>{t('mobile.orgSettings')}</Text>
      <View style={styles.card}>
        {settings ? (
          <>
            <View style={styles.row}>
              <View style={styles.rowText}>
                <Text style={styles.rowLabel}>{t('mobile.viralSharing')}</Text>
                <Text style={styles.rowHint}>{t('mobile.viralSharingHint')}</Text>
              </View>
              {togglingViral ? (
                <ActivityIndicator color={palette.rose} />
              ) : (
                <Switch
                  value={settings.viralSharing}
                  onValueChange={onToggleViralSharing}
                  trackColor={{ true: palette.rose, false: palette.line }}
                  thumbColor={palette.text}
                  accessibilityLabel={t('mobile.viralSharing')}
                />
              )}
            </View>
            <View style={styles.divider} />
            <View style={styles.row}>
              <View style={styles.rowText}>
                <Text style={styles.rowLabel}>{t('mobile.publishingEnabled')}</Text>
                <Text style={styles.rowHint}>{t('mobile.publishingHint')}</Text>
              </View>
              <Text style={settings.publishingEnabled ? styles.badgeOn : styles.badgeOff}>
                {settings.publishingEnabled ? t('mobile.on') : t('mobile.off')}
              </Text>
            </View>
          </>
        ) : (
          <Text style={styles.muted}>{t('mobile.noOrgSettings')}</Text>
        )}
      </View>
      </> : null}

      {uiLocale ? (
        <>
          <Text style={styles.sectionTitle}>{t('mobile.language')}</Text>
          <LocaleSelector snapshot={uiLocale} saving={savingLocale} pendingLocale={pendingLocale} onSave={onSaveLocale} />
        </>
      ) : null}

      {/* Weekly digests */}
      {digests !== null ? <>
      <View style={styles.sectionRow}>
        <Text style={styles.sectionTitle}>{t('mobile.weeklyDigests')}</Text>
        <Pressable
          style={[styles.smallButton, generating && styles.buttonDisabled]}
          onPress={onGenerateDigest}
          disabled={generating}
          accessibilityRole="button"
          accessibilityLabel={t('mobile.generate')}
          accessibilityState={{ disabled: generating, busy: generating }}
          aria-busy={generating}
        >
          {generating ? (
            <ActivityIndicator color={palette.roseInk} size="small" />
          ) : (
            <Text style={styles.smallButtonText}>{t('mobile.generate')}</Text>
          )}
        </Pressable>
      </View>
      <View style={styles.card}>
        {digests.length === 0 ? (
          <Text style={styles.muted}>{t('mobile.digestEmpty')}</Text>
        ) : (
          digests.map((digest) => (
            <View key={digest.id} style={styles.listItem}>
              <Text style={styles.itemTitle}>{digest.title || t('mobile.untitledDigest')}</Text>
              {digest.description ? (
                <Text style={styles.itemSubtitle}>{digest.description}</Text>
              ) : null}
              <Text style={styles.itemMeta}>
                {dateTime(digest.createdAt)} ·{' '}
                {digest.channel ?? t('mobile.unknownChannel')} ·{' '}
                {digest.externalDelivery === 'not-attempted' ? t('mobile.storedOnly') : digest.externalDelivery === 'attempted' ? t('mobile.dispatchAttempted') : t('mobile.outcomeUnknown')}
              </Text>
            </View>
          ))
        )}
      </View>

      </> : null}

      {/* Crash reports */}
      {crashReports !== null ? <>
      <Text style={styles.sectionTitle}>{t('mobile.crashReports')}</Text>
      <View style={styles.card}>
        {crashReports.length === 0 ? (
          <Text style={styles.muted}>{t('mobile.noCrashes')}</Text>
        ) : (
          crashReports.map((report) => (
            <View key={report.id} style={styles.listItem}>
              <View style={styles.row}>
                <Text style={styles.itemTitle}>{report.service}</Text>
                <Text style={styles.badgeOff}>{report.status}</Text>
              </View>
              <Text style={styles.itemSubtitle}>{report.message || t('mobile.noMessage')}</Text>
              <Text style={styles.itemMeta}>
                {t('mobile.crashCount', { count: count(report.count) })} · {t('mobile.lastSeen', { value: dateTime(report.lastSeen) })}
              </Text>
            </View>
          ))
        )}
      </View>
      </> : null}
    </ScrollView>
  );
}

/**
 * Org settings (viral-sharing toggle, publishing), weekly digest cards and
 * crash reports — all fetched from the BFF /api/v1/* with the session cookie.
 */
export default function DashboardScreen({ user, onSignOut, onLocaleChange, localeOwner }: DashboardScreenProps) {
  const [state, setState] = useState<DashboardState>({
    settings: null,
    uiLocale: localeOwner?.confirmedSnapshot ?? null,
    digests: [],
    crashReports: [],
    loading: true,
    error: null,
    actionMessage: null,
    togglingViral: false,
    generating: false,
    savingLocale: localeOwner?.current?.inFlight ?? false,
    pendingLocale: localeOwner?.current?.locale ?? null,
  });
  const localLocaleIntent = useRef<LocaleIntent<SupportedLocale> | null>(null);
  const localeIntent: LocaleIntentRef<SupportedLocale> = localeOwner ?? localLocaleIntent;
  useEffect(() => subscribeLocaleIntent(localeIntent, () => {
    setState(prev => {
      const view = localeIntentView(localeIntent, prev.uiLocale);
      return prev.pendingLocale === view.pendingLocale && prev.savingLocale === view.savingLocale && prev.uiLocale === view.uiLocale
        ? prev : { ...prev, ...view };
    });
  }), [localeIntent]);
  const locale = state.uiLocale?.locale ?? 'en';
  const localeCatalog = useMemo(() => new LocaleCatalog(CATALOGS), []);
  const t = useCallback((key: string, values?: Record<string, string | number>) => localeCatalog.t(locale, key, values), [locale, localeCatalog]);

  const dashboardLoadGeneration = useRef(0);
  useEffect(() => () => { dashboardLoadGeneration.current += 1; }, []);

  const loadAll = useCallback(async () => {
    const generation = ++dashboardLoadGeneration.current;
    const confirmedAtStart = localeIntent.confirmedSnapshot;
    const intentAtStart = localeIntent.current;
    setState((prev) => ({ ...prev, loading: true, error: null }));
    const loaded = await loadDashboard(user.role);
    if (localeIntent.active === false || dashboardLoadGeneration.current !== generation) return;
    const canAdoptLocale = !intentAtStart && !localeIntent.current
      && localeIntent.confirmedSnapshot === confirmedAtStart && loaded.uiLocale !== null;
    if (canAdoptLocale && loaded.uiLocale) {
      localeIntent.confirmedSnapshot = loaded.uiLocale;
      onLocaleChange?.(loaded.uiLocale.locale);
    }
    setState((prev) => ({
      ...prev, ...loaded,
      uiLocale: !canAdoptLocale && (loaded.uiLocale === null || intentAtStart || localeIntent.current || localeIntent.confirmedSnapshot !== confirmedAtStart)
        ? localeIntent.confirmedSnapshot ?? prev.uiLocale ?? loaded.uiLocale : loaded.uiLocale,
      loading: false,
    }));
  }, [user.role, localeIntent, onLocaleChange]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleToggleViralSharing(next: boolean) {
    if (state.togglingViral) return;
    setState((prev) => ({ ...prev, togglingViral: true, actionMessage: null, error: null }));
    try {
      const updated = await patchViralSharing(next);
      setState((prev) => ({
        ...prev,
        settings: updated,
        actionMessage: `${t('mobile.viralSharing')} ${updated.viralSharing ? t('mobile.on') : t('mobile.off')}`,
      }));
    } catch {
      setState((prev) => ({
        ...prev,
        error: t('mobile.viralUpdateUnconfirmed'),
      }));
    } finally {
      setState((prev) => ({ ...prev, togglingViral: false }));
    }
  }

  async function handleSaveLocale(locale: SupportedLocale) {
    const intent = beginLocaleIntent(localeIntent, locale, createIdempotencyKey);
    if (!intent) return;
    setState((prev) => ({ ...prev, savingLocale: true, pendingLocale: locale, actionMessage: null, error: null }));
    try {
      const updated = await patchUiLocale(locale, 'user', intent.key);
      if (updated.locale !== locale || updated.userLocale !== locale) throw new Error('unconfirmed language preference');
      if (!finishLocaleIntent(localeIntent, intent, true, updated)) return;
      onLocaleChange?.(updated.locale);
      setState((prev) => ({ ...prev, uiLocale: updated, savingLocale: false, pendingLocale: null, actionMessage: localeCatalog.t(updated.locale, 'mobile.languageSaved', { locale: updated.locale }) }));
    } catch {
      if (!finishLocaleIntent(localeIntent, intent, false)) return;
      setState((prev) => ({ ...prev, savingLocale: false, pendingLocale: intent.locale, error: localeCatalog.t(prev.uiLocale?.locale ?? 'en', 'settings.localeSaveUnconfirmed') }));
    }
  }

  async function handleGenerateDigest() {
    if (state.generating) return;
    setState((prev) => ({ ...prev, generating: true, actionMessage: null, error: null }));
    let accepted = false;
    try {
      const result = await generateDigest();
      accepted = true;
      setState((prev) => ({
        ...prev,
        actionMessage: t('mobile.digestEnqueued', { jobId: result.jobId }),
      }));
      await loadAll();
    } catch {
      setState((prev) => ({
        ...prev,
        error: t(accepted ? 'mobile.digestRefreshFailed' : 'mobile.digestRequestUnconfirmed'),
      }));
    } finally {
      setState((prev) => ({ ...prev, generating: false }));
    }
  }

  async function handleSignOut() {
    try {
      await signOut();
    } finally {
      onSignOut();
    }
  }

  return (
    <DashboardView
      user={user}
      settings={state.settings}
      uiLocale={state.uiLocale}
      digests={state.digests}
      crashReports={state.crashReports}
      loading={state.loading}
      error={state.error}
      actionMessage={state.actionMessage}
      togglingViral={state.togglingViral}
      generating={state.generating}
      savingLocale={state.savingLocale}
      pendingLocale={state.pendingLocale}
      onToggleViralSharing={(next) => void handleToggleViralSharing(next)}
      onSaveLocale={(nextLocale) => void handleSaveLocale(nextLocale)}
      onGenerateDigest={() => void handleGenerateDigest()}
      onSignOut={() => void handleSignOut()}
    />
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: palette.canvas },
  content: { padding: 18, paddingBottom: 48 },
  centered: {
    flex: 1,
    backgroundColor: palette.canvas,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 7,
    marginBottom: 22,
    gap: 12,
  },
  headerText: { flex: 1, minWidth: 0 },
  eyebrow: {
    color: palette.roseBright,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1.4,
    marginBottom: 5,
  },
  title: { color: palette.text, fontSize: 28, fontWeight: '700', letterSpacing: -0.6 },
  muted: { color: palette.muted, fontSize: 12, marginTop: 3 },
  error: {
    color: palette.danger,
    fontSize: 12,
    marginBottom: 10,
    backgroundColor: palette.dangerDeep,
    borderRadius: 10,
    padding: 11,
    overflow: 'hidden',
  },
  actionMessage: {
    color: palette.success,
    fontSize: 12,
    marginBottom: 10,
    backgroundColor: palette.successDeep,
    borderRadius: 10,
    padding: 11,
    overflow: 'hidden',
  },
  sectionTitle: {
    color: palette.textSoft,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.7,
    marginTop: 21,
    marginBottom: 10,
  },
  sectionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 21,
    marginBottom: 10,
  },
  card: {
    backgroundColor: palette.panel,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.lineSoft,
    padding: 17,
    marginBottom: 6,
    ...surfaceShadow,
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  rowText: { flex: 1 },
  rowLabel: { color: palette.text, fontSize: 14, fontWeight: '600' },
  rowHint: { color: palette.muted, fontSize: 11, lineHeight: 16, marginTop: 3 },
  divider: { height: 1, backgroundColor: palette.lineSoft, marginVertical: 15 },
  badgeOn: {
    color: palette.success,
    fontSize: 10,
    fontWeight: '700',
    backgroundColor: palette.successDeep,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    overflow: 'hidden',
  },
  badgeOff: {
    color: palette.warning,
    fontSize: 10,
    fontWeight: '700',
    backgroundColor: palette.warningDeep,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    overflow: 'hidden',
  },
  listItem: {
    borderBottomWidth: 1,
    borderBottomColor: palette.lineSoft,
    paddingVertical: 13,
  },
  itemTitle: { color: palette.text, fontSize: 14, fontWeight: '600' },
  itemSubtitle: { color: palette.textSoft, fontSize: 12, lineHeight: 17, marginTop: 3 },
  itemMeta: { color: palette.faint, fontSize: 10, marginTop: 6 },
  signOutButton: {
    flexShrink: 0,
    borderWidth: 1,
    borderColor: palette.line,
    borderRadius: 11,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  signOutText: { color: palette.muted, fontSize: 11, fontWeight: '600' },
  smallButton: {
    backgroundColor: palette.rose,
    borderRadius: 10,
    paddingHorizontal: 13,
    paddingVertical: 8,
  },
  smallButtonText: { color: palette.roseInk, fontSize: 11, fontWeight: '800' },
  buttonDisabled: { opacity: 0.5 },
});
