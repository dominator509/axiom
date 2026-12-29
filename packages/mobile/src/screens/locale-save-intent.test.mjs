import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { beginLocaleIntent, finishLocaleIntent, localeChoiceDisabled, createLocaleIntentOwner, invalidateLocaleIntentOwner, subscribeLocaleIntent, localeIntentView } from './locale-save-intent.ts';

const source = readFileSync(new URL('./DashboardScreen.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  async function handleSaveLocale(');
const end = source.indexOf('  async function handleGenerateDigest()', start);
assert.ok(start >= 0 && end > start, 'actual handler must be present');
const handlerSource = stripTypeScriptTypes(source.slice(start, end), { mode: 'strip' });

let keys = 0;
function fixture(patch, ref = { current: null }) {
  const state = { savingLocale: false, pendingLocale: null, uiLocale: null, error: null, actionMessage: null };
  const updates = [];
  const setState = update => Object.assign(state, update(state));
  const fn = new Function('localeIntent','beginLocaleIntent','finishLocaleIntent','createIdempotencyKey','setState','patchUiLocale','onLocaleChange','localeCatalog', handlerSource + '; return handleSaveLocale;')(
    ref, beginLocaleIntent, finishLocaleIntent, () => 'key-' + ++keys, setState, patch, locale => updates.push(locale), {t: (locale, key) => `${locale}:${key}`},
  );
  return { state, ref, updates, save: fn };
}

test('lost response locks other choices and retry confirms the same intent', async () => {
  const calls = []; let first = true;
  const app = fixture(async (locale, scope, key) => {
    calls.push({ locale, scope, key });
    if (first) { first = false; throw Error('response lost after accept'); }
    return { locale, userLocale: locale };
  });
  await app.save('es');
  assert.equal(app.state.pendingLocale, 'es'); assert.equal(app.state.error, 'en:settings.localeSaveUnconfirmed');
  assert.equal(localeChoiceDisabled(false, app.state.pendingLocale, 'ja'), true);
  assert.equal(localeChoiceDisabled(false, app.state.pendingLocale, 'es'), false);
  await app.save('ja'); assert.equal(calls.length, 1);
  await app.save('es'); assert.equal(calls.length, 2); assert.equal(calls[0].key, calls[1].key);
  assert.equal(app.state.pendingLocale, null); assert.deepEqual(app.updates, ['es']);
  await app.save('ja'); assert.equal(calls.length, 3); assert.notEqual(calls[2].key, calls[0].key);
  assert.deepEqual(app.updates, ['es', 'ja']);
});

test('in-flight duplicate and changed selections cannot create competing requests', async () => {
  const calls = []; let resolve;
  const app = fixture((locale, scope, key) => { calls.push({ locale, scope, key }); return new Promise(r => { resolve = r; }); });
  const first = app.save('es');
  await app.save('es'); await app.save('ja');
  assert.equal(calls.length, 1); assert.equal(localeChoiceDisabled(true, 'es', 'es'), true);
  resolve({ locale: 'es', userLocale: 'es' }); await first;
  assert.equal(app.state.pendingLocale, null); assert.deepEqual(app.updates, ['es']);
});

test('an unconfirmed response remains locked and stale completions are ignored', async () => {
  const app = fixture(async () => ({ locale: 'ja', userLocale: 'ja' }));
  await app.save('es'); assert.equal(app.state.pendingLocale, 'es');
  assert.equal(app.state.error, 'en:settings.localeSaveUnconfirmed');
  const ref = { current: null }, stale = beginLocaleIntent(ref, 'es', () => 'old');
  ref.current = null;
  const current = beginLocaleIntent(ref, 'ja', () => 'new');
  assert.equal(finishLocaleIntent(ref, stale, true), false); assert.equal(ref.current, current);
  assert.equal(finishLocaleIntent(ref, current, true), true); assert.equal(ref.current, null);
});

test('save failures use the confirmed interface locale and never expose technical details', async () => {
  for (const error of [new Error('private diagnostic'), 'private diagnostic', null]) {
    const app = fixture(async () => { throw error; });
    app.state.uiLocale = { locale: 'ja', userLocale: 'ja' };
    await app.save('es');
    assert.equal(app.state.error, 'ja:settings.localeSaveUnconfirmed');
    assert.equal(app.state.pendingLocale, 'es');
  }
});

test('shared owner preserves unresolved intent across unmount and remount', async () => {
  const owner = createLocaleIntentOwner(), calls = []; let resolve;
  const first = fixture((locale, scope, key) => {
    calls.push({locale, scope, key});
    return new Promise(r => { resolve = r; });
  }, owner);
  const unmount = subscribeLocaleIntent(owner, () => {});
  const inFlight = first.save('es');
  unmount();
  const second = fixture(async (locale, scope, key) => {
    calls.push({locale, scope, key}); return {locale, userLocale: locale};
  }, owner);
  const remounted = [];
  const unsubscribe = subscribeLocaleIntent(owner, () => remounted.push({locale: owner.current?.locale ?? null, busy: owner.current?.inFlight ?? false}));
  assert.deepEqual(remounted[0], {locale:'es', busy:true});
  await second.save('ja'); assert.equal(calls.length, 1);
  resolve({locale:'es', userLocale:'es'}); await inFlight;
  assert.deepEqual(remounted.at(-1), {locale:null, busy:false});
  await second.save('ja'); assert.equal(calls.length, 2); assert.notEqual(calls[0].key,calls[1].key);
  unsubscribe();
});

test('a late old-session callback cannot update a new session', async () => {
  const oldOwner = createLocaleIntentOwner(); let resolve;
  const oldScreen = fixture(() => new Promise(r => { resolve = r; }), oldOwner);
  const request = oldScreen.save('es');
  invalidateLocaleIntentOwner(oldOwner);
  const newOwner = createLocaleIntentOwner();
  const next = fixture(async locale => ({locale, userLocale: locale}), newOwner);
  await next.save('ja');
  resolve({locale:'es', userLocale:'es'}); await request;
  assert.deepEqual(oldScreen.updates, []);
  assert.deepEqual(next.updates, ['ja']);
  assert.equal(oldOwner.active, false); assert.equal(oldOwner.current, null);
});

test('confirmation from an old screen reaches the remounted dashboard', async () => {
  const owner = createLocaleIntentOwner(); let resolve;
  const old = fixture(() => new Promise(r => { resolve = r; }), owner);
  const request = old.save('es');
  let view = { uiLocale: {locale:'en',userLocale:'en'}, pendingLocale:null, savingLocale:false };
  const unsubscribe = subscribeLocaleIntent(owner, () => { view = localeIntentView(owner, view.uiLocale); });
  assert.equal(view.pendingLocale, 'es');
  const confirmed = {locale:'es',userLocale:'es',source:'user',orgLocale:null,supportedLocales:['en','es','ja','it','pt-BR','de'],canSetOrg:false};
  resolve(confirmed); await request;
  assert.deepEqual(view.uiLocale, confirmed); assert.equal(view.pendingLocale, null);
  unsubscribe();
});

test('failed response survives remount and same-language retry keeps its key', async () => {
  const owner = createLocaleIntentOwner(), calls = [];
  const first = fixture(async (locale, scope, key) => { calls.push({locale,key}); throw Error('response lost'); }, owner);
  await first.save('es');
  let view = { uiLocale:null };
  const unsubscribe = subscribeLocaleIntent(owner, () => { view = localeIntentView(owner, view.uiLocale); });
  assert.equal(view.pendingLocale, 'es'); assert.equal(view.savingLocale, false);
  const second = fixture(async (locale, scope, key) => { calls.push({locale,key}); return {locale,userLocale:locale}; }, owner);
  await second.save('ja'); assert.equal(calls.length, 1);
  await second.save('es'); assert.equal(calls.length, 2); assert.equal(calls[0].key,calls[1].key);
  assert.equal(view.uiLocale.locale, 'es'); assert.equal(view.pendingLocale, null);
  unsubscribe();
});

test('a dashboard load started before confirmation cannot restore an old locale', async () => {
  const owner = createLocaleIntentOwner();
  const start = source.indexOf('  const loadAll = useCallback(async () => {');
  const end = source.indexOf('  }, [user.role, localeIntent, onLocaleChange]);', start);
  assert.ok(start >= 0 && end > start, 'actual dashboard load must be present');
  const code = stripTypeScriptTypes(source.slice(start, end) + '  }, [user.role, localeIntent, onLocaleChange]);', {mode:'strip'});
  let resolve, state = {uiLocale:null,loading:false,error:null};
  const loadDashboard = () => new Promise(r => {resolve=r;});
  const setState = fn => {state=fn(state);};
  const load = new Function('useCallback','localeIntent','setState','loadDashboard','user','dashboardLoadGeneration','onLocaleChange',code+'; return loadAll;')(
    fn=>fn, owner, setState, loadDashboard, {role:'owner'}, {current:0}, ()=>{},
  );
  const task = load();
  const intent = beginLocaleIntent(owner,'es',()=> 'key');
  const confirmed = {locale:'es',userLocale:'es'};
  assert.equal(finishLocaleIntent(owner,intent,true,confirmed),true);
  resolve({uiLocale:{locale:'en',userLocale:'en'}});
  await task;
  assert.deepEqual(state.uiLocale,confirmed);
});

test('startup locale response cannot overwrite a later confirmed save', async () => {
  const appSource = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
  const start = appSource.indexOf('  useEffect(() => {');
  const end = appSource.indexOf('  }, []);', start);
  assert.ok(start >= 0 && end > start, 'actual startup effect must be present');
  const effect = stripTypeScriptTypes(appSource.slice(start, end) + '  }, []);', {mode:'strip'});
  const owner = createLocaleIntentOwner();
  let resolve, current = 'en';
  const read = new Promise(r => { resolve = r; });
  new Function('useEffect','getUiLocale','restoreSession','setLocale','setUser','setRestoring','localeOwner',effect)(fn => fn(), () => read, async () => null, value => { current = value; }, () => {}, () => {}, owner);
  const intent = beginLocaleIntent(owner, 'es', () => 'key');
  finishLocaleIntent(owner, intent, true, { locale:'es', userLocale:'es' });
  current = 'es';
  resolve({ locale:'en' });
  await read; await Promise.resolve();
  assert.equal(current, 'es');
});

test('startup locale response from an invalidated session cannot affect the next session', async () => {
  const appSource = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
  const start = appSource.indexOf('  useEffect(() => {');
  const end = appSource.indexOf('  }, []);', start);
  assert.ok(start >= 0 && end > start, 'actual startup effect must be present');
  const effect = stripTypeScriptTypes(appSource.slice(start, end) + '  }, []);', {mode:'strip'});
  const owner = createLocaleIntentOwner();
  let resolve, current = 'ja';
  const read = new Promise(r => { resolve = r; });
  new Function('useEffect','getUiLocale','restoreSession','setLocale','setUser','setRestoring','localeOwner',effect)(fn => fn(), () => read, async () => null, value => { current = value; }, () => {}, () => {}, owner);
  invalidateLocaleIntentOwner(owner);
  resolve({ locale:'en' });
  await read; await Promise.resolve();
  assert.equal(current, 'ja');
});

test('startup locale applies when no save or session change supersedes it', async () => {
  const appSource = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
  const start = appSource.indexOf('  useEffect(() => {');
  const end = appSource.indexOf('  }, []);', start);
  assert.ok(start >= 0 && end > start);
  const effect = stripTypeScriptTypes(appSource.slice(start, end) + '  }, []);', {mode:'strip'});
  const owner = createLocaleIntentOwner();
  let current = 'en';
  let observed = null;
  subscribeLocaleIntent(owner, () => { observed = owner.confirmedSnapshot ?? null; });
  const read = Promise.resolve({locale:'ja'});
  new Function('useEffect','getUiLocale','restoreSession','setLocale','setUser','setRestoring','localeOwner',effect)(fn => fn(), () => read, async () => null, value => { current = value; }, () => {}, () => {}, owner);
  await read; await Promise.resolve();
  assert.equal(current, 'ja');
  assert.equal(owner.confirmedSnapshot?.locale, 'ja');
  assert.equal(observed?.locale, 'ja');
});

test('sign-in locale seeds the new session owner and notifies the dashboard', async () => {
  const appSource = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
  const start = appSource.indexOf('  function handleAuthed(');
  const end = appSource.indexOf('  function handleSignOut()', start);
  assert.ok(start >= 0 && end > start);
  const code = stripTypeScriptTypes(appSource.slice(start, end), { mode: 'strip' });
  const oldOwner = createLocaleIntentOwner();
  let nextOwner, observed = null, current = 'en';
  const read = Promise.resolve({ locale: 'ja' });
  const handleAuthed = new Function('localeOwner','invalidateLocaleIntentOwner','createLocaleIntentOwner','setLocaleOwner','setLocale','getUiLocale','setUser','setTab','deviceUiLocale', code + '; return handleAuthed;')(
    oldOwner, invalidateLocaleIntentOwner, createLocaleIntentOwner,
    owner => { nextOwner = owner; subscribeLocaleIntent(owner, () => { observed = owner.confirmedSnapshot ?? null; }); },
    locale => { current = locale; }, () => read, () => {}, () => {}, () => 'en',
  );
  handleAuthed({ id: 'synthetic' });
  await read; await Promise.resolve();
  assert.equal(oldOwner.active, false);
  assert.equal(current, 'ja');
  assert.equal(nextOwner.confirmedSnapshot?.locale, 'ja');
  assert.equal(observed?.locale, 'ja');
});

test('a late sign-in locale cannot seed an invalidated session owner', async () => {
  const appSource = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
  const start = appSource.indexOf('  function handleAuthed(');
  const end = appSource.indexOf('  function handleSignOut()', start);
  assert.ok(start >= 0 && end > start);
  const code = stripTypeScriptTypes(appSource.slice(start, end), { mode: 'strip' });
  const oldOwner = createLocaleIntentOwner();
  let nextOwner, resolve, current = 'en';
  const read = new Promise(r => { resolve = r; });
  const handleAuthed = new Function('localeOwner','invalidateLocaleIntentOwner','createLocaleIntentOwner','setLocaleOwner','setLocale','getUiLocale','setUser','setTab','deviceUiLocale', code + '; return handleAuthed;')(
    oldOwner, invalidateLocaleIntentOwner, createLocaleIntentOwner,
    owner => { nextOwner = owner; }, locale => { current = locale; }, () => read, () => {}, () => {}, () => 'en',
  );
  handleAuthed({ id: 'synthetic' });
  invalidateLocaleIntentOwner(nextOwner);
  current = 'es';
  resolve({ locale: 'ja' });
  await read; await Promise.resolve();
  assert.equal(current, 'es');
  assert.equal(nextOwner.confirmedSnapshot, null);
});

test('sign-in uses the device fallback until the authenticated locale arrives', async () => {
  const appSource = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
  const start = appSource.indexOf('  function handleAuthed(');
  const end = appSource.indexOf('  function handleSignOut()', start);
  assert.ok(start >= 0 && end > start);
  const code = stripTypeScriptTypes(appSource.slice(start, end), { mode: 'strip' });
  let resolve, current = 'en';
  const read = new Promise(r => { resolve = r; });
  const handleAuthed = new Function('localeOwner','invalidateLocaleIntentOwner','createLocaleIntentOwner','setLocaleOwner','setLocale','getUiLocale','setUser','setTab','deviceUiLocale', code + '; return handleAuthed;')(
    createLocaleIntentOwner(), invalidateLocaleIntentOwner, createLocaleIntentOwner,
    () => {}, locale => { current = locale; }, () => read, () => {}, () => {}, () => 'ja',
  );
  handleAuthed({ id: 'synthetic' });
  assert.equal(current, 'ja');
  resolve({ locale: 'es' });
  await read; await Promise.resolve();
  assert.equal(current, 'es');
});

test('sign-out discards the session locale and restores the device fallback', () => {
  const appSource = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
  const start = appSource.indexOf('  function handleSignOut()');
  const end = appSource.indexOf('  if (restoring)', start);
  assert.ok(start >= 0 && end > start);
  const code = stripTypeScriptTypes(appSource.slice(start, end), { mode: 'strip' });
  const owner = createLocaleIntentOwner();
  let current = 'es', user = { id: 'synthetic' };
  const handleSignOut = new Function('localeOwner','invalidateLocaleIntentOwner','createLocaleIntentOwner','setLocaleOwner','setLocale','setUser','setTab','deviceUiLocale', code + '; return handleSignOut;')(
    owner, invalidateLocaleIntentOwner, createLocaleIntentOwner, () => {}, locale => { current = locale; },
    value => { user = value; }, () => {}, () => 'ja',
  );
  handleSignOut();
  assert.equal(owner.active, false);
  assert.equal(user, null);
  assert.equal(current, 'ja');
});

test('startup locale response does not replace an unresolved save intent', async () => {
  const appSource = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
  const start = appSource.indexOf('  useEffect(() => {');
  const end = appSource.indexOf('  }, []);', start);
  assert.ok(start >= 0 && end > start);
  const effect = stripTypeScriptTypes(appSource.slice(start, end) + '  }, []);', {mode:'strip'});
  const owner = createLocaleIntentOwner();
  let resolve, current = 'es';
  const read = new Promise(r => { resolve = r; });
  new Function('useEffect','getUiLocale','restoreSession','setLocale','setUser','setRestoring','localeOwner',effect)(fn => fn(), () => read, async () => null, value => { current = value; }, () => {}, () => {}, owner);
  beginLocaleIntent(owner, 'es', () => 'key');
  resolve({ locale:'en' });
  await read; await Promise.resolve();
  assert.equal(current, 'es');
});

test('restored session is loaded before the initial locale request', async () => {
  const appSource = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
  const start = appSource.indexOf('  useEffect(() => {');
  const end = appSource.indexOf('  }, []);', start);
  assert.ok(start >= 0 && end > start);
  const effect = stripTypeScriptTypes(appSource.slice(start, end) + '  }, []);', {mode:'strip'});
  let resolveRestore, reads = 0;
  const restore = new Promise(r => {resolveRestore = r;});
  new Function('useEffect','getUiLocale','restoreSession','setLocale','setUser','setRestoring','localeOwner',effect)(fn => fn(), async () => { reads++; return {locale:'ja'}; }, () => restore, () => {}, () => {}, () => {}, createLocaleIntentOwner());
  assert.equal(reads, 0);
  resolveRestore({user:{id:'synthetic'}}); await restore; await Promise.resolve(); await Promise.resolve();
  assert.equal(reads, 1);
});


test('dashboard reload preserves the confirmed locale while a save is unresolved', async () => {
  const start = source.indexOf('  const loadAll = useCallback(async () => {');
  const end = source.indexOf('  }, [user.role, localeIntent, onLocaleChange]);', start);
  assert.ok(start >= 0 && end > start);
  const code = stripTypeScriptTypes(source.slice(start, end) + '  }, [user.role, localeIntent, onLocaleChange]);', { mode: 'strip' });
  for (const timing of ['before-load', 'during-load']) {
    const owner = createLocaleIntentOwner();
    owner.confirmedSnapshot = { locale: 'en', userLocale: 'en' };
    let state = { uiLocale: owner.confirmedSnapshot, loading: false, error: null }, shell = 'en', resolve;
    const load = new Function('useCallback','localeIntent','setState','loadDashboard','user','dashboardLoadGeneration','onLocaleChange', code + '; return loadAll;')(
      fn => fn, owner, fn => { state = fn(state); }, () => new Promise(r => { resolve = r; }), { role: 'owner' }, { current: 0 }, value => { shell = value; },
    );
    if (timing === 'before-load') beginLocaleIntent(owner, 'es', () => 'same-key');
    const request = load();
    if (timing === 'during-load') beginLocaleIntent(owner, 'es', () => 'same-key');
    resolve({ uiLocale: { locale: 'ja', userLocale: 'ja' } });
    await request;
    assert.equal(state.uiLocale.locale, 'en', timing);
    assert.equal(shell, 'en', timing);
    assert.equal(owner.current.key, 'same-key', timing);
  }
});


test('dashboard accepts a fresh locale when no save is pending', async () => {
  const start = source.indexOf('  const loadAll = useCallback(async () => {');
  const end = source.indexOf('  }, [user.role, localeIntent, onLocaleChange]);', start);
  assert.ok(start >= 0 && end > start);
  const code = stripTypeScriptTypes(source.slice(start, end) + '  }, [user.role, localeIntent, onLocaleChange]);', { mode: 'strip' });
  const owner = createLocaleIntentOwner();
  owner.confirmedSnapshot = { locale: 'en', userLocale: 'en' };
  let state = { uiLocale: owner.confirmedSnapshot, loading: false, error: null }, shell = 'en';
  const load = new Function('useCallback','localeIntent','setState','loadDashboard','user','dashboardLoadGeneration','onLocaleChange', code + '; return loadAll;')(
    fn => fn, owner, fn => { state = fn(state); }, async () => ({ uiLocale: { locale: 'ja', userLocale: 'ja' } }), { role: 'owner' }, { current: 0 }, value => { shell = value; },
  );
  await load();
  assert.equal(state.uiLocale.locale, 'ja');
  assert.equal(shell, 'ja');
  assert.equal(owner.confirmedSnapshot.locale, 'ja');
});

test('a failed locale reload retains the last confirmed selection', async () => {
  const start = source.indexOf('  const loadAll = useCallback(async () => {');
  const end = source.indexOf('  }, [user.role, localeIntent, onLocaleChange]);', start);
  assert.ok(start >= 0 && end > start);
  const code = stripTypeScriptTypes(source.slice(start, end) + '  }, [user.role, localeIntent, onLocaleChange]);', { mode: 'strip' });
  const owner = createLocaleIntentOwner();
  const confirmed = { locale: 'ja', userLocale: 'ja' };
  owner.confirmedSnapshot = confirmed;
  let state = { uiLocale: confirmed, loading: false, error: null }, changes = 0;
  const load = new Function('useCallback','localeIntent','setState','loadDashboard','user','dashboardLoadGeneration','onLocaleChange', code + '; return loadAll;')(
    fn => fn, owner, fn => { state = fn(state); }, async () => ({ uiLocale: null, error: 'synthetic failure' }), { role: 'owner' }, { current: 0 }, () => { changes += 1; },
  );
  await load();
  assert.equal(state.uiLocale, confirmed);
  assert.equal(state.error, 'synthetic failure');
  assert.equal(owner.confirmedSnapshot, confirmed);
  assert.equal(changes, 0);
});

test('an unconfirmed digest request does not reveal internal error details', async () => {
  const start = source.indexOf('  async function handleGenerateDigest()');
  const end = source.indexOf('  async function handleSignOut()', start);
  assert.ok(start >= 0 && end > start);
  const code = stripTypeScriptTypes(source.slice(start, end), { mode: 'strip' });
  const state = { generating: false, error: null, actionMessage: null };
  let reloads = 0;
  const handler = new Function('state', 'setState', 'generateDigest', 'loadAll', 't', code + '; return handleGenerateDigest;')(
    state, update => Object.assign(state, update(state)),
    async () => { throw new Error('synthetic internal detail'); },
    async () => { reloads += 1; }, key => `localized:${key}`,
  );
  await handler();
  assert.equal(state.error, 'localized:mobile.digestRequestUnconfirmed');
  assert.equal(state.actionMessage, null);
  assert.equal(state.generating, false);
  assert.equal(reloads, 0);
});

test('a confirmed digest request retains its acknowledgement and refreshes the dashboard', async () => {
  const start = source.indexOf('  async function handleGenerateDigest()');
  const end = source.indexOf('  async function handleSignOut()', start);
  assert.ok(start >= 0 && end > start);
  const code = stripTypeScriptTypes(source.slice(start, end), { mode: 'strip' });
  const state = { generating: false, error: null, actionMessage: null };
  let reloads = 0;
  const handler = new Function('state', 'setState', 'generateDigest', 'loadAll', 't', code + '; return handleGenerateDigest;')(
    state, update => Object.assign(state, update(state)),
    async () => ({ jobId: 'synthetic-job' }), async () => { reloads += 1; },
    (key, values) => `${key}:${values.jobId}`,
  );
  await handler();
  assert.equal(state.error, null);
  assert.equal(state.actionMessage, 'mobile.digestEnqueued:synthetic-job');
  assert.equal(state.generating, false);
  assert.equal(reloads, 1);
});

test('a failed refresh does not make an accepted digest request unconfirmed', async () => {
  const start = source.indexOf('  async function handleGenerateDigest()');
  const end = source.indexOf('  async function handleSignOut()', start);
  assert.ok(start >= 0 && end > start);
  const code = stripTypeScriptTypes(source.slice(start, end), { mode: 'strip' });
  const state = { generating: false, error: null, actionMessage: null };
  const handler = new Function('state', 'setState', 'generateDigest', 'loadAll', 't', code + '; return handleGenerateDigest;')(
    state, update => Object.assign(state, update(state)),
    async () => ({ jobId: 'synthetic-job' }), async () => { throw new Error('synthetic refresh detail'); },
    (key, values) => values ? `${key}:${values.jobId}` : key,
  );
  await handler();
  assert.equal(state.error, 'mobile.digestRefreshFailed');
  assert.equal(state.actionMessage, 'mobile.digestEnqueued:synthetic-job');
  assert.equal(state.generating, false);
});
