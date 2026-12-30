"""Render controlled Markdown: headings 2-4, paragraphs, lists, rules, tables,
emphasis, strong emphasis, inline code, local story art and approved links.
"""
import argparse
from dataclasses import dataclass
import gzip
import hashlib
from html import escape
from ipaddress import IPv4Address, IPv6Address
import json
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
PAGE = ROOT / 'web/index.html'
VERSION = 'v1.0.0'
ATLAS_LINK = re.compile(r'/(?:#[A-Za-z0-9_%:=-]+|(?:guide|methods|stories)\.html(?:#[A-Za-z0-9_-]+)?)')
TOKEN = re.compile(r'`([^`]+)`|\*\*(.+?)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)]+)\)')


def validate_external(url):
    target = urlsplit(url)
    # Reading port also rejects non-numeric ports and values above 65535.
    if (target.scheme not in ('https', 'http') or not target.hostname
            or target.username is not None or target.netloc.endswith(':') or target.port == 0
            or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in url)):
        raise ValueError('Expected an atlas or absolute HTTP(S) link')
    host = target.hostname
    if target.netloc.startswith('['):
        if not re.fullmatch(r'\[[0-9a-fA-F:.]+\](?::[0-9]+)?', target.netloc):
            raise ValueError('Invalid bracketed host')
        IPv6Address(host)
        return
    host = host.encode('idna').decode('ascii').removesuffix('.')
    if len(host) > 253 or any(not re.fullmatch(r'[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?', label)
                              for label in host.split('.')):
        raise ValueError('Invalid hostname')
    if host.split('.')[-1].isdigit():
        IPv4Address(host)


def inline(text):
    parts = []
    pos = 0
    for m in TOKEN.finditer(text):
        parts.append(plain(text[pos:m.start()]))
        code, strong, em, label, url = m.groups()
        if url:
            attrs = ''
            if not ATLAS_LINK.fullmatch(url):
                validate_external(url)
                attrs = ' target="_blank" rel="noopener noreferrer"'
            parts.append(f'<a href="{escape(url, quote=True)}"{attrs}>{inline(label)}</a>')
        elif code is not None:
            parts.append('<code>'+escape(code)+'</code>')
        else:
            tag = 'strong' if strong is not None else 'em'
            parts.append(f'<{tag}>{inline(strong or em)}</{tag}>')
        pos = m.end()
    return ''.join(parts) + plain(text[pos:])


def plain(text):
    if re.search(r'[`*\[\]]|~~|(?<!\w)_(?=\w)', text):
        raise ValueError('Unsupported inline markup: '+text)
    return escape(text)


def article(name, source):
    lines = source.splitlines()
    chapters, body = [], []
    i = 0
    while i < len(lines):
        line = lines[i]
        i += 1
        if not line:
            continue
        if line == '---':
            body.append('<hr>')
            continue
        heading = re.fullmatch(r'(#{2,4}) (.+)', line)
        if heading:
            level = len(heading[1])
            title = inline(heading[2])
            if level == 3:
                anchor = f'{name}-chapter-{len(chapters)+1}'
                chapters.append((anchor,title))
                body.append(f'<h3 id="{anchor}" tabindex="-1">{title}</h3>')
            else:
                body.append(f'<h{level}>{title}</h{level}>')
            continue
        if line.startswith('|'):
            def cells(row):
                if not row.endswith('|'):
                    raise ValueError('Incomplete table row')
                return [cell.strip() for cell in row[1:-1].split('|')]
            header = cells(line)
            if i >= len(lines) or not all(re.fullmatch(r':?-{3,}:?', c) for c in cells(lines[i])) or len(cells(lines[i])) != len(header):
                raise ValueError('Missing table divider')
            i += 1
            def row(items, tag):
                return '<tr>'+''.join(f'<{tag}>{inline(c)}</{tag}>' for c in items)+'</tr>'
            body.append('<table>'+row(header,'th'))
            while i < len(lines) and lines[i].startswith('|'):
                items = cells(lines[i])
                if len(items) != len(header):
                    raise ValueError('Inconsistent table columns')
                body.append(row(items,'td'))
                i += 1
            body.append('</table>')
            continue
        item = re.match(r'(-|\d+\.) (.+)', line)
        if item:
            tag = 'ul' if item[1]=='-' else 'ol'
            pattern = r'- (.+)' if tag=='ul' else r'\d+\. (.+)'
            body.append('<'+tag+'>')
            i -= 1
            while i < len(lines) and (entry := re.fullmatch(pattern, lines[i])):
                body.append('<li>'+inline(entry[1])+'</li>')
                i += 1
            body.append('</'+tag+'>')
            continue
        if re.match(r'[\s#>+!~]|-{2,}|={2,}', line):
            raise ValueError('Unsupported Markdown block: '+line)
        body.append('<p>'+inline(line)+'</p>')
    if not chapters or not body[0].startswith('<h2>'):
        raise ValueError('Missing guide headings')
    nav = ' '.join(f'<a href="#{anchor}">{title}</a>' for anchor,title in chapters)
    if name == 'user-guide':
        if len(chapters) != 5:
            raise ValueError('Expected five user guide chapters')
        nav = f'<nav aria-label="Contents">{nav} <a href="/methods.html">Methods &amp; Sources</a></nav>'
    else:
        label = 'About chapters' if name == 'about' else 'Dataset guide chapters'
        nav = f'<nav aria-label="{label}">{nav}</nav>'
    return '\n'.join([f'<article id="{name}">', body[0], nav,
                      '<div class="guide-text">', *body[1:], '</div>', '</article>'])


