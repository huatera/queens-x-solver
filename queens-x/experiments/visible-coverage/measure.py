import json
import os
from pathlib import Path
import subprocess
import sys
import time
import psutil


game = psutil.Process(int(sys.argv[1]))
port = int(os.environ.get('QUEENS_X_DEBUG_PORT', '9223'))
assert game.name().lower() == 'xqueens.exe'
assert any(s.laddr.port == port and s.status == 'LISTEN' for s in game.net_connections(kind='tcp'))
directory = Path(sys.argv[2]).resolve()
directory.mkdir(exist_ok=True)
script = Path(__file__).with_name('live-series.js')
for p in psutil.process_iter(['name', 'cmdline']):
    if p.info['name'] == 'node.exe' and any(a.endswith('live-series.js') for a in p.info['cmdline'] or []):
        raise RuntimeError('Live series already running')


def sample(process):
    times = process.cpu_times()
    return times.user + times.system, process.memory_info().rss


with subprocess.Popen(['node', script, directory, *sys.argv[3:]]) as child:
    solver = psutil.Process(child.pid)
    group = []
    last = 0
    with (directory / f'{child.pid}-{time.time_ns()}.samples').open('x') as log:
        while child.poll() is None:
            now = time.time()
            if now - last >= 2:
                group = [game] + [p for p in game.children(recursive=True) if p.name().lower() == 'xqueens.exe']
                last = now
            try:
                cpu, rss = sample(solver)
                app = {p.pid: sample(p) for p in group}
                print(json.dumps([round(now*1000), child.pid, cpu, rss, app]), file=log, flush=True)
            except psutil.NoSuchProcess:
                last = 0
            time.sleep(0.2)
    sys.exit(child.returncode)
