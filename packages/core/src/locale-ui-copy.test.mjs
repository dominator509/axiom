import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const catalogs = readFileSync(new URL('./locale-catalogs.ts', import.meta.url), 'utf8');
const control = readFileSync(new URL('../../dashboard/components/UiLocaleControl.tsx', import.meta.url), 'utf8');
const keys = ['settings.localeSource.user', 'settings.localeSource.org', 'settings.localeSource.acceptLanguage', 'settings.localeSource.default', 'settings.localeSaveUnconfirmed'];

test('all six base catalogs explicitly define locale status copy', () => {
  for (const locale of ['en', 'es', 'ja', 'it', 'ptBR', 'de']) {
    const start = catalogs.indexOf(`const ${locale}: Catalog = {`);
    const end = catalogs.indexOf('\n};', start);
    assert.ok(start >= 0 && end > start, locale);
    const block = catalogs.slice(start, end);
    for (const key of keys) assert.ok(block.includes(`'${key}':`), `${locale}: ${key}`);
  }
});

test('dashboard maps every source enum to localized text', () => {
  for (const [source, key] of [['user','user'], ['org','org'], ['accept-language','acceptLanguage'], ['default','default']]) {
    assert.match(control, new RegExp(`['"]?${source}['"]?\\s*:\\s*['"]settings\\.localeSource\\.${key}['"]`));
  }
  assert.match(control, /source:\s*t\(LOCALE_SOURCE_KEYS\[snapshot\.source\]\)/);
  assert.doesNotMatch(control, /source:\s*snapshot\.source\s*\}/);
});
