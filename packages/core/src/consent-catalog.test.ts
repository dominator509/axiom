import { describe, expect, it } from 'vitest';
import {
  CONSENT_CATALOGS,
  CONSENT_MESSAGE_KEYS,
  consentCatalogIsComplete,
} from './consent-catalog.js';
import { SUPPORTED_LOCALES } from './locale.js';

describe('consent catalog', () => {
  it('covers every consent message in every supported locale', () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(consentCatalogIsComplete(locale)).toBe(true);
      for (const key of CONSENT_MESSAGE_KEYS) expect(CONSENT_CATALOGS[locale][key]).toBeTruthy();
    }
  });

  it('provides translated user-facing copy outside English', () => {
    for (const locale of SUPPORTED_LOCALES.filter((value) => value !== 'en')) {
      expect(CONSENT_CATALOGS[locale]['consent.title']).not.toBe(
        CONSENT_CATALOGS.en['consent.title'],
      );
      expect(CONSENT_CATALOGS[locale]['consent.save']).not.toBe(
        CONSENT_CATALOGS.en['consent.save'],
      );
    }
  });
});

const consentPlaceholders = (value: string) =>
  [...new Set([...value.matchAll(/\{([a-zA-Z0-9_.]+)\}/g)].map((match) => match[1]))].sort();

function consentPlaceholderMismatches(catalogs: typeof CONSENT_CATALOGS): string[] {
  const mismatches: string[] = [];
  expect(CONSENT_MESSAGE_KEYS.some((key) => consentPlaceholders(catalogs.en[key]).length > 0)).toBe(true);
  for (const locale of SUPPORTED_LOCALES) {
    for (const key of CONSENT_MESSAGE_KEYS) {
      if (JSON.stringify(consentPlaceholders(catalogs[locale][key])) !== JSON.stringify(consentPlaceholders(catalogs.en[key]))) {
        mismatches.push(`${locale}:${key}`);
      }
    }
  }
  return mismatches;
}

it('keeps consent interpolation fields consistent in all supported locales', () => {
  expect(consentPlaceholderMismatches(CONSENT_CATALOGS)).toEqual([]);
});

it('detects a synthetic missing consent interpolation field', () => {
  const catalogs = { ...CONSENT_CATALOGS, es: { ...CONSENT_CATALOGS.es, 'consent.saveHttp': 'Error de guardado' } };
  expect(consentPlaceholderMismatches(catalogs)).toContain('es:consent.saveHttp');
});