import assert from 'node:assert/strict';

export async function ready(page, {keepMission=false}={}) {
  await page.locator('#map[data-ready=true]').waitFor({timeout:90000});
  await page.locator('#foundation-controls').waitFor();
  assert.equal(await page.locator('#map-error').isVisible(),false);
  const mission=page.locator('#mission-dialog[open]');
  if (!keepMission && await mission.count()) await mission.getByText('Explore the Atlas',{exact:true}).click();
}

export async function launchMission(page) {
  await ready(page,{keepMission:true});
  assert.equal(page.url(),new URL('/',page.url()).href);
  assert(await page.locator('#mission-dialog:modal').isVisible());
  assert.equal(await page.evaluate(()=>localStorage.getItem('roman_landscapes_mission_seen_v1')),'1');
}

export async function explore(page) {
  await page.locator('#mission-dialog').getByRole('button',{name:'Explore the Atlas'}).click();
  await page.locator('#open-mission:focus').waitFor();
  assert(await page.locator('#mission-dialog').isHidden());
}

export async function interactAfterMission(page) {
  await explore(page);
  await mapHandle(page);
  const mapIdle=async()=>{
    await page.waitForFunction(()=>window.atlasTestMap.loaded() && !window.atlasTestMap.isMoving());
    assert(await page.locator('#mission-dialog').isHidden());
  };
  for (const mode of ['simple','natural']) {
    await page.locator('[value='+mode+']').check();
    await mapIdle();
    assert.equal(await page.locator('#mode-caption').innerText(),mode==='simple'?'Simple':'Natural');
  }
  const roads=page.locator('[data-layer=roads]');
  await roads.uncheck();await mapIdle();
  await roads.check();await mapIdle();
  const start=await page.evaluate(()=>window.atlasTestMap.getZoom());
  await page.getByRole('button',{name:'Zoom in',exact:true}).click();await mapIdle();
  assert(await page.evaluate(()=>window.atlasTestMap.getZoom())>start);
  const before=await page.evaluate(()=>window.atlasTestMap.getCenter().lng);
  await page.locator('#map canvas').press('ArrowRight');await mapIdle();
  assert.notEqual(await page.evaluate(()=>window.atlasTestMap.getCenter().lng),before);
  assert.equal(new URL(page.url()).hash,'');
}

export async function dismiss(page) {
  if (await page.locator('#workspace[open]').count()) await page.locator('#close-record').click();
}
export async function searchWorkspace(page) {
  if (await page.locator('#search-panel').count()) {
    if (!await page.locator('#search-panel').isVisible()) {
      await dismiss(page);await page.locator('#search-launch button').click();
    }
  }
}
export async function openRecord(page,id) {
  await searchWorkspace(page);
  await page.locator('#search-source').selectOption('');
  if (await page.locator('#search-category').isVisible()) await page.locator('#search-category').selectOption('');
  await page.locator('#search').fill(id);
  await page.locator('#search-results').locator('[data-record="'+id+'"]').click();
  await page.locator('#record-panel[data-loaded="'+id+'"]').waitFor();
}

export async function mapHandle(page) {
  await page.evaluate(async()=>{
    if (window.atlasTestMap) return;
    const {Map:MapView}=await import('/vendor/maplibre-gl/maplibre-gl.mjs');
    const fit=MapView.prototype.fitBounds;
    MapView.prototype.fitBounds=function(...args) {
      MapView.prototype.fitBounds=fit; window.atlasTestMap=this; return fit.apply(this,args);
    };
    document.querySelector('#reset').click();
  });
}

async function follow(page,selector) {
  const link=page.locator('#record-content').locator(selector).first();
  const id=await link.getAttribute('data-related');
  await link.evaluate(node=>node.closest('details').open=true);
  await link.click();
  await page.locator('#record-panel[data-loaded="'+id+'"]').waitFor();
  return id;
}

export async function guidePage(guide, response) {
  assert.equal(response.status(),200);
  assert.equal(new URL(guide.url()).pathname,'/guide.html');
  assert.equal(await guide.locator('script').count(),0);
  assert.equal(await guide.locator('body.methods.guide-page h3').count(),5);
  const chapters=guide.locator('nav[aria-label="Contents"] a[href^="#"]');
  assert.equal(await chapters.count(),5);
  for (const link of await chapters.all()) {
    const hash=await link.getAttribute('href');
    await link.click();
    assert.equal(new URL(guide.url()).hash,hash);
    assert(await guide.locator('h3'+hash).evaluate(h=>h===document.activeElement && h.getBoundingClientRect().top<innerHeight));
  }
  assert.equal(await guide.locator('a[target]').count(),0);
  assert.equal(await guide.locator('a[href^="/#record="]').count(),8);
  assert.equal(await guide.locator('a[href="/#record=shipwrecks%3Awreck%3A69"]').count(),1);
  assert.equal(await guide.locator('a[href^="/#"]').count(),14);
  for (const id of ['main-roads','maritime-shipwrecks','production-sites']) {
    assert.equal(await guide.locator('a[href="/#tour='+id+'"]').count(),1);
  }
  for (const id of ['karanis','quarries','water']) {
    assert.equal(await guide.locator('a[href="/#archive=oxford-'+id+'"]').count(),1);
  }
}

