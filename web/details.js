import { normalize } from './search.js';

export function element(tag,text) {
  const node=document.createElement(tag);
  if (text!==undefined) node.textContent=String(text);
  return node;
}
export function externalLink(url, text) {
  let target;
  try { target=new URL(url); } catch { return element('span',text); }
  if (!['http:','https:'].includes(target.protocol)) return element('span',text);
  const link=element('a',text);
  link.href=target.href; link.target='_blank'; link.rel='noopener noreferrer';
  return link;
}

function fields(row, noteFor=()=>null) {
  const dl=element('dl');
  for (const [k,v] of Array.isArray(row) ? row : Object.entries(row || {})) {
    if (v==null || v==='') continue;
    const dd=element('dd');
    let value=typeof v==='object' ? JSON.stringify(v) : String(v);
    if (typeof v==='string' && !/^https?:\/\//i.test(v)) {
      value=value.replace(/_x([0-9a-f]{4})_/gi,(_,hex)=>String.fromCharCode(parseInt(hex,16)))
        .replace(/[\u0000-\u001f\u007f]/g,' ').trim();
      if (/^[+-]?\d+\.\d{7,}$/.test(value)) value=String(Number(Number(value).toFixed(k.startsWith('Corrected into dr.')?4:6)));
    }
    if (/^https?:\/\/[^\s]+$/i.test(value)) dd.append(externalLink(value,value));
    else dd.textContent=value==='NULL'?'Not stated':value;
    const note=noteFor(k,value);
    if (note) {const small=element('small',' ('+note+')');small.className='cell-note';dd.append(small);}
    dl.append(element('dt',k),dd);
  }
  return dl;
}
function annotation(d,key,value) {
  if (key.toLowerCase()==='capacity' && {'raad:southampton:10':'44359','raad:southampton:157':'44266',
    'raad:southampton:158':'44392','raad:southampton:164':'44492'}[d.id]===value) return 'anomalous Excel date serial in source';
  return null;
}

function button(text,action) {
  const b=element('button',text);
  b.type='button'; b.onclick=action; return b;
}
function disclosure(title) {
  const block=element('details'); block.append(element('summary',title)); return block;
}
function year(v) {
  if (v==null || v==='NULL' || v==='') return 'Not stated';
  const n=Number(v);
  if (!Number.isFinite(n)) return String(v);
  return n===0 ? '0 (source value)' : Math.abs(n)+(n<0?' BCE':' CE');
}
function roadDates(d) {
  const {Lower_Date:lo,Upper_Date:hi}=d.date_bounds;
  if (lo==null && hi==null) return 'Dates unknown';
  if (hi==null) return 'Lower bound: '+year(lo)+' · Upper bound unknown';
  if (lo==null) return 'Lower bound unknown · Upper bound: '+year(hi);
  return year(lo)+' to '+year(hi);
}
function reference(root,c,select) {
  const p=element('p');
  if (c.match==='unresolved') p.textContent=c.token+' · No reliable match in the source bibliography.';
  else {
    const link=button(c.token+(c.grid?' · '+c.grid:''),()=>select('hanson:bibliography',c.row));
    link.dataset.referenceRow=String(c.row);
    p.append(link,element('span',' '+c.text));
    if (c.note) p.append(element('small',c.note));
  }
  root.append(p);
}
function renderDates(root, dates=[], labels={}, claims) {
  if (!dates.length) return;
  root.append(element('h4','Dates'));
  for (const d of dates) {
    const claim=claims?.[d.key]?.find(s=>s.id===d.statement_id);
    const reading=fields({[d.label]:d.sentinel==='spreadsheet_date_coercion' ? d.raw : d.display,
      Calendar:d.calendar, Basis:d.basis, Sentinel:d.sentinel,
      Qualifiers:d.qualifiers?.map(q => named(q.property,labels)+' · '+(q.snaks || []).map(s=>formatSnak(s,labels)).join(', ')).join('; ')},
      k=>k===d.label && d.sentinel==='spreadsheet_date_coercion' ? 'anomalous Excel serial in source' : null);
    if (claim) {
      const rank=element('span',claim.rank+' rank');
      rank.className='date-rank';
      reading.querySelector('dd').append(' ',rank);
    }
    root.append(reading);
  }
}

