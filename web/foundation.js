import { cityLabels } from './city-labels.js';
import { searchIndex } from './search.js';
import { element, readingSnapshot, renderDetail, restoreReading } from './details.js';

import { economyColors, registry } from './layers.js';

const $=selector=>document.querySelector(selector);
const empty={type:'FeatureCollection',features:[]};
const tours=new Map([
  ['main-roads',{source:'itinere',layers:['roads']}],
  ['maritime-shipwrecks',{source:'oxford-shipwrecks',layers:['maritime','economy'],category:'Shipwrecks and cargo'}],
  ['production-sites',{source:'oxford-mines',layers:['economy'],category:''}]
]);

function geometryBounds(coordinates, bounds) {
  if (!Array.isArray(coordinates)) return bounds;
  const [x,y] = coordinates;
  if (Number.isFinite(x) && Number.isFinite(y)) {
    if (!bounds) return [x,y,x,y];
    bounds[0] = Math.min(bounds[0],x); bounds[1] = Math.min(bounds[1],y);
    bounds[2] = Math.max(bounds[2],x); bounds[3] = Math.max(bounds[3],y);
  } else {
    for (const child of coordinates) bounds = geometryBounds(child, bounds);
  }
  return bounds;
}

export function relationIndex(edges,byID) {
  const neighbors=new Map();
  for (const edge of edges) {
    if (!byID.has(edge.from)||!byID.has(edge.to)) continue;
    for (const [id,other] of [[edge.from,edge.to],[edge.to,edge.from]]) {
      if (id===edge.to && edge.group==='archive_member') continue;
      if (!neighbors.has(id)) neighbors.set(id,[]);
      neighbors.get(id).push({other:byID.get(other),group:edge.group,source:edge.source,role:edge.role,basis:edge.basis,reverse:id===edge.to});
    }
  }
  return neighbors;
}

