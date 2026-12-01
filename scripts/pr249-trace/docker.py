"""Diagnostic-only CLI adapter; never forwards raw trace data to CI output."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

real = os.environ['TRACE_REAL_DOCKER']
state = Path(os.environ['TRACE_STATE'])
args = sys.argv[1:]

def call(a, **kw):
    return subprocess.run([real, *a], **kw)

def sanitize(raw):
    records = []
    for line in raw.splitlines():
        # Only the test's two owned key-file patterns. No raw line or pathname
        # is ever emitted, including when parsing fails.
        path = re.search(r'"(/(?:tmp|run)/axiom-wg-(?:test|comparison)-[0-9a-f-]+/(?:private-key|preshared-key))"', line)
        if not path:
            continue
        syscall = re.search(r'\b(openat2|openat|open)\(', line)
        outcome = re.search(r'\)\s+=\s+(-?\d+)(?:\s+([A-Z][A-Z0-9_]+))?', line)
        pid = re.match(r'\s*(?:\[pid\s+)?(\d+)(?:<([^>]+)>)?', line)
        flags = re.findall(r'\bO_[A-Z0-9_]+\b', line)
        if not syscall or not outcome:
            records.append({'parse': 'incomplete-owned-open'})
            continue
        records.append({'pid': int(pid[1]) if pid else None,
                        'process': 'wg' if pid and pid[2] == 'wg' else 'other-or-unavailable',
                        'fixture': 'tmpfs' if path[1].startswith('/run/') else 'original',
                        'file': 'private' if path[1].endswith('/private-key') else 'preshared',
                        'syscall': syscall[1], 'flags': sorted(set(flags)),
                        'result': int(outcome[1]), 'errno': outcome[2]})
    return records

if args and args[0] == 'create' and '--name' in args and args[args.index('--name') + 1].startswith('axiom-egress-rehearsal-'):
    image = args[-1]
    identity = os.environ['GITHUB_RUN_ID']
    tool_image = 'axiom-pr249-tracer:' + identity
    tool_container = 'axiom-pr249-tracer-' + identity
    (state / 'owned.json').write_text(json.dumps({'id': identity, 'image': tool_image, 'container': tool_container}))
    context = state / 'tool-build'
    context.mkdir()
    # The source image is unchanged. This auxiliary stage only obtains a
    # Debian-compatible tracer using its signed package indexes, without install.
    (context / 'Dockerfile').write_text('FROM ' + image + '\n' + '''
RUN apt-get update && mkdir -p /trace-tool/packages /trace-tool/root && cd /trace-tool/packages && apt-cache show strace libunwind8 > /trace-tool/package-metadata.txt && apt-get download strace libunwind8 && sha256sum *.deb > /trace-tool/package-sha256.txt && for p in *.deb; do dpkg-deb -x "$p" /trace-tool/root; done
''')
    with (state / 'tool-build.log').open('wb') as log:
        p = call(['build', '--label', 'axiom.pr249-trace=' + identity, '-t', tool_image, str(context)], stdout=log, stderr=subprocess.STDOUT)
    if p.returncode:
        print('trace-tool acquisition failed; no raw output forwarded', file=sys.stderr)
        sys.exit(p.returncode)
    call(['create', '--name', tool_container, '--label', 'axiom.pr249-trace=' + identity, '--network', 'none', tool_image], check=True, stdout=subprocess.DEVNULL)
    call(['cp', tool_container + ':/trace-tool', str(state / 'tool')], check=True, stdout=subprocess.DEVNULL)
    # Independently match downloaded archive SHA256/size to authenticated apt metadata.
    metadata = (state / 'tool/package-metadata.txt').read_text()
    verified = []
    for archive in (state / 'tool/packages').glob('*.deb'):
        h = hashlib.sha256(archive.read_bytes()).hexdigest()
        blocks = [dict(l.split(': ', 1) for l in b.splitlines() if ': ' in l and not l.startswith(' ')) for b in metadata.split('\n\n')]
        matches = [b for b in blocks if b.get('SHA256') == h and b.get('Size') == str(archive.stat().st_size)]
        assert len(matches) >= 1
        b = matches[0]
        verified.append({k: b[k] for k in ['Package', 'Version', 'Size', 'SHA256']})
    assert {v['Package'] for v in verified} == {'strace', 'libunwind8'}
    (state / 'tool-verified.json').write_text(json.dumps(verified))
    # Release the auxiliary child image before canonical source-image cleanup.
    call(['rm', tool_container], check=True, stdout=subprocess.DEVNULL)
    call(['image', 'rm', tool_image], check=True, stdout=subprocess.DEVNULL)
    entry = state / 'tool/entry.sh'
    entry.write_text('''#!/bin/sh
set -eu
umask 077
exec /lib64/ld-linux-x86-64.so.2 --library-path /trace/root/usr/lib/x86_64-linux-gnu:/lib/x86_64-linux-gnu /trace/root/usr/bin/strace -f -Y -s 256 -e trace=open,openat,openat2 cargo test --locked --offline --no-fail-fast -p egress-plane -p egress-provisioner -- --include-ignored --test-threads=1 --nocapture
''')
    entry.chmod(0o755)
    modified = args[:-1] + ['--entrypoint', '/trace/entry.sh', image]
    p = call(modified, capture_output=True)
    if p.returncode:
        sys.exit(p.returncode)
    name = args[args.index('--name') + 1]
    call(['cp', str(state / 'tool'), name + ':/trace'], check=True, stdout=subprocess.DEVNULL)
    inspection = call(['inspect', name], capture_output=True, check=True)
    x = json.loads(inspection.stdout)[0]
    assert x['HostConfig']['NetworkMode'] == 'none' and not x['HostConfig']['Privileged']
    assert not x['HostConfig']['PortBindings'] and not any(m['Type'] == 'bind' for m in x['Mounts'])
    assert {c.removeprefix('CAP_') for c in x['HostConfig']['CapAdd']} == {'NET_ADMIN','SYS_ADMIN','SETPCAP','SETUID','SETGID','KILL'}
    assert set(x['HostConfig']['SecurityOpt']) == {'no-new-privileges', 'apparmor=unconfined'}
    sys.stdout.buffer.write(p.stdout)
    sys.exit(0)

if args[:2] == ['start', '--attach'] and args[-1].startswith('axiom-egress-rehearsal-'):
    p = call(args, capture_output=True)
    # Docker attaches stderr directly. Never create a logfile inside the container.
    raw = p.stderr
    private_log = state / 'raw-stderr.log'
    with private_log.open('xb') as log:
        private_log.chmod(0o600)
        log.write(raw)
    receipt = {'trace_exit': p.returncode, 'tool_packages': json.loads((state / 'tool-verified.json').read_text()),
               'capabilities_widened': False, 'raw_trace_published': False}
    receipt.update(raw_sha256=hashlib.sha256(raw).hexdigest(), raw_bytes=len(raw),
                   transport='docker-stderr-host-private',
                   ptrace_denial=b'ptrace' in raw.lower() and b'Operation not permitted' in raw,
                   tracer_error=b'strace:' in raw,
                   records=sanitize(raw.decode(errors='replace')))
    (state / 'safe-trace.json').write_text(json.dumps(receipt))
    # Stdout is retained; traced stderr stays private with raw syscall data.
    sys.stdout.buffer.write(p.stdout)
    sys.exit(p.returncode)

sys.exit(call(args).returncode)