DOCUMENTS = ('README.md','docs/datasets.md','docs/data-model.md','docs/runbook.md','docs/user-guide.md',
             'docs/about-methods.md')
NATURAL_NAMES = {'land':'Land','rivers':'Rivers and lake centerlines','lakes':'Lakes','relief':'Shaded relief'}


@dataclass(frozen=True)
class Story:
    title: str
    dateline: str
    image: str
    alt: str
    caption: str
    paragraphs: list[str]


def story_chapters():
    """The map link at the end of each chapter also identifies its return link."""
    intro, *sections = re.split(r'^## ', (ROOT/'docs/stories.md').read_text(), flags=re.M)
    if not intro.startswith('# Featured Stories\n\n') or len(sections) != 10:
        raise ValueError('Expected ten featured stories')
    chapters = {}
    for number, section in enumerate(sections, 1):
        title, dateline, art, *paragraphs, link = section.strip().split('\n\n')
        image = f'images/stories/story-{number:02}.webp'
        picture = re.fullmatch(r'!\[([^\]\n]+)\]\(\.\./web/' + re.escape(image) + r' "([^"\n]+)"\)', art)
        if not picture or not all(part.strip() for part in picture.groups()):
            raise ValueError('Expected a description and caption for ' + image)
        match = re.fullmatch(r'\[View on the Atlas Map\]\(\./#record=(wikidata:Q\d+)\)', link)
        if not match or match[1] in chapters or not 250 <= len(' '.join(paragraphs).split()) <= 400:
            raise ValueError('Check story length and unique event link in ' + title)
        chapters[match[1]] = Story(title, dateline, image, *picture.groups(), paragraphs)
    return intro.split('\n\n', 1)[1].strip(), chapters


def stylesheet_url(directory):
    version = hashlib.sha256((directory/'style.css').read_bytes()).hexdigest()[:16]
    return '/style.css?v=' + version


def stories_page(head, events):
    from PIL import Image

    intro, chapters = story_chapters()
    if not chapters.keys() <= events.keys():
        raise ValueError('A story must link to a mapped historical event')
    art = (ROOT/'docs/story-landscape.svg').read_text().strip()
    # Older workers strip the query before looking up style.css. Keep the reading
    # layout in this response too, after any stylesheet they might serve.
    css = (ROOT/'web/style.css').read_text()
    shared, atlas = css.split('/* Atlas layout */')
    _, reading = atlas.split('/* Reading styles */')
    contents, cards = [], []
    for i, (key, story) in enumerate(chapters.items(), 1):
        anchor = 'story-' + key.split(':')[1]
        title = escape(story.title)
        with Image.open(ROOT/'web'/story.image, formats=['WEBP']) as mural:
            width, height = mural.size
        loading = 'eager' if i == 1 else 'lazy'
        contents.append(f'<li><a href="#{anchor}"><span>{i:02}</span>{title}</a></li>')
        cards.extend([
            f'<article id="{anchor}" aria-labelledby="{anchor}-title" tabindex="-1">',
            f'<div class="story-date">Chapter {i:02} <span>{inline(story.dateline)}</span></div>',
            f'<h2 id="{anchor}-title">{title}</h2>',
            '<div class="story-reading">',
            '<figure class="story-art">',
            f'<img src="./{story.image}" alt="{escape(story.alt)}" width="{width}" height="{height}" loading="{loading}">',
            f'<figcaption>{escape(story.caption)}</figcaption></figure>',
            '<div class="story-prose">',
            *(f'<p>{inline(p)}</p>' for p in story.paragraphs),
            '</div></div>',
            '<div class="story-end">',
            f'<span>{escape(events[key])}</span>',
            f'<a class="map-link" href="./#record={key}">View on the Atlas Map</a>',
            '<a href="#chapters">All stories ↑</a></div></article>'])
    return '\n'.join([
        head, '<title>Featured Stories · Roman Landscapes</title>',
        '<link rel="icon" href="./icon-192.png">',
        f'<style>{shared}{reading}</style>',
        '</head><body class="story-page"><main>',
        '<nav class="reading-links" aria-label="Atlas"><a href="./">← Back to Atlas</a>'
        '<a href="./guide.html">How to Use</a></nav>',
        '<div class="story-cover"><div><span>Roman Landscapes · 509 BCE – 565 CE</span>',
        f'<h1>Featured Stories</h1><p>{inline(intro)}</p></div>', art, '</div>',
        '<div class="story-book"><nav aria-labelledby="chapters">',
        '<h2 id="chapters" tabindex="-1">Choose a story</h2><ol>', *contents, '</ol></nav>',
        '<div class="chapters">', *cards, '</div></div>',
        '<a href="./">← Back to Atlas</a></main></body></html>', ''])


