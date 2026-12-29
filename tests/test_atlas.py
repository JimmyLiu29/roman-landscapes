"""Small synthetic cases for the atlas adapters and offline entry points."""
from contextlib import chdir
import copy
import csv
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import foundation
import inputs
from atlas import economy, fields, history, model
from preprocess import encoded, output_directory, release_id


class AtlasTests(unittest.TestCase):
    def test_acquisition_scope_and_argument_forwarding(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for d in ('scripts','bin','data','.venv/bin'):
                (root/d).mkdir(parents=True)
            shutil.copy2(ROOT/'bin/acquire', root/'bin/acquire')
            shutil.copyfile(ROOT/'scripts/inputs.py',root/'scripts/inputs.py')
            (root/'.venv/bin/python').symlink_to(sys.executable)
            raw = b'Synthetic input'
            lock = hashlib.sha256(raw).hexdigest()
            records = []
            for name in sorted(inputs.FOUNDATION | inputs.ADDITIONS):
                record = dict(id=name, path='data/'+name, sha256=lock, bytes=len(raw),
                              landing_url='https://example.org/snapshot', url='unused')
                if name not in inputs.FOUNDATION:
                    record['acquisition_mode'] = 'pinned_local_snapshot'
                else:
                    (root/record['path']).write_bytes(raw)
                records.append(record)
            (root/'data/source-manifest.json').write_text(json.dumps({'schema':1, 'sources':records}))
            (root/'data/oxford-water').write_bytes(b'corrupted')
            self.assertEqual(subprocess.run([root/'bin/acquire','--scope','foundation'],capture_output=True).returncode,0)
            for args in ([], ['--scope','all']):
                result = subprocess.run([root/'bin/acquire',*args],capture_output=True,text=True)
                self.assertNotEqual(result.returncode,0)
                self.assertTrue(all('data/'+name in result.stderr for name in inputs.ADDITIONS))
                self.assertIn(lock,result.stderr)
            with patch('urllib.request.urlopen') as network, self.assertRaises(ValueError):
                inputs.acquire('all',root=root,download=True)
            network.assert_not_called()

    def test_wreck_repair_requires_actual_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'fiction.xlsx'
            path.write_bytes(b'Unrelated synthetic workbook')
            with self.assertRaisesRegex(AssertionError,'column repair'):
                economy.wreck_rows({'path':str(path),'sha256':'eaf55526903599c0ef4ca10bc34daf942317f24649f6a253ab8b56876338bc2c'})

    def test_wreck_site_keys(self):
        from collections import defaultdict
        from unittest.mock import Mock
        package = Mock()
        package.add.side_effect = lambda *args, **kwargs: ({}, {})
        rows = [defaultdict(str, {'locid':site, 'Wreck ID':str(i), 'Site Name':'Bay'})
                for i, site in enumerate(('1384', '1384', ''), 1)]
        with patch.object(economy, 'wreck_rows', return_value=(
                {'Amphorae':[], 'Shipwreck Objects':[]}, rows, {})), \
                patch.object(economy, 'table_rows', return_value=[]):
            economy.shipwrecks(package, {'id':'oxford-shipwrecks'})
        self.assertEqual([call.kwargs['aliases'] for call in package.add.call_args_list[:3]],
                         [['Bay', '1384'], ['Bay', '1384'], ['Bay']])

    def test_exact_containment(self):
        def claim(target, rank='normal'):
            return dict(id='claim-' + target, rank=rank,
                        mainsnak=dict(snaktype='value', datavalue=dict(value=dict(id=target))))
        entities = {'Q1':{'claims':{'P361':[claim('Q2'), claim('Q4')]}},
                    'Q2':{'claims':{'P131':[claim('Q3'), claim('Q5')]}}}
        link = {'via':'Q1/P361/Q2/P131/documented-town-correspondence', 'node':'town'}
        crosswalk = {('town', 'documented-town-correspondence'):{'Q3'}}
        self.assertEqual(list(history.containment_ids(link, entities, crosswalk)), ['claim-Q2', 'claim-Q3'])
        entities['Q1']['claims']['P361'][0]['rank'] = 'deprecated'
        with self.assertRaisesRegex(AssertionError, 'Unsupported containment'):
            list(history.containment_ids(link, entities, crosswalk))

    def test_chronology_rank_and_office_qualifiers(self):
        def date(year):
            return dict(datatype='time', snaktype='value', datavalue={'value':{
                'time':f'+{year:04}-00-00T00:00:00Z', 'precision':9,
                'calendarmodel':'http://www.wikidata.org/entity/Q1985786'}})
        claims = [('P569', dict(id=str(i), rank=rank, mainsnak=snak)) for i, (rank, snak) in
                  enumerate([('deprecated', date(41)), ('normal', date(39)), ('preferred', date(38))])]
        dates = [history.time_item(prop, claim) for prop, claim in claims]
        for n, expected in enumerate(('Deprecated: 41 CE', '39 CE', '38 CE'), 1):
            summary, preview = history.headline_dates(dates[:n], claims[:n])
            self.assertEqual(summary['Birth'], expected)
            self.assertIn(expected, preview)
        unknown = dict(id='unknown', rank='normal', mainsnak={'snaktype':'somevalue'})
        self.assertIn('Unknown', history.headline_dates(
            [history.time_item('P569', unknown)], [('P569', unknown)])[1])
        office = dict(id='office', rank='normal', mainsnak={'snaktype':'value'},
                      qualifiers={'P585':[date(448)], 'P580':[date(447)], 'P582':[date(449)]})
        person = {'claims':{'P39':[office, dict(office, rank='deprecated')]}}
        self.assertFalse(history.time_statements(person))
        items = history.office_dates(person)
        self.assertEqual([item['year'] for item in items], [448, 447, 449])
        for item in items:
            self.assertEqual((item['calendar'], item['precision'], item['statement_id']),
                             ('Julian', 9, 'office'))
            self.assertTrue(item['label'].startswith('Office '))

    def test_field_modes(self):
        for text in ('re<p>ublica','Ptolem<a>ios','<a>ugusti','<i>mp(erator)','q<u>i','A &amp; B','a\n b'):
            row={'title':text}
            self.assertEqual(fields.clean_fields(row)['title'],' '.join(text.split()))
            self.assertEqual(fields.clean_fields(row,frozenset(row)),foundation.plain_fields(row))
        self.assertEqual(fields.clean_fields({'a':'<b>Test</b>'},{'a'}),{'a':'Test'})

    def test_gazetteer_readings_match_foundation(self):
        class Capture:
            def __init__(self):
                self.ids=set()
                self.details={}
            def add(self,key,label,source,kind,native,geometry,**kwargs):
                self.ids.add(key)
                self.details[key]={}
                return {},self.details[key]
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            place={'id':'1','title':'<b>Site</b>','representative_longitude':'20','representative_latitude':'35'}
            name=dict(id='2',place_id='1',title='<p>Example</p>',attested_form='',name_type='undefined',
                      romanized_form_1='',romanized_form_2='',romanized_form_3='')
            for filename,row in [('places.csv',place),('pleiades-v4.1-names.csv',name)]:
                with (root/filename).open('w',newline='') as f:
                    writer=csv.DictWriter(f,fieldnames=row)
                    writer.writeheader()
                    writer.writerow(row)
            a,b=Capture(),Capture()
            record=dict(path='places.csv',assets=[dict(path='pleiades-v4.1-names.csv')])
            with patch.object(foundation,'ROOT',root):
                foundation.gazetteer(a,copy.deepcopy(record))
                model.gazetteer(b,copy.deepcopy(record),set())
            self.assertEqual(a.details,b.details)

    def test_road_type_contract(self):
        from atlas.validate import check_road_types
        common = dict(occurrence_id='a#roads', record_id='a', label='Example', source='itinere',
                      kind='Road segment', certainty='Certain', ferry=False)
        main = {'properties':dict(common, road_type='Main Road')}
        secondary = {'properties':dict(common, road_type='Secondary Road')}
        features = [main]*5698 + [secondary]*9071
        check_road_types(features)
        for invalid in (common, dict(common, road_type=None), dict(common, road_type='Other'), main['properties']):
            with self.subTest(invalid=invalid), self.assertRaises(AssertionError):
                check_road_types([*features[:-1], {'properties':invalid}])

    def test_display_precision_and_native_text(self):
        native = {'Corrected into dr. A':'4.87654321','Notes':'first_x000D_second','Missing':'NULL',
                  'Reference':'https://example.org/name.2014-05-29.9987667579'}
        for raw, display in [('9.1954022900000001E-2','0.092'), ('6.8965517200000007e-2','0.069')]:
            self.assertEqual(fields.drachma_value(raw), display)
        self.assertEqual(fields.clean_fields({'longitude':'-4.4e-05'}), {'longitude':'-4.4e-05'})
        before = native.copy()
        self.assertEqual(fields.clean_fields(native), {'Corrected into dr. A':'4.8765','Notes':'first second',
                         'Missing':'Not stated','Reference':before['Reference']})
        self.assertEqual(native,before)
        line = {'type':'LineString','coordinates':[[1.1111112,2],[1.1111113,2]]}
        self.assertEqual(model.quantize_geometry(line),7)
        self.assertEqual(len(set(map(tuple,line['coordinates']))),2)

    def test_coordinate_priority(self):
        for x,y,expected in [(None,20,'missing_coordinate'),('nan',21,'missing_coordinate'),
                ('0.0','0','placeholder_zero'),(80,33,'outside_map_bounds'),(12,34,'mapped')]:
            self.assertEqual(fields.coordinate_status(x,y),expected)
            self.assertEqual(economy.point(x,y),{'type':'Point','coordinates':[12.,34.]} if expected=='mapped' else None)

    def test_date_boundaries(self):
        for source,key,n,sentinel in [('itinere','Lower_Date',0,'uncertain_zero'),('itinere','Up_Date_E',9999,'missing_9999'),
                ('oxford-presses','post_0',-999,'unspecified_bound'),('oxford-presses','ante_0',999,'unspecified_bound'),
                ('oxford-karanis','transyear','42339','spreadsheet_date_coercion')]:
            item,=fields.source_dates({key:n},[key],source)
            self.assertEqual((item['raw'],item['year'],item['sentinel']),(n,None,sentinel))
        item,=fields.source_dates({'ante_0':'9999'},['ante_0'],'oxford-presses')
        self.assertEqual((item['display'],item['raw'],item['year']),('9999','9999',None))
        stmt={'id':'s','mainsnak':{'datavalue':{'value':{'time':'+0000-01-01T00:00:00Z','precision':11,'calendarmodel':'Q1985786'}}}}
        self.assertEqual(history.time_item('P585',stmt)['display'],'0 (source value)')

    def test_parallel_currency_fields_and_water_notice(self):
        row={'Corrected into dr. decimals A':'12','Corrected into dr. decimals A [Z]':'3'}
        self.assertEqual(fields.corrected_drachma(row),row)
        self.assertEqual(fields.clean_fields({'word':'κυκλ(ευ   )'}), {'word':'κυκλ(ευ )'})
        self.assertIn('water_archive_only', model.NOTICES['economy_water_reference'])

    def test_water_companion_bijection(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'words.json'
            source = {'assets': [{'path': str(path)}]}
            rows = [dict(source_row=i, docname='Doc  A', drline=str(i), drword='????(??   )')
                    for i in range(2, 624)]
            entries = [dict(source_row=i, docname='Doc A', drline=str(i),
                            drword_greek_verbatim='κυκλ(ευ   )', drword_greek='κυκλ(ευ )')
                       for i in range(2, 624)]
            path.write_text(json.dumps({'records': entries[::-1]}))
            self.assertEqual(economy.water_words(source, rows)[2], entries[0])
            for change in (dict(source_row=3), dict(docname='B'), dict(drline='9'),
                           dict(drword_greek_verbatim='κυκλ(ευ  )'), dict(drword_greek_verbatim='κυκλ(ε?   )'),
                           dict(drword_greek='wrong')):
                with self.subTest(change=change), self.assertRaises(AssertionError):
                    path.write_text(json.dumps({'records': [{**entries[0], **change}, *entries[1:]]}))
                    economy.water_words(source, rows)
        self.assertEqual(economy.water_reading('irrigation. ...??? ??[?]...'), 'irrigation. […]')
        self.assertEqual(economy.water_reading('saqiya?'), 'saqiya [uncertain]')

    def test_greek_search(self):
        subprocess.run(['node', '--input-type=module', '-e', '''
            import assert from 'node:assert/strict';
            import {normalize, searchIndex} from './web/search.js';
            const terms = ['μηχανή', 'ὑδροπάροχος'];
            const rows = terms.map((word, i) => ({id: String(i), source: 'oxford-water',
                label: 'Document', layers: [], aliases: [word], search_terms: word}));
            const {search} = searchIndex(rows);
            for (const [i, query] of ['μηχανη', 'υδροπαροχος'].entries()) {
                assert.equal(normalize(terms[i]), normalize(query));
                for (const q of [terms[i], query, query.replace(/ς$/, 'σ')])
                    assert.deepEqual([...search(q, 'oxford-water')].map(x => x.record), [rows[i]]);
            }
        '''], cwd=ROOT, check=True)

    def test_identity_covers_semantics(self):
        desc=dict(schema=1,app_schema=2,archives=[{'collection_notices':[]}],datasets=[{'group':'economy'}],files=[])
        original=release_id(desc)
        for key in ('app_schema','archives','datasets'):
            changed=copy.deepcopy(desc)
            if key=='app_schema': changed[key]=3
            if key=='archives': changed[key][0]['collection_notices'].append('Notice')
            if key=='datasets': changed[key][0]['group']='foundation'
            self.assertNotEqual(release_id(changed),original)

    def test_relative_output_and_protected_tree(self):
        with tempfile.TemporaryDirectory() as tmp, chdir(tmp):
            self.assertEqual(output_directory('candidate'), Path(tmp).resolve()/'candidate')
        with self.assertRaises(ValueError):
            output_directory(ROOT/'.state'/'candidate')

    def test_event_overviews_and_stories(self):
        from render_docs import story_chapters
        rows = json.loads((ROOT/'data/wikidata/selection.json').read_bytes())['records']['events']
        events = {'wikidata:'+r['id'] for r in rows}
        self.assertEqual(len(events), 324)
        overviews = history.read_overviews(events)
        self.assertEqual(set(overviews), events)
        for name in ('Veii', 'Fidenates', 'Rome', 'Tolumnius', 'Cossus'):
            self.assertIn(name, overviews['wikidata:Q3636429'])
        _, chapters = story_chapters()
        self.assertEqual(len(chapters), 10)
        self.assertLess(set(chapters), events)
        self.assertEqual(len({story.title for story in chapters.values()}), 10)
        sample = json.dumps(next(iter(overviews.values())))
        for keys, data in [(['a'], '{}'), (['a'], '{"a":"too short"}'), (['a'], '{"b":'+sample+'}'),
                           (['a'], '{"a":'+sample+',"a":'+sample+'}'),
                           (['a', 'b'], '{"a":'+sample+',"b":'+sample+'}')]:
            with self.subTest(data=data), patch.object(Path, 'read_text', return_value=data), self.assertRaises(ValueError):
                history.read_overviews(keys)

    def test_story_art(self):
        from PIL import Image
        from pipeline import shell_sources
        from render_docs import story_chapters
        _, chapters = story_chapters()
        web = ROOT/'web'
        expected = [f'images/stories/story-{i:02}.webp' for i in range(1, 11)]
        self.assertEqual([s.image for s in chapters.values()], expected)
        self.assertEqual({p for p in shell_sources() if p.startswith('images/')}, set(expected))
        self.assertEqual(len({s.alt for s in chapters.values()}), 10)
        self.assertLess(sum((web/p).stat().st_size for p in expected), 1_100_000)
        self.assertEqual(len({hashlib.sha256((web/p).read_bytes()).digest() for p in expected}), 10)
        for name in expected:
            with self.subTest(name=name), Image.open(web/name) as image:
                image.load()
                self.assertEqual((image.format, image.size), ('WEBP', (810, 540)))
                self.assertFalse({'exif', 'xmp'} & image.info.keys())

    def test_story_requires_local_art_with_alt_text(self):
        from render_docs import story_chapters
        source = (ROOT/'docs/stories.md').read_text()
        image = next(line for line in source.splitlines() if line.startswith('!['))
        for bad in ('', '![]' + image.split(']', 1)[1], image.replace('01.webp', '02.webp'),
                    image.replace('../web/', 'https://example.org/'), image.replace('../web/', '../web/../')):
            with self.subTest(bad=bad), patch.object(Path, 'read_text', return_value=source.replace(image, bad)), \
                    self.assertRaises(ValueError):
                story_chapters()

    def test_stylesheet_revision_and_precache(self):
        from pipeline import shell_sources, worker_text
        from render_docs import stylesheet_url
        web = ROOT/'web'
        url = '/style.css?v=' + hashlib.sha256((web/'style.css').read_bytes()).hexdigest()[:16]
        for name in ('index.html', 'stories.html', 'guide.html', 'methods.html'):
            self.assertIn(f'href="{url}"', (web/name).read_text())
        stories = (web/'stories.html').read_text()
        self.assertIn('.story-reading', stories.split('</head>')[0])
        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp)
            sources = shell_sources()
            for name, source in sources.items():
                (stage/name).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, stage/name)
            (stage/'release.json').write_bytes(b'{}')
            for _ in range(2):
                worker = worker_text(stage, sources)
                self.assertEqual(worker.count(json.dumps(url)), 2)  # precache and integrity
                self.assertNotIn('"/style.css"', worker)
                for i in range(1, 11):
                    self.assertEqual(worker.count(f'"/images/stories/story-{i:02}.webp"'), 2)
                with (stage/'style.css').open('a') as css:
                    css.write('\n')
                self.assertNotEqual(url, stylesheet_url(stage))
                url = stylesheet_url(stage)

    def test_source_encoding_round_trip(self):
        from public_text import DATA_CJK
        example = {'original': 'μηχανή \u4e2d\u3042\uac00\U00020000\u30fb\u3001', 'literal': r'\u4e2d'}
        data = encoded(example)
        self.assertIsNone(DATA_CJK.search(data.decode()))
        self.assertIn('μηχανή'.encode(), data)
        self.assertEqual(json.loads(data), example)

    @unittest.skipUnless((ROOT / 'data/raw').is_dir(), 'Full build requires locked source snapshots')
    def test_offline_site_build(self):
        from rebuild import build_command
        for command in (build_command(), [ROOT/'bin/verify']):
            subprocess.run(command, check=True, stdout=subprocess.PIPE)
        release = json.loads((ROOT / 'dist/release.json').read_bytes())
        self.assertEqual(release['app_schema'], 2)
        self.assertRegex(release['id'], r'^atlas-[a-f0-9]{16}$')
        self.assertEqual(release['id'], 'atlas-0ada2d2a3a57bcc6')
        self.assertEqual(len(release['files']), 433)
        pack = ROOT / 'dist/packs' / release['id']
        self.assertEqual(hashlib.sha256((pack/'relief.pmtiles').read_bytes()).hexdigest(),
                         'cbc341773635ef4d933cd9b7e0c46b701e61d1e141aa75aa12b687f05ff907c4')
        with gzip.open(pack / 'catalog.json.gz') as f:
            records = {r['id']: r for r in json.load(f)['records']}
        events = {k:r for k,r in records.items() if r['render_kind']=='history_event'}
        overviews = history.read_overviews(events)
        self.assertEqual(len(events), 324)
        featured = set()
        for shard in {r['detail'] for r in events.values()}:
            with gzip.open(pack/shard) as f:
                batch = json.load(f)
            for key, row in events.items():
                if row['detail'] == shard:
                    item = batch[key]
                    self.assertEqual(item['overview'], overviews[key])
                    self.assertTrue(item['native'] and item['dates'] and item['occurrences']['events'])
                    if item.get('featured'):
                        featured.add(key)
        stories = (ROOT/'dist/stories.html').read_text()
        self.assertEqual(len(featured), 10)
        self.assertEqual(stories.count('>View on the Atlas Map</a>'), 10)
        for key in featured:
            self.assertIn(f'href="./#record={key}"', stories)
        self.assertIn('"/stories.html"', (ROOT/'dist/sw.js').read_text())

        def detail(key):
            with gzip.open(pack / records[key]['detail']) as f:
                return json.load(f)[key]

        for key, word in [('water:row:2','ὑδροπάροχος'), ('water:row:10','κηλώνειον')]:
            item = detail(key)
            self.assertEqual(item['native']['drword'], word)
            self.assertEqual(dict(item['summary'])['Greek word (drword)'], word)
            self.assertIn(word, records[key]['aliases'])
            self.assertIn(word, records[key]['search_terms'])
            self.assertTrue(records[key]['meta'].startswith(word + ' · '))

        guide = (ROOT/'web/guide.html').read_text()
        roma = detail('hanson:Hanson2016_992')['tables']
        area, = roma['Areas']
        self.assertEqual((area['source_row'], area['Area'], area['Estimate Basis']),
                         (612, '1783', 'Fourteen Augustan regions'))
        self.assertEqual((len(roma['Civic Status']), len(roma['Monuments'])), (2, 236))
        self.assertIn('1,783 ha', guide)
        for wreck, site, cargo, amphorae, finds in [(69, '875', True, 3, 8), (8023, '1715', False, 0, 1)]:
            key = f'shipwrecks:wreck:{wreck}'
            item = detail(key)
            self.assertIn(f'/#record=shipwrecks%3Awreck%3A{wreck}"', guide)
            self.assertIn(site, records[key]['aliases'])
            self.assertEqual(bool(dict(item['summary']).get('Cargo')), cargo)
            self.assertEqual(len(item['tables']['Amphorae (Wreck ID)']), amphorae)
            self.assertEqual(len(item['tables']['Site objects (objloc = locid)']), finds)

    def test_guide_markup_and_links(self):
        from render_docs import article, inline
        rendered = article('example', '## Guide\n### Places\n| ID | Label |\n| --- | --- |\n| 1 | *Test* |\n')
        self.assertIn('<td><em>Test</em></td>', rendered)
        self.assertIn('id="example-chapter-1" tabindex="-1"', rendered)
        self.assertIn('&lt;span&gt;', inline('<span>'))
        self.assertIn('rel="noopener noreferrer"', inline('[Source](https://example.org/a)'))
        for unsupported in ('# Other heading', '> Quote', '```', '| ID | Label |'):
            with self.subTest(unsupported=unsupported), self.assertRaises(ValueError):
                article('example','## Guide\n### Places\n'+unsupported)
        for link in ('/#record=itinere%3A1', '/#tour=main-roads', '/#archive=oxford-water',
                     '/guide.html', '/stories.html', '/methods.html#about', '/guide.html#user-guide-chapter-2'):
            self.assertEqual(inline(f'[*Open*]({link})'), f'<a href="{link}"><em>Open</em></a>')
        for link in ('file:///tmp/sample', 'javascript:alert', 'guide.html', '//example.org', '/other.html',
                     '/guide.html?x', '/methods.html#', '/#tour=bad name', '/#a&b', '/#a/b', '/#', 'https://',
                     'https://example.org:incorrect/path', 'https://example.org:8000000/',
                     'https://example.org:0/', 'https://example.org:/', 'http://bad%20host/',
                     'https://example.org\\folder', 'https://a..b/', 'https://domain-.org/',
                     'https://-invalid.org/', 'https://999.1.1.1/', 'https://[::1]bad/'):
            with self.subTest(link=link), self.assertRaises(ValueError):
                inline(f'[Source]({link})')
        for link in ('https://example.org:1/', 'http://127.0.0.1:65535/', 'https://[::1]:443/'):
            self.assertIn('target="_blank" rel="noopener noreferrer"', inline(f'[Source]({link})'))
