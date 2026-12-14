"""Compare two consecutive builds, optionally against a retained data release."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def write(path, data):
    path.write_text(json.dumps(data, indent=2, sort_keys=True)+'\n')


def build_command():
    frozen = os.environ.get('ATLAS_SHELL_FROM')
    if frozen:
        return [sys.executable, '-I', '-B', Path(__file__).resolve(), '--shell-from', frozen]
    return [ROOT/'bin/build']


def refresh_shell(reference):
    sys.path.insert(0, str(ROOT/'scripts'))
    from pipeline import DIST, digest, shell_sources, worker_text

    manifest = (reference/'release.json').read_bytes()
    assert reference.resolve() != DIST.resolve() and (DIST/'release.json').read_bytes() == manifest
    files = json.loads(manifest)['files']
    assert {f['path'] for f in files} == {p.relative_to(DIST).as_posix() for p in (DIST/'packs').rglob('*') if p.is_file()}
    for item in files:
        assert digest(DIST/item['path']) == item['sha256'] == digest(reference/item['path'])
    sources = shell_sources()
    with tempfile.TemporaryDirectory(dir=DIST) as tmp:
        stage = Path(tmp)
        (stage/'release.json').write_bytes(manifest)
        for name, source in sources.items():
            target = stage/name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(source.read_bytes())
        (stage/'sw.js').write_text(worker_text(stage, sources))
        for name in sorted(sources, key=lambda name: name == 'sw.js'):
            target = DIST/name
            if not target.exists() or (stage/name).read_bytes() != target.read_bytes():
                target.parent.mkdir(parents=True, exist_ok=True)
                (stage/name).replace(target)


def compare(evidence, reference=None):
    evidence.mkdir(parents=True, exist_ok=True)
    sandbox = ['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)(deny network*)']
    if not Path(sandbox[0]).is_file():
        if sys.platform != 'linux':
            raise RuntimeError('The macOS rebuild requires sandbox-exec')
        sandbox = []
    previous = None
    for run in (1, 2):
        for command in ('build', 'verify'):
            with (evidence / f'offline-{run}-{command}.log').open('wb') as log:
                args = build_command() if command == 'build' else [ROOT/'bin/verify']
                subprocess.run(sandbox + args, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, check=True)
        dist = ROOT / 'dist'
        hashes = {str(f.relative_to(dist)):hashlib.sha256(f.read_bytes()).hexdigest()
                  for f in sorted(dist.rglob('*')) if f.is_file()}
        write(evidence / f'offline-{run}-hashes.json', hashes)
        if previous is not None and hashes != previous:
            raise ValueError('Static file sets or digests differ between builds')
        previous = hashes
    release = json.loads((dist/'release.json').read_bytes())
    result = dict(release=release['id'], identicalFiles=len(hashes),
                  network='macOS Seatbelt deny network*' if sandbox else 'Linux sandbox (no sandbox-exec)',
                  commands={'build':[0,0], 'verify':[0,0]})
    if os.environ.get('ATLAS_SHELL_FROM'):
        result['build_scope'] = 'shell with frozen pack'
    if reference:
        paths = ['release.json', *(f['path'] for f in release['files'])]
        for name in paths:
            if (dist/name).read_bytes() != (reference/name).read_bytes():
                raise ValueError('Reference content differs: '+name)
        result['frozenFiles'] = len(paths)
    write(evidence/'determinism.json', result)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('evidence', type=Path, nargs='?')
    parser.add_argument('--shell-from', type=Path)
    parser.add_argument('--reference', type=Path)
    args = parser.parse_args()
    if args.shell_from:
        refresh_shell(args.shell_from)
    else:
        evidence = args.evidence or Path(os.environ.get('ATLAS_EVIDENCE', ROOT/'.cache/browser-evidence'))
        compare(evidence, args.reference)
