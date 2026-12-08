import subprocess
from pathlib import Path

source = Path('F44-restart-journey-20261207.py').read_bytes()
args = ['wsl.exe', '-d', 'Instinct-F89-Clean-20261113', '-u', 'root', '--', 'unshare', '--net', '--mount', '--fork', 'python3', '-']
result = subprocess.run(args, input=source, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600)
print(result.stdout.decode(errors='replace'), end='')
print(result.stderr.decode(errors='replace'), end='')
print('exit=' + str(result.returncode))
raise SystemExit(result.returncode)