function officeDates(root,d) {
  if (!d.office_dates?.length) return;
  root.append(element('h4','Office dates'),
    element('p','These dates qualify positions held. They do not date a birth, death or town visit.'));
  const claims=new Map(d.native.claims.P39.map(s=>[s.id,s]));
  const precision={9:'year',10:'month',11:'day'};
  const list=element('div');
  paged(list,d.office_dates,date=>{
    const claim=claims.get(date.statement_id);
    return fields({[date.label+' ('+date.key+')']:date.display,
      'Position held (P39)':formatSnak(claim.mainsnak,d.statement_labels),
      'Office statement':claim.id, Rank:claim.rank,
      Precision:precision[date.precision] || date.precision || 'Unknown',
      Calendar:date.calendar || 'Unknown',
      References:claim.references?.length || 'No source reference recorded'});
  });
  root.append(list);
}

const pagers=new WeakMap();
function paged(block,rows,render) {
  let shown=0;
  const more=button('Show 25 more',append);
  block.append(more);
  function append() {
    for (const row of rows.slice(shown,shown+25)) more.before(render(row));
    shown=Math.min(rows.length,shown+25);
    if (rows.length>25) block.dataset.shown=String(shown);
    if (shown===rows.length) more.remove();
  }
  if (rows.length>25) pagers.set(block,append);
  append();
}

// The same record renders in stable source order. Restore parents before
// their nested lists, then resolve disclosure and button positions.
export function readingSnapshot(root) {
  const sections=[...root.querySelectorAll('details')];
  return {
    limits:[...root.querySelectorAll('[data-shown]')].map(block=>Number(block.dataset.shown)),
    open:sections.flatMap((block,i)=>block.open?[i]:[]),
    trigger:[...root.querySelectorAll('button')].indexOf(document.activeElement)
  };
}

export function restoreReading(root,snapshot) {
  snapshot.limits.forEach((limit,i)=>{
    const block=root.querySelectorAll('[data-shown]')[i];
    const append=pagers.get(block);
    if (append) for (let n=Number(block.dataset.shown); n<limit; n+=25) append();
  });
  const sections=root.querySelectorAll('details');
  for (const i of snapshot.open) {
    const block=sections[i];
    if (!block) continue;
    block.open=true;
    if (block.classList.contains('original-source')) block.ontoggle();
  }
  return root.querySelectorAll('button')[snapshot.trigger];
}
function tableRows(root, tables={}) {
  for (const [title,rows] of Object.entries(tables)) {
    const block=disclosure(title+' ('+rows.length+')');
    paged(block,rows,row=>fields(row));
    root.append(block);
  }
}

function named(id,labels) { return labels?.[id] ? labels[id]+' ('+id+')' : id; }
function formatSnak(snak,labels) {
  if (snak?.snaktype === 'somevalue') return 'unknown value';
  if (snak?.snaktype === 'novalue') return 'no value';
  const {type, value} = snak?.datavalue || {};
  switch (type) {
  case 'wikibase-entityid': return named(value.id,labels);
  case 'time': {
    const parts = /^([+-])(\d+)-(\d{2})-(\d{2})T/.exec(value.time);
    if (!parts) return value.time;
    const [, sign, y, month, day] = parts;
    if (Number(y) === 0) return year(0);
    const date = [Number(y), ...(value.precision >= 10 ? [month] : []),
      ...(value.precision >= 11 ? [day] : [])].join('-');
    return date + (sign === '-' ? ' BCE' : ' CE') + (value.precision < 9 ? ' (precision '+value.precision+')' : '');
  }
  case 'quantity': return [String(value.amount).replace(/^\+/, ''), value.unit === '1' ? '' : value.unit?.split('/').pop()].filter(Boolean).join(' ');
  case 'monolingualtext': return value.text + ' (' + value.language + ')';
  case 'string': return value;
  default: return value == null ? 'unknown value' : JSON.stringify(value);
  }
}

function snakList(group,labels) {
  return Object.entries(group || {}).map(([key, snaks]) =>
    named(key,labels) + ' · ' + snaks.map(s=>formatSnak(s,labels)).join(', ')).join('\n') || null;
}

function statement(root, item,labels) {
  const stmt=item.Statement;
  const block=disclosure(named(item.Entity,labels)+' · '+named(item.Property,labels)+' · revision '+item.Revision);
  block.append(fields({Entity:named(item.Entity,labels),Revision:item.Revision,Property:named(item.Property,labels),Statement:stmt.id,
    Rank:stmt.rank,Value:formatSnak(stmt.mainsnak,labels),Qualifiers:snakList(stmt.qualifiers,labels)}));
  if (stmt.references?.length) {
    for (const reference of stmt.references) block.append(fields({Reference:reference.hash, Evidence:snakList(reference.snaks,labels)}));
  } else block.append(element('p','No source reference recorded'));
  root.append(block);
}

