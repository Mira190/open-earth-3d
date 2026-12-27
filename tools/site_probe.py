#!/usr/bin/env python3
"""Is the site up on both of its hosts, and is what they serve main's latest commit? (docs/OBSERVABILITY.md, "Up and up to date")

    python3 tools/site_probe.py [commit]      # commit: main's HEAD, and with it the age test; without it, up or not only

For each host: the page answers with the site's own HTML, telemetry.js and a city's data answer, and version.json names a
commit. A host behind `commit` is late once that commit is older than GRACE. Exits 1 on a host that is down or late, after
three tries. Standard library only.
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

HOSTS = os.environ.get('SITES', 'https://mira190.github.io/open-earth-3d/ https://open-earth-3d.vercel.app/').split()
GRACE = 3600        # seconds a deployment may take to follow main
FILES = (('', b'Open Earth 3D'), ('telemetry.js', b'OETelemetry'), ('data/cities.json', b'shibuya'))


def get(url):
    t = time.time()
    # (named, so that the hosts' own logs can tell this probe from a visitor)
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'open-earth-3d-probe/1 (+https://github.com/Mira190/open-earth-3d)', 'Cache-Control': 'no-cache'}), timeout=20) as r:
        return r.read(), (time.time() - t) * 1000


def probe(host, commit, age):
    ms = []
    for path, mark in FILES:
        body, t = get(host + path)
        ms.append(t)
        if mark not in body:
            return f'/{path} is not the site\'s'
    served = json.loads(get(f'{host}version.json?{int(time.time())}')[0]).get('commit') or ''
    if not served:
        return 'version.json names no commit'
    if commit and served != commit and age > GRACE:
        return f'serves {served[:8]}, main has been at {commit[:8]} for {age / 3600:.1f} h'
    print(f'ok   {host} serves {served[:8]}, answers in {max(ms):.0f} ms at most')
    return None


def main():
    commit = sys.argv[1] if len(sys.argv) > 1 else ''
    age = time.time() - int(subprocess.run(['git', 'log', '-1', '--format=%ct', commit], capture_output=True, text=True, check=True).stdout) if commit else 0
    bad = 0
    for host in HOSTS:
        for turn in range(3):
            try:
                why = probe(host, commit, age)
            except Exception as e:  # (any answer that is not the site: refused, timed out, not JSON)
                why = f'{type(e).__name__}: {e}'
            if not why:
                break
            time.sleep(0 if turn == 2 else 10)
        if why:
            bad += 1
            print(f'FAIL {host} {why}')
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