export async function checkGuide(page) {
  const guide=await page.context().newPage();
  try {
    const response=await guide.goto(new URL('/methods.html',page.url()).href);
    assert.equal(response.status(),200);
    assert.equal(await guide.locator('script').count(),0);
    for (const [key,count] of [['about',3],['guide',13]]) {
      const links=guide.locator('#'+key+' nav a');assert.equal(await links.count(),count);
      for (const link of await links.all()) {
        await link.click();assert.equal(new URL(guide.url()).hash,await link.getAttribute('href'));
      }
    }
    assert.equal(await guide.locator('#credits > li').count(),16);
    assert.equal(await guide.locator('#credits a:not([rel="noopener noreferrer"][target="_blank"])').count(),0);
    assert.deepEqual(await guide.locator('nav').evaluateAll(links=>links.map(n=>n.getAttribute('aria-label'))),
      ['Page sections','About chapters','Dataset guide chapters']);
    const [userGuide]=await Promise.all([guide.waitForNavigation(),guide.locator('nav[aria-label="Page sections"] a[href="/guide.html"]').click()]);
    await guidePage(guide,userGuide);
  } finally {await guide.close();}
}

export async function layout(page,width) {
  const metrics=await page.evaluate(()=>{
    const rect=sel=>document.querySelector(sel).getBoundingClientRect();
    const [title,guide,about]=['.brand h1','#open-guide','#open-mission'].map(rect);
    const aside=document.querySelector('aside'), brand=document.querySelector('.brand');
    const links=[...document.querySelectorAll('.footer-links a')];
    return {
      width:innerWidth,overflow:Math.max(aside.scrollWidth-aside.clientWidth,brand.scrollWidth-brand.clientWidth,
        document.documentElement.scrollWidth-document.documentElement.clientWidth),
      singleRow:title.right<=guide.left && guide.right<=about.left && about.right<=innerWidth &&
        Math.max(title.top,guide.top,about.top)<Math.min(title.bottom,guide.bottom,about.bottom),
      touchHeight:Math.min(guide.height,about.height),footerBottom:links.at(-1).getBoundingClientRect().bottom,
      footerRows:new Set(links.map(a=>a.getBoundingClientRect().top)).size,scrollTop:aside.scrollTop
    };
  });
  assert.equal(metrics.width,width);
  assert(metrics.singleRow && metrics.overflow<=0,JSON.stringify(metrics));
  if (width===1280) {
    assert(metrics.footerBottom<=800 && metrics.scrollTop===0 && metrics.footerRows===2,JSON.stringify(metrics));
  } else assert(metrics.touchHeight>=44);
  return metrics;
}

export async function checkPreset(page,id,fixture,webgl) {
  const archive=id.startsWith('oxford-');
  if (webgl) await ready(page,{keepMission:true});
  else {
    await page.locator('#workspace[open]').waitFor({timeout:90000});
    assert.match(await page.locator('#map-error').innerText(),/WebGL2/);
  }
  assert(await page.locator('#mission-dialog').isHidden());
  if (archive || !webgl) {
    const source=archive?id:{'main-roads':'itinere','maritime-shipwrecks':'oxford-shipwrecks','production-sites':'oxford-mines'}[id];
    assert.equal(await page.locator('#search-source').inputValue(),source);
    assert(await page.locator('#search-results button').first().isVisible());
    if (archive) {
      const total=fixture?'27':{'oxford-karanis':'17,053','oxford-quarries':'792','oxford-water':'622'}[source];
      assert.equal(await page.locator('#search-status').innerText(),'Showing 1–25 of '+total+' records in source order');
      assert.equal(new URL(page.url()).hash,'#archive='+id);
    }
    return source;
  }
  assert(await page.locator('#workspace').isHidden());
  assert.equal(new URL(page.url()).hash,'');
  const main=id==='main-roads', sea=id==='maritime-shipwrecks';
  const layer=main?'roads':'economy';
  assert(await page.locator('[data-layer='+layer+']').isChecked());
  if (main) {
    assert.equal(await page.locator('[data-tier=roads]').inputValue(),'all');
    assert.equal(await page.locator('#road-type').inputValue(),'Main Road');
    assert(await page.locator('.key-ferry').isHidden());
  } else {
    if (sea) assert(await page.locator('[data-layer=maritime]').isChecked());
    assert.equal(await page.locator('#economy-category').inputValue(),sea?'Shipwrecks and cargo':'');
    assert.equal(await page.locator('[data-group=economy] > span:visible').count(),sea?1:5);
  }
  const count=(await page.locator('[data-count='+layer+']').innerText()).trim();
  assert.equal(count,main?(fixture?'(2)':'(5,698)'):sea?(fixture?'(1)':'(1,584)'):(fixture?'(5)':'(3,277)'));
  await page.waitForFunction(async layer=>(await (await import('/storage.js')).readState('layers'))?.[layer]===true,layer);
  return count;
}

export async function offlineGuideLinks(page,fixture) {
  const targets=['tour=main-roads','record=karanis%3Aarchive','archive=oxford-water'];
  for (const target of targets) {
    const [response]=await Promise.all([page.waitForNavigation(),
      page.locator('#mission-dialog:modal').getByRole('link',{name:'How to Use & Sample Tours'}).click()]);
    assert(response.fromServiceWorker());
    assert.equal(response.status(),200);
    assert.equal(new URL(page.url()).pathname,'/guide.html');
    await page.locator('a[href="/#'+target+'"]').click();
    const [kind,id]=target.split('=');
    if (kind==='record') {
      await ready(page,{keepMission:true});
      await page.locator('#record-panel[data-loaded="'+decodeURIComponent(id)+'"]').waitFor();
      assert(await page.locator('#mission-dialog').isHidden());
    } else await checkPreset(page,id,fixture,true);
    await dismiss(page);
    if (target!==targets.at(-1)) await page.locator('#open-mission').click();
  }
  return targets;
}

