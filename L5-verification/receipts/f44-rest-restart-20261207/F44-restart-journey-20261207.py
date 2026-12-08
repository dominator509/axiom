import http.cookiejar, json, os, secrets, subprocess, sys, time, urllib.error, urllib.request, uuid
from pathlib import Path

root = Path('/opt/axiom-f44-restart-8b5cfdc-20261207a')
source = root / 'source'
node = '/opt/axiom-browser-20261122a/cdp-diagnostic-20261122c/node'
checks = []
api = None
db_started = False
db_stopped = False
api_stopped = False

def run(args, check=True):
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=60)
    if check and result.returncode:
        raise RuntimeError('command failed: ' + args[0] + ' exit=' + str(result.returncode))
    return result

def verify(name, value, status=None):
    item = {'name': name, 'pass': bool(value)}
    if status is not None: item['status'] = status
    checks.append(item)
    if not value: raise RuntimeError('check failed: ' + name)

def pg(*args):
    return run(['runuser', '-u', 'postgres', '--', '/usr/lib/postgresql/16/bin/pg_ctl', '-D', str(root / 'db'), *args], check=False)

def sql(query):
    return run(['psql', '-X', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55741', '-U', 'postgres', '-d', 'f44_synthetic', '-At', '-c', query]).stdout.strip()

class Client:
    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(self.jar))
    def req(self, path, body=None, token=None):
        assert path.startswith('/api/')
        headers = {'Origin': 'http://127.0.0.1:31819', 'Content-Type': 'application/json', 'Idempotency-Key': str(uuid.uuid4())}
        if token is not None: headers['Authorization'] = 'Bearer ' + token
        req = urllib.request.Request('http://127.0.0.1:32052' + path, data=json.dumps(body).encode() if body is not None else None, headers=headers)
        try:
            with self.opener.open(req, timeout=15) as response: return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            try: return error.code, json.loads(error.read())
            except (ValueError, UnicodeDecodeError): return error.code, {}

def start_api(env, log_name):
    with (root / log_name).open('xb') as log:
        process = subprocess.Popen([node, str(source / 'packages/api/dist/server.js')], cwd=source, env=env, stdout=log, stderr=subprocess.STDOUT)
    for _ in range(160):
        if process.poll() is not None: raise RuntimeError('synthetic API exited before ready')
        try:
            if Client().req('/api/v1/health')[0] == 200: return process
        except (urllib.error.URLError, TimeoutError): pass
        time.sleep(.25)
    process.terminate()
    process.wait(timeout=15)
    raise RuntimeError('synthetic API readiness timeout')

try:
    assert os.environ.get('WSL_DISTRO_NAME') == 'Instinct-F89-Clean-20261113'
    assert len(subprocess.check_output(['ip', '-o', 'link', 'show']).splitlines()) == 1
    assert not subprocess.check_output(['ip', 'route', 'show']).strip()
    assert not subprocess.check_output(['ip', '-6', 'route', 'show']).strip()
    verify('isolated no-route namespace', True)
    run(['ip', 'link', 'set', 'lo', 'up'])
    start = pg('-l', str(root / 'db/restart-server.log'), '-o', '-p 55741 -h 127.0.0.1 -c unix_socket_directories= -c shared_preload_libraries=timescaledb', '-w', 'start')
    if start.returncode: raise RuntimeError('synthetic database failed to start')
    db_started = True
    verify('preexisting synthetic schema', sql("SELECT count(*) FROM axiom_schema_migrations WHERE migration_name='0083_rest_api_key_subject.sql'") == '1')
    env = {'PATH': '/opt/axiom-browser-20261122a/cdp-diagnostic-20261122c:/usr/bin:/bin', 'HOME': str(root), 'TMPDIR': str(root), 'NODE_ENV': 'test', 'AXIOM_ENV': 'test', 'API_HOST': '127.0.0.1', 'API_PORT': '32052', 'BETTER_AUTH_URL': 'http://127.0.0.1:31819', 'DATABASE_URL': 'postgresql://axiom_app@127.0.0.1:55741/f44_synthetic', 'BETTER_AUTH_SECRET': secrets.token_hex(32)}
    api = start_api(env, 'restart-api-first.log')
    verify('first API process ready', True)
    client = Client()
    email = 'f44-restart-' + uuid.uuid4().hex + '@example.invalid'
    password = secrets.token_hex(16)
    status, obj = client.req('/api/auth/sign-up/email', {'email': email, 'password': password, 'name': 'Synthetic restart owner'})
    verify('synthetic signup', status == 200, status)
    uid = obj['user']['id']
    assert all(c.isalnum() or c in '-_' for c in uid)
    org, model, slug = str(uuid.uuid4()), str(uuid.uuid4()), 'restart-' + uuid.uuid4().hex
    sql("INSERT INTO org(id,name,slug) VALUES ('" + org + "','Synthetic restart','" + slug + "'); UPDATE auth_user SET org_id='" + org + "',role='owner' WHERE id='" + uid + "'; INSERT INTO model_profile(id,org_id,display_name,handle) VALUES ('" + model + "','" + org + "','Synthetic restart','" + slug + "')")
    client.jar.clear()
    status, _ = client.req('/api/auth/sign-in/email', {'email': email, 'password': password})
    verify('synthetic owner session', status == 200 and bool(list(client.jar)), status)
    status, first = client.req('/api/v1/rest-credentials', {'name': 'Restart revoked', 'scopes': ['rest:read'], 'ttlSeconds': 300})
    verify('issue credential', status == 201, status)
    token, key_id = first['data']['token'], first['data']['id']
    status, second = client.req('/api/v1/rest-credentials', {'name': 'Restart control', 'scopes': ['rest:read'], 'ttlSeconds': 300})
    verify('issue control credential', status == 201, status)
    control = second['data']['token']
    anonymous = Client()
    status, _ = anonymous.req('/api/v1/models/' + model, token=token)
    verify('credential works before revocation', status == 200, status)
    status, _ = client.req('/api/v1/rest-credentials/' + key_id + '/revoke', {})
    verify('revoke credential', status == 200, status)
    verify('revocation stored', sql("SELECT count(*) FROM api_key WHERE id='" + key_id + "' AND revoked_at IS NOT NULL") == '1')
    status, _ = anonymous.req('/api/v1/models/' + model, token=token)
    verify('revoked credential denied before restart', status == 401, status)
    api.terminate()
    api.wait(timeout=15)
    api = None
    verify('first API process stopped', True)
    api = start_api(env, 'restart-api-second.log')
    verify('second API process ready', True)
    status, _ = anonymous.req('/api/v1/models/' + model, token=token)
    verify('revoked credential denied after restart', status == 401, status)
    status, _ = anonymous.req('/api/v1/models/' + model, token=control)
    verify('unrevoked control works after restart', status == 200, status)
except Exception as error:
    checks.append({'name': 'journey error', 'pass': False, 'error_type': type(error).__name__, 'message': str(error)[:300]})
finally:
    if api:
        api.terminate()
        try: api.wait(timeout=15)
        except subprocess.TimeoutExpired:
            api.kill()
            api.wait(timeout=15)
        api_stopped = api.poll() is not None
    if db_started:
        db_stopped = pg('-m', 'fast', '-w', 'stop').returncode == 0
    result = {'source': '8b5cfdc1100dc846754102b879e20e478bec113a', 'checks': checks, 'passed': sum(item['pass'] for item in checks), 'failed': sum(not item['pass'] for item in checks), 'skipped': 0, 'api_stopped': api_stopped, 'postgres_stopped': db_stopped, 'scope': 'synthetic task-owned cloned database, no migrations, real local HTTP sessions; prior dependency lock differs'}
    (root / 'restart-result.json').write_text(json.dumps(result, indent=2))
    print(json.dumps(result, indent=2))
sys.exit(0 if len(checks) == 15 and all(item['pass'] for item in checks) and api_stopped and db_stopped else 1)