function historical(root,d,select,labelOf,associations) {
  const url=URL.parse(d.source_url);
  if (url && ['http:','https:'].includes(url.protocol)) {
    const link=element('a','Wikidata source'); link.href=url.href; link.target='_blank'; link.rel='noopener noreferrer'; root.append(link);
  }
  const links=Map.groupBy(d.history_links,link=>JSON.stringify([link.node,link.role]));
  paged(root,[...links.values()],group=>{
    const {role,node}=group[0];
    const count=group.length>1?' ('+group.length+' source statements)':'';
    const source={hanson:'Hanson',pleiades:'Pleiades'}[node.split(':')[0]];
    const town=(labelOf(node) || node)+(source?' ('+source+')':'');
    const section=disclosure(role+' · '+town+count);
    section.append(button('Open associated town',()=>select(node)));
    paged(section,group,link=>{
      const evidence=element('div');
      evidence.append(fields({Tier:link.tier,Basis:link.basis,Via:link.via}));
      for (const item of link.statement_evidence || []) statement(evidence,item,d.statement_labels);
      return evidence;
    });
    return section;
  });
  if (d.dated_supporting_events?.length) {
    root.append(element('h4','Supporting dating events'));
    const events=element('div');
    root.append(events);
    paged(events,d.dated_supporting_events,item=>{
      const section=disclosure(item.event_label+' · '+item.event_qid);
      section.append(fields({Event:item.event_label,Entity:item.event_qid,Revision:item.event_revision,Role:item.role}));
      if (item.event_record_id) section.append(button('Open event',()=>select(item.event_record_id)));
      renderDates(section,item.dates,d.statement_labels,item.date_statements);
      statement(section,item.association_statement,d.statement_labels);
      for (const [property,statements] of Object.entries(item.date_statements)) {
        for (const stmt of statements) statement(section,{Entity:item.event_qid,Revision:item.event_revision,Property:property,Statement:stmt},d.statement_labels);
      }
      return section;
    });
  }
}