export async function siteCases(page,{test,rows,edges,detail,fixture,release,shot}) {
  const town=rows.find(r=>r.label==='Roma' && r.layers.includes('settlements'));
  const body=page.locator('#record-content');
  const layer=id=>page.locator('[data-layer="'+id+'"]');
  await ready(page); await mapHandle(page);
  await test('T-A1',async()=>{
    await page.waitForFunction(()=>window.atlasTestMap.loaded());await shot(page,'1280-first-screen');
    assert.deepEqual(await page.locator('[data-layer]').evaluateAll(nodes=>nodes.map(n=>[n.dataset.layer,n.checked])),
      [['settlements',true],['roads',true],['maritime',true],['economy',false],['people-biography',false],['people',false],['events',false]]);
    for (const key of ['maritime','economy']) await page.locator('[data-layer='+key+']').locator('xpath=../..').locator('summary').click();
    await page.locator('[data-sublayer=ports]').check();
    for (const name of ['economy','events','people','people-biography']) await layer(name).check();
    await page.locator('#economy-category').selectOption('Mining and metals');
    await openRecord(page,town.id);
    await page.locator('#view-map').click();
    await page.locator('#map canvas').press('ArrowRight');
    await page.getByRole('button',{name:'Zoom in',exact:true}).click();
    await page.waitForFunction(()=>!window.atlasTestMap.isMoving());
    const state=()=>page.evaluate(()=>({position:document.querySelector('#coordinates').textContent,
      selected:document.querySelector('#record-panel').dataset.loaded,category:document.querySelector('#economy-category').value,
      layers:[...document.querySelectorAll('[data-layer],[data-sublayer]')].map(e=>e.checked)}));
    const before=await state();
    for (const mode of ['simple','natural']) {
      await page.locator('[value='+mode+']').check(); assert.deepEqual(await state(),before);
      assert.equal(await page.evaluate(()=>window.atlasTestMap.getLayoutProperty('relief','visibility')),mode==='simple'?'none':'visible');
    }
    const map=page.locator('#map canvas'), b=await map.boundingBox();
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();
    await page.mouse.move(b.x+b.width/2+48,b.y+b.height/2-32,{steps:7});await page.mouse.up();
    await page.waitForFunction(()=>!window.atlasTestMap.isMoving());
    assert.notEqual((await state()).position,before.position);
    await page.locator('#reset').click();await page.locator('#clear-selection').click();
    return before;
  });
  await test('T-A2',async()=>{
    const checked=[];
    for (const [source,name] of [['hanson-cities','Rhome'],['hanson-cities','Roma'],['itinere','InLine_FID'],
      ['oxford-shipwrecks','Parker Number'],['oxford-karanis','P.Mich.'],['wikidata-history','Q1048'],['orbis-maritime',null]]) {
      let record,query;
      if (!name) {record=rows.find(r=>r.source===source && r.layers.includes('maritime'));query=record.id;}
      else if (['Roma','Rhome','Q1048'].includes(name)) {
        query=name; record=rows.find(r=>r.source===source && [r.label,...r.aliases||[]].includes(query));
        if (!record && name==='Rhome') {record=rows.find(r=>r.source==='pleiades' && r.aliases?.includes('Rhome'));}
      } else if (fixture) {record=rows.find(r=>r.source===source && r.aliases?.length);query=record.aliases[0];}
      else {
        for (const r of rows.filter(r=>r.source===source)) {
          const d=await detail(r),value=String((d.normalized_fields || d.native)[name] ?? '');
          if (value && r.aliases?.includes(value) && (name!=='InLine_FID' || value.length===1)) {record=r;query=value;break;}
        }
      }
      assert(record && query,'Missing example for '+name);
      await searchWorkspace(page);await page.locator('#search-source').selectOption(record.source);await page.locator('#search').fill(query);
      const option=page.locator('#search-results [data-record="'+record.id+'"]');
      // Common native identifiers may refer to more than one record.
      await page.waitForTimeout(180);
      while (!await option.count() && await page.locator('#more-results').isVisible()) await page.locator('#more-results').click();
      await option.click(); await page.locator('#record-panel[data-loaded="'+record.id+'"]').waitFor();
      await page.locator('#close-record').click();assert(await page.locator('#search-launch button').evaluate(n=>n===document.activeElement));
      checked.push({source:record.source,field:name || 'route ID'});
    }
    return checked;
  });
  await test('T-A3',async()=>{
    const kinds=new Set();
    for (const row of rows) {
      if (kinds.has(row.render_kind)) continue;
      kinds.add(row.render_kind);await openRecord(page,row.id);
      const text=await body.innerText();assert(!/\[object Object\]|(?:^|\D)(0|42339|9999) CE\b/.test(text));
      assert(await body.getByText('Cite this source',{exact:true}).isVisible());
    }
    assert.equal(kinds.size,23);
    for (const d of release.datasets.filter(d=>d.group==='economy')) {
      await searchWorkspace(page);await page.locator('#search').fill('');await page.locator('#search-source').selectOption(d.id);
      const archive=release.archives.find(a=>a.id===d.id);
      const count=archive?.record_count ?? rows.filter(r=>r.source===d.id).length;
      assert.equal(await page.locator('#search-status').textContent(),archive ? 'Showing 1–25 of '+count.toLocaleString('en-US')+' records in source order' : 'Showing '+Math.min(count,25)+' of '+count.toLocaleString('en-US')+' results');
      await page.locator('#search-results button').first().click();
      await page.locator('#record-panel[data-loaded]').waitFor();
    }
    for (const a of release.archives) {
      for (const way of ['sidebar','dropdown']) {
        if (way==='sidebar') {await dismiss(page);await page.locator('[data-archive="'+a.id+'"]').click();}
        else {await page.locator('#search').fill(''); await page.locator('#search-source').selectOption(''); await page.locator('#search-source').selectOption(a.id);}
        assert.equal(await page.locator('#search-status').textContent(),'Showing 1–25 of '+a.record_count.toLocaleString('en-US')+' records in source order');
        assert.equal(await page.locator('#category-label').isVisible(),new Set(rows.filter(r=>r.source===a.id).map(r=>r.category || r.kind)).size>1);
        await page.locator('#more-results').click();
        const expected=rows.filter(r=>r.archive===a.id).sort((a,b)=>a.source_order-b.source_order).slice(0,50).map(r=>r.id);
        assert.deepEqual(await page.locator('#search-results button').evaluateAll(ns=>ns.map(n=>n.dataset.record)),expected);
      }
    }
    const aux=rows.filter(r=>r.render_kind==='economy_document_place' || r.id==='karanis:archive');
    assert.equal(aux.length,fixture?2:26);
    for (const row of aux) {
      await page.locator('#search-source').selectOption(row.source);await page.locator('#search').fill(row.id);
      await page.locator('#search-results [data-record="'+row.id+'"]').waitFor();
    }
    await openRecord(page,'shipwrecks:unmatched');
    assert.equal((await detail(rows.find(r=>r.id==='shipwrecks:unmatched'))).native.length,3);
    assert.equal(await body.locator('.record-primary > dl').count(),3);
    const data={amphorae:0,objects:0,presses:0,regnal:[],normalized:[],water:0};
    for (const r of rows.filter(r=>r.source.startsWith('oxford-'))) {
      const d=await detail(r);
      if (d.tables) {
        data.amphorae+=d.tables['Amphorae (Wreck ID)']?.length || 0;
        data.objects+=d.tables['Site objects (objloc = locid)']?.length || 0;
      }
      if (d.normalized_fields) {data.normalized.push(d.native.source_row); await openRecord(page,r.id);assert(await body.getByText('Normalized source fields').isVisible());}
      if (d.warnings?.some(w=>w.code==='karanis_regnal_42339')) {
        data.regnal.push(d.native.source_row); await openRecord(page,r.id);
        assert.equal(await body.locator('dt').filter({hasText:'Corrected into'}).count(),2);
        assert(await body.getByText('(anomalous Excel serial in source)',{exact:true}).isVisible());
      }
      if (d.render_kind==='economy_press_group') data.presses+=Number(d.native.presses||0);
      if (r.source==='oxford-water') {
        assert(!d.warnings?.some(w=>w.code==='water_lost_greek'),r.id);
        assert(!JSON.stringify(d.summary || []).includes('?'),r.id);
        if (d.render_kind==='economy_water_reference') {
          assert(d.warnings.some(w=>w.code==='water_archive_only'),r.id);
          assert.match(d.native.drword,/\p{Script=Greek}/u,r.id);
          assert(!d.native.drword.includes('?'),r.id);
          const greek=Object.fromEntries(d.summary)['Greek word (drword)'];
          assert.equal(greek,d.native.drword.trim().replace(/\s+/g,' '),r.id);
          if (!fixture) assert(r.meta.startsWith(greek+' · ') && r.aliases.includes(greek) && r.search_terms.includes(greek),r.id);
          data.water++;
        }
      }
    }
    if (!fixture) assert.deepEqual(data,{amphorae:887,objects:2544,presses:760,regnal:[2584,2607,3446],normalized:[5,6],water:622});
    const economic=await page.evaluate(async()=>(await window.atlasTestMap.getSource('economy').getData()).features.map(f=>f.properties.category));
    assert.equal(new Set(economic).size,5);
    return {kinds:kinds.size,auxiliary:aux.length,...data};
  });
  await test('T-A4',async()=>{
    const edge=edges.find(e=>e.to==='pleiades:114765' && e.group==='economic_place');
    await openRecord(page,edge.from);await follow(page,'[data-related="'+edge.to+'"]');await follow(page,'[data-related="'+edge.from+'"]');
    await openRecord(page,'karanis:archive');
    const evidence=(await detail(rows.find(r=>r.id==='karanis:archive'))).crosswalk.evidence;
    const items=body.getByRole('list',{name:'Crosswalk evidence'}).getByRole('listitem');
    assert.equal(await items.count(),evidence.length);
    assert(evidence.length>0);
    for (const [i,{source,url,locator}] of evidence.entries()) {
      const item=items.nth(i), link=item.getByRole('link',{name:source,exact:true});
      assert.equal(await item.textContent(),source+' · '+locator);
      if (['http:','https:'].includes(URL.parse(url)?.protocol)) {
        assert.equal(await link.getAttribute('href'),new URL(url).href);
        assert.equal(await link.getAttribute('target'),'_blank');
        assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
      } else assert.equal(await link.count(),0);
    }
    assert.doesNotMatch(await body.textContent(),/"(?:url|locator|source)"\s*:/);
    await body.getByRole('button',{name:/Browse .* transactions/}).click();
    assert.equal(await page.locator('#search-source').inputValue(),'oxford-karanis');
    await page.locator('#search-results button').first().click();
    await body.getByText('Collection archive (1 link)',{exact:true}).waitFor();
    await follow(page,'[data-related="karanis:archive"]');
    await openRecord(page,town.id);await page.locator('#close-record').click();
    const coord=await page.evaluate(async id=>{
      const m=window.atlasTestMap;const fc=await m.getSource('settlements').getData();
      const {x,y}=m.project(fc.features.find(f=>f.properties.record_id===id).geometry.coordinates);return {x,y};
    },town.id);
    await page.waitForFunction(()=>window.atlasTestMap.loaded());await page.locator('#map canvas').click({position:coord});
    assert.equal(await page.locator('#overlap-records button').first().getAttribute('data-record'),town.id);
    assert.equal(await page.locator('a[download],button[download]').count(),0);
    return {overlapFirst:town.id,place:edge.to,crosswalkEvidence:evidence.length};
  });
  await test('T-A10',async()=>{
    const people=rows.filter(r=>r.render_kind==='history_person');
    const counts=[rows.filter(r=>r.render_kind==='history_event').length,people.length,
      people.filter(r=>r.layers.includes('people')).length,people.filter(r=>r.layers.includes('people-biography')).length,
      people.filter(r=>r.layers.length===2).length,people.filter(r=>r.layers.length===1 && r.layers[0]==='people-biography').length];
    assert.deepEqual(counts,fixture?[1,2,1,2,1,1]:[324,1208,414,944,150,794]);
    await openRecord(page,'wikidata:Q1048');
    const highlight=()=>page.evaluate(async()=>(await window.atlasTestMap.getSource('selected-record').getData()).features.map(f=>f.geometry));
    const selection=await page.evaluate(()=>{
      const layers=window.atlasTestMap.getStyle().layers;
      const selected=layers.filter(l=>l.source==='selected-record');
      return {aboveData:layers.slice(layers.indexOf(selected[0])).every(l=>l.source==='selected-record'),
        layers:selected.map(l=>[l.id,l.paint])};
    });
    assert.deepEqual(selection,{aboveData:true,layers:[
      ['selected-point',{'circle-radius':7,'circle-color':'#f0e442','circle-stroke-color':'#111111','circle-stroke-width':2}],
      ['selected-line-casing',{'line-width':6,'line-color':'#111111'}],
      ['selected-line',{'line-width':3,'line-color':'#f0e442'}]]});
    await page.locator('#view-map').click();assert.equal((await highlight()).length,2);await layer('people').uncheck();assert.equal((await highlight()).length,1);
    await layer('people-biography').uncheck();assert.equal((await highlight()).length,2);assert.equal(await page.locator('#selection-notice').getAttribute('hidden'),null);
    await layer('people').check();await openRecord(page,'wikidata:Q1407');
    assert.equal(await page.locator('#selection-notice').getAttribute('hidden'),null);await page.locator('#view-map').click();await layer('people-biography').check();
    assert.notEqual(await page.locator('#selection-notice').getAttribute('hidden'),null);
    const actium=rows.find(r=>r.layers.includes('events') && r.label.includes('Actium'));
    await openRecord(page,actium.id);
    const person=await follow(page,'[data-related^="wikidata:"]'); await follow(page,'[data-related="'+actium.id+'"]');
    await openRecord(page,town.id);await follow(page,'[data-related^="wikidata:"]');
    let supporting;
    for (const r of people) if ((await detail(r)).dated_supporting_events?.some(e=>!e.event_record_id)) {supporting=r;break;}
    assert(supporting); await openRecord(page,supporting.id);
    const labels=(await detail(supporting)).statement_labels || {};
    const named=id=>labels[id]?labels[id]+' ('+id+')':id;
    const item=(await detail(supporting)).dated_supporting_events.find(e=>!e.event_record_id);
    assert((await body.textContent()).includes(String(item.event_revision)));
    const section=body.locator('details').filter({has:page.getByText(item.event_label+' · '+item.event_qid,{exact:true})}).first();
    await section.locator('summary').first().click();
    for (const [prop,statements] of Object.entries(item.date_statements)) {
      const blocks=section.locator('details').filter({has:page.getByText(named(item.event_qid)+' · '+named(prop)+' · revision '+item.event_revision,{exact:true})});
      assert.equal(await blocks.count(),statements.length);
      await blocks.first().locator('summary').click();
      const visible=await blocks.first().innerText();assert(visible.includes(String(item.event_revision)));
      if (!statements[0].references?.length) assert(visible.includes('No source reference recorded'));
      else assert(visible.includes('Reference') && visible.includes('Evidence'));
    }
    assert((await body.textContent()).includes('Supporting dating events'));
    return {counts,actium:actium.id,person,supporting:supporting.id,selection};
  });
  await test('T-A7',async()=>{
    await page.locator('#close-record').click();await page.locator('#reset').click();
    let narrow;
    for (const width of [1280,390]) {
      await page.setViewportSize({width,height:width===390?844:800});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      await checkGuide(page);
      if (width===390) {
        await page.evaluate(()=>window.scrollTo(0,0));
        const control=page.locator('#map .maplibregl-ctrl-attrib.maplibregl-compact');
        const button=control.locator('.maplibregl-ctrl-attrib-button');
        const credits=control.locator('.maplibregl-ctrl-attrib-inner');
        await button.waitFor();
        if (await control.evaluate(node=>node.classList.contains('maplibregl-compact-show'))) await button.click();
        await credits.waitFor({state:'hidden'});
        const bounds={};
        for (const state of ['collapsed','expanded']) {
          if (state==='expanded') {
            await button.click();
            await credits.waitFor();
          }
          assert.equal(await credits.isVisible(),state==='expanded');
          assert.equal(await control.evaluate(node=>node.classList.contains('maplibregl-compact-show')),state==='expanded');
          const map=await page.locator('#map').boundingBox(), b=await button.boundingBox();
          assert(b.width===44 && b.height===44);
          const panel=await control.boundingBox();
          for (const box of [b,panel]) {
            assert(box.x>=map.x && box.y>=map.y && box.x+box.width<=map.x+map.width && box.y+box.height<=map.y+map.height);
          }
          bounds[state]={button:b,panel,map};
        }
        await button.click();
        narrow={attributionBounds:bounds};
      }
      await shot(page,'map-'+width);
      if (width===1280) {
        const guide=await page.context().newPage();await guide.goto(new URL('/methods.html',page.url()).href);
        await shot(guide,'dataset-guide');await guide.close();
      }
      await openRecord(page,'wikidata:Q1048');
      if (width===390) {
        const box=await page.locator('#workspace').boundingBox();assert(box.width<=390 && box.height<=844*.9+1 && box.y>0);
        assert((await page.locator('#close-record').boundingBox()).height>=44);
        await shot(page,'narrow-detail');await dismiss(page);
        assert.equal(await page.locator('.legend-drawer').evaluate(n=>n.open),false);
        await page.locator('.legend-drawer summary').click();
        const legend=page.locator('[data-group=economy] > span:visible');
        const categories=await page.locator('#economy-category option').evaluateAll(ns=>ns.map(n=>n.value).filter(Boolean));
        assert.equal(categories.length,5);
        for (const name of categories) {
          await page.locator('#economy-category').selectOption(name);
          assert.deepEqual(await legend.allTextContents(),[name]);
        }
        await page.locator('#economy-category').selectOption('');
        assert.deepEqual(await legend.allTextContents(),categories);
        narrow.legendCategories=categories;
        continue;
      }
      await page.locator('#close-record').click();
    }
    await page.setViewportSize({width:1280,height:800});await checkGuide(page);
    return {widths:[1280,390],narrow,sourceCredits:16,guideChapters:13};
  });
}

