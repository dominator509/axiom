import { preserveBeforeCleanup } from './precleanup-evidence.mjs';
// Real migrated PostgreSQL; no existing URL, environment file, host mount or port.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

assert.deepEqual(process.argv.slice(2), ['--isolated-fixture']);
const root = new URL('../', import.meta.url);
assert.equal(process.versions.node, readFileSync(new URL('.nvmrc', root), 'utf8').trim(), 'Use pinned Node');
const id = randomUUID();
const name = `axiom-rls-${id}`;
const label = 'axiom.rls-rehearsal';
const image = 'timescale/timescaledb:2.29.2-pg16@sha256:289d55704b1b3ee8263cd3805c6930f9cd54506835a8f19f9b85dad17d5c5a8a';
const output = new URL(`var/rls-rehearsal/${id}/`, root);
mkdirSync(output, { recursive: true });
const receipt = { sourceSha: '', command: 'node scripts/rehearse-rls-catalog.mjs --isolated-fixture',
  node: process.versions.node, image, environment: 'owned network-disabled disposable PostgreSQL',
  assertions: [], passed: 0, failed: 0, skipped: 0, cleanup: false };
let created = false;
let operation = 0;
function run(command, args, { input, env = {}, timeout = 120000 } = {}) {
  const result = spawnSync(command, args, { cwd: root, input, timeout, maxBuffer: 32*1024*1024,
    windowsHide: true, env: { ...process.env, ...env } });
  // Only owned synthetic database data and migration output enter these logs.
  const log = Buffer.concat([result.stdout ?? Buffer.alloc(0), result.stderr ?? Buffer.alloc(0)]);
  writeFileSync(new URL(`${++operation}.log`, output), log);
  if (result.status !== 0) throw new Error(`${command} operation ${operation} failed; inspect private rehearsal logs`);
  return (result.stdout ?? Buffer.alloc(0)).toString().trim();
}
const docker = (args, options) => run('docker', args, options);
// Never persist Docker's complete Config.Env, even for generated credentials.
const inspectOwned = () => JSON.parse(docker(['inspect', '--format',
  '{"Id":{{json .Id}},"labels":{{json .Config.Labels}},"privileged":{{json .HostConfig.Privileged}},"network":{{json .HostConfig.NetworkMode}},"ports":{{json .HostConfig.PortBindings}},"mounts":{{json .Mounts}}}', name]));
const sql = (statement, role = 'axiom') => docker(['exec', '-i', name, 'psql', '-X', '-qAt',
  '-U', role, '-d', 'axiom_test', '-v', 'ON_ERROR_STOP=1'], { input: statement });
