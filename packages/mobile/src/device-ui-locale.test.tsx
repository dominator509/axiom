import { expect, it } from 'vitest';
import { deviceUiLocale } from './device-ui-locale';

it.each([
  ['en-US', 'en'], ['es-MX', 'es'], ['ja-JP', 'ja'],
  ['it-IT', 'it'], ['pt-BR', 'pt-BR'], ['de-DE', 'de'], ['fr-FR', 'en'],
] as const)('resolves a supported device fallback for %s', (tag, expected) => {
  expect(deviceUiLocale(() => tag)).toBe(expected);
});

it('uses English if device locale discovery fails', () => {
  expect(deviceUiLocale(() => { throw new Error('synthetic locale failure'); })).toBe('en');
});
