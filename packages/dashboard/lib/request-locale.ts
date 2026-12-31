import { headers } from 'next/headers';
import { resolveLocale } from '@axiom/core';

/** First-visit locale, shared by the signed-out document and its login page. */
export async function getRequestLocale() {
  return resolveLocale({ acceptLanguage: (await headers()).get('accept-language') }).locale;
}