const relationLabels={
  maritime_endpoint:['Route endpoints','Connected routes'], economic_place:['Associated places','Economic records'],
  findspot_assemblage:['Source assemblage','Amphora observations'],amphora_type:['Amphora types','Amphora observations'],
  type_concordance:['Type concordance','Corresponding types'],document_place:['Document places','Document references'],
  event_town:['Associated towns','Historical events'],person_event:['Related events','Associated people'],
  person_activity_town:['Activity & event towns','People: activity & events'],
  person_biography_town:['Biographical towns','People: birth, death & burial'],archive_member:['Collection archive','Archive members']
};
function renderRelations(root,neighbors,select) {
  const grouped=Map.groupBy(neighbors,item=>relationLabels[item.group][Number(item.reverse)]);
  for (const [title,edges] of grouped) {
    const items=[...Map.groupBy(edges,item=>JSON.stringify([item.other.id,item.role])).values()];
    const group=disclosure(title+' ('+items.length+(items.length===1 ? ' link)' : ' links)'));
    paged(group,items,statements=>{
      const row=document.createDocumentFragment();
      const {other,role}=statements[0];
      const link=button(role+' · '+other.label,()=>select(other.id));
      link.dataset.related=other.id; row.append(link);
      const bases=[...new Set(statements.map(s=>s.basis))];
      if (bases.length===1) row.append(element('small',bases[0]));
      else {
        const evidence=disclosure('('+bases.length+' source statements)');
        evidence.append(...bases.map(text=>element('p',text)));row.append(evidence);
      }
      return row;
    });
    root.append(group);
  }
}
export function renderDetail(record,d,neighbors,select,focusRow,sourcesById,browse,archives,labelOf,associations) {
  const root=element('section');
  root.className='record-reading';
  const title=element('h3',record.label.replace(/\s+/g,' ').trim());
  title.tabIndex=-1;
  root.append(title,element('small',record.kind+' · '+record.id));
  // Older saved packages can stay active while a data update is pending.
  if (d.render_kind==='history_event' && d.overview) {
    const overview=element('section');
    overview.className='event-overview';
    overview.append(element('h4','Overview'),element('p',d.overview));
    if (d.featured) {
      const link=element('a','Read the featured story');
      link.href='/stories.html#story-'+record.id.split(':')[1];
      overview.append(link);
    }
    root.append(overview);
  }
  const primary=element('div'), related=element('div');
  primary.className='record-primary'; related.className='record-related';
  root.append(primary,related);
  if (d.render_kind==='economy_shipwreck') {
    const row=d.normalized_fields || d.native;
    primary.append(fields({'Wreck ID':row['Wreck ID'],'Site ID (locid)':row.locid}));
    const notes=element('div');
    notes.className='record-notes';
    for (const note of d.notes || []) notes.append(element('p',note));
    if (notes.childElementCount) primary.append(notes);
  }
  if (d.summary) primary.append(fields(d.summary,(k,v)=>annotation(d,k,v)));
  if (d.render_kind==='economy_karanis_transaction') {
    renderDates(primary,d.dates?.filter(item=>item.key==='transyear'));
  } else if (d.render_kind.startsWith('history_') || d.render_kind.startsWith('economy_') ||
      (!d.summary && !['hanson_settlement','itinere_road'].includes(d.render_kind))) {
    renderDates(primary,d.dates,d.statement_labels,d.native.claims);
    officeDates(primary,d);
  }
  switch (d.render_kind) {
  case 'hanson_settlement': {
    const native=d.native;
    primary.append(fields({Province:native.Province, Country:native.Country,'Modern name':native['Modern Toponym'],
      'Start date':year(native['Start Date']),'End date':year(native['End Date'])}));
    for (const [title,rows] of Object.entries(d.tables||{})) {
      const block=disclosure(title+' ('+rows.length+')');
      paged(block,rows,row=>fields(Object.fromEntries(Object.entries(row).filter(([k])=>!['source_row','Primary Key'].includes(k)))));
      related.append(block);
    }
    primary.append(element('h4','Bibliography'));
    if (d.atlas_reference) reference(primary,d.atlas_reference,select);
    for (const c of d.citations) reference(primary,c,select);
    primary.append(button('Open source bibliography',()=>select('hanson:bibliography')));
    break;
  }
  case 'hanson_bibliography': {
    for (const entry of d.entries) {
      const p=element('p',entry.text); p.id='reference-'+entry.row;
      if (entry.note) p.append(element('small',entry.note));
      if (entry.see_row) p.append(button('Full citation',()=>select(record.id,entry.see_row)));
      if (entry.row===focusRow) { p.className='selected-reference'; p.tabIndex=-1; }
      primary.append(p);
    }
    break;
  }
  case 'itinere_road': {
    const margin=v=>v==null?'unknown':Math.abs(v)+' years';
    primary.append(element('p',roadDates(d)),element('h4','Date uncertainty / margin of error'),
      fields({'Before lower bound':margin(d.date_margins.Low_Date_E),'After upper bound':margin(d.date_margins.Up_Date_E),
        Certainty:d.native.Segment_s,...(!d.summary && {Description:d.native.Descriptio,Citation:d.native.Citation,Bibliography:d.native.Bibliograp})}),
      button('Open source bibliography',()=>select('itinere:bibliography',d.native.Bibliograp || '')),button('Open field definitions',()=>select('itinere:fields')));
    break;
  }
  case 'itinere_bibliography': {
    if (focusRow) primary.append(fields({'Segment citation':focusRow}));
    const filter=element('input'); filter.type='search'; filter.placeholder='Search bibliography'; filter.setAttribute('aria-label','Search bibliography');
    const list=element('div');
    function show() {
      const q=normalize(filter.value || '');
      list.replaceChildren();
      delete list.dataset.shown;
      const matches=d.entries.filter(entry=>normalize(Object.values(entry).join(' ')).includes(q));
      if (!matches.length) {
        const notice=element('p','No exact match. Edit the search text or browse the complete source bibliography.');
        notice.setAttribute('role','status');
        list.append(notice,button('Show all '+d.entries.length+' bibliography entries',()=>{
          filter.value=''; show(); filter.focus();
        }));
        return;
      }
      paged(list,matches,entry=>{
        const block=disclosure(entry.title||entry.key); block.dataset.citation=entry.key;
        block.append(fields(entry)); return block;
      });
    }
    filter.value=focusRow || ''; filter.oninput=show; show();
    primary.append(filter);
    if (focusRow) {
      const tokens=element('div');
      tokens.className='citation-tokens';
      for (const token of new Set(focusRow.split(/\s*;\s*/).filter(Boolean))) {
        const chip=button(token,()=>{filter.value=token; show(); filter.focus(); filter.select();});
        chip.setAttribute('aria-label','Edit citation search for '+token);
        tokens.append(chip);
      }
      primary.append(tokens);
    }
    primary.append(list);
    break;
  }
  case 'itinere_fields': {
    for (const block of d.blocks) {
      if (block.paragraph) {
        const p=element('p',block.paragraph); p.className='field-paragraph'; primary.append(p);
      }
      else {
        const table=element('table');
        block.rows.forEach((row,i)=>{
          const tr=element('tr');
          for (const cell of row) {
            const td=element(i?'td':'th',cell.text ?? cell);
            td.colSpan=cell.span ?? 1; tr.append(td);
          }
          table.append(tr);
        });
        primary.append(table);
      }
    }
    break;
  }
  case 'pleiades_place': {
    primary.append(fields(d.reading));
    if (d.names.length) {
      const section=disclosure('Attested names ('+d.names.length+')');
      paged(section,d.names,name=>{
        const item=fields(name.fields); item.dataset.nameKey=name.key; return item;
      });
      primary.append(section);
    }
    break;
  }
  case 'orbis_place': {
    primary.append(fields(d.native));
    if (d.geometry_status==='missing_coordinate') primary.append(element('p','Unlocated. The source routes reference this node, but the site table supplies no coordinates.'));
    break;
  }
  case 'hanson_unmatched': {
    for (const row of d.native) primary.append(fields(row));
    primary.append(element('p','The incomplete source key does not identify a city.'));
    break;
  }
  case 'orbis_route':
    primary.append(fields(d.native)); break;
  case 'economy_mine': case 'economy_shipwreck': case 'economy_raad_assemblage':
  case 'economy_raad_observation': case 'economy_karanis_transaction': case 'economy_press_group':
  case 'economy_quarry': case 'economy_water_reference':
    tableRows(related,d.tables);
    if (d.normalized_fields) {const block=disclosure('Normalized source fields'); block.append(fields(d.normalized_fields)); primary.append(block);}
    break;
  case 'economy_karanis_archive': {
    const {evidence = [], ...crosswalk} = d.crosswalk;
    primary.append(fields(crosswalk));
    if (evidence.length) {
      const list=element('ul');
      list.setAttribute('aria-label','Crosswalk evidence');
      for (const {source,url,locator} of evidence) {
        const item=element('li');
        item.append(externalLink(url,source));
        if (locator) item.append(' · '+locator);
        list.append(item);
      }
      primary.append(list);
    }
    primary.append(button('Browse '+archives.find(a=>a.id===d.archive_source).record_count.toLocaleString('en-US')+' transactions',()=>browse(d.archive_source)));
    break;
  }
  case 'source_note': case 'economy_document_place': case 'economy_raad_type':
    for (const row of Array.isArray(d.native)?d.native:[d.native]) primary.append(fields(row,(k,v)=>annotation(d,k,v)));

    tableRows(related,d.tables); break;
  case 'history_event': case 'history_person':
    historical(related,d,select,labelOf,associations); break;
  default: throw new Error('Unknown record presentation');
  }
  for (const id of record.correspondences || []) {
    const text=id.startsWith('pleiades:') ? 'Corresponding Pleiades gazetteer record' : 'Corresponding Hanson settlement record';
    const link=button(text+' · '+(labelOf(id) || id),()=>select(id));link.dataset.related=id;related.append(link);
  }
  renderRelations(related,neighbors,select);
  if (!related.children.length) related.remove();
  const position=Object.values(d.occurrences || {}).map(o=>o.position_basis.replaceAll('-',' '));
  if (d.render_kind==='economy_shipwreck') {
    const warning=d.warnings?.find(w=>w.code==='shipwrecks_approximate_coords')?.message;
    const basis=position.length ? [...new Set(position)].join(', ')+' · Approximate location. '+(warning || '') : 'Unlocated';
    const notice=element('small','Position basis · '+basis);
    notice.className='record-warnings';
    root.append(notice);
  } else if (position.length) root.append(element('small','Position basis · '+[...new Set(position)].join(', ')));
  if (!position.length && d.geometry_note) primary.append(element('p',d.geometry_note));
  if (d.normalized_fields) root.append(element('small','Two shifted workbook columns have been realigned in the reading view.'));

  const original=disclosure('Original source fields');
  original.className='original-source';
  original.ontoggle=()=>{
    if (!original.open || original.children.length>1) return;
    // The word snapshot does not supply the missing quotation in this description.
    const native=d.id==='water:row:465' ? {...d.native,drdescr:Object.fromEntries(d.summary).Description} : d.native;
    const payload=native.BibTeX ?? JSON.stringify({native,tables:d.tables,native_crs:d.native_crs,native_geometry:d.native_geometry},null,2);
    original.append(element('pre',payload));
  };
  root.append(original);
  const source=sourcesById?.get(record.source);
  if (source) {
    const cite=element('footer');
    cite.append(element('strong','Cite this source'),element('p',source.citation));
    root.append(cite);
  }
  const methods=element('a','Methods, source limits & disclaimers ↗'); methods.href='/methods.html#disclaimers';root.append(methods);
  return root;
}
