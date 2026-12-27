"""Check source and unpacked distribution text without modifying upstream inputs."""
import gzip
import re

# Han, kana, Hangul and Bopomofo, excluding shared punctuation in font tables.
CJK = re.compile(
    r'[\u1100-\u11ff\u2e80-\u2fdf\u3005-\u3007\u3021-\u3029\u3038-\u303b'
    r'\u3041-\u309f\u30a1-\u30fa\u30fc-\u318f\u3190-\u31ff\u3200-\u4dbf'
    r'\u4e00-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\uff66-\uffdc'
    r'\U00016fe2-\U00016fe3\U00016ff0-\U00016ff1\U0001aff0-\U0001b16f'
    r'\U0001f200-\U0001f2ff\U00020000-\U0003347f]'
)
# Keep the accompanying punctuation and full-width forms escaped in data too.
DATA_CJK = re.compile(CJK.pattern + r'|[\u2ff0-\u303f\u30a0\u30fb\ufe10-\ufe1f\ufe30-\ufe6f\uff01-\uff65\uffe0-\uffee]')
# Character classes let this check apply to its own source as well.
ATTRIBUTION = re.compile(rb'\b[f]ang\b|[x]injie|[c]lassical[ -]cat|[l]atingreek')


def check_file(path, name, forbidden=ATTRIBUTION):
    raw = path.read_bytes()
    if path.suffix == '.gz':
        raw = gzip.decompress(raw)
    if forbidden.search(name.lower().encode()) or forbidden.search(raw.lower()):
        raise ValueError(f'Forbidden attribution in {name}')
    scripts = DATA_CJK if path.suffix in ('.json', '.geojson', '.gz') else CJK
    if CJK.search(name) or (b'\0' not in raw and scripts.search(raw.decode('utf-8'))):
        raise ValueError(f'Unexpected script in {name}')


def check_tree(root, dist, forbidden=ATTRIBUTION):
    """Only the source tree and the exact site being checked are public."""
    private = {root/name for name in ('.git', '.venv', '.cache', 'venv', 'node_modules',
                                      '.state', '.wrangler', 'artifacts', 'data/raw', 'dist')}
    counts = {}
    for base, group in ((root, 'source'), (dist, 'dist')):
        counts[group] = 0
        for folder, dirs, files in base.walk():
            if base == root:
                dirs[:] = [d for d in dirs if folder/d not in private and d != '__pycache__']
            for name in files:
                path = folder/name
                if base == root and (path in private or path.suffix in ('.pyc', '.pyo')):
                    continue
                rel = path.relative_to(base).as_posix()
                if path.is_symlink():
                    raise ValueError(f'Unexpected link in {group}/{rel}')
                check_file(path, f'{group}/{rel}', forbidden)
                counts[group] += 1
    return counts