def outputs(directory):
    release = json.loads((directory/'release.json').read_bytes())
    pack = directory/'packs'/release['id']
    sources = json.loads((pack/'sources.json').read_bytes())['sources']
    size = release['bytes']
    assert size == sum(f['bytes'] for f in release['files'])
    amount = f'{size:,} bytes ({size/2**20:.1f} MiB / {size/10**6:.2f} MB)'
    with gzip.open(pack/'catalog.json.gz') as stream:
        records = json.load(stream)['records']
    with gzip.open(pack/'relations.json.gz') as stream:
        edges = json.load(stream)
    people = [r['layers'] for r in records if r['render_kind']=='history_person']
    towns = {e['to'] for e in edges if e['group'] in ('event_town','person_activity_town','person_biography_town')}
    counts = [len(records), len(sources), sum(s['accounting'].get('evidence_records',0) for s in sources),
              sum(r['render_kind']=='history_event' for r in records),len(people),sum('people' in x for x in people),
              sum('people-biography' in x for x in people),sum(len(x)==2 for x in people),people.count(['people-biography']),len(towns)]
    assert counts == [75223,16,23385,324,1208,414,944,150,794,383]
    files = {}
    for name in DOCUMENTS:
        text = (ROOT/name).read_text()
        text, count = re.subn(r'[\d,]+ bytes \([\d.]+ MiB / [\d.]+ MB\)', amount, text)
        assert count == 1, name
        assert VERSION in text, name
        for n in counts:
            assert re.search(r'(?<![\d,])'+f'{n:,}'+r'(?![\d,])',text), (name,n)
        text = re.sub(r'Across [\d,]+ detail shards', f"Across {len({r['detail'] for r in records}):,} detail shards", text)
        text = re.sub(r'The [\d,]+ links include', f'The {len(edges):,} links include', text)
        files[name] = text
    about = article('about', files['docs/about-methods.md'])
    guide = article('guide', files['docs/datasets.md'])
    user_guide = article('user-guide', files['docs/user-guide.md'])
    ids = {r['id'] for r in records}
    targets = re.findall(r'href="/#record=([^"]+)"', user_guide)
    assert len(set(targets)) == len(targets) == 8
    for key in targets:
        assert unquote(key) in ids, key
    sizes = {r['id']:r.get('accounting',{}) for r in sources}
    credits, limitations = [], []
    for source in sources:
        key = source['id']
        title = source.get('label') or 'Natural Earth · '+NATURAL_NAMES[key.removeprefix('natural-earth-')]
        version = source.get('archive_version') or source['version']
        counts = sizes[key]
        inventory = ', '.join(f'{k.replace("_"," ")}: {v:,}' for k,v in counts.items() if type(v) is int)
        def link(url, label):
            return f'<a href="{escape(url, quote=True)}" rel="noopener noreferrer" target="_blank">{escape(label)}</a>'
        credits.append(f'<li><h3>{escape(title)}</h3><p>{escape(str(version))} · {escape(inventory)}</p><p>{escape(source["citation"])}</p>'
                       f'<p>{link(source["landing_url"],"Source record")} · {link(source["terms_url"],"Source terms")}</p><p>{escape(source["terms"])}</p>')
        if source.get('notice'):
            credits.append('<pre>'+escape(source['notice'])+'</pre>')
        credits.append('</li>')
        notes = [*source.get('limitations', []), *(n['message'] for n in source.get('warnings', []))]
        if notes:
            limitations.append('<h3>'+escape(title)+'</h3><ul>'+''.join('<li>'+escape(n)+'</li>' for n in dict.fromkeys(notes))+'</ul>')
    stylesheet = f'<link rel="stylesheet" href="{stylesheet_url(ROOT/"web")}">'
    head = ('<!doctype html><html lang="en"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">' + stylesheet)
    page = [head,
            '<title>Methods and sources · Roman Landscapes</title><link rel="icon" href="/icon-192.png"></head><body class="methods">',
            '<main><a href="/">← Back to Atlas</a><h1>Methods and sources</h1><nav aria-label="Page sections">',
            '<a href="/guide.html">How to Use</a> · <a href="/stories.html">Featured Stories</a> · <a href="#about">About</a> · <a href="#sources">Sources</a> · <a href="#disclaimers">Source limits</a> · <a href="#guide">Dataset Guide</a></nav>',
            about, '<section id="sources"><h2>Sources and terms</h2><ol id="credits">', *credits, '</ol></section>',
            '<section id="disclaimers"><h2>Methods and source limits</h2>', *limitations, '</section>', guide, '</main></body></html>']
    footer = ('<nav class="footer-links" aria-label="Atlas reading"><a href="/guide.html">How to Use</a> · '
              '<a href="/methods.html#guide">Dataset Guide</a> · '
              '<a href="/methods.html#about">About</a><br>\n        '
              '<a href="/methods.html#sources">Methods, Sources &amp; Disclaimers ↗</a></nav>')
    index, replaced = re.subn(r'<link rel="stylesheet" href="/style\.css(?:\?v=[0-9a-f]+)?">', stylesheet, PAGE.read_text())
    assert replaced == 1
    files['web/index.html'], replaced = re.subn(r'<nav class="footer-links".*?</nav>', footer, index, flags=re.S)
    assert replaced == 1
    assert f'data-version="{VERSION}"' in files['web/index.html']
    mission = about.split('id="about-chapter-1"', 1)[1].split('</h3>', 1)[1].split('<h3 ', 1)[0].strip()
    files['web/index.html'], replaced = re.subn(r'<div id="mission-copy"[^>]*>.*?</div>',
        '<div id="mission-copy" tabindex="0" role="region" aria-label="Mission and attribution">'+mission+'</div>', files['web/index.html'], flags=re.S)
    assert replaced == 1
    files['web/methods.html'] = '\n'.join(page)+'\n'
    files['web/stories.html'] = stories_page(head, {r['id']: r['label'] for r in records
                                                   if r['render_kind'] == 'history_event' and 'events' in r['layers']})
    files['web/guide.html'] = '\n'.join([
        head, '<title>How to Use · Roman Landscapes</title><link rel="icon" href="/icon-192.png">',
        '</head><body class="methods guide-page">',
        '<main><div class="reading-links"><a href="/">← Back to Atlas</a>'
        '<a class="stories-link" href="/stories.html">Featured Stories</a></div><h1>How to Use Roman Landscapes</h1>',
        user_guide, '</main></body></html>', ''])
    return files


