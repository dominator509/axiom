import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

PIN = 'fb4815f4c1cd8967d1ba07e8d3632603d39ca496'
source = Path(sys.argv[1]).resolve()
assert subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=source).decode().strip() == PIN
assert not subprocess.check_output(['git', 'status', '--porcelain'], cwd=source).strip()
assert shutil.disk_usage(source).free > 4 * 1024**3
state = Path(os.environ['RUNNER_TEMP']) / ('pr249-trace-' + os.environ['GITHUB_RUN_ID'])
state.mkdir(mode=0o700)
binary = state / 'bin'
binary.mkdir()
wrapper = Path(__file__).with_name('docker.py').resolve()
(binary / 'docker').write_text('#!/bin/sh\nexec python3 "' + str(wrapper) + '" "$@"\n')
(binary / 'docker').chmod(0o700)
env = os.environ.copy()
env['TRACE_REAL_DOCKER'] = shutil.which('docker')
env['TRACE_STATE'] = str(state)
env['PATH'] = str(binary) + os.pathsep + env['PATH']
files = ['Cargo.lock', 'infra/egress-rehearsal/Dockerfile', 'scripts/rehearse-egress.mjs',
         'crates/egress-plane/tests/egress_test.rs', 'crates/egress-plane/tests/support/wg_key_files.rs']
hashes = {n: hashlib.sha256((source / n).read_bytes()).hexdigest() for n in files}
print(json.dumps({'tested_sha': PIN, 'source_hashes': hashes,
                  'diagnostic_sha': os.environ['GITHUB_SHA'], 'trace_changes_timing': True}), flush=True)
result = None
cleanup = []
try:
    result = subprocess.run(['node', 'scripts/rehearse-egress.mjs', '--isolated-fixture'], cwd=source, env=env).returncode
finally:
    # Only the diagnostic-owned auxiliary tool image/container; the canonical
    # rehearsal remains responsible for its existing ownership-checked cleanup.
    owned = state / 'owned.json'
    if owned.exists():
        objects = json.loads(owned.read_text())
        for kind, name in [('container', objects['container']), ('image', objects['image'])]:
            check = subprocess.run([env['TRACE_REAL_DOCKER'], kind, 'inspect', name], capture_output=True)
            if check.returncode == 0:
                item = json.loads(check.stdout)[0]
                assert item['Config']['Labels']['axiom.pr249-trace'] == objects['id']
                args = ['rm', name] if kind == 'container' else ['image', 'rm', name]
                subprocess.run([env['TRACE_REAL_DOCKER'], *args], check=True, stdout=subprocess.DEVNULL)
            verify = subprocess.run([env['TRACE_REAL_DOCKER'], kind, 'inspect', name], capture_output=True)
            cleanup.append({'kind': kind, 'removed': verify.returncode != 0})
    assert hashes == {n: hashlib.sha256((source / n).read_bytes()).hexdigest() for n in files}
    for receipt in sorted((source / 'var/egress-rehearsal').glob('*/receipt.json')):
        value = json.loads(receipt.read_text())
        assert value['gitSha'] == PIN
        print('CANONICAL_RECEIPT ' + json.dumps(value), flush=True)
    safe = state / 'safe-trace.json'
    print('TRACE_RECEIPT ' + (safe.read_text() if safe.exists() else json.dumps({'status': 'unavailable'})), flush=True)
    print('TRACE_CLEANUP ' + json.dumps(cleanup), flush=True)
    assert all(x['removed'] for x in cleanup)
sys.exit(result if result is not None else 1)
