import subprocess

repo = r'C:\dev\AXIOM-wt-f44-restart-20261207'
root = '/opt/axiom-f44-restart-8b5cfdc-20261207a'
wsl = ['wsl.exe', '-d', 'Instinct-F89-Clean-20261113', '-u', 'root', '--']
subprocess.run(wsl + ['mkdir', '-m', '755', root], check=True)
subprocess.run(wsl + ['mkdir', '-m', '755', root + '/source'], check=True)
archive = subprocess.run(['git', '-C', repo, 'archive', '8b5cfdc1100dc846754102b879e20e478bec113a'], check=True, stdout=subprocess.PIPE).stdout
subprocess.run(wsl + ['tar', '-xf', '-', '-C', root + '/source'], input=archive, check=True)
script = r'''set -eu
test "$WSL_DISTRO_NAME" = Instinct-F89-Clean-20261113
root=/opt/axiom-f44-restart-8b5cfdc-20261207a
old=/opt/axiom-f44-rest-20261206b
test ! -e "$root/source/node_modules"
test ! -e "$root/db"
cp -a "$old/source/node_modules" "$root/source/node_modules"
for p in "$old"/source/packages/*/node_modules; do
  test -d "$p" || continue
  package=$(basename "$(dirname "$p")")
  test -d "$root/source/packages/$package" || continue
  test ! -e "$root/source/packages/$package/node_modules"
  cp -a "$p" "$root/source/packages/$package/node_modules"
done
cp -a "$old/journey-20261206c/db" "$root/db"
printf 'source=8b5cfdc1100dc846754102b879e20e478bec113a\n'
printf 'copied_dependency_lock_sha256='
sha256sum "$old/source/pnpm-lock.yaml" | cut -d' ' -f1
printf 'current_source_lock_sha256='
sha256sum "$root/source/pnpm-lock.yaml" | cut -d' ' -f1
printf 'copied_database_control='
/usr/lib/postgresql/16/bin/pg_controldata "$root/db" | grep 'Database cluster state'
du -sb "$root/source/node_modules" "$root/db"
'''
result = subprocess.run(wsl + ['sh', '-s'], input=script.encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600)
print(result.stdout.decode(errors='replace'), end='')
print(result.stderr.decode(errors='replace'), end='')
raise SystemExit(result.returncode)