export async function workspaceCases(page,{test,rows,fixture,shot,detail}) {
  const town=rows.find(r=>r.label==='Roma' && r.layers.includes('settlements'));
  const panel=page.locator('#record-panel');
  await mapHandle(page);
  await test('Workspace geometry and search',async()=>{
    await dismiss(page);await page.setViewportSize({width:1280,height:800});
    while (await page.locator('.layer-control details[open]').count()) await page.locator('.layer-control details[open] summary').first().click();
    await page.locator('#reset').click();await page.waitForFunction(()=>window.atlasTestMap.loaded());
    await page.locator('main > aside').evaluate(el=>el.scrollTop=0);
    const first=page.locator('#query-launch,#search-launch button,.base-controls label,#reset,[data-layer],[data-archive],.archive-anchor,#download,.footer-links a');
    const bounds=await first.evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().bottom));
    const search=await page.locator('#query-launch').evaluate(input=>{
      const style=getComputedStyle(input), ctx=document.createElement('canvas').getContext('2d');
      ctx.font=getComputedStyle(input,'::placeholder').font;
      return {width:input.offsetWidth,form:input.form.clientWidth,
        available:input.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight),
        placeholder:ctx.measureText(input.placeholder).width};
    });
    assert.equal(search.width,search.form);
    assert(search.placeholder<=search.available,JSON.stringify(search));
    assert(bounds.length>=20 && Math.max(...bounds)<=800,JSON.stringify(bounds));
    assert.equal(await page.locator('.city-labels [data-rank="1"]').count(),fixture?1:14);
    await page.locator('#city-names').uncheck();assert(await page.locator('.city-labels').isHidden());
    await page.locator('#city-names').check();await shot(page,'1280-cities');
    await page.setViewportSize({width:1440,height:900});await shot(page,'1440-cities');
    await page.locator('#search-launch button').click();
    assert.match(await page.locator('#search-status').innerText(),/Enter a place/);
    await dismiss(page);await page.locator('#query-launch').fill('Roma');
    await page.locator('#search-results [data-record="'+town.id+'"]').click();
    await panel.locator('h3').waitFor();await page.locator('#view-map').click();
    assert(await page.locator('#workspace').isHidden());
    assert(await page.locator('#selection-pill').isVisible());await shot(page,'1440-selected');
    await page.locator('#restore-record').click();await page.locator('#back-record').click();
    assert.equal(await page.locator('#search').inputValue(),'Roma');await dismiss(page);
    await page.locator('#query-launch').fill('');
    await page.locator('#query-launch').press('Enter');await dismiss(page);
    if (!fixture) {
      await searchWorkspace(page);
      for (const [query,src,kind] of [['Via Appia','itinere','itinere_road'],['Via Egnatia','itinere','itinere_road'],
        ['Tabula Peutingeriana','itinere','itinere_road'],['Artemis','oxford-shipwrecks','economy_shipwreck'],
        ['P.Mich. 224 5362','oxford-karanis','economy_karanis_transaction']]) {
        await page.locator('#search-source').selectOption(src);await page.locator('#search').fill(query);
        const allowed=rows.filter(r=>r.render_kind===kind &&
          (query==='P.Mich. 224 5362' ? /224, line 5362/.test(r.label) : r.search_terms?.toLowerCase().includes(query.toLowerCase()))).map(r=>r.id);
        assert(allowed.length>0);
        await page.waitForFunction(ids=>[...document.querySelectorAll('#search-results button')].some(b=>ids.includes(b.dataset.record)),allowed);
      }
      for (const [q,target] of [['Rome',town.id],['Caesar','wikidata:Q1048'],['Athens','hanson:Hanson2016_14']]) {
        await page.locator('#search-source').selectOption('');await page.locator('#search').fill(q);
        await page.waitForFunction(({target,q})=>[...document.querySelectorAll('#search-results button')].slice(0,q==='Caesar'?10:1).some(b=>b.dataset.record===target),{target,q});
      }
      await page.locator('#search').fill('Sack of Rome');
      await page.waitForFunction(()=>[...document.querySelectorAll('#search-results button')].filter(b=>b.firstChild.textContent==='Sack of Rome').length===4);
      const labels=await page.locator('#search-results button').evaluateAll(ns=>ns.filter(n=>n.firstChild.textContent==='Sack of Rome').map(n=>n.textContent));
      assert.equal(new Set(labels).size,4);await shot(page,'1440-search');
      await page.locator('#search').fill('Ain Hammam');
      await page.waitForFunction(()=>[...document.querySelectorAll('#search-results button')].filter(b=>b.firstChild.textContent==='Ain Hammam').length===2);
      const presses=await page.locator('#search-results button').allInnerTexts();assert(presses.some(t=>t.includes('3 presses')) && presses.some(t=>t.includes('5 presses')));
      await page.locator('#search-source').selectOption('oxford-shipwrecks');
      for (const word of ['marble','Artemis']) {
        await page.locator('#search').fill(word);
        const wreck=page.locator('#search-results [data-record="shipwrecks:wreck:107"]');
        await page.waitForFunction(()=>[...document.querySelectorAll('#search-results button')].some(b=>b.dataset.record.startsWith('shipwrecks:')));
        while (!await wreck.count() && await page.locator('#more-results').isVisible()) await page.locator('#more-results').click();
        await wreck.waitFor();
      }
      await openRecord(page,'mines:1');assert.match(await panel.innerText(),/bronze tablets/i);
      for (const [id,word] of [['water:row:2','ὑδροπάροχος'],['water:row:10','κηλώνειον'],['water:row:465','κηλώνειον']]) {
        await openRecord(page,id);
        assert(await panel.locator('.record-primary').getByText(word,{exact:true}).isVisible());
        assert.equal(await panel.locator('.cell-note').count(),0);
        await panel.locator('.original-source summary').click();
        const raw=await panel.locator('.original-source pre').innerText();
        assert.equal(JSON.parse(raw).native.drword,word);
        assert(!raw.includes('?'));
        if (id==='water:row:10') await shot(page,'water-greek-original');
        if (id==='water:row:465') assert.equal(JSON.parse(raw).native.drdescr,'irrigation. […]');
      }
      await searchWorkspace(page);
      await page.locator('#search').fill('');
      await page.locator('#search-source').selectOption('oxford-water');
      assert.match(await page.locator('#search-results button').first().innerText(),/ὑδροπάροχος · Arsinoite Nome · Unspecified · water:row:2/);
      await shot(page,'water-greek-archive');
      for (const [query,word] of [['μηχανή','μηχανή'],['υδροπαροχος','ὑδροπάροχος'],['μηχανη','μηχανή'],['ὑδροπάροχος','ὑδροπάροχος']]) {
        await page.locator('#search').fill(query);
        const first=page.locator('#search-results button').first();
        await first.filter({hasText:word+' · '}).waitFor();
        assert.match(await first.getAttribute('data-record'),/^water:row:/);
      }
      for (const [id,pattern] of [['karanis:transaction:2584',/anomalous Excel serial/],
        ...[10,157,158,164].map(n=>['raad:southampton:'+n,/anomalous Excel date serial/])]) {
        await openRecord(page,id);assert.match(await panel.locator('.cell-note').first().innerText(),pattern);
      }
      await openRecord(page,'raad:southampton:1');
      const ads=panel.locator('dt').filter({hasText:'ADS link'}).locator('xpath=following-sibling::dd[1]/a');
      assert.match(await ads.getAttribute('href'),/^https?:/);
      assert.equal(await ads.getAttribute('rel'),'noopener noreferrer');assert.equal(await ads.getAttribute('target'),'_blank');
      await openRecord(page,'shipwrecks:wreck:107');assert.match(await panel.innerText(),/Artemis/);assert.match(await panel.innerText(),/marble/i);
      await openRecord(page,'karanis:transaction:8273');
      assert((await panel.innerText()).includes('0.092'));
      assert(!(await panel.innerText()).includes('9.1954022900000001E-2'));
      await panel.locator('.original-source summary').click();
      assert.match(await panel.locator('.original-source pre').innerText(),/9\.1954022900000001E-2/);
      await openRecord(page,'karanis:transaction:8221');
      const bracket=await panel.locator('dt').filter({hasText:'Brackets'}).locator('xpath=following-sibling::dd[1]').innerText();
      const term=bracket.match(/\d{3,}/)?.[0] || bracket.split(/\s+/).find(w=>w.length>3);
      await searchWorkspace(page);await page.locator('#search-source').selectOption('oxford-karanis');await page.locator('#search').fill(term);
      await page.locator('[data-record="karanis:transaction:8221"]').first().waitFor();
      await openRecord(page,town.id);
      const monument=panel.locator('details').filter({has:page.getByText('Monuments (236)',{exact:true})});
      await monument.locator('summary').click();assert.equal(await monument.locator('dl').count(),25);
      await monument.getByText('Show 25 more').click();assert.equal(await monument.locator('dl').count(),50);
      await followTo(page,'wikidata:Q1405');await shot(page,'1440-augustus');
      for (const source of ['Hanson','Pleiades']) {
        for (const title of ['birthplace · Roma ('+source+')','burial-place · Roma ('+source+') (4 source statements)']) {
          assert.equal(await panel.getByText(title,{exact:true}).count(),1,title);
        }
      }
      assert.equal(await panel.locator('.record-warnings,.record-notes').count(),0);
      for (const k of ['Description','Birth','Death']) assert((await panel.locator('dt').filter({hasText:new RegExp('^'+k+'$')}).first().boundingBox()).y<800);
      await followTo(page,'wikidata:Q160387');await followTo(page,'pleiades:530771');
      for (const id of ['wikidata:Q160387','wikidata:Q1405',town.id]) {
        await page.locator('#back-record').click();await page.locator('#record-panel[data-loaded="'+id+'"]').waitFor();
      }
      assert.equal(await page.locator('[data-related="pleiades:423025"]').count(),1);
      await page.locator('[data-related="pleiades:423025"]').click();await page.locator('[data-related="'+town.id+'"]').waitFor();
    }
    await dismiss(page);
    return {railControls:bounds.length,lowestControl:Math.max(...bounds)};
  });
  await test('Overlap and narrow archives',async()=>{
    await page.setViewportSize({width:1280,height:800});
    for (const layer of await page.locator('[data-layer]').all()) await layer.check();
    for (const name of ['economy','maritime']) {
      const options=page.locator('[data-layer='+name+']').locator('xpath=../..').locator('details');
      if (!await options.evaluate(n=>n.open)) await options.locator('summary').click();
    }
    await page.locator('#economy-category').selectOption('');
    await page.locator('[data-sublayer=ports]').uncheck();
    await openRecord(page,town.id);await dismiss(page);
    await page.waitForFunction(()=>window.atlasTestMap.loaded());
    const point=await page.evaluate(coords=>{const {x,y}=window.atlasTestMap.project(coords);return {x,y};},town.bbox.slice(0,2));
    // Click the eastern half of the settlement marker at regional zoom.
    const marker=fixture?point:{x:Math.round(point.x)+3,y:Math.round(point.y)-1};
    await page.locator('#map canvas').click({position:marker});
    const buttons=page.locator('#overlap-records button');
    assert.equal(await buttons.first().getAttribute('data-record'),town.id);
    const count=await buttons.count();if (!fixture) assert.equal(count,529,JSON.stringify(await page.locator('#overlap-filters button').allInnerTexts()));
    await shot(page,'1280-overlap');
    const chips=page.locator('#overlap-filters button');
    if (count>8) {
      assert(await chips.count()>2);
      await chips.nth(1).click();assert(await buttons.count()<count);
      await buttons.first().click();await page.locator('#back-record').click();assert(await buttons.count()<count);
      await chips.first().click();assert.equal(await buttons.count(),count);
    }
    async function pickedRoad() {
      const id=await buttons.evaluateAll((nodes,ids)=>nodes.map(n=>n.dataset.record).find(id=>ids.includes(id)),
        rows.filter(r=>r.layers.includes('roads')).map(r=>r.id));
      assert(id);
      await page.locator('#overlap-records [data-record="'+id+'"]').click();
      await panel.locator('h3').waitFor();
      await page.locator('#view-map').click();assert(await page.locator('#selection-pill').isVisible());
      assert(await page.evaluate(async()=>(await window.atlasTestMap.getSource('selected-record').getData()).features.some(f=>f.geometry.type.includes('LineString'))));
      await shot(page,'1280-route-selected');await page.locator('#restore-record').click();
      assert.equal(await panel.getAttribute('data-loaded'),id);
      await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:new URL(page.url()).origin});
      await page.locator('#copy-link').click();await page.getByRole('button',{name:'Link copied'}).waitFor();
      assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),page.url());
      if (!fixture) {
        await panel.getByRole('button',{name:'Open source bibliography'}).click();
        await page.locator('#record-panel[data-loaded="itinere:bibliography"]').waitFor();
        const bibliography=page.getByRole('searchbox',{name:'Search bibliography'});
        assert.equal(await bibliography.inputValue(),(await detail(rows.find(r=>r.id===id))).native.Bibliograp || '');
        await page.locator('#back-record').click();
      }
      await page.locator('#back-record').click();
    }
    await pickedRoad();
    const dialog=await page.locator('#workspace').boundingBox();
    await page.mouse.click(dialog.x+dialog.width+4,Math.min(790,dialog.y+20));assert(await page.locator('#workspace').isHidden());
    assert(await panel.isHidden());
    for (const [width,height] of [[390,844],[320,640]]) {
      await page.setViewportSize({width,height});
      await page.locator('.legend-drawer:not([open])').waitFor();
      await page.locator('.maplibregl-ctrl-attrib.maplibregl-compact:not(.maplibregl-compact-show)').waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      assert((await page.locator('#map').boundingBox()).height>=240);
      assert.equal(await page.locator('.legend-drawer').evaluate(n=>n.open),false);
      assert(await page.locator('.maplibregl-ctrl-attrib').evaluate(n=>n.classList.contains('maplibregl-compact') && !n.classList.contains('maplibregl-compact-show')));
      await page.evaluate(()=>scrollTo(0,0));await shot(page,width+'-legend');
      await page.locator('[data-archive="oxford-karanis"]').click();
      const pos=await page.evaluate(()=>scrollY);
      await page.locator('#search-results button').first().click();
      await panel.locator('h3').waitFor();assert.equal(await page.evaluate(()=>scrollY),pos);await dismiss(page);
    }
    await page.setViewportSize({width:1280,height:800});await page.locator('[data-archive="oxford-karanis"]').click();
    await shot(page,'1280-archive');await dismiss(page);
    const cold=await page.context().newPage(), id=fixture?'demo:wreck':'shipwrecks:wreck:107';
    await cold.goto(new URL('/#record='+encodeURIComponent(id),page.url()).href);
    await cold.locator('#record-panel[data-loaded="'+id+'"]').waitFor({timeout:90000});
    assert.equal(new URL(cold.url()).hash,'#record='+encodeURIComponent(id));await cold.close();
    return {count,cold:id};
  });
}

async function followTo(page,id) {
  const list=page.locator('#record-content [data-related="'+id+'"]');
  if (!await list.count()) {
    for (const group of await page.locator('.record-related > details').all()) {
      await group.evaluate(el=>el.open=true);
      const more=group.getByText('Show 25 more',{exact:true});
      while (!await list.count() && await more.isVisible()) await more.click();
      if (await list.count()) break;
    }
  }
  await follow(page,'[data-related="'+id+'"]');
}
