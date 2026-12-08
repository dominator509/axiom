import subprocess

script = r'''set -eu
test "$WSL_DISTRO_NAME" = Instinct-F89-Clean-20261113
test "$(ip -o link show | wc -l)" -eq 1
test -z "$(ip route show)"
test -z "$(ip -6 route show)"
root=/opt/axiom-f44-restart-8b5cfdc-20261207a
cd "$root/source"
export HOME="$root" TMPDIR="$root" XDG_CACHE_HOME="$root/cache" PATH=/opt/axiom-browser-20261122a/cdp-diagnostic-20261122c:/usr/bin:/bin CI=1 NO_COLOR=1 COREPACK_ENABLE_NETWORK=0
echo no_route_isolation=PASS
set +e
node /opt/f89-pnpm/bin/pnpm.cjs --offline --filter '@axiom/api...' build >"$root/build.log" 2>&1
rc=$?
set -e
tail -n 25 "$root/build.log"
printf 'build_exit=%s\n' "$rc"
exit "$rc"
'''
r = subprocess.run(['wsl.exe', '-d', 'Instinct-F89-Clean-20261113', '-u', 'root', '--', 'unshare', '--net', '--mount', '--fork', 'sh', '-s'], input=script.encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600)
print(r.stdout.decode(errors='replace'), end='')
print(r.stderr.decode(errors='replace'), end='')
raise SystemExit(r.returncode)
