import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView, initialWindowMetrics } from 'react-native-safe-area-context';

import { restoreSession, type SessionUser } from './src/api/auth';
import { getUiLocale } from './src/api/endpoints';
import DashboardScreen from './src/screens/DashboardScreen';
import { createLocaleIntentOwner, invalidateLocaleIntentOwner } from './src/screens/locale-save-intent';
import LoginScreen from './src/screens/LoginScreen';
import RelayScreen from './src/screens/RelayScreen';
import PatreonScreen from './src/screens/PatreonScreen';
import ConsentScreen from './src/screens/ConsentScreen';
import BrandMark from './src/components/BrandMark';
import { palette } from './src/theme';
import { CATALOGS, LocaleCatalog, type SupportedLocale } from '@axiom/core';
import { deviceUiLocale } from './src/device-ui-locale';

type Tab = 'dashboard' | 'relay' | 'patreon' | 'consent';

const TABS: Array<{ key: Tab; labelKey: string; icon: string }> = [
  { key: 'dashboard', labelKey: 'mobile.studioTab', icon: '◇' },
  { key: 'relay', labelKey: 'mobile.relayTitle', icon: '✦' },
  { key: 'patreon', labelKey: 'mobile.communityTab', icon: '◎' },
  { key: 'consent', labelKey: 'mobile.consentTab', icon: '▤' },
];
const localeCatalog = new LocaleCatalog(CATALOGS);

export default function App() {
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <SafeAreaView style={styles.root} edges={['top', 'right', 'bottom', 'left']}>
        <AppContent />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function AppContent() {
  const [restoring, setRestoring] = useState(true);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [tab, setTab] = useState<Tab>('dashboard');
  const [locale, setLocale] = useState<SupportedLocale>(deviceUiLocale);
  const [localeOwner, setLocaleOwner] = useState(() => createLocaleIntentOwner<SupportedLocale>());

  useEffect(() => {
    let mounted = true;
    void restoreSession()
      .then((session) => {
        if (!mounted) return;
        setUser(session?.user ?? null);
        void getUiLocale().then((snapshot) => {
          if (mounted && localeOwner.active !== false && !localeOwner.current && !localeOwner.confirmedSnapshot) {
            localeOwner.confirmedSnapshot = snapshot;
            localeOwner.listeners?.forEach(listener => listener());
            setLocale(snapshot.locale);
          }
        }).catch(() => undefined);
      })
      .finally(() => {
        if (mounted) setRestoring(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  function handleAuthed(nextUser: SessionUser) {
    invalidateLocaleIntentOwner(localeOwner);
    const nextOwner = createLocaleIntentOwner<SupportedLocale>();
    setLocaleOwner(nextOwner);
    setLocale(deviceUiLocale());
    void getUiLocale().then((snapshot) => {
      if (nextOwner.active !== false && !nextOwner.current && !nextOwner.confirmedSnapshot) {
        nextOwner.confirmedSnapshot = snapshot;
        nextOwner.listeners?.forEach(listener => listener());
        setLocale(snapshot.locale);
      }
    }).catch(() => undefined);
    setUser(nextUser);
    setTab('dashboard');
  }

  function handleSignOut() {
    invalidateLocaleIntentOwner(localeOwner);
    setLocaleOwner(createLocaleIntentOwner<SupportedLocale>());
    setLocale(deviceUiLocale());
    setUser(null);
    setTab('dashboard');
  }

  if (restoring) {
    return (
      <View style={styles.restoreScreen}>
        <ActivityIndicator color={palette.roseBright} />
        <Text style={styles.restoreText}>{localeCatalog.t(locale, 'mobile.restoringSession')}</Text>
      </View>
    );
  }

  if (user === null) return <LoginScreen onAuthed={handleAuthed} />;

  return (
    <View style={styles.root}>
      <View style={styles.brandBar}>
        <BrandMark />
        <View>
          <Text style={styles.brand}>FanThynks</Text>
          <Text style={styles.brandDetail}>{localeCatalog.t(locale, 'mobile.brandDetail')}</Text>
        </View>
        <View style={styles.privatePill}>
          <View style={styles.liveDot} />
          <Text style={styles.privateText}>{localeCatalog.t(locale, 'mobile.privateBadge')}</Text>
        </View>
      </View>
      <View style={styles.body}>
        {tab === 'dashboard' ? (
          <DashboardScreen user={user} onSignOut={handleSignOut} onLocaleChange={setLocale} localeOwner={localeOwner} />
        ) : tab === 'patreon' ? (
          <PatreonScreen user={user} />
        ) : tab === 'consent' ? (
          <ConsentScreen user={user} />
        ) : (
          <RelayScreen locale={locale} />
        )}
      </View>
      <View style={styles.tabBar} accessibilityRole="tablist">
        {TABS.map((item) => {
          const active = tab === item.key;
          return (
            <Pressable
              key={item.key}
              style={[styles.tab, active && styles.tabActive]}
              onPress={() => setTab(item.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
            >
              <Text style={[styles.tabIcon, active && styles.tabIconActive]}>{item.icon}</Text>
              <Text style={[styles.tabText, active && styles.tabTextActive]}>{localeCatalog.t(locale, item.labelKey)}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.canvas },
  restoreScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    backgroundColor: palette.canvas,
  },
  restoreText: { color: palette.muted, fontSize: 13 },
  brandBar: {
    minHeight: 70,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingTop: 8,
    borderBottomWidth: 1,
    borderBottomColor: palette.lineSoft,
    backgroundColor: palette.canvasSoft,
  },
  brand: { color: palette.text, fontSize: 14, fontWeight: '800', letterSpacing: 2.3 },
  brandDetail: {
    color: palette.faint,
    fontSize: 8,
    fontWeight: '700',
    letterSpacing: 1,
    marginTop: 2,
  },
  privatePill: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: 1,
    borderColor: palette.line,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  liveDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: palette.success },
  privateText: { color: palette.muted, fontSize: 8, fontWeight: '800', letterSpacing: 1 },
  body: { flex: 1 },
  tabBar: {
    minHeight: 72,
    flexDirection: 'row',
    backgroundColor: palette.canvasSoft,
    borderTopWidth: 1,
    borderTopColor: palette.lineSoft,
    paddingHorizontal: 16,
    paddingTop: 7,
    paddingBottom: 8,
  },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 14, gap: 2 },
  tabActive: { backgroundColor: palette.panelRaised },
  tabIcon: { color: palette.faint, fontSize: 17 },
  tabIconActive: { color: palette.roseBright },
  tabText: { color: palette.faint, fontSize: 10, fontWeight: '700', letterSpacing: 0.4 },
  tabTextActive: { color: palette.text },
});