export async function mountFoundation(map,release,load,preferences={},persist=()=>{},sourcesById=new Map(),reloadAtlas) {
  const {datasets,groups:mapGroups,archives}=registry(release);
  const groups=map ? mapGroups : [];
  if (!datasets.length) return;
  const sources=new Map(datasets.map(d=>[d.id,d.label]));
  const files=groups.flatMap(g=>g.sources);
  const [catalog,edges,...collections]=await Promise.all(['catalog.json.gz','relations.json.gz',
    ...files.map(file=>file.id+'.geojson.gz')].map(load));
  const records=catalog.records.filter(r=>sources.has(r.source));
  const byID=new Map(records.map(r=>[r.id,r])), index=searchIndex(records,archives);
  const labelOf = id => byID.get(id)?.label;
  const associations = sourcesById.get('wikidata-history')?.accounting?.person_associations ||
    records.reduce((counts, record) => {
      const activity = record.layers.includes('people'), biography = record.layers.includes('people-biography');
      counts.activity += Number(activity); counts.biography += Number(biography); counts.both += Number(activity && biography);
      return counts;
    }, {activity:0, biography:0, both:0});
  const neighbors=relationIndex(edges,byID);
  const contents=new Map(files.map((file,i)=>[file.id,collections[i]]));
  const roadFeatures=contents.get('roads')?.features || [];
  const hasRoadTypes=roadFeatures.some(f=>typeof f.properties?.road_type==='string');
  const roadTypes=new Map([['Main Road','Main roads'],['Secondary Road','Secondary roads']]);
  const styles=files.flatMap(file=>file.styles.map(style=>({...style,source:file.id,drawOrder:file.drawOrder})));
  const sourceGroup=new Map(groups.flatMap(group=>group.sources.map(source=>[source.id,group])));
  const attributes=new Map(collections.flatMap(fc=>fc.features.map(f=>[f.properties.occurrence_id,f.properties])));
  const state={...preferences,state_schema:2,roadType:roadTypes.has(preferences?.roadType)?preferences.roadType:'',tiers:{...preferences?.tiers},
    categories:{economy:preferences?.state_schema===2 ? preferences.categories?.economy || '' : ''}};
  for (const g of groups) {
    state[g.id]=(!g.defaultVisible && preferences?.state_schema!==2) ? false : preferences?.[g.id] ?? g.defaultVisible;
  }
  if (state.tiers.maritime==='primary') state.tiers.maritime='overseas-ferry';
  for(const g of groups.filter(g=>g.tier)) {
    if(!g.tier.options.some(o=>o.id===state.tiers[g.id])) state.tiers[g.id]=g.tier.initial;
  }
  const sublayers=new Set(files.filter(f=>f.switchLabel).map(f=>f.id));
  const visible=id=>state[sourceGroup.get(id)?.id]!==false && (!sublayers.has(id) || state[id]===true);
  const currentTier=new Map();
  function effective(group) {
    if (!group?.tier) return;
    const mode=state.tiers[group.id];
    const value=mode==='auto'?group.tier.atZoom(map?.getZoom() ?? 3):mode;
    return group.tier.options.find(option=>option.id===value);
  }
  function allowed(layer,props) {
    const group=sourceGroup.get(layer);
    if (!visible(layer) || (state.categories[group?.id] && props?.category!==state.categories[group.id])) return false;
    if (layer==='roads' && hasRoadTypes && state.roadType && props?.road_type!==state.roadType) return false;
    const values=currentTier.get(layer)?.values;
    return !values || values.includes(props?.[group.tier.field]);
  }
  let selected, category='', overlap=[];
  const picker=$('#overlap-picker'), choices=$('#overlap-records');
  let highlighted=null;
  function enabledLayers(record) {
    return record.layers.filter(layer=>allowed(layer,attributes.get(record.id+'#'+layer)));
  }
  function frameSelection() {
    if (!map || !selected) return;
    const {record,detail}=selected;
    const boxes=enabledLayers(record).map(layer=>record.layer_bboxes?.[layer]).filter(Boolean);
    const bounds=boxes.length
      ? [0,1,2,3].map(i=>(i<2?Math.min:Math.max)(...boxes.map(box=>box[i])))
      : record.bbox || geometryBounds(detail.geometry?.coordinates);
    if (bounds) map.fitBounds([[bounds[0],bounds[1]],[bounds[2],bounds[3]]],{maxZoom:6,padding:40,duration:0});
  }
  function highlight() {
    const layers=selected?.record.layers || [];
    const visibleLayers=selected ? enabledLayers(selected.record) : [];
    const shownLayers=visibleLayers.length ? visibleLayers : layers;
    const noticeHidden=!layers.length || Boolean(visibleLayers.length);
    const banner=$('#selection-notice');
    if (banner) banner.hidden=noticeHidden;
    const key=selected ? [selected.record.id,shownLayers.join(','),noticeHidden].join('|') : '';
    if (key===highlighted) return;
    highlighted=key;
    const geometries=shownLayers.map(layer=>selected.detail.occurrences[layer].geometry);
    if (!geometries.length && selected?.detail.geometry_status==='selected_only') geometries.push(selected.detail.geometry);
    map?.getSource('selected-record')?.setData({type:'FeatureCollection',features:geometries.map(geometry=>({
      type:'Feature',properties:{id:selected.record.id},geometry
    }))});
  }
  const dialog=$('#workspace'), bodyScroll=$('.workspace-body'), trail=[];
  let view=null, opener=null, overlapGroup='', minimizedScroll=0, focusReference=null;
  const subtitle=r=>r.meta || (r.kind+' · '+r.id);
  const titleOf=entry=>entry.type==='search'?'results':entry.type==='picker'?entry.count+' records here':byID.get(entry.id)?.label;
  function snapshot() {
    if (!view) return null;
    return {type:view,id:$('#record-panel').dataset.record,row:focusReference,scroll:bodyScroll.scrollTop,
      reading:view==='detail' ? readingSnapshot($('#record-content')) : null,
      trigger:document.activeElement?.dataset.record,
      count:overlap.length,overlap,overlapGroup,q:$('#search').value,source:filter.value,category,shown};
  }
  const mission=$('#mission-dialog');
  if (!map) {
    dialog.classList.add('archive-workspace');
    $('#map-error').after(dialog);
  }
  document.addEventListener('keydown',event=>{
    if (event.key==='Escape' && !mission.open && ((!map && dialog.open) || !$('#selection-pill').hidden)) {
      event.preventDefault();
      clear();
    }
  });
  function enter(type,remember=true) {
    clearTimeout(timer);
    if (mission.open) mission.close();
    if (remember && view) trail.push(snapshot());
    if (!dialog.open) {
      if (!view) opener=document.activeElement;
      if (map) dialog.showModal();
      else dialog.show();
    }
    view=type;
    $('#selection-pill').hidden=true;
    $('#search-panel').hidden=type!=='search';picker.hidden=type!=='picker';$('#record-panel').hidden=type!=='detail';
    $('#view-map').hidden=$('#copy-link').hidden=true;
    $('#back-record').hidden=!trail.length;
    if (trail.length) $('#back-record').textContent='← Back to '+titleOf(trail.at(-1));
    bodyScroll.scrollTop=0;
  }
  function setHash(id,kind='record',state=null) {
    const url=new URL(location.href);url.hash=id?kind+'='+encodeURIComponent(id):'';
    history.replaceState(state,'',url);
  }
  function clear() {
    clearTimeout(timer);
    ++generation; selected=null; overlap=[]; overlapGroup=''; trail.length=0; view=null;
    $('#selection-pill').hidden=true;$('#record-panel').hidden=picker.hidden=true;
    delete $('#record-panel').dataset.loaded;delete $('#record-panel').dataset.record;
    setHash(null); highlight();dialog.close();opener?.focus({preventScroll:true});
  }
  function makeChoice(record,action) {
    const b=element('button',record.label.replace(/\s+/g,' ').trim());
    b.dataset.record=record.id;b.append(element('small',subtitle(record)),element('small',
      sources.get(record.source)+' · '+(record.bbox?'Map location':'Archive record')));
    b.onclick=action;return b;
  }
  function showPicker() {
    if (view!=='picker') return;
    const groups=Map.groupBy(overlap,h=>h.record.kind), chips=$('#overlap-filters');
    $('#overlap-count').textContent=number(overlap.length)+' records here';
    chips.replaceChildren();
    if (overlap.length>8 && groups.size>1) {
      for (const [name,items] of [['',overlap],...groups]) {
        const b=element('button',(name || 'All')+' ('+number(items.length)+')');
        b.setAttribute('aria-pressed',String(overlapGroup===name));
        b.onclick=()=>{overlapGroup=name;showPicker();};chips.append(b);
      }
    }
    choices.replaceChildren(...(groups.get(overlapGroup) || overlap).map(({record})=>makeChoice(record,()=>select(record.id,null,'picker'))));
  }
  if (map) {
  for (const file of files) map.addSource(file.id,{type:'geojson',data:contents.get(file.id),
    promoteId:'occurrence_id',attribution:sourceGroup.get(file.id).attribution});
  // Draw point symbols above linework; picking has a separate explicit priority.
  for (const style of styles.toSorted((a,b)=>a.drawOrder-b.drawOrder)) {
    const {priority,drawOrder,...spec}=style;
    map.addLayer({...spec,layout:{...spec.layout,visibility:visible(style.source)?'visible':'none'}});
  }
  map.addSource('selected-record',{type:'geojson',data:empty});
  map.addLayer({id:'selected-point',source:'selected-record',type:'circle',
    filter:['in',['geometry-type'],['literal',['Point','MultiPoint']]],
    paint:{'circle-radius':7,'circle-color':'#f0e442','circle-stroke-color':'#111111','circle-stroke-width':2}});
  const selectedLine={source:'selected-record',type:'line',
    filter:['in',['geometry-type'],['literal',['LineString','MultiLineString']]]};
  map.addLayer({...selectedLine,id:'selected-line-casing',paint:{'line-width':6,'line-color':'#111111'}});
  map.addLayer({...selectedLine,id:'selected-line',paint:{'line-width':3,'line-color':'#f0e442'}});
  }
  const controls=new Map(), applied=new Map();
  function refresh() {
    for (const group of groups) {
      const ui=controls.get(group.id), choice=effective(group);
      currentTier.set(group.id,choice);
      const counts=group.sources.map(file=>{
        const available=contents.get(file.id).features;
        const count=visible(file.id) ? available.filter(f=>allowed(file.id,f.properties)).length : 0;
        return number(count)+(file.unit?' '+file.unit:'');
      });
      ui.count.textContent=' ('+counts.join(' · ')+')';
      ui.legend.hidden=state[group.id]===false;
      if(ui.select) ui.select.disabled=!ui.input.checked;
      if(ui.hierarchy) ui.hierarchy.disabled=!ui.input.checked;
      if(ui.sub) ui.sub.disabled=!ui.input.checked;
      for(const {key,swatch,values,source} of ui.keys) {
        const hiddenFerry=swatch==='ferry' && hasRoadTypes && state.roadType==='Main Road';
        key.hidden=hiddenFerry || !visible(source) || Boolean(state.categories[group.id] && !values?.includes(state.categories[group.id])) || Boolean(values && choice?.values && !values.some(v=>choice.values.includes(v)));
      }
    }
    for (const style of styles) {
      const group=sourceGroup.get(style.source);
      const choice=currentTier.get(style.source);
      const categoryValue=state.categories[group.id] || '';
      const roadType=style.source==='roads' && hasRoadTypes && state.roadType;
      const visibility=visible(style.source)?'visible':'none';
      const previous=applied.get(style.id);
      if (!previous || previous.choice!==choice || previous.categoryValue!==categoryValue || previous.roadType!==roadType) {
        const conditions=[style.filter, choice?.values && ['in',['get',group.tier.field],['literal',choice.values]],
          roadType && ['==',['get','road_type'],roadType],
          categoryValue && ['==',['get','category'],categoryValue]].filter(Boolean);
        map?.setFilter(style.id, conditions.length>1?['all',...conditions]:conditions[0] || null);
      }
      if (previous?.visibility!==visibility) map?.setLayoutProperty(style.id,'visibility',visibility);
      applied.set(style.id,{choice,categoryValue,roadType,visibility});
    }
    clearHover(); highlight(); showPicker();
  }
  function save() {refresh(); persist({...state,tiers:{...state.tiers}});}
  const number=n=>n.toLocaleString('en-US');
  for (const group of groups) {
    const row=element('div'), label=element('label'), input=element('input'), count=element('span');
    row.className='layer-control'; count.dataset.count=group.id;
    input.type='checkbox'; input.checked=state[group.id]!==false; input.dataset.layer=group.id;
    label.append(input,document.createTextNode(' '+group.title),count);
    row.append(label); $('#atlas-layers').append(row);
    const legend=element('span'); legend.className='legend-group'; legend.dataset.group=group.id;
    const keys=group.legend.map(([swatch,title,values,source=group.id])=>{
      const key=element('span'),mark=element('i'); mark.className='key-'+swatch;
      key.append(mark,document.createTextNode(title)); legend.append(key);
      return {key,swatch,values,source};
    });
    $('#layer-legend').append(legend);
    const options=element('details'), toggle=element('summary','Options');
    toggle.setAttribute('aria-label',group.title+' options');
    options.append(toggle);
    if (group.tier || group.id==='economy' || group.sources.some(f=>f.switchLabel)) row.append(options);
    const ui={input,count,legend,keys}; controls.set(group.id,ui);
    input.onchange=()=>{state[group.id]=input.checked;save();};
    if (group.id==='economy') {
      const select=element('select'); select.id='economy-category';
      select.setAttribute('aria-label','Economic evidence category');
      select.add(new Option('All economic evidence',''));
      for (const name of Object.keys(economyColors)) select.add(new Option(name,name));
      select.value=state.categories.economy; options.append(select); ui.select=select;
      select.onchange=()=>{state.categories.economy=select.value; save();};
    }
    if(group.tier) {
      const select=element('select'); select.dataset.tier=group.id;
      select.setAttribute('aria-label',group.title+' detail');
      const features=contents.get(group.id).features;
      for(const option of group.tier.options) {
        const n=option.values?features.filter(f=>option.values.includes(f.properties[group.tier.field])).length:features.length;
        select.add(new Option(option.label+(option.id==='auto'?'':' ('+number(n)+')'),option.id));
      }
      select.value=state.tiers[group.id]; ui.select=select; options.append(select);
      select.onchange=()=>{state.tiers[group.id]=select.value;save();};
    }
    if (group.id==='roads') {
      const select=element('select');
      select.id='road-type'; select.hidden=!hasRoadTypes;
      select.setAttribute('aria-label','Terrestrial road hierarchy');
      select.add(new Option('All road types ('+number(roadFeatures.length)+')',''));
      for (const [value,label] of roadTypes) {
        const count=roadFeatures.filter(f=>f.properties.road_type===value).length;
        select.add(new Option(label+' ('+number(count)+')',value));
      }
      select.value=state.roadType; ui.hierarchy=select; options.append(select);
      select.onchange=()=>{state.roadType=select.value;save();};
    }
    for(const file of group.sources.filter(file=>file.switchLabel)) {
      const sub=element('input'), name=element('label'); name.className='layer-sub';
      sub.type='checkbox'; sub.checked=state[file.id]===true; sub.dataset.sublayer=file.id;
      name.append(sub,document.createTextNode(' '+file.switchLabel+' ('+number(contents.get(file.id).features.length)+')'));
      ui.sub=sub; options.append(name);
      sub.onchange=()=>{state[file.id]=sub.checked;save();};
    }
  }
  const cache=new Map(); let generation=0;
  async function select(id,focusRow,origin='search',previous=null) {
    const record=byID.get(id);
    if (!record) return;
    const turn=++generation, panel=$('#record-panel');
    enter('detail',origin!=='back');focusReference=focusRow;
    panel.dataset.record=id;delete panel.dataset.loaded;
    const locate=origin!=='picker';
    if (locate) overlap=[];
    setHash(id);
    const body=$('#record-content'); body.replaceChildren(element('p','Loading record…'));
    selected=null; highlight();
    try {
      const name=record.detail;
      const promise=cache.get(name) || load(name);
      cache.delete(name); cache.set(name,promise);
      const historical=[...cache.keys()].filter(key=>key.startsWith('details-wikidata-history-'));
      if (historical.length>2) cache.delete(historical[0]);
      if (cache.size>6) cache.delete(cache.keys().next().value);
      let shard;
      try { shard=await promise; }
      catch (error) { if (cache.get(name)===promise) cache.delete(name); throw error; }
      if (turn!==generation) return;
      const detail=shard[id];
      const banner=element('p',"This record's layer or detail filter is currently hidden; the selected geometry is highlighted for inspection.");
      banner.id='selection-notice'; banner.hidden=true;
      body.replaceChildren(renderDetail(record,detail,neighbors.get(id)||[],(other,row)=>select(other,row,'relation'),focusRow,sourcesById,browse,archives,labelOf,associations),banner);
      selected={record,detail}; highlight();
      $('#copy-link').hidden=false;$('#copy-link').textContent='Copy link';
      $('#view-map').hidden=!map || !detail.geometry;

      if (locate) frameSelection();
      const trigger=previous?.reading && restoreReading(body,previous.reading);
      bodyScroll.scrollTop=previous?.scroll || 0;
      const target=trigger || body.querySelector('.selected-reference') || body.querySelector('h3');
      target.focus({preventScroll:Boolean(previous)});
      if (!map && narrow.matches) dialog.scrollIntoView({block:'start'});
      panel.dataset.loaded=id;
    } catch (error) {
      if (turn!==generation) return;
      body.replaceChildren(element('p',error.message));
      if (error.status===404) {
        const reload=element('button','Reload'); reload.onclick=reloadAtlas; body.append(reload);
      }
    }
  }
  $('#close-record').onclick=$('#clear-selection').onclick=clear;
  dialog.addEventListener('cancel',e=>{e.preventDefault();clear();});
  dialog.addEventListener('click',e=>{
    if (e.target!==dialog) return;
    const r=dialog.getBoundingClientRect();
    if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) clear();
  });
  $('#view-map').onclick=()=>{
    minimizedScroll=bodyScroll.scrollTop;dialog.close();
    const pill=$('#selection-pill');pill.querySelector('span').textContent='Selected: '+selected.record.label;
    pill.hidden=false;$('#restore-record').focus({preventScroll:true});
    if (narrow.matches) $('.map-panel').scrollIntoView({block:'start'});
    frameSelection();
  };
  $('#restore-record').onclick=()=>{dialog.showModal();$('#selection-pill').hidden=true;bodyScroll.scrollTop=minimizedScroll;};
  $('#copy-link').onclick=async()=>{
    const id=selected?.record.id;if (!id) return;
    setHash(id);
    try {await navigator.clipboard.writeText(location.href);$('#copy-link').textContent='Link copied';}
    catch {$('#copy-link').textContent='Copy the address bar link';}
    setTimeout(()=>{$('#copy-link').textContent='Copy link';},1800);
  };
  const filter=$('#search-source'), categoryFilter=$('#search-category');
  for (const [id,title] of sources) filter.add(new Option(title,id));
  const kindOf=r=>r.category || r.kind;
  function categories() {
    const names=new Set(records.filter(r=>!filter.value || r.source===filter.value).map(kindOf));
    categoryFilter.replaceChildren(new Option('All categories',''),...[...names].sort().map(k=>new Option(k,k)));
    if (!names.has(category) || names.size===1) category='';
    categoryFilter.value=category;$('#category-label').hidden=names.size<=1;
  }
  let hits=[], shown=0;
  function more() {
    const first=shown;
    for (const {record} of hits.slice(shown,shown+25)) $('#search-results').append(makeChoice(record,()=>select(record.id)));
    shown=Math.min(shown+25,hits.length);$('#more-results').hidden=shown>=hits.length;
    const archive=archives.some(a=>a.id===filter.value) && !$('#search').value.trim() && !category;
    setHash(archive ? filter.value : null,'archive');
    $('#search-status').textContent=!filter.value && !category && !$('#search').value.trim()
      ? 'Enter a place, person, route, commodity or source ID, or choose a dataset to browse.'
      : archive ? 'Showing '+(shown?'1–':'')+number(shown)+' of '+number(hits.length)+' records in source order'
      : 'Showing '+number(shown)+' of '+number(hits.length)+' results';
    if (document.activeElement===$('#more-results') && $('#more-results').hidden) $('#search-results').children[first]?.focus();
  }
  function search() {
    if (view!=='search') return;
    const candidates=category && !filter.value && !$('#search').value.trim()
      ? records.map(record=>({record})) : index.search($('#search').value,filter.value);
    hits=[...candidates].filter(hit=>!category || kindOf(hit.record)===category);shown=0;
    $('#search-results').replaceChildren();more();
  }
  function browse(source='',query='',root=false) {
    if (root) {
      trail.length=0;
      view=null;
      overlap=[];
      overlapGroup='';
    }
    enter('search',!root && view==='detail' && dialog.open);
    ++generation; selected=null;highlight();
    filter.value=source;category='';categories();$('#search').value=query;search();$('#search').focus({preventScroll:true});
    if (!map && narrow.matches) dialog.scrollIntoView({block:'start'});
  }
  let timer;
  const launch=$('#query-launch');
  function launchSearch() {browse('',launch.value,true);}
  $('#search-launch').onsubmit=e=>{e.preventDefault();launchSearch();};
  launch.oninput=()=>{clearTimeout(timer);timer=setTimeout(launchSearch,170);};
  $('#search').oninput=()=>{clearTimeout(timer);timer=setTimeout(search,120);};
  filter.onchange=()=>{category='';categories();search();};$('#more-results').onclick=more;
  categoryFilter.onchange=()=>{category=categoryFilter.value;search();};
  for (const archive of archives) {
    const open=element('button',archive.label.replace(/^Oxford /,'')+' ('+number(archive.record_count)+')');
    open.dataset.archive=archive.id;open.onclick=()=>browse(archive.id,'',true);$('#archives').append(open);
    if (archive.anchor_id) {
      const anchor=element('button','Karanis map anchor');anchor.className='archive-anchor';anchor.onclick=()=>select(archive.anchor_id);
      $('#archives').append(anchor);
    }
  }
  $('#back-record').onclick=async()=>{
    const prev=trail.pop(); if (!prev) return;
    ++generation;selected=null;highlight();overlap=prev.overlap;overlapGroup=prev.overlapGroup;
    if (prev.type==='detail') return select(prev.id,prev.row,'back',prev);
    else {
      setHash(null);enter(prev.type,false);
      if (prev.type==='picker') showPicker();
      else {
        filter.value=prev.source;category=prev.category;categories();$('#search').value=prev.q;search();
        while (shown<Math.min(prev.shown,hits.length)) more();
      }
    }
    bodyScroll.scrollTop=prev.scroll;
    const list=prev.type==='picker' ? choices : $('#search-results');
    [...list.children].find(b=>b.dataset.record===prev.trigger)?.focus({preventScroll:true});
  };
  function fromHash(resume=false) {
    const params=new URLSearchParams(location.hash.slice(1));
    if (resume && !location.hash && tours.has(history.state?.tour)) params.set('tour',history.state.tour);
    if (params.size!==1) {
      if (!location.hash && view) clear();
      return false;
    }
    const [[kind,id]]=params;
    const tour=kind==='tour' && tours.get(id);
    if (!tour && !(kind==='record' && byID.has(id)) &&
        !(kind==='archive' && archives.some(a=>a.id===id))) return false;
    if (mission.open) mission.close();
    clear();
    if (kind==='record') select(id,null,'back');
    else if (kind==='archive') browse(id,'',true);
    else if (!map) browse(tour.source,'',true);
    else {
      for (const layer of tour.layers) controls.get(layer).input.checked=state[layer]=true;
      if (id==='main-roads') {
        const roads=controls.get('roads');
        roads.select.value=state.tiers.roads='all';
        roads.hierarchy.value=state.roadType=hasRoadTypes?'Main Road':'';
      } else {
        controls.get('economy').select.value=state.categories.economy=tour.category;
      }
      const [west,south,east,north]=release.bounds;
      map.fitBounds([[west,south],[east,north]],{padding:16,duration:0,bearing:0});
      save();
    }
    if (tour) setHash(null,'tour',{tour:id});
    return true;
  }
  window.addEventListener('hashchange',()=>fromHash());
  const priority=new Map(files.map(f=>[f.id,f.pickPriority]));
  const compare=(a,b)=>a.priority-b.priority || a.rank-b.rank || a.distance-b.distance || a.record.id.localeCompare(b.record.id,'en');
  function hitsAt(point) {
    const layers=styles.filter(style=>visible(style.source)).map(style=>style.id);
    if (!layers.length) return [];
    const {x,y}=point, candidates=new Map();
    for (const f of map.queryRenderedFeatures([[x-5,y-5],[x+5,y+5]],{layers})) {
      const props=f.properties, record=byID.get(props.record_id);
      if (!record || !allowed(f.source,props)) continue;
      const coords=f.geometry.type==='Point' ? [f.geometry.coordinates] :
        f.geometry.type==='MultiPoint' ? f.geometry.coordinates : [];
      const distances=coords.map(coord=>{const p=map.project(coord); return Math.hypot(p.x-x,p.y-y);});
      const hit={record,layer:f.source,props,priority:priority.get(f.source),
        rank:f.source==='settlements' && Number(props.rank)>0 ? Number(props.rank) : Infinity,
        distance:distances.length ? Math.min(...distances) : 0};
      if (!candidates.has(record.id) || compare(hit,candidates.get(record.id))<0) candidates.set(record.id,hit);
    }
    return [...candidates.values()].sort(compare);
  }
  const canvas=map?.getCanvas(), tooltip=$('#map-hover');
  let pointer, frame=0;
  function clearHover() {
    tooltip.hidden=true; if (canvas) canvas.style.cursor='';
  }
  function hover() {
    frame=0;
    const hit=pointer && !map.isMoving() && hitsAt(pointer)[0];
    if (!hit) {clearHover();return;}
    const {record,layer,props}=hit;
    let label=record.label;
    if(layer==='settlements') label+=' · Settlement ('+(props.rank==='-'?'unranked':'Rank '+props.rank)+')';
    else if(props?.ferry) label+=' · Temporary ferry connector'+(props.certainty?' · '+props.certainty:'');
    else label+=' · '+(props.certainty || (layer==='ports'?'Maritime port':sourceGroup.get(layer).title));
    tooltip.textContent=label; tooltip.hidden=false; canvas.style.cursor='pointer';
  }
  function scheduleHover() {
    if (pointer && !frame) frame=requestAnimationFrame(hover);
  }
  if (map) {
  cityLabels(map,contents.get('settlements'),$('#city-names'));
  map.on('mousemove',event=>{pointer=event.point; scheduleHover();});
  canvas.addEventListener('mouseleave',()=>{pointer=null; clearHover();});
  map.on('movestart',clearHover);
  map.on('idle',scheduleHover);
  const autoGroups=groups.filter(group=>group.tier?.atZoom);
  map.on('zoom',()=>{
    if (autoGroups.some(group=>state.tiers[group.id]==='auto' && effective(group)!==currentTier.get(group.id))) refresh();
  });
  map.on('click',event=>{
    overlap=hitsAt(event.point);
    if (overlap.length>1) {
      ++generation; selected=null; highlight();
      trail.length=0;overlapGroup='';enter('picker',false);setHash(null);showPicker();
    } else if (overlap.length) {trail.length=0;view=null;select(overlap[0].record.id,null,'map');}
    else clear();
  });
  }
  const narrow=matchMedia('(max-width:740px)');
  function legend() {$('.legend-drawer').open=!narrow.matches;}
  narrow.addEventListener('change',legend);legend();
  refresh();
  $('#foundation-controls').hidden=false;
  const form=$('#search-launch');
  if (form.dataset.pending || launch.value) {
    delete form.dataset.pending;
    launchSearch();
    return true;
  }
  const returning=performance.getEntriesByType('navigation')[0]?.type==='back_forward';
  if (!returning && !location.hash && history.state?.tour) setHash(null);
  const activated=fromHash(returning);
  if (!activated && !map) browse();
  return activated;
}
