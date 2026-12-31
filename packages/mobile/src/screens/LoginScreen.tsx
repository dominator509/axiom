import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { signIn, type SessionUser } from '../api/auth';
import { getUiLocale } from '../api/endpoints';
import { CATALOGS, LocaleCatalog, type SupportedLocale } from '@axiom/core';
import { palette, surfaceShadow } from '../theme';
import { deviceUiLocale } from '../device-ui-locale';

interface LoginScreenProps {
  onAuthed: (user: SessionUser) => void;
}

export interface LoginViewProps {
  locale: SupportedLocale;
  email: string;
  password: string;
  busy: boolean;
  error: string | null;
  canSubmit: boolean;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onSubmit: () => void;
}

export default function LoginScreen({ onAuthed }: LoginScreenProps) {
  const [locale, setLocale] = useState<SupportedLocale>(deviceUiLocale);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const submitInFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getUiLocale().then(snapshot => setLocale(snapshot.locale)).catch(() => undefined);
  }, []);

  async function handleSubmit() {
    if (busy || submitInFlight.current) return;
    submitInFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await signIn(email.trim(), password);
      onAuthed(result.user);
    } catch {
      setError(new LocaleCatalog(CATALOGS).t(locale, 'auth.signInFailed'));
    } finally {
      submitInFlight.current = false;
      setBusy(false);
    }
  }

  const canSubmit = email.trim().length > 0 && password.length > 0 && !busy;

  return (
    <LoginView
      locale={locale}
      email={email}
      password={password}
      busy={busy}
      error={error}
      canSubmit={canSubmit}
      onEmailChange={setEmail}
      onPasswordChange={setPassword}
      onSubmit={() => void handleSubmit()}
    />
  );
}

export function LoginView({
  locale,
  email,
  password,
  busy,
  error,
  canSubmit,
  onEmailChange,
  onPasswordChange,
  onSubmit,
}: LoginViewProps) {
  const localeCatalog = useMemo(() => new LocaleCatalog(CATALOGS), []);
  const t = useCallback(
    (key: string, values?: Record<string, string | number>) => localeCatalog.t(locale, key, values),
    [locale, localeCatalog],
  );

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View pointerEvents="none" style={styles.orbOne} />
      <View pointerEvents="none" style={styles.orbTwo} />
      <View style={styles.intro}>
        <View style={styles.brandMark}>
          <Text style={styles.brandLetter}>A</Text>
        </View>
        <Text style={styles.logo}>FanThynks</Text>
        <Text style={styles.kicker}>{t('auth.privateCreatorOs')}</Text>
        <Text style={styles.promise}>{t('auth.runWorld')}{`\n`}{t('auth.beautifully')}</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.welcome}>{t('auth.welcomeBack')}</Text>
        <Text style={styles.subtitle}>{t('auth.signInContinue')}</Text>

        <Text style={styles.label}>{t('auth.email')}</Text>
        <TextInput
          style={styles.input}
          value={email}
          onChangeText={onEmailChange}
          placeholder={t('auth.emailPlaceholder')}
          placeholderTextColor={palette.faint}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="emailAddress"
          accessibilityLabel={t('auth.email')}
        />

        <Text style={styles.label}>{t('auth.password')}</Text>
        <TextInput
          style={styles.input}
          value={password}
          onChangeText={onPasswordChange}
          placeholder="••••••••"
          placeholderTextColor={palette.faint}
          secureTextEntry
          textContentType="password"
          accessibilityLabel={t('auth.password')}
          onSubmitEditing={() => {
            if (canSubmit) onSubmit();
          }}
        />

        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <Pressable
          style={({ pressed }) => [
            styles.button,
            !canSubmit && styles.buttonDisabled,
            pressed && canSubmit && styles.buttonPressed,
          ]}
          onPress={onSubmit}
          disabled={!canSubmit}
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSubmit, busy }}
          aria-busy={busy}
          accessibilityLabel={t('auth.signIn')}
        >
          {busy ? (
            <ActivityIndicator color={palette.roseInk} />
          ) : (
            <Text style={styles.buttonText}>{t('auth.signIn')}</Text>
          )}
        </Pressable>
        <View style={styles.securityLine}>
          <View style={styles.liveDot} />
          <Text style={styles.securityText}>{t('auth.protected')}</Text>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: palette.canvas,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 22,
    overflow: 'hidden',
  },
  orbOne: {
    position: 'absolute',
    width: 330,
    height: 330,
    borderRadius: 180,
    top: -170,
    right: -130,
    backgroundColor: '#2A1825',
    opacity: 0.7,
  },
  orbTwo: {
    position: 'absolute',
    width: 260,
    height: 260,
    borderRadius: 140,
    bottom: -160,
    left: -110,
    backgroundColor: '#211A31',
    opacity: 0.65,
  },
  intro: { alignItems: 'center', marginBottom: 28 },
  brandMark: {
    width: 48,
    height: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: palette.rose,
    marginBottom: 13,
    ...surfaceShadow,
  },
  brandLetter: { color: palette.roseInk, fontSize: 25, fontWeight: '800' },
  logo: { color: palette.text, fontSize: 22, fontWeight: '800', letterSpacing: 4 },
  kicker: {
    color: palette.roseBright,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1.7,
    marginTop: 6,
  },
  promise: {
    color: palette.text,
    fontSize: 31,
    lineHeight: 36,
    fontWeight: '300',
    textAlign: 'center',
    marginTop: 17,
  },
  card: {
    width: '100%',
    maxWidth: 410,
    backgroundColor: palette.panel,
    borderRadius: 22,
    padding: 24,
    borderWidth: 1,
    borderColor: palette.line,
    ...surfaceShadow,
  },
  welcome: { color: palette.text, fontSize: 24, fontWeight: '700' },
  subtitle: { color: palette.muted, fontSize: 13, marginTop: 4, marginBottom: 18 },
  label: {
    color: palette.textSoft,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1.2,
    marginBottom: 7,
    marginTop: 13,
  },
  input: {
    backgroundColor: palette.canvas,
    borderColor: palette.line,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: palette.text,
    fontSize: 14,
  },
  error: { color: palette.danger, fontSize: 12, marginTop: 12 },
  button: {
    marginTop: 22,
    minHeight: 48,
    backgroundColor: palette.rose,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonDisabled: { opacity: 0.4 },
  buttonPressed: { opacity: 0.86, transform: [{ scale: 0.99 }] },
  buttonText: { color: palette.roseInk, fontSize: 14, fontWeight: '800' },
  securityLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    marginTop: 18,
  },
  liveDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: palette.success },
  securityText: { color: palette.faint, fontSize: 8, fontWeight: '700', letterSpacing: 1 },
});