def check(directory):
    for name,text in outputs(directory).items():
        assert (ROOT/name).read_bytes() == text.encode(), name
    runbook = (ROOT/'docs/runbook.md').read_text()
    assert all('`'+key+'`' in runbook for key in ('ATLAS_LEGACY','ATLAS_PREVIOUS','ATLAS_PREVIOUS_PATCH'))
    html = (ROOT/'web/methods.html').read_text()
    assert html.count('<h3 id="about-chapter-') == 3 and 'href="/guide.html"' in html
    assert '<script' not in (ROOT/'web/guide.html').read_text()
    stories = (ROOT/'web/stories.html').read_text()
    assert '<script' not in stories and stories.count('>View on the Atlas Map</a>') == 10
    assert html.count('<h3 id="guide-chapter-') == 13 and html.count('>Source terms</a>') == 16
    assert all(f'id="{key}"' in html for key in ('about','guide','sources','disclaimers'))
    assert '<script' not in html and '258 relief tiles' in html and '394' in html
    assert all('/methods.html#'+key in PAGE.read_text() for key in ('guide','about','sources'))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    parser.add_argument('--dist', type=Path, default=ROOT/'dist')
    args = parser.parse_args()
    if not args.check:
        for name,text in outputs(args.dist).items():
            (ROOT/name).write_text(text)
    check(args.dist)
