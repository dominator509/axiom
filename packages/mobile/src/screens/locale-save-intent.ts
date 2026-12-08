import type { UiLocaleSnapshot } from '../api/endpoints';

/** One owner is kept for a signed-in session, even when its dashboard unmounts. */
export type LocaleIntent<T extends string> = { locale: T; key: string; inFlight: boolean };
export type LocaleIntentRef<T extends string> = {
  current: LocaleIntent<T> | null;
  active?: boolean;
  confirmedSnapshot?: UiLocaleSnapshot | null;
  listeners?: Set<() => void>;
};

export function createLocaleIntentOwner<T extends string>(): LocaleIntentRef<T> {
  return { current: null, active: true, listeners: new Set() };
}

function notify<T extends string>(ref: LocaleIntentRef<T>): void {
  ref.listeners?.forEach(listener => listener());
}

export function subscribeLocaleIntent<T extends string>(ref: LocaleIntentRef<T>, listener: () => void): () => void {
  ref.listeners?.add(listener);
  listener();
  return () => { ref.listeners?.delete(listener); };
}

export function invalidateLocaleIntentOwner<T extends string>(ref: LocaleIntentRef<T>): void {
  ref.active = false;
  ref.current = null;
  ref.confirmedSnapshot = null;
  notify(ref);
}

export function beginLocaleIntent<T extends string>(
  ref: LocaleIntentRef<T>, locale: T, createKey: () => string,
): LocaleIntent<T> | null {
  if (ref.active === false || (ref.current && (ref.current.locale !== locale || ref.current.inFlight))) return null;
  if (!ref.current) ref.current = { locale, key: createKey(), inFlight: false };
  ref.current.inFlight = true;
  notify(ref);
  return ref.current;
}

export function finishLocaleIntent<T extends string>(
  ref: LocaleIntentRef<T>, intent: LocaleIntent<T>, confirmed: boolean, snapshot?: UiLocaleSnapshot,
): boolean {
  if (ref.active === false || ref.current !== intent || !intent.inFlight) return false;
  if (confirmed) {
    if (snapshot) ref.confirmedSnapshot = snapshot;
    ref.current = null;
  }
  else intent.inFlight = false;
  notify(ref);
  return true;
}

export function localeChoiceDisabled<T extends string>(
  saving: boolean, pending: T | null, choice: T,
): boolean {
  return saving || (pending !== null && pending !== choice);
}

/** Apply the latest confirmed server snapshot to a mounted or remounted view. */
export function localeIntentView<T extends string>(ref: LocaleIntentRef<T>, current: UiLocaleSnapshot | null) {
  return {
    pendingLocale: ref.current?.locale ?? null,
    savingLocale: ref.current?.inFlight ?? false,
    uiLocale: ref.confirmedSnapshot ?? current,
  };
}
