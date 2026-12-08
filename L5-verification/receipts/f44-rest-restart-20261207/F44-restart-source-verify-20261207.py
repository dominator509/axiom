import hashlib, io, json, subprocess, tarfile

repo = r'C:\dev\AXIOM-wt-f44-restart-20261207'
commit = '8b5cfdc1100dc846754102b879e20e478bec113a'
archive = subprocess.run(['git', '-C', repo, 'archive', commit], check=True, stdout=subprocess.PIPE).stdout
entries = {}
with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
    for item in tar:
        if item.isfile(): entries[item.name] = hashlib.sha256(tar.extractfile(item).read()).hexdigest()
code = '''import hashlib,json,pathlib,sys\nroot=pathlib.Path('/opt/axiom-f44-restart-8b5cfdc-20261207a/source')\nexpected=json.loads(sys.stdin.read())\nbad=[]\nfor name,digest in expected.items():\n p=root/name\n if not p.is_file() or hashlib.sha256(p.read_bytes()).hexdigest()!=digest: bad.append(name)\nprint(json.dumps({'source_files':len(expected),'mismatches':bad}))\nsys.exit(bool(bad))\n'''
args = ['wsl.exe', '-d', 'Instinct-F89-Clean-20261113', '-u', 'root', '--', 'python3', '-c', code]
result = subprocess.run(args, input=json.dumps(entries).encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180)
print(result.stdout.decode(errors='replace'), end='')
print(result.stderr.decode(errors='replace'), end='')
raise SystemExit(result.returncode)