function check(name, action) {
  try { action(); receipt.assertions.push({ name, passed: true }); receipt.passed++; }
  catch { receipt.assertions.push({ name, passed: false }); receipt.failed++; }
}
async function checkAsync(name, action) {
  try { await action(); receipt.assertions.push({ name, passed: true }); receipt.passed++; }
  catch { receipt.assertions.push({ name, passed: false }); receipt.failed++; }
}
try {
  receipt.sourceSha = run('git', ['rev-parse', 'HEAD']);
  assert.match(receipt.sourceSha, /^[a-f0-9]{40}$/);
  assert.equal(run('git', ['status', '--porcelain']), '', 'Commit the tested source first');
  const endpoint = process.env.DOCKER_HOST || JSON.parse(docker(['context', 'inspect']))[0].Endpoints.docker.Host;
  assert.ok(endpoint.startsWith('npipe://') || endpoint.startsWith('unix://'), 'Only local Docker is permitted');
  // Rebuild the exact committed schema before deriving the inventory.
  // The global Windows pnpm.cmd may hard-code a different adjacent node.exe.
  // Launch Corepack through this pinned Node binary instead of that shim.
  if (process.platform === 'win32') run(process.execPath, [join(dirname(process.execPath), 'node_modules/corepack/dist/pnpm.js'), '--filter', '@axiom/db...', 'build']);
  else run('pnpm', ['--filter', '@axiom/db...', 'build']);
  const { tenantTableNames, nonTenantTables, rlsCatalogSql, assertRlsCatalog } =
    await import('../packages/db/dist/rls-catalog.js');
  assert.equal(nonTenantTables.size, 14, 'Review changes to the documented exceptions');
  assert.ok(tenantTableNames.length > 0 && tenantTableNames.every(t => /^[a-z_][a-z0-9_]*$/.test(t)));
  receipt.tenantTables = tenantTableNames;
  const query = rlsCatalogSql.replace('$1', `'${JSON.stringify(tenantTableNames)}'`);
  const rows = (setup = '', role = 'axiom_app') => JSON.parse(sql(
    `BEGIN; ${setup}\n${setup ? 'SET LOCAL ROLE axiom_app;' : ''}\nSET LOCAL search_path = pg_catalog;\nSELECT coalesce(json_agg(r), '[]'::json) FROM (${query}) r;\nROLLBACK;`, role));
  const password = randomBytes(32).toString('hex');
  docker(['create', '--name', name, '--network', 'none', '--label', `${label}=${id}`,
    '--env', 'POSTGRES_USER=axiom', '--env', 'POSTGRES_DB=axiom_test', '--env', 'POSTGRES_PASSWORD', image],
  { env: { POSTGRES_PASSWORD: password } });
  created = true;
  const inspect = inspectOwned();
  assert.equal(inspect.privileged, false);
  assert.equal(inspect.network, 'none');
  assert.equal(Object.keys(inspect.ports ?? {}).length, 0);
  assert.equal(inspect.mounts.some(m => m.Type === 'bind'), false);
  docker(['start', name]);
  let ready = false;
  for (let i = 0; i < 60; i++) {
    const result = spawnSync('docker', ['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'axiom', '-d', 'axiom_test'], { windowsHide: true, timeout: 10000 });
    if (result.status === 0) { ready = true; break; }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert.ok(ready, 'Disposable PostgreSQL did not become ready');
  const archive = spawnSync('git', ['archive', '--format=tar', receipt.sourceSha, 'scripts/migrate.sh', 'packages/db/migrations'], { cwd: root, windowsHide: true, maxBuffer: 32*1024*1024 });
  assert.equal(archive.status, 0);
  receipt.migrationArchiveSha256 = createHash('sha256').update(archive.stdout).digest('hex');
  docker(['exec', name, 'mkdir', '-p', '/fixture']);
  docker(['exec', '-i', name, 'tar', '-xf', '-', '-C', '/fixture'], { input: archive.stdout });
  for (let attempt = 0; attempt < 2; attempt++) docker(['exec', '--env', 'MIGRATOR_DATABASE_URL=postgresql://axiom@/axiom_test',
    name, 'sh', '/fixture/scripts/migrate.sh']);
  // Exercise the application's actual startup-readiness function against this
  // run-owned catalog. No historical container, host port or configured URL.
  const { assertDatabaseReady, databaseReadinessColumns, databaseReadinessSql } =
    await import('../packages/db/dist/readiness.js');
  receipt.readinessColumns = databaseReadinessColumns.length;
  const readinessQuery = (setup = '') => ({
    async query(text, values) {
      assert.equal(text, databaseReadinessSql);
      assert.deepEqual(values, [JSON.stringify(databaseReadinessColumns)]);
      const statement = text.replace('$1', `'${values[0].replace(/'/g, "''")}'`);
      const result = sql(`BEGIN; ${setup}\nSET LOCAL ROLE axiom_app;\n${statement};\nROLLBACK;`);
      assert.ok(['t', 'f'].includes(result), 'Readiness query must return one boolean');
      return { rows: [{ ready: result === 't' }] };
    },
  });
  await checkAsync('startup readiness accepts migrated schema as runtime role', () =>
    assertDatabaseReady(readinessQuery()));
  for (const [fault, setup] of [
    ['empty public schema', 'ALTER SCHEMA public RENAME TO readiness_saved; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO axiom_app;'],
    ['missing table', 'ALTER TABLE public.auth_user RENAME TO readiness_hidden_user;'],
    ['missing column', 'ALTER TABLE public.asset RENAME COLUMN origin TO readiness_hidden_origin;'],
    ['missing SELECT grant', 'REVOKE SELECT ON public.auth_user FROM axiom_app;'],
  ]) await checkAsync(`startup readiness rejects ${fault} and restores catalog`, async () => {
    await assert.rejects(assertDatabaseReady(readinessQuery(setup)), { message: 'Database schema is not ready' });
    await assertDatabaseReady(readinessQuery());
  });
  check('all schema tenant tables protected for actual application connection', () => assertRlsCatalog(rows()));
  for (const [fault, setup] of [
    ['disabled RLS', 'ALTER TABLE model_profile DISABLE ROW LEVEL SECURITY;'],
    ['unforced RLS', 'ALTER TABLE model_profile NO FORCE ROW LEVEL SECURITY;'],
    ['missing policy', 'DROP POLICY org_isolation ON model_profile;'],
    ['missing table', 'ALTER TABLE model_profile RENAME TO rehearsal_hidden_model;'],
    ['policy for wrong role', 'ALTER POLICY org_isolation ON model_profile TO axiom_migrator;'],
    ['additional permissive policy', 'CREATE POLICY rehearsal_allow ON model_profile FOR INSERT WITH CHECK (true);'],
    ['superuser runtime', 'ALTER ROLE axiom_app SUPERUSER;'],
    ['BYPASSRLS runtime', 'ALTER ROLE axiom_app BYPASSRLS;'],
    ['membership in elevated role', 'CREATE ROLE rehearsal_bypass BYPASSRLS; GRANT rehearsal_bypass TO axiom_app;'],
    ['locale self-write policy dropped', `DROP POLICY ui_locale_preference_user_self_write ON ui_locale_preference;`],
    ['locale self-write policy renamed', `ALTER POLICY ui_locale_preference_user_self_write ON ui_locale_preference RENAME TO locale_probe_renamed;`],
    ['locale policy name only on another relation', `DROP POLICY ui_locale_preference_user_self_write ON ui_locale_preference; CREATE POLICY ui_locale_preference_user_self_write ON model_profile AS RESTRICTIVE FOR INSERT WITH CHECK (true);`],
    ['locale self-write policy made permissive', `DROP POLICY ui_locale_preference_user_self_write ON ui_locale_preference; CREATE POLICY ui_locale_preference_user_self_write ON ui_locale_preference AS PERMISSIVE FOR INSERT WITH CHECK (scope = 'org' OR (scope = 'user' AND user_id = current_setting('app.current_user_id', true)));`],
    ['locale self-write policy wrong command', `DROP POLICY ui_locale_preference_user_self_write ON ui_locale_preference; CREATE POLICY ui_locale_preference_user_self_write ON ui_locale_preference AS RESTRICTIVE FOR UPDATE USING (scope = 'org' OR (scope = 'user' AND user_id = current_setting('app.current_user_id', true)));`],
    ['locale self-write policy granted only to unrelated role', `ALTER POLICY ui_locale_preference_user_self_write ON ui_locale_preference TO axiom_migrator;`],
    ['locale self-write policy gains USING qualification (widened to ALL commands; INSERT policies cannot carry a USING qual)', `DROP POLICY ui_locale_preference_user_self_write ON ui_locale_preference; CREATE POLICY ui_locale_preference_user_self_write ON ui_locale_preference AS RESTRICTIVE FOR ALL USING (true) WITH CHECK (scope = 'org' OR (scope = 'user' AND user_id = current_setting('app.current_user_id', true)));`],
    ['locale predicate replaced with true', `ALTER POLICY ui_locale_preference_user_self_write ON ui_locale_preference WITH CHECK (true);`],
    ['locale predicate replaced with false', `ALTER POLICY ui_locale_preference_user_self_write ON ui_locale_preference WITH CHECK (false);`],
    ['locale predicate missing self comparison', `ALTER POLICY ui_locale_preference_user_self_write ON ui_locale_preference WITH CHECK (scope = 'org' OR scope = 'user');`],
    ['locale predicate changed setting name', `ALTER POLICY ui_locale_preference_user_self_write ON ui_locale_preference WITH CHECK (scope = 'org' OR (scope = 'user' AND user_id = current_setting('app.current_org_id', true)));`],
    ['locale predicate changed missing-ok argument', `ALTER POLICY ui_locale_preference_user_self_write ON ui_locale_preference WITH CHECK (scope = 'org' OR (scope = 'user' AND user_id = current_setting('app.current_user_id', false)));`],
    ['locale predicate extra OR branch', `ALTER POLICY ui_locale_preference_user_self_write ON ui_locale_preference WITH CHECK (scope = 'org' OR (scope = 'user' AND user_id = current_setting('app.current_user_id', true)) OR true);`],
    ['locale predicate user-defined lookalike function', `CREATE OR REPLACE FUNCTION public.current_setting(text, boolean) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT NULL::text $$; ALTER POLICY ui_locale_preference_user_self_write ON ui_locale_preference WITH CHECK (scope = 'org' OR (scope = 'user' AND user_id = public.current_setting('app.current_user_id', true)));`],
  ]) {
    check(`reject ${fault}`, () => {
      assertRlsCatalog(rows());
      assert.throws(() => assertRlsCatalog(rows(setup, 'axiom')), /unsafe/);
      assertRlsCatalog(rows());
    });
  }
  // Equivalent stored representations of the 0077 predicate must be accepted:
  // operand/branch order, redundant parentheses and recognized text casts.
  for (const [variant, setup] of [
    ['reordered branches and operands', `ALTER POLICY ui_locale_preference_user_self_write ON ui_locale_preference WITH CHECK ((user_id = current_setting('app.current_user_id', true) AND (scope = 'user')) OR ('org' = scope));`],
    ['explicit text casts and extra parentheses', `ALTER POLICY ui_locale_preference_user_self_write ON ui_locale_preference WITH CHECK (((scope = 'org'::text)) OR (((scope = 'user'::text) AND (user_id = current_setting('app.current_user_id'::text, true)))));`],
  ]) check(`accept equivalent locale predicate representation: ${variant}`, () => {
    assertRlsCatalog(rows());
    assertRlsCatalog(rows(setup, 'axiom'));
    assertRlsCatalog(rows());
  });
  // Original migrated policies must still be intact after every rollback.
  check('catalog restored after fault probes', () => assertRlsCatalog(rows()));

  const a = '11111111-1111-4111-8111-111111111111';
  const b = '22222222-2222-4222-8222-222222222222';
  const seed = `INSERT INTO org(id,name,slug) VALUES ('${a}','RLS A','rls-a'),('${b}','RLS B','rls-b');
    INSERT INTO auth_user(id,name,email,org_id) VALUES ('rls-user-a','RLS A','rls-a@example.invalid','${a}'),('rls-user-b','RLS B','rls-b@example.invalid','${b}');
    INSERT INTO ui_locale_preference(scope,org_id,locale) VALUES ('org','${b}','en');
    SET LOCAL ROLE axiom_app;
    SELECT set_config('app.current_org_id','${a}',true), set_config('app.current_user_id','rls-user-a',true);`;
  const denied = statement => `DO $probe$ BEGIN
    ${statement}; RAISE EXCEPTION 'Expected tenant/user denial';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END $probe$;`;
  const cases = [
    ['own organization insert', `INSERT INTO ui_locale_preference(scope,org_id,locale) VALUES ('org','${a}','en');`],
    ['own user insert', `INSERT INTO ui_locale_preference(scope,org_id,user_id,locale) VALUES ('user','${a}','rls-user-a','en');`],
    ['foreign organization insert denied', denied(`INSERT INTO ui_locale_preference(scope,org_id,user_id,locale) VALUES ('user','${b}','rls-user-a','en')`)],
    ['foreign org default insert denied', `RESET ROLE; DELETE FROM ui_locale_preference WHERE org_id='${b}'; SET LOCAL ROLE axiom_app; ${denied(`INSERT INTO ui_locale_preference(scope,org_id,locale) VALUES ('org','${b}','en')`)}`],
    ['another user insert denied', denied(`INSERT INTO ui_locale_preference(scope,org_id,user_id,locale) VALUES ('user','${a}','rls-user-b','en')`)],
    ['foreign read/update invisible and delete denied', `DO $probe$ DECLARE n int; BEGIN
      SELECT count(*) INTO n FROM ui_locale_preference WHERE org_id='${b}'; IF n<>0 THEN RAISE EXCEPTION 'Foreign read'; END IF;
      UPDATE ui_locale_preference SET locale='de' WHERE org_id='${b}'; GET DIAGNOSTICS n=ROW_COUNT; IF n<>0 THEN RAISE EXCEPTION 'Foreign update'; END IF;
      END $probe$; ${denied(`DELETE FROM ui_locale_preference WHERE org_id='${b}'`)}`],
    ['tenant reassignment denied', `INSERT INTO ui_locale_preference(scope,org_id,locale) VALUES ('org','${a}','en');
      ${denied(`UPDATE ui_locale_preference SET org_id='${b}' WHERE org_id='${a}'`)}`],
    ['unset tenant context denied', `SELECT set_config('app.current_org_id','',true); DO $probe$ BEGIN
      INSERT INTO ui_locale_preference(scope,org_id,user_id,locale) VALUES ('user','${b}','rls-user-a','en');
      RAISE EXCEPTION 'Expected unset context denial'; EXCEPTION WHEN insufficient_privilege OR invalid_text_representation THEN NULL; END $probe$;`],
  ];
  for (const [caseName, statement] of cases) check(caseName, () => sql(`BEGIN; ${seed}\n${statement}\nROLLBACK;`));
  const cacheSeed = `${seed} RESET ROLE;
    INSERT INTO model_profile(id,org_id,display_name,handle) VALUES
      ('${a}','${a}','Cache A','cache-a'),('${b}','${b}','Cache B','cache-b');
    INSERT INTO provider_cache_control(org_id,model_id,provider,enabled,prompt_cache_key)
      VALUES ('${b}','${b}','venice',true,'foreign:v1');
    SET LOCAL ROLE axiom_app;`;
  const ownCache = `INSERT INTO provider_cache_control(org_id,model_id,provider,prompt_cache_key)
    VALUES ('${a}','${a}','venice','garden:v1');`;
  const cacheCases = [
    ['Venice control defaults disabled and persists enable/disable', `${ownCache}
      DO $probe$ BEGIN
        IF (SELECT enabled FROM provider_cache_control WHERE org_id='${a}') IS DISTINCT FROM false THEN RAISE EXCEPTION 'Unsafe default'; END IF;
        UPDATE provider_cache_control SET enabled=true WHERE org_id='${a}';
        IF (SELECT enabled AND prompt_cache_key='garden:v1' FROM provider_cache_control WHERE org_id='${a}') IS DISTINCT FROM true THEN RAISE EXCEPTION 'Enable not persisted'; END IF;
        UPDATE provider_cache_control SET enabled=false WHERE org_id='${a}';
        IF (SELECT enabled FROM provider_cache_control WHERE org_id='${a}') IS DISTINCT FROM false THEN RAISE EXCEPTION 'Disable not persisted'; END IF;
      END $probe$;`],
    ['Venice foreign controls invisible to read/update/delete', `DO $probe$ DECLARE n int; BEGIN
      SELECT count(*) INTO n FROM provider_cache_control WHERE org_id='${b}'; IF n<>0 THEN RAISE EXCEPTION 'Foreign read'; END IF;
      UPDATE provider_cache_control SET enabled=false WHERE org_id='${b}'; GET DIAGNOSTICS n=ROW_COUNT; IF n<>0 THEN RAISE EXCEPTION 'Foreign update'; END IF;
      DELETE FROM provider_cache_control WHERE org_id='${b}'; GET DIAGNOSTICS n=ROW_COUNT; IF n<>0 THEN RAISE EXCEPTION 'Foreign delete'; END IF;
      END $probe$;`],
    ['Venice foreign insert denied', denied(`INSERT INTO provider_cache_control(org_id,model_id,provider) VALUES ('${b}','${b}','venice')`)],
    ['Venice tenant reassignment denied', `${ownCache} ${denied(`UPDATE provider_cache_control SET org_id='${b}',model_id='${b}' WHERE org_id='${a}'`)}`],
    ['Venice foreign model rejected', `DO $probe$ BEGIN
      INSERT INTO provider_cache_control(org_id,model_id,provider) VALUES ('${a}','${b}','venice');
      RAISE EXCEPTION 'Expected model ownership rejection'; EXCEPTION WHEN foreign_key_violation THEN NULL; END $probe$;`],
    ['Venice missing tenant context denied', `SELECT set_config('app.current_org_id','',true); DO $probe$ BEGIN
      ${ownCache} RAISE EXCEPTION 'Expected unset context denial'; EXCEPTION WHEN insufficient_privilege OR invalid_text_representation THEN NULL; END $probe$;`],
    ['cache provider allowlist and key bounds preserved', `DO $probe$ BEGIN
      INSERT INTO provider_cache_control(org_id,model_id,provider) VALUES ('${a}','${a}','unknown');
      RAISE EXCEPTION 'Expected provider rejection'; EXCEPTION WHEN check_violation THEN NULL; END $probe$;
      DO $probe$ BEGIN
      INSERT INTO provider_cache_control(org_id,model_id,provider,prompt_cache_key) VALUES ('${a}','${a}','venice',repeat('x',65));
      RAISE EXCEPTION 'Expected key rejection'; EXCEPTION WHEN check_violation THEN NULL; END $probe$;`],
  ];
  for (const [caseName, statement] of cacheCases) check(caseName, () => sql(`BEGIN; ${cacheSeed}\n${statement}\nROLLBACK;`));
  check('behavioral fixtures rolled back', () => assert.equal(sql(`SELECT count(*) FROM org WHERE id IN ('${a}','${b}')`), '0'));
  if (receipt.failed) process.exitCode = 1;
} catch (error) {
  receipt.failed++;
  receipt.error = error.message;
  process.exitCode = 1;
} finally {
  try {
    preserveBeforeCleanup(new URL('pre-cleanup.json', output), receipt, () => {
      if (created) {
        const info = inspectOwned();
        assert.equal(info.labels[label], id, 'Refuse cleanup of unowned container');
        docker(['rm', '--force', '--volumes', info.Id]);
        const remaining = docker(['ps', '-a', '--filter', `label=${label}=${id}`, '--format', '{{.ID}}']);
        assert.equal(remaining, '', 'Owned container remains');
      }
      receipt.cleanup = true;
    });
  } catch { receipt.failed++; receipt.cleanup = false; process.exitCode = 1; }
  receipt.total = receipt.passed + receipt.failed + receipt.skipped;
  writeFileSync(new URL('receipt.json', output), JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt, null, 2));
  console.log(`Private rehearsal logs: ${fileURLToPath(output)}`);
}
