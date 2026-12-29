import { normalizeLocale, type SupportedLocale } from '@axiom/core';

/** Safe first-visit fallback until the authenticated preference is available. */
export function deviceUiLocale(readLocale: () => string = () => Intl.DateTimeFormat().resolvedOptions().locale): SupportedLocale {
  try {
    return normalizeLocale(readLocale()) ?? 'en';
  } catch {
    return 'en';
  }
}
