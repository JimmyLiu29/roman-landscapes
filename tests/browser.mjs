import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {cp,mkdir,mkdtemp,readFile,readdir,rename,rm,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync,gunzipSync} from 'node:zlib';
import {workspaceCases,siteCases,ready,mapHandle,openRecord,checkGuide,guidePage,layout,checkPreset,searchWorkspace,dismiss,
  launchMission,explore,interactAfterMission,offlineGuideLinks} from './browser-site.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
function chromiumPath() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  for (const dir of process.env.PATH.split(path.delimiter)) {
    for (const name of ['chromium','chromium-browser']) {
      const file=path.join(dir,name);
      if (existsSync(file)) return file;
    }
  }
  throw new Error('Set CHROMIUM_PATH or install Chromium.');
}
const executablePath=chromiumPath();
const root=fileURLToPath(new URL('../',import.meta.url));
const fixture=process.argv.includes('--fixture');
const headlessPWA=process.platform==='linux' && process.argv.includes('--headless-pwa');
const evidence=path.resolve(process.env.ATLAS_EVIDENCE || path.join(root,'.cache/browser-evidence'));
const mode=fixture?'fixture':'full';
await mkdir(evidence,{recursive:true});
const work=await mkdtemp(path.join(evidence,'.'+mode+'-'));
const profile=path.join(work,'profile');
const dist=fixture?path.join(work,'miniature'):path.join(root,'dist');
async function hashes(dir,prefix='') {
  const out={};
  for (const item of await readdir(path.join(dir,prefix),{withFileTypes:true})) {
    const name=path.join(prefix,item.name);
    if (item.isDirectory()) Object.assign(out,await hashes(dir,name));
    else out[name]=createHash('sha256').update(await readFile(path.join(dir,name))).digest('hex');
  }
  return out;
}
const makeFixture=dir=>execFileSync(process.env.ATLAS_PYTHON || 'python3',['-B',path.join(root,'tests/fixture.py'),dir]);
if (fixture) makeFixture(dist);
const base=JSON.parse(await readFile(path.join(dist,'release.json')));
const pack=path.join(dist,'packs',base.id);
const readPack=async name=>JSON.parse(gunzipSync(await readFile(path.join(pack,name))));
const {records:rows}=await readPack('catalog.json.gz');
const edges=await readPack('relations.json.gz');
const shardCache=new Map();
async function detail(row) {
  if (!shardCache.has(row.detail)) {
    if (shardCache.size>=4) shardCache.delete(shardCache.keys().next().value);
    shardCache.set(row.detail,await readPack(row.detail));
  }
  return shardCache.get(row.detail)[row.id];
}
const report={mode,release:base.id,bytes:base.bytes,cases:{},screenshots:[],pageErrors:[],consoleErrors:[],csp:[],thirdParty:[],expectedFaults:[]};
const reportFile=path.join(evidence,mode+'-report.json');
const save=()=>writeFile(reportFile,JSON.stringify(report,null,2)+'\n');
async function test(id,operation) {
  console.log(id,mode);
  try {report.cases[id]={status:'pass',observations:await operation()};}
  catch (e) {report.cases[id]={status:'fail',error:e.message};throw e;}
  finally {await save();}
}
async function shot(page,label) {
  const name=mode+'-'+label+'.png';await page.screenshot({path:path.join(evidence,name)});
  report.screenshots.push(name);
}
async function capture(page,label) {
  if (fixture) return;
  const {width,height}=page.viewportSize();
  const name=label+'-'+width+'x'+height+'.png';
  await page.screenshot({path:path.join(evidence,name)});
  report.screenshots.push(name);
}
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json',
  '.css':'text/css','.webmanifest':'application/manifest+json','.png':'image/png','.webp':'image/webp'};
let server,port,origin,serving=dist,context,update,override,missing,slowShell=false,shellSuffix='',oldRequests=0;
// Keep published package paths readable while the offered manifest changes.
const revisedFiles = new Map();
let fixtureTransfer;
const rules=[];
for (const line of (await readFile(path.join(dist,'_headers'),'utf8')).split('\n')) {
  if (line.startsWith('/')) rules.push({pattern:new RegExp('^'+line.trim().split('*').map(s=>s.replace(/[.]/g,'\\.')).join('.*')+'$'),values:{}});
  else if (line.trim()) {
    const i=line.indexOf(':');rules.at(-1).values[line.slice(0,i).trim().toLowerCase()]=line.slice(i+1).trim();
  }
}
async function serve() {
  server=createServer(async(req,res)=>{
    const pathname=new URL(req.url,'http://localhost').pathname;
    if (fixtureTransfer && pathname.startsWith('/packs/')) await fixtureTransfer;
    let rel=pathname==='/'?'index.html':pathname.slice(1);
    const revised=revisedFiles.get(pathname);
    if (revised) rel=revised.path;
    else if (update && rel.startsWith('packs/'+update.id+'/')) rel=rel.replace(update.id,base.id);
    const file=path.resolve(serving,rel);
    if (!file.startsWith(serving+path.sep) || pathname===missing) {if (pathname===missing) oldRequests++;res.writeHead(404).end();return;}
    try {
      let bytes=revised?.bytes ?? await readFile(file);
      if (pathname==='/release.json' && update) bytes=JSON.stringify(update);
      if (pathname===override?.path) bytes=override.bytes;
      if (pathname==='/sw.js' && shellSuffix) bytes=bytes.toString().replace(/atlas-shell-([a-f0-9]{16})/,'atlas-shell-$1'+shellSuffix);
      if (slowShell && pathname==='/style.css') await new Promise(resolve=>setTimeout(resolve,900));
      const headers={'content-type':types[path.extname(file)] || 'application/octet-stream'};
      for (const rule of rules) if (rule.pattern.test(pathname)) Object.assign(headers,rule.values);
      res.writeHead(200,headers).end(bytes);
    } catch {res.writeHead(404).end();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port || 0,'127.0.0.1',resolve);});
  port=server.address().port;origin='http://127.0.0.1:'+port;
}
async function stop() {
  if (server) {const closed=new Promise(resolve=>server.close(resolve));server.closeAllConnections();await closed;server=null;}
}
async function launch(dir=profile,offline=false,standalone=false,extraArgs=[]) {
  await close();
  context=await chromium.launchPersistentContext(dir,{headless:!standalone || headlessPWA,executablePath,
    viewport:standalone ? null : {width:1280,height:800},args:[...(process.platform==='linux'?['--no-sandbox']:[]),
      ...(standalone && offline ? ['--proxy-server=http://127.0.0.1:'+port,'--proxy-bypass-list=<-loopback>'] : []),
      '--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader',...extraArgs]});
  report.chromium=context.browser().version();
  if (process.platform==='linux') assert(Number.parseInt(report.chromium,10)>=130);
  else if (fixture) assert(Number.parseInt(report.chromium,10)>=151);
  else assert.match(report.chromium,/^151\./);
  console.log('Chromium '+report.chromium);
  context.setDefaultTimeout(process.platform==='linux'?30000:15000);await context.setOffline(offline);
  context.on('request',r=>{if (/^https?:/.test(r.url()) && new URL(r.url()).origin!==origin) report.thirdParty.push(r.url());});
  await context.exposeBinding('reportPolicy',(_,directive)=>report.csp.push(directive));
  await context.addInitScript(()=>addEventListener('securitypolicyviolation',e=>window.reportPolicy(e.effectiveDirective)));
  function watch(page) {
    page.on('pageerror',e=>report.pageErrors.push(e.message));
    page.on('console',m=>{
      if (m.type()!=='error') return;
      const url=m.location().url;
      if (url.endsWith('/release.json?check=1') && /ERR_(INTERNET_DISCONNECTED|CONNECTION_REFUSED|PROXY_CONNECTION_FAILED|FAILED)/.test(m.text()) ||
          (missing && url.endsWith(missing) && /404/.test(m.text()))) report.expectedFaults.push(m.text());
      else report.consoleErrors.push({text:m.text(),url});
    });
  }
  for (const p of context.pages()) watch(p);context.on('page',watch);
  return context.pages()[0];
}
async function close() {await context?.close();context=null;}
async function openAtlas(page) {await page.goto(origin);await ready(page);}
async function savePack(page) {
  await dismiss(page);
  await page.locator('#download').click();
  await page.locator('#storage-status').filter({hasText:'verified and ready offline'}).waitFor({timeout:180000});
}
async function savedState(page) {
  return page.evaluate(async()=>{
    const s=await import('/storage.js');const active=await s.activeRelease(true);
    const dirs=[];const root=await (await navigator.storage.getDirectory()).getDirectoryHandle('atlas-packages');
    for await (const name of root.keys()) dirs.push(name);
    return {id:active.id,dir:active.storageDirectory,dirs,completed:await s.readState('completed'),transfer:await s.readState('transfer')};
  });
}
async function prepareUpdate(fault) {
  update=structuredClone(base);update.id='atlas-test-'+fault;
  for (const f of update.files) f.path=f.path.replace(base.id,update.id);
  override=null;
  if (!['corrupt','gzip','closure','sources'].includes(fault)) return;
  const file=update.files.find(f=>f.path.endsWith(fault==='sources'?'/sources.json':
    fault==='closure'?'/catalog.json.gz':'/details-hanson-cities-000.json.gz'));
  let bytes=Buffer.from(await readFile(path.join(dist,file.path.replace(update.id,base.id))));
  if (fault==='sources') bytes=Buffer.from('{}');
  else if (fault==='closure') {const c=JSON.parse(gunzipSync(bytes));c.records[0].detail='missing.json.gz';bytes=gzipSync(JSON.stringify(c));}
  else bytes[0]^=255;
  if (fault!=='corrupt') {file.sha256=createHash('sha256').update(bytes).digest('hex');update.bytes+=bytes.length-file.bytes;file.bytes=bytes.length;}
  override={path:'/'+file.path,bytes};
}
async function clickAndReload(page, selector, onLoad=ready) {
  await Promise.all([page.waitForEvent('framenavigated', {
    predicate: frame => frame === page.mainFrame(), timeout:180000
  }), page.locator(selector).click()]);
  await onLoad(page);
}

async function damageFile(page, name, remove=false) {
  return page.evaluate(async ({name,remove}) => {
    const s = await import('/storage.js'), active = await s.readState('active');
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('atlas-packages');
    const dir = await root.getDirectoryHandle(active.storageDirectory);
    const file = active.files.find(f => f.path.endsWith('/'+name));
    if (remove) { await dir.removeEntry(file.sha256); return; }
    const handle = await dir.getFileHandle(file.sha256);
    const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
    bytes[0] ^= 1;
    const writer = await handle.createWritable();
    await writer.write(bytes); await writer.close();
    return {before:file.bytes, after:(await handle.getFile()).size};
  }, {name,remove});
}

async function cancelTransfer(page,button) {
  // The miniature pack can finish before Chromium paints the cancel button.
  let resume;
  if (fixture) fixtureTransfer=new Promise(resolve=>{resume=resolve;});
  try {
    await page.locator(button).click();
    await page.locator('#cancel').click();
  } finally {
    resume?.();
    fixtureTransfer=null;
  }
}

async function rollback(page) {
  const initial=await savedState(page);
  // A different revision must get past the current worker. Leave the server
  // offering it while checking that the installed page still gets its own CSS.
  const nextStyle='body { color: teal; }';
  override={path:'/style.css',bytes:nextStyle};
  try {
    const styles=await page.evaluate(async()=>{
      const {href}=document.querySelector('link[href^="/style.css"]');
      const css=async url=>(await fetch(url,{cache:'no-store'})).text();
      return {exact:await css(href),bare:await css('/style.css'),next:await css('/style.css?v=next')};
    });
    assert.equal(styles.exact,await readFile(path.join(dist,'style.css'),'utf8'));
    assert.equal(styles.bare,styles.exact);
    assert.equal(styles.next,nextStyle);
  } finally {override=null;}
  const shell=await page.evaluate(async()=>{
    const key=(await caches.keys()).find(k=>k.startsWith('atlas-shell-'));
    const cache=await caches.open(key);
    const count=(await cache.keys()).length;
    const css=document.querySelector('link[href^="/style.css"]');
    const removed=await Promise.all(['/guide.html','/stories.html','/foundation.js',
      '/images/stories/story-10.webp',css.href].map(path=>cache.delete(path)));
    return {key,count,removed};
  });
  assert.equal(shell.count,34);assert.deepEqual(shell.removed,[true,true,true,true,true]);
  await context.setOffline(true);
  await page.locator('#download').click();
  await page.locator('#storage-status').filter({hasText:'application files are missing'}).waitFor();
  await context.setOffline(false);
  await page.locator('#download').click();
  await page.locator('#storage-status').filter({hasText:'All offline pages'}).waitFor();
  assert.equal(await page.evaluate(async key=>(await (await caches.open(key)).keys()).length,shell.key),shell.count);
  update={...base,app_schema:99};
  const incompatible=await page.evaluate(async()=>{
    const s=await import('/storage.js');const manifest=await (await fetch('/release.json?check=1')).json();
    try {await s.downloadRelease(manifest);return false;} catch(e){return /compatible/.test(e.message);}
  });
  assert(incompatible);update=null;
  for (const [fault,message] of [['cancel','Download cancelled'],['quota','Not enough browser storage'],
    ['corrupt','Content checksum failed'],['gzip','Invalid compressed package'],['closure','missing detail shard'],
    ['sources','Invalid map package content: sources.json']]) {
    await prepareUpdate(fault);await page.reload();await ready(page);
    if (fault==='quota') await page.evaluate(()=>navigator.storage.estimate=async()=>({usage:0,quota:1}));
    if (fault==='cancel') await cancelTransfer(page,'#update-maps');
    else await page.locator('#update-maps').click();
    await page.locator('#storage-status').filter({hasText:message}).waitFor({timeout:180000});
    assert.deepEqual(await savedState(page),initial);
  }
  update=null;override=null;await close();await stop();
  page=await launch(profile,true);await openAtlas(page);
  await openRecord(page,rows.find(r=>r.layers.includes('roads')).id);await page.locator('#view-map').click();await page.locator('[value=simple]').check();
  await page.locator('[value=natural]').check();assert.deepEqual(await savedState(page),initial);
  await shot(page,'rollback-offline');await page.locator('#clear-selection').click();
  await serve();await context.setOffline(false);await page.reload();await ready(page);
  for (const damage of ['flip','missing']) {
    const old=await savedState(page);
    await damageFile(page,rows[0].detail,damage==='missing');
    await page.locator('#download').click();
    await page.getByRole('button',{name:'Repair offline maps'}).waitFor();
    if (damage==='flip') {
      await cancelTransfer(page,'#download');
      await page.locator('#storage-status').filter({hasText:'Download cancelled'}).waitFor();
      await page.evaluate(()=>{window.actualEstimate=navigator.storage.estimate.bind(navigator.storage);navigator.storage.estimate=async()=>({quota:1,usage:0});});
      await page.locator('#download').click();await page.locator('#storage-status').filter({hasText:'Not enough browser storage'}).waitFor();
      assert.equal(await page.evaluate(async()=>(await (await import('/storage.js')).readState('active')).storageDirectory),old.dir);
      await page.evaluate(()=>navigator.storage.estimate=window.actualEstimate);
    }
    await clickAndReload(page,'#download');const repaired=await savedState(page);assert.notEqual(repaired.dir,old.dir);assert.equal(repaired.id,old.id);
  }
  return page;
}

const oldRecord = 'shipwrecks:unmatched', newRecord = 'shipwrecks:revised-note';
async function serveRevisedCatalog() {
  await prepareUpdate('revised');
  for (const f of update.files) revisedFiles.set('/'+f.path,{path:f.path.replace(update.id,base.id)});
  const catalog = await readPack('catalog.json.gz');
  const row = catalog.records.find(r => r.id === oldRecord);
  const shard = await readPack(row.detail);
  row.id = newRecord; row.label = 'Revised cargo note';
  row.meta = 'Revised cargo note · '+newRecord;
  shard[newRecord] = {...shard[oldRecord], id:newRecord};
  delete shard[oldRecord];
  for (const [name,data] of [['catalog.json.gz',catalog],[row.detail,shard]]) {
    const entry = update.files.find(f => f.path.endsWith('/'+name));
    const bytes = gzipSync(JSON.stringify(data));
    update.bytes += bytes.length - entry.bytes;
    entry.bytes = bytes.length; entry.sha256 = createHash('sha256').update(bytes).digest('hex');
    revisedFiles.get('/'+entry.path).bytes=bytes;
  }
}

async function assertRevisedCatalog(page) {
  await openRecord(page,newRecord);
  assert.equal(await page.locator('#record-content h3').innerText(),'Revised cargo note');
  await page.locator('#close-record').click();
  await searchWorkspace(page);await page.locator('#search').fill(oldRecord);
  await page.waitForFunction(() => document.querySelector('#search-status').textContent === 'Showing 0 of 0 results');
  assert.equal(await page.locator('#search-results button').count(),0);await dismiss(page);
}

async function removeOffline(page, mounted) {
  await dismiss(page);
  const message='Saved maps removed. Reconnect and reload to use the full atlas.';
  await page.locator('#remove').click();
  await page.locator('#storage-status').filter({hasText:message}).waitFor();
  const error=page.locator('#map-error');
  assert.equal(await error.isVisible(),!mounted);
  assert.equal(await error.textContent(),message);
  assert.equal(await page.evaluate(async()=>(await import('/storage.js')).storedContentStatus()),false);
}

async function repairAndRemove(page) {
  const initial = await savedState(page);
  await openRecord(page,oldRecord);
  await page.locator('#close-record').click();
  await damageFile(page,rows[0].detail);
  await serveRevisedCatalog();
  await page.locator('#download').click();
  await page.getByRole('button',{name:'Repair offline maps'}).waitFor();
  await clickAndReload(page,'#download');
  const revised = await savedState(page);
  assert.equal(revised.id,update.id);
  assert.notEqual(revised.dir,initial.dir);
  assert.deepEqual(revised.dirs,[revised.dir]);
  await assertRevisedCatalog(page);
  const published=update;
  update=null;
  for (const name of ['catalog.json.gz','relations.json.gz']) {
    const file=published.files.find(f=>f.path.endsWith('/'+name));
    const response=await fetch(origin+'/'+file.path);
    assert.equal(response.status,200);
    assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'),file.sha256);
  }
  await clickAndReload(page,'#remove');
  const empty = await page.evaluate(async () => {
    const s=await import('/storage.js');
    const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('atlas-packages');
    const entries=[]; for await (const name of dir.keys()) entries.push(name);
    return {entries, active:await s.readState('active'), stored:await s.storedContentStatus()};
  });
  assert.deepEqual(empty,{entries:[],active:null,stored:false});
  await savePack(page);
  assert.equal((await savedState(page)).id,base.id);

  const length=await damageFile(page,'catalog.json.gz');
  assert.equal(length.before,length.after);
  await close(); await stop();
  page=await launch(profile,true); await page.goto(origin);
  for (const id of ['#storage-status','#map-error']) {
    await page.locator(id).filter({hasText:/damaged.*Reconnect/i}).waitFor();
  }
  assert(await page.locator('#remove').isVisible() && await page.locator('#remove').isEnabled());
  assert(await page.locator('#download').isDisabled());
  await removeOffline(page,false);
  await serve(); await context.setOffline(false); await page.reload(); await ready(page);
  await savePack(page);
  assert.deepEqual(await damageFile(page,'catalog.json.gz'),length);
  await close();
  page=await launch(profile); await page.goto(origin);
  for (const id of ['#storage-status','#map-error']) {
    await page.locator(id).filter({hasText:/damaged.*Repair offline maps/i}).waitFor();
  }
  assert(await page.locator('#remove').isVisible() && await page.locator('#remove').isEnabled());
  const repair=page.getByRole('button',{name:'Repair offline maps'});
  assert(await repair.isEnabled());
  await clickAndReload(page,'#download');
  await openRecord(page,oldRecord); assert.equal((await savedState(page)).id,base.id);
  const shard=rows.find(r=>r.id===oldRecord).detail;
  const shardLength=await damageFile(page,shard);
  assert.equal(shardLength.before,shardLength.after);
  await close(); await stop();
  page=await launch(profile,true); await openAtlas(page);
  await searchWorkspace(page);await page.locator('#search').fill(oldRecord);
  await page.locator('#search-results [data-record="'+oldRecord+'"]').click();
  await page.locator('#record-content').getByText('The saved offline atlas is damaged.',{exact:true}).waitFor();
  for (const id of ['#storage-status','#map-error']) {
    await page.locator(id).filter({hasText:/damaged.*Reconnect/i}).waitFor();
  }
  assert(await page.locator('#download').isDisabled());
  await removeOffline(page,true);
  await serve(); await context.setOffline(false); await page.reload(); await ready(page);
  await savePack(page); await close();
  return {damagedDetail:{shard,...shardLength,offlineRepairNotice:true},offlineRemoval:{mounted:true,unmounted:true},crossVersion:{from:initial.id,to:revised.id,oldRecord,newRecord,oldDirectoryPruned:true},
    coldCatalog:{...length,onlineRepair:true,offlineRemovalAvailable:true}, removal:{empty,downloaded:base.id}};
}

async function detailReload() {
  const page=await launch(path.join(work,'detail-update'));
  const cdp=await context.newCDPSession(page);
  await cdp.send('Network.enable'); await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
  await openAtlas(page);
  await page.waitForFunction(()=>navigator.serviceWorker.controller);
  await serveRevisedCatalog();
  missing='/packs/'+base.id+'/'+rows.find(r=>r.id===oldRecord).detail;
  shellSuffix='-detail'; slowShell=true;
  await searchWorkspace(page);await page.locator('#search').fill(oldRecord);
  await page.locator('#search-results [data-record="'+oldRecord+'"]').click();
  const reload=page.getByRole('button',{name:'Reload',exact:true});
  await reload.waitFor();
  let navigations=0;
  page.on('framenavigated',f=>{if (f===page.mainFrame()) navigations++;});
  await clickAndReload(page,'#record-content button');
  assert.equal(navigations,1);
  assert((await page.locator('#package-description').textContent()).startsWith(update.id));
  await assertRevisedCatalog(page);
  await close(); missing=null; shellSuffix=''; slowShell=false; update=null; revisedFiles.clear();
  return {clicks:1,navigations,newRecord};
}

const cloudUpgrade=Boolean(process.env.ATLAS_PREVIOUS_SITE) || process.platform==='linux';
async function migrations() {
  const legacy=process.env.ATLAS_LEGACY;
  if (!legacy && (fixture || cloudUpgrade)) return {legacy:'No schema 1 snapshot supplied.'};
  assert(legacy,'Supply the archived legacy site in ATLAS_LEGACY');
  const manifest=JSON.parse(await readFile(path.join(legacy,'release.json')));
  assert.equal(manifest.id,'foundation-340b3c94ee3b7e66');
  for (const saved of [false,true]) {
    serving=path.resolve(legacy);const oldProfile=path.join(work,'legacy-'+saved);
    let page=await launch(oldProfile);await openAtlas(page);
    await page.evaluate(()=>navigator.serviceWorker.ready);await page.waitForFunction(()=>navigator.serviceWorker.controller);
    if (saved) {
      await savePack(page);await close();await stop();
      page=await launch(oldProfile,true);await openAtlas(page);
      await openRecord(page,'hanson:Hanson2016_992');await serve();await context.setOffline(false);
    }
    serving=dist;
    const navigations=[];page.on('framenavigated',f=>{if(f===page.mainFrame()) navigations.push(f.url());});
    await page.evaluate(async()=>{const reg=await navigator.serviceWorker.ready;await reg.update();}).catch(e=>{
      if (!e.message.includes('Execution context was destroyed')) throw e;
    });
    if (saved) {
      await page.locator('#update-app').waitFor();assert.equal(await page.locator('[data-layer]').count(),3);
      await page.locator('#update-app').click();
      await page.locator('#storage-status').filter({hasText:'A previous v0.1 offline package is stored'}).waitFor({timeout:60000});
      await ready(page);assert(await page.locator('#remove').isVisible());await close();await stop();
      page=await launch(oldProfile,true);await page.goto(origin);
      await page.locator('#storage-status').filter({hasText:'Reconnect to upgrade'}).waitFor();
      assert.equal(await page.locator('#foundation-controls').isVisible(),false);assert(await page.locator('#remove').isVisible());
      await serve();await context.setOffline(false);await page.reload();await ready(page);await savePack(page);
      assert.equal((await savedState(page)).id,base.id);
    } else {
      await page.locator('[data-layer=events]').waitFor({timeout:60000});assert(navigations.length<=1);
    }
    await close();
  }
  return {legacy:manifest.id,automatic:true,storedPackage:true};
}

async function previousPackage(previous,expected) {
  const manifest=JSON.parse(await readFile(path.join(previous,'release.json')));
  assert.equal(manifest.id,expected);
  serving=path.resolve(previous);
  const dir=path.join(work,'previous-'+expected);
  let page=await launch(dir);await openAtlas(page);await savePack(page);
  await close();serving=dist;page=await launch(dir);await openAtlas(page);
  await page.evaluate(async()=>{await (await navigator.serviceWorker.ready).update();});
  await clickAndReload(page,'#update-app');
  assert.equal((await savedState(page)).id,manifest.id);
  await stop();await close();page=await launch(dir,true);await openAtlas(page);
  const options=page.locator('[data-tier=roads]').locator('..');
  const rail=page.locator('#atlas-layers .layer-control').first();
  const rowHeight=(await rail.boundingBox()).height;
  await options.locator('summary').click();
  assert.equal((await rail.boundingBox()).height,rowHeight);
  assert.equal(await page.locator('#road-type').count(),1);
  assert(await page.locator('#road-type').evaluate(n=>n.hidden));
  await page.locator('[data-tier=roads]').selectOption('all');
  assert.equal((await page.locator('[data-count=roads]').innerText()).trim(),'(14,769)');
  await mapHandle(page);await page.waitForFunction(()=>window.atlasTestMap.loaded());
  assert(await page.evaluate(()=>window.atlasTestMap.queryRenderedFeatures({layers:['roads']}).length>0));
  await openRecord(page,'shipwrecks:wreck:107');
  assert.match(await page.locator('#record-content').innerText(),/Dating comment/i);await dismiss(page);
  await checkGuide(page);await serve();await context.setOffline(false);await page.reload();await ready(page);
  await clickAndReload(page,'#update-maps');assert.equal((await savedState(page)).id,base.id);
  await options.locator('summary').click();
  await page.locator('#road-type').selectOption('Main Road');
  assert.equal((await page.locator('[data-count=roads]').innerText()).trim(),'(5,698)');
  await openRecord(page,'shipwrecks:wreck:107');assert.match(await page.locator('#record-content').innerText(),/Artemis/i);
  await close();return {from:manifest.id,to:base.id,offlineBeforeUpgrade:true};
}

async function untypedSite(site) {
  const dir=path.join(work,'untyped');
  await cp(site,dir,{recursive:true});
  const release=JSON.parse(await readFile(path.join(dir,'release.json')));
  const road=release.files.find(f=>f.path.endsWith('/roads.geojson.gz'));
  const name=path.join(dir,road.path);
  const data=JSON.parse(gunzipSync(await readFile(name)));
  for (const f of data.features) delete f.properties.road_type;
  const bytes=gzipSync(JSON.stringify(data));
  await writeFile(name,bytes);
  release.bytes+=bytes.length-road.bytes;
  road.bytes=bytes.length;
  road.sha256=createHash('sha256').update(bytes).digest('hex');
  const {id,files,bytes:total,...descriptor}=release;
  descriptor.files=files.map(({path:file,...meta})=>({...meta,name:path.basename(file)}));
  const canonical=JSON.stringify(descriptor,(_,v)=>v && typeof v==='object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
  release.id='atlas-'+createHash('sha256').update(canonical).digest('hex').slice(0,16);
  assert.notEqual(release.id,id);
  for (const f of files) f.path=f.path.replace(id,release.id);
  await rename(path.join(dir,'packs',id),path.join(dir,'packs',release.id));
  await writeFile(path.join(dir,'release.json'),JSON.stringify(release));
  return previousPackage(dir,release.id);
}

async function shellUpgrade(site) {
  const dir=path.join(work,'retained');
  const json=await readFile(path.join(site,'release.json'));
  const frozen=JSON.parse(json);
  const samePack=frozen.id===base.id;
  const previousGuide=frozen.id==='atlas-1a297d9d50aeb852';
  if (samePack) {
    assert.deepEqual(json,await readFile(path.join(dist,'release.json')));
  } else if (previousGuide) {
    assert.equal(createHash('sha256').update(json).digest('hex'),'fb00472054f8709171b74d6bc39de840aaccf538a285ec7e3e5b82022e38be69');
  } else {
    assert.equal(frozen.id,'atlas-eae038187ca1c8d6');
    assert.equal(createHash('sha256').update(json).digest('hex'),'da01469fba2f823a22c3262a69394a06b46b5470ce6a72243a742a70ec9b610f');
  }
  assert.equal(frozen.app_schema,2);
  assert.equal(base.app_schema,2);
  serving=site;
  let page=await launch(dir);await openAtlas(page);
  const shellKeys=()=>page.evaluate(async()=>(await caches.keys()).filter(k=>k.startsWith('atlas-shell-')));
  await savePack(page);
  const before=await savedState(page);
  assert.equal(before.id,frozen.id);
  const [oldShell]=await shellKeys();
  const from=await page.locator('html').getAttribute('data-version') || (previousGuide?'v0.3.3':'v0.2.2');
  if (previousGuide || samePack) {
    if (previousGuide) assert(['atlas-shell-c7ac5ed095e16d26','atlas-shell-c99e1decafe5857a'].includes(oldShell));
    assert.equal(await page.evaluate(()=>localStorage.getItem('roman_landscapes_mission_seen_v1')),'1');
  } else assert.equal(await page.locator('#open-guide').count(),0);
  const requests=[];
  context.on('request',req=>{if (new URL(req.url()).pathname.startsWith('/packs/')) requests.push(req.url());});
  serving=dist;
  await page.evaluate(async()=>{await (await navigator.serviceWorker.ready).update();});
  await clickAndReload(page,'#update-app',launchMission);
  const newShell=(await readFile(path.join(dist,'sw.js'),'utf8')).match(/atlas-shell-[a-f0-9]{16}/)[0];
  assert.notEqual(newShell,oldShell);
  assert.deepEqual(await shellKeys(),[newShell]);
  assert.equal(await page.locator('html').getAttribute('data-version'),'v0.3.6');
  await explore(page);
  assert(await page.locator('#open-guide').isVisible());
  assert.deepEqual(await savedState(page),before);
  assert.deepEqual(requests,[]);
  if (samePack) assert(await page.locator('#update-maps').isHidden());
  else await clickAndReload(page,'#update-maps');
  const after=await savedState(page);
  assert.equal(after.id,base.id);
  if (samePack) assert.deepEqual(after,before);
  else assert.notEqual(after.dir,before.dir);
  assert.deepEqual(after.dirs,[after.dir]);
  assert.deepEqual(after.completed,[after.dir]);
  assert.equal(after.transfer,null);
  await close();
  const downloaded=requests.map(url=>new URL(url).pathname.slice(1));
  assert.deepEqual(downloaded.sort(),samePack?[]:base.files.map(f=>f.path).sort());
  await stop();
  page=await launch(dir,true);await page.goto(origin);await launchMission(page);await explore(page);
  assert.deepEqual(await shellKeys(),[newShell]);
  assert.deepEqual(await savedState(page),after);
  const records=await page.evaluate(async()=>{
    const {localFile,activeRelease}=await import('/storage.js');
    const active=await activeRelease();
    async function unpack(name) {
      const file=await localFile(active,active.files.find(f=>f.path.endsWith('/'+name)));
      return new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).json();
    }
    const {records}=await unpack('catalog.json.gz');
    for (const [name,rows] of Object.entries(Object.groupBy(records,r=>r.detail))) {
      const shard=await unpack(name);
      if (rows.some(r=>shard[r.id]?.id!==r.id)) throw new Error('Missing offline detail in '+name);
    }
    return new Set(records.map(r=>r.id)).size;
  });
  assert.equal(records,75223);
  await checkGuide(page);
  await openRecord(page,'wikidata:Q3636429');
  assert.match(await page.locator('.event-overview p').textContent(),/Fidenates/);
  await cleanDOM(page);
  await openRecord(page,'water:row:2');
  const greek=page.locator('#record-content .record-primary').getByText('ὑδροπάροχος',{exact:true});
  assert(await greek.isVisible());
  await openRecord(page,'hanson:Hanson2016_992');
  await close();await serve();
  return {from,to:'v0.3.6',oldShell,newShell,records,previous:before.id,release:after.id,
    packRequests:requests.length,sameDirectory:after.dir===before.dir,offlineGreek:true,offlineGuide:true,offlineMission:true};
}

async function upgrades() {
  const previous=[];
  if (!fixture) {
    for (const [key,id] of [['ATLAS_PREVIOUS','atlas-9be34564df52ae5b'],['ATLAS_PREVIOUS_PATCH','atlas-65bdc839b78a31cf']]) {
      if (process.env[key]) previous.push(await previousPackage(process.env[key],id));
      else assert(cloudUpgrade,'Supply the archived schema 2 site in '+key);
    }
    if (cloudUpgrade) {
      const site=path.resolve(process.env.ATLAS_PREVIOUS_SITE || process.env.ATLAS_SHELL_FROM ||
        path.join(root,'../../.work/frozen-v0.2.2-site'));
      previous.push(await shellUpgrade(site),await untypedSite(site));
    }
  }
  return previous;
}

async function withoutWebGL() {
  const page=await launch(path.join(work,'no-webgl'),false,false,['--disable-webgl','--disable-webgl2']);
  await page.goto(origin);await page.locator('#workspace[open]').waitFor({timeout:90000});
  assert.match(await page.locator('#map-error').innerText(),/WebGL2/);
  assert(await page.locator('#mission-dialog').isHidden());
  await page.locator('#open-mission').click();
  await page.locator('#mission-dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#open-mission:focus').waitFor();
  assert(await page.locator('#mission-dialog').isHidden());
  assert(await page.locator('#search-panel').isVisible());
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth===document.documentElement.clientWidth),true);
  await page.locator('#search').fill(fixture?'Roma':'Pompeii');
  await page.locator('#search-results button').first().waitFor();
  const layouts=[];
  for (const [width,height] of [[1280,800],[390,844]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>window.scrollTo(0,0));
    const bounds=await page.evaluate(()=>{
      const rect=s=>document.querySelector(s).getBoundingClientRect().toJSON();
      return {header:rect('header'),side:rect('aside'),alert:rect('#map-error'),workspace:rect('#workspace')};
    });
    const {header,side,alert,workspace}=bounds;
    assert(workspace.top>=alert.bottom && workspace.width>0 && workspace.height>0,JSON.stringify(bounds));
    if (width>=741) assert(workspace.left>=side.right && alert.left>=side.right);
    else assert(alert.top>=header.bottom && workspace.top>=header.bottom);
    assert(workspace.right<=width && workspace.left>=0 && workspace.top<height);
    layouts.push({width,height,...bounds});
    await shot(page,'no-webgl-'+width+'x'+height);
  }
  await page.setViewportSize({width:1280,height:800});await shot(page,'no-webgl-search');
  await page.locator('#search-results button').first().click();await page.locator('#record-panel[data-loaded]').waitFor();
  assert(await page.locator('#view-map').isHidden());await page.keyboard.press('Escape');
  await page.locator('#workspace').waitFor({state:'hidden'});assert.equal(new URL(page.url()).hash,'');
  await page.locator('[data-archive="oxford-karanis"]').click();await page.locator('#search-results button').first().click();
  await page.locator('#record-panel[data-loaded]').waitFor();await close();return {archives:true,search:true,escape:true,layouts};
}

async function installingRace() {
  const page=await launch(path.join(work,'race'));
  const cdp=await context.newCDPSession(page);
  await cdp.send('Network.enable');await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
  const states=[];
  await page.exposeFunction('noteWorker',state=>states.push(state));
  await page.addInitScript(()=>{
    navigator.serviceWorker?.getRegistration().then(reg=>{
      reg?.addEventListener('updatefound',()=>{const w=reg.installing;window.noteWorker(w.state);});
    });
  });
  await openAtlas(page);
  await page.waitForFunction(()=>navigator.serviceWorker.controller);
  await page.evaluate(()=>sessionStorage.setItem('race','started'));
  missing='/packs/'+base.id+'/relief.pmtiles';slowShell=true;shellSuffix='-next';await prepareUpdate('next');
  await page.reload();
  await page.waitForFunction(id=>document.querySelector('#package-description')?.textContent.startsWith(id),update.id,{timeout:60000});
  await ready(page);
  assert(states.includes('installing'));assert.equal(await page.evaluate(()=>sessionStorage.getItem('retry-shell')),base.id);
  assert((await page.locator('#package-description').textContent()).includes(update.id));assert(oldRequests>0);
  missing=null;slowShell=false;shellSuffix='';update=null;await close();
}
async function installed(page) {
  const manifestId=origin+'/';
  const cdp=await context.newCDPSession(page);
  await cdp.send('PWA.install',{manifestId,installUrlOrBundleUrl:manifestId});
  await cdp.send('PWA.changeAppUserSettings',{manifestId,displayMode:'standalone'});
  const state=await cdp.send('PWA.getOsAppState',{manifestId});
  async function launchApp(cdp) {
    const {targetId}=await cdp.send('PWA.launch',{manifestId});
    const {windowId}=await cdp.send('Browser.getWindowForTarget',{targetId});
    const until=Date.now()+20000;
    while (Date.now()<until) {
      for (const tab of context.pages()) {
        if (!tab.url().startsWith(manifestId)) continue;
        const session=await context.newCDPSession(tab);
        let own;
        try { own=await session.send('Browser.getWindowForTarget'); }
        finally { await session.detach(); }
        if (own.windowId!==windowId || !await tab.evaluate(()=>matchMedia('(display-mode: standalone)').matches)) continue;
        await launchMission(tab);
        await shot(tab,server?'installed-launch-mission':'installed-cold-offline-mission');
        await explore(tab);
        return tab;
      }
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    throw new Error('Installed app did not open in a standalone window');
  }
  let app=await launchApp(cdp);await shot(app,'installed-window');
  await close();await stop();page=await launch(profile,true,true);
  const cold=await context.newCDPSession(page);app=await launchApp(cold);
  assert.equal(server,null);
  const connection=await app.evaluate(async()=>{
    try {
      await fetch('/release.json?check=1',{cache:'no-store',signal:AbortSignal.timeout(3000)});
      return {reachable:true};
    } catch {return {reachable:false,browserOnlineFlag:navigator.onLine};}
  });
  assert.equal(connection.reachable,false,'A network-only request reached the stopped origin');
  await openRecord(app,rows.find(r=>r.layers.includes('events')).id);await shot(app,'installed-offline');
  await cold.send('PWA.uninstall',{manifestId});await serve();
  return {installed:true,standalone:true,coldOffline:true,networkOnlyProbe:connection,closedProxyAtStartup:true,platform:process.platform,state};
}

async function cleanDOM(page) {
  const forbidden=/\b[f]ang\b|[x]injie|[c]lassical[ -]cat|[l]atingreek|\p{Script=Han}|\p{Script=Hangul}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Bopomofo}/iu;
  assert.doesNotMatch(await page.content(),forbidden);
  assert.doesNotMatch(await page.locator('body').textContent(),forbidden);
}

async function storyArt(card,index,width) {
  const image=await card.locator('figure img').evaluate(async img=>{
    await img.decode();
    const request=await fetch(img.currentSrc);
    const picture=img.getBoundingClientRect();
    const text=img.closest('article').querySelector('.story-prose').getBoundingClientRect();
    return {path:new URL(img.currentSrc).pathname,status:request.status,type:request.headers.get('content-type'),
      naturalWidth:img.naturalWidth,naturalHeight:img.naturalHeight,loading:img.loading,
      described:!!img.alt.trim(),fits:document.documentElement.scrollWidth<=innerWidth &&
        picture.left>=0 && picture.right<=innerWidth && picture.width>0 && picture.height>0,
      alongside:text.right<=picture.left && picture.top<text.bottom && picture.bottom>text.top,
      above:picture.bottom<=text.top};
  });
  assert.equal(image.path,'/images/stories/story-'+String(index+1).padStart(2,'0')+'.webp');
  assert.equal(image.status,200);
  assert.equal(image.type,'image/webp');
  assert.deepEqual([image.naturalWidth,image.naturalHeight],[810,540]);
  assert.equal(image.loading,index?'lazy':'eager');
  assert(image.described && image.fits);
  assert(width>=860 ? image.alongside : image.above);
  return image;
}

// Exercise the first document paint before an installed, path-only worker
// has given way to the new one. Its CSS response must actually be the old CSS.
async function firstStoryVisit(site) {
  const oldCSS=await readFile(path.join(site,'style.css'));
  assert(!oldCSS.includes('.story-page'));
  const results=[];
  for (const [width,height] of [[1280,800],[390,844]]) {
    serving=site;
    const page=await launch(path.join(work,'before-stories-'+width));
    await page.setViewportSize({width,height});
    await page.goto(origin+'/guide.html');
    await page.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;});
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    const legacy=await page.evaluate(async()=>{
      const [name]=await caches.keys();
      const cache=await caches.open(name);
      return {name,css:!!await cache.match('/style.css'),stories:!!await cache.match('/stories.html')};
    });
    assert(legacy.css && !legacy.stories);
    serving=dist;
    await page.addInitScript(()=>{
      window.firstLayout=new Promise(resolve=>{
        function frame() {
          const story=document.querySelector('.story-reading');
          if (!story?.querySelector('.story-prose')) return requestAnimationFrame(frame);
          const art=story.querySelector('img').getBoundingClientRect();
          const prose=story.querySelector('.story-prose').getBoundingClientRect();
          resolve({main:getComputedStyle(document.querySelector('main')).display,
            overflow:document.documentElement.scrollWidth-innerWidth,
            alongside:prose.right<=art.left,above:art.bottom<=prose.top,
            reserved:[art.width,art.height]});
        }
        requestAnimationFrame(frame);
      });
    });
    const [css,html]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/style.css'),page.goto(origin+'/stories.html')
    ]);
    assert.equal(html.status(),200);
    assert(css.fromServiceWorker());
    assert.match(css.url(),/\/style\.css\?v=[a-f0-9]{16}$/);
    assert.deepEqual(await css.body(),oldCSS);
    const first=await page.evaluate(()=>window.firstLayout);
    assert.equal(first.main,'block');
    assert.equal(first.overflow,0);
    assert(width>=860 ? first.alongside : first.above);
    const art=await storyArt(page.locator('article').first(),0,width);
    const size=await page.locator('article img').first().boundingBox();
    assert.deepEqual(first.reserved,[size.width,size.height]);
    await shot(page,'first-open-'+width);
    results.push({width,height,legacy,first,art,oldStylesheetServed:true});
    await close();
  }
  return results;
}

async function storyReader(page,selector,offline) {
  const entry=page.locator(selector);
  assert.equal(await entry.textContent(),'Featured Stories');
  assert(await entry.evaluate(a=>a.getBoundingClientRect().bottom<=innerHeight));
  const [response]=await Promise.all([page.waitForNavigation(),entry.click()]);
  assert.equal(response.status(),200);
  assert.equal(new URL(page.url()).pathname,'/stories.html');
  if (offline) {
    assert(response.fromServiceWorker());
    assert.equal(await page.evaluate(()=>navigator.onLine),false);
  }
  await cleanDOM(page);
  assert.equal(await page.locator('script').count(),0);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
    [...document.links].every(a=>a.origin===location.origin && a.getBoundingClientRect().height>=44)));
  const links=page.locator('.story-book nav li a');
  assert.equal(await links.count(),10);
  assert(await links.locator('span').evaluateAll(numbers=>numbers.every(n=>
    n.getBoundingClientRect().height<=Math.ceil(parseFloat(getComputedStyle(n).lineHeight)))));
  const cards=await page.locator('article').evaluateAll(nodes=>nodes.map(n=>({
    anchor:'#'+n.id,href:n.querySelector('.map-link').getAttribute('href'),
    words:[...n.querySelectorAll('p')].map(p=>p.textContent).join(' ').trim().split(/\s+/).length
  })));
  assert.equal(cards.length,10);
  assert.equal(new Set(cards.map(c=>c.href)).size,10);
  const {width}=page.viewportSize();
  const illustrations=[];
  await page.locator('article img').first().evaluate(img=>img.decode());
  await shot(page,(offline?'offline-':'')+'stories-'+width);
  for (const [i,{anchor,href,words}] of cards.entries()) {
    assert(words>=250 && words<=400);
    assert.match(href,/^\.\/#record=wikidata:Q\d+$/);
    const id=href.split('=')[1];
    assert.equal(anchor,'#story-'+id.split(':')[1]);
    await links.nth(i).click();
    assert.equal(new URL(page.url()).hash,anchor);
    const card=page.locator('article'+anchor);
    assert(await card.evaluate(n=>n===document.activeElement && n.getBoundingClientRect().top<innerHeight));
    illustrations.push(await storyArt(card,i,width));
    await page.mouse.move(0,0);
    if (!i || !fixture) await shot(page,(offline?'offline-':'')+'chapter-'+width+'-'+(i+1));
    if (!fixture) {
      const row=rows.find(r=>r.id===id);
      assert(row.layers.includes('events') && row.render_kind==='history_event');
      const event=await detail(row);
      assert.equal(event.featured,true);
      await card.getByRole('link',{name:'View on the Atlas Map',exact:true}).click();
      await ready(page,{keepMission:true});
      await page.locator('#record-panel[data-loaded="'+id+'"]').waitFor();
      assert(await page.locator('#mission-dialog').isHidden());
      assert(await page.locator('#view-map').isVisible());
      const block=page.locator('.record-reading > .event-overview');
      assert.equal(await block.locator('p').textContent(),event.overview);
      assert(await block.evaluate(n=>n.nextElementSibling.matches('.record-primary') &&
        n.getBoundingClientRect().top<innerHeight && n.closest('dialog').scrollWidth<=n.closest('dialog').clientWidth));
      assert(await page.locator('.original-source').isVisible());
      assert(await page.getByText('Cite this source',{exact:true}).isVisible());
      await cleanDOM(page);
      if (!i) await shot(page,(offline?'offline-':'')+'story-event-'+width);
      await page.locator('#view-map').click();
      assert.equal(await page.locator('#selection-pill span').textContent(),'Selected: '+row.label);
      await page.locator('#restore-record').click();
      await block.getByRole('link',{name:'Read the featured story'}).click();
      await card.waitFor();
      assert.equal(new URL(page.url()).hash,anchor);
      assert(await card.evaluate(n=>n.matches(':target') && n.getBoundingClientRect().top<innerHeight));
    }
    await card.locator('a[href="#chapters"]').click();
    assert.equal(new URL(page.url()).hash,'#chapters');
  }
  return {width,offline,status:response.status(),worker:response.fromServiceWorker(),count:cards.length,illustrations,
    mapReturns:fixture?0:cards.length};
}

async function featuredStories() {
  const page=await launch(path.join(work,'stories'));
  await openAtlas(page);
  const desktop=await storyReader(page,'#open-stories',false);
  await page.setViewportSize({width:390,height:844});
  await page.locator('.reading-links a[href="./guide.html"]').click();
  const phone=await storyReader(page,'.reading-links .stories-link',false);
  if (!fixture) {
    await page.goto(origin+'/#record=wikidata:Q3636429');
    await ready(page);
    await page.locator('#record-panel[data-loaded="wikidata:Q3636429"]').waitFor();
    const text=await page.locator('.event-overview p').textContent();
    for (const name of ['Rome','Fidenates','Veii','Tolumnius','Cossus']) assert(text.includes(name));
    assert.equal(await page.locator('.event-overview a').count(),0);
    await shot(page,'fidenae-390');
    await cleanDOM(page);
  }
  await close();
  return {desktop,phone};
}

async function missionLayout(page,requiredHeadroom) {
  const link=page.locator('#mission-guide-link');
  assert(await link.isVisible());
  assert.equal(await link.getAttribute('href'),'/guide.html');
  assert(await page.locator('#mission-dialog').evaluate(n=>n.scrollHeight===n.clientHeight));
  const copy=page.getByRole('region',{name:'Mission and attribution'});
  assert.equal(await copy.getAttribute('tabindex'),'0');
  const metrics=await copy.evaluate(node=>{
    const dialog=node.closest('dialog'), box=node.getBoundingClientRect();
    const items=[...node.querySelectorAll('li'),node.lastElementChild];
    return {scrollHeight:node.scrollHeight,clientHeight:node.clientHeight,
      headroom:parseFloat(getComputedStyle(dialog).maxHeight)-dialog.getBoundingClientRect().height,
      visible:items.every(item=>item.getBoundingClientRect().top>=box.top && item.getBoundingClientRect().bottom<=box.bottom),
      principles:items.length-1,attribution:items.at(-1).textContent};
  });
  assert(metrics.scrollHeight===metrics.clientHeight && metrics.headroom>=requiredHeadroom,JSON.stringify(metrics));
  assert(metrics.visible && metrics.principles===3);
  assert.equal(metrics.attribution,'Project Attribution. Created by Jimmy Liu.');
  await cleanDOM(page);
  return metrics;
}

async function missionLaunches() {
  const page=await launch(path.join(work,'new-visitor'));
  const button=page.locator('#open-mission'), modal=page.locator('#mission-dialog');
  await page.goto(origin);await launchMission(page);
  for (const phrase of ['Digital Humanities Historical Atlas','Mission.','Jimmy Liu','Featured Stories']) {
    assert((await modal.textContent()).includes(phrase),phrase);
  }
  const desktop=await missionLayout(page,35);
  await capture(page,'02-mission-modal-with-guide-cta');
  await shot(page,'first-visit-mission-modal-1280x800');
  await interactAfterMission(page);
  await page.reload();await launchMission(page);
  await shot(page,'reload-mission-1280x800');
  await modal.getByRole('link',{name:'Dataset Guide'}).click();
  await page.getByRole('link',{name:'Back to Atlas'}).click();await launchMission(page);
  await explore(page);
  for (const close of ['escape','backdrop','button']) {
    await button.click();
    await page.locator('#mission-dialog:modal').waitFor();
    if (close==='escape') await page.keyboard.press('Escape');
    else if (close==='backdrop') await page.mouse.click(2,2);
    else await modal.getByRole('button',{name:'Close mission dialog'}).click();
    await modal.waitFor({state:'hidden'});
    await page.locator('#open-mission:focus').waitFor();
  }
  const heading=await page.locator('.brand h1').boundingBox(), trigger=await button.boundingBox();
  assert(heading.x+heading.width<=trigger.x && heading.y<trigger.y+trigger.height && trigger.y<heading.y+heading.height);
  assert(await page.locator('aside').evaluate(n=>n.scrollWidth===n.clientWidth));
  assert.equal(await page.locator('.layer-control details[open]').count(),0);
  const bottom=await page.locator('.footer-links a').last().evaluate(n=>n.getBoundingClientRect().bottom);
  assert(bottom<=800 && await page.locator('aside').evaluate(n=>n.scrollTop===0));
  const layouts=[await layout(page,1280)];
  assert.equal(await page.locator('.footer-links a').first().getAttribute('href'),'/guide.html');
  await capture(page,'01-header-and-sidebar-v031');
  await page.locator('[data-tier=roads]').locator('..').locator('summary').click();
  layouts.push(await layout(page,1280));
  const [response]=await Promise.all([page.waitForNavigation(),page.locator('#open-guide').click()]);
  await capture(page,'03-guide-page-desktop');
  await guidePage(page,response);
  await cleanDOM(page);
  await page.locator('nav[aria-label=Contents] a[href="/methods.html"]').click();
  await page.locator('#about').waitFor();
  await cleanDOM(page);
  assert((await page.locator('#about').textContent()).includes('Project Attribution. Created by Jimmy Liu.'));
  await page.locator('nav[aria-label="Page sections"] a[href="/guide.html"]').click();
  await page.locator('.guide-page').waitFor();
  await page.setViewportSize({width:390,height:844});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await capture(page,'04-guide-page-mobile');
  await page.locator('a[href="/"]').click();await ready(page);
  const phone=await launch(path.join(work,'new-mobile'));
  await phone.setViewportSize({width:390,height:844});await phone.goto(origin);await launchMission(phone);
  assert(await phone.locator('#mission-dialog').evaluate(n=>n.scrollTop===0 && n.querySelector('#mission-copy').scrollTop===0));
  const mobile=await missionLayout(phone,0);
  layouts.push(await layout(phone,390));
  await shot(phone,'mobile-mission-modal-390x844');
  await explore(phone);await phone.reload();await launchMission(phone);
  await shot(phone,'reload-mission-390x844');
  await phone.setViewportSize({width:320,height:568});
  layouts.push(await layout(phone,320));
  const copy=phone.locator('#mission-copy');
  assert(await copy.evaluate(n=>n.scrollHeight>n.clientHeight));
  await copy.focus();await phone.keyboard.press('ArrowDown');
  await phone.waitForFunction(()=>document.querySelector('#mission-copy').scrollTop>0);
  const deep=await launch(path.join(work,'new-deep-link')), id=fixture?'demo:wreck':'shipwrecks:wreck:107';
  await deep.goto(origin+'/#record='+encodeURIComponent(id));await ready(deep,{keepMission:true});
  await deep.locator('#record-panel[data-loaded="'+id+'"]').waitFor();
  assert(await deep.locator('#mission-dialog').isHidden());
  assert.equal(await deep.evaluate(()=>localStorage.getItem('roman_landscapes_mission_seen_v1')),null);
  await dismiss(deep);await deep.locator('#open-mission').click();await deep.locator('#mission-dialog[open]').waitFor();
  await deep.evaluate(id=>{location.hash='record='+encodeURIComponent(id);},id);
  await deep.locator('#record-panel[data-loaded="'+id+'"]').waitFor();
  assert(await deep.locator('#mission-dialog').isHidden());assert.equal(await deep.locator('dialog:modal').count(),1);
  await close();return {footerBottom:bottom,heading,trigger,deepLink:id,desktop,mobile,layouts,guideChapters:5,shortScreenKeyboardScroll:true,
    reload:true,returnFromGuide:true,stayedClosed:['simple','natural','roads','zoom','pan'],focusRestored:['explore','escape','backdrop','close']};
}

async function presets(webgl) {
  const results={};
  for (const id of ['oxford-karanis','main-roads','maritime-shipwrecks','production-sites']) {
    const page=await launch(path.join(work,'preset-'+webgl+'-'+id),false,false,
      webgl?[]:['--disable-webgl','--disable-webgl2']);
    await page.goto(origin+'/#'+(id==='oxford-karanis'?'archive':'tour')+'='+id);
    results[id]=await checkPreset(page,id,fixture,webgl);
    assert.equal(await page.evaluate(()=>localStorage.length),0);
    if (id==='oxford-karanis') {
      if (webgl) await capture(page,'06-tour-karanis-archive');
      await page.locator('#search-results button').first().click();
      await page.locator('#record-panel[data-loaded]').waitFor();
      assert.match(new URL(page.url()).hash,/^#record=/);
      await page.locator('#back-record').click();
      assert.equal(new URL(page.url()).hash,'#archive=oxford-karanis');
      await dismiss(page);
      assert.equal(new URL(page.url()).hash,'');
      for (const archive of ['oxford-quarries','oxford-water']) {
        await page.evaluate(id=>{location.hash='archive='+id;},archive);
        await page.waitForFunction(id=>document.querySelector('#search-source').value===id,archive);
        results[archive]=await checkPreset(page,archive,fixture,webgl);
        assert.equal(await page.evaluate(()=>localStorage.length),0);
      }
      await page.evaluate(()=>{location.hash='tour=constructor';});
      assert.equal(await page.locator('#search-source').inputValue(),'oxford-water');
      await page.evaluate(()=>{location.hash='tour=main-roads';});
      if (webgl) await page.locator('#workspace').waitFor({state:'hidden'});
      else await page.waitForFunction(()=>document.querySelector('#search-source').value==='itinere');
    } else if (webgl && id==='main-roads') {
      await page.locator('[data-tier=roads]').locator('..').locator('summary').click();
      await capture(page,'05-tour-main-roads');
      await page.locator('#road-type').selectOption('Secondary Road');
      await page.waitForFunction(async()=>(await (await import('/storage.js')).readState('layers')).roadType==='Secondary Road');
      await page.reload();await ready(page);
      assert.equal(await page.locator('#road-type').inputValue(),'Secondary Road');
    }
  }
  await close();
  return results;
}

async function roadHierarchy() {
  const page=await launch(path.join(work,'road-hierarchy'));await openAtlas(page);
  const tier=page.locator('[data-tier=roads]'), hierarchy=page.locator('#road-type');
  const count=async()=> (await page.locator('[data-count=roads]').innerText()).trim();
  const header=page.locator('aside header');
  const headerY=(await header.boundingBox()).y;
  await tier.locator('..').locator('summary').click();
  assert.equal((await header.boundingBox()).y,headerY);
  await page.locator('[data-layer=roads]').uncheck();assert(await tier.isDisabled() && await hierarchy.isDisabled());
  await page.locator('[data-layer=roads]').check();
  const counts=fixture?{main:'(2)',secondary:'(2)',probable:'(1)',certain:'(1)'}:
    {main:'(5,698)',secondary:'(9,071)',probable:'(5,532)',certain:'(639)'};
  const ferry=page.locator('[data-group=roads] .key-ferry').locator('..');
  for (const [level,type,expected] of [['all','Main Road',counts.main],['all','Secondary Road',counts.secondary],
      ['probable','Main Road',counts.probable],['certain','Main Road',counts.certain]]) {
    await tier.selectOption(level);await hierarchy.selectOption(type);assert.equal(await count(),expected);
    assert.equal(await ferry.isVisible(),type==='Secondary Road');
    if (level==='all' && type==='Main Road') {
      await mapHandle(page);await page.waitForFunction(()=>window.atlasTestMap.loaded());
      assert(await page.locator('.footer-links a').last().evaluate(n=>n.getBoundingClientRect().bottom<=800));
      await shot(page,'sidebar-header-and-roads-filter-1280x800');
    }
  }
  await tier.selectOption('auto');await page.waitForFunction(()=>window.atlasTestMap.loaded());
  assert.equal(await count(),counts.probable);
  await page.evaluate(()=>window.atlasTestMap.jumpTo({zoom:6}));assert.equal(await count(),counts.main);
  await tier.selectOption('certain');
  for (const mode of ['simple','natural']) {
    await page.locator('[value='+mode+']').check();assert.equal(await hierarchy.inputValue(),'Main Road');
  }
  await page.reload();await ready(page);assert.equal(await hierarchy.inputValue(),'Main Road');
  assert.equal(await tier.inputValue(),'certain');assert.equal(await count(),counts.certain);
  await mapHandle(page);
  const fc=await readPack('roads.geojson.gz');
  const secondary=fc.features.find(f=>f.properties.road_type==='Secondary Road' && f.properties.certainty==='Certain');
  const id=secondary.properties.record_id;
  await openRecord(page,id);
  assert(await page.locator('#selection-notice').isVisible());await page.locator('#view-map').click();
  await page.waitForFunction(()=>window.atlasTestMap.loaded());
  assert(await page.evaluate(async id=>(await window.atlasTestMap.getSource('selected-record').getData()).features.some(f=>f.properties.id===id),id));
  await page.locator('#clear-selection').click();
  await tier.locator('..').locator('summary').click();
  await hierarchy.selectOption('Secondary Road');await page.waitForFunction(()=>window.atlasTestMap.loaded());
  const mid=await page.evaluate(id=>{
    const map=window.atlasTestMap;
    const f=map.queryRenderedFeatures({layers:['roads','roads-tentative']}).find(f=>f.properties.record_id===id);
    const line=f.geometry.type==='MultiLineString'?f.geometry.coordinates[0]:f.geometry.coordinates;
    const [a,b]=line;const {x,y}=map.project([(a[0]+b[0])/2,(a[1]+b[1])/2]);return {x,y};
  },id);
  await hierarchy.selectOption('Main Road');await page.waitForFunction(()=>window.atlasTestMap.loaded());
  assert(await page.evaluate(()=>['roads','roads-tentative'].every(layer=>
    window.atlasTestMap.getFilter(layer).flat(Infinity).includes('road_type'))));
  assert(await page.evaluate(()=>window.atlasTestMap.queryRenderedFeatures({layers:['roads','roads-tentative']})
    .every(f=>f.properties.road_type==='Main Road' && f.properties.certainty==='Certain')));
  await page.locator('#map canvas').click({position:mid});
  assert.equal(await page.locator('#record-panel').getAttribute('data-loaded')===id,false);
  assert.equal(await page.locator('#overlap-records [data-record="'+id+'"]').count(),0);
  await close();return {hiddenSecondary:id,point:mid};
}

try {
  await serve();
  if (process.env.ATLAS_PRE_STORIES_SITE) {
    await test('First visit with a pre-stories worker',()=>firstStoryVisit(path.resolve(process.env.ATLAS_PRE_STORIES_SITE)));
  }
  await test('Mission on launch and reload',missionLaunches);
  await test('Featured Stories',featuredStories);
  await test('Archive and tour links',()=>presets(true));
  await test('Archive and tour links without WebGL2',()=>presets(false));
  await test('Road hierarchy',roadHierarchy);
  let page=await launch();await openAtlas(page);
  await siteCases(page,{test,rows,edges,detail,fixture,release:base,shot});
  await workspaceCases(page,{test,rows,fixture,shot,detail});
  await test('T-A5a',async()=>{
    await savePack(page);assert.equal((await savedState(page)).id,base.id);await close();await stop();
    assert.equal(server,null);
    const stories=[];
    for (const [width,height] of [[390,844],[1280,800]]) {
      page=await launch(profile,true);
      await page.setViewportSize({width,height});
      const response=await page.goto(origin);
      assert(response.fromServiceWorker());
      assert.equal(await page.evaluate(()=>navigator.onLine),false);
      await launchMission(page);
      await shot(page,'cold-offline-mission-'+width+'x'+height);
      stories.push(await storyReader(page,'#mission-dialog .stories-link',true));
      await page.goto(origin);await launchMission(page);
    }
    const guideLinks=await offlineGuideLinks(page,fixture);
    await page.locator('#open-mission').click();await explore(page);
    for (const box of await page.locator('[data-layer]').all()) {await box.uncheck();await box.check();}
    for (const id of base.datasets.map(d=>d.id)) {
      const r=rows.filter(r=>r.source===id).at(-1);await openRecord(page,r.id);
    }
    for (const archive of base.archives) {await dismiss(page);await page.locator('[data-archive="'+archive.id+'"]').click();await page.locator('#more-results').click();}
    await openRecord(page,'wikidata:Q1048');
    const reading=page.locator('#record-content');
    const dates=reading.locator('.record-primary > dl').filter({has:page.getByText('Qualifiers',{exact:true})});
    assert(await dates.count()>0);
    const dateText=(await dates.allTextContents()).join(' ');
    const entity=fixture?'Q5727902':'Q18912752';
    assert(dateText.includes('sourcing circumstances (P1480)') && dateText.includes('('+entity+')'));
    const rawSnak=/"(?:snaks|datavalue)"\s*:/;
    assert.doesNotMatch(dateText,rawSnak);
    assert.doesNotMatch(await reading.textContent(),rawSnak);
    if (fixture) {
      assert(dateText.includes('(P1319) · 0 (source value)'));
      assert(dateText.includes('(P2310) · 2') && !dateText.includes('+2'));
    }
    await openRecord(page,report.cases['T-A10'].observations.supporting);
    assert(await page.locator('#record-content').getByText('Supporting dating events',{exact:true}).isVisible());
    await page.locator('#close-record').click();await checkGuide(page);

    const distant=rows.filter(r=>r.layers.includes('settlements') && r.bbox).sort((a,b)=>a.bbox[0]-b.bbox[0])[0];
    await openRecord(page,distant.id);await page.locator('#view-map').click();
    await page.locator('#map canvas').press('ArrowRight');
    for (const mode of ['simple','natural']) {
      await page.locator('[value='+mode+']').check();
      assert.equal(await page.locator('#map-error').isVisible(),false);
    }
    await shot(page,'cold-offline');await page.locator('#clear-selection').click();await serve();await context.setOffline(false);
    return {serverStopped:true,coldProfile:true,mission:true,guideStatus:200,guideLinks,stories,
      bytes:base.bytes,sources:12,archives:3,distantRecord:distant.id,dateQualifier:entity};
  });
  await test('T-A6',async()=>{
    page=await rollback(page);const fixes=await repairAndRemove(page);
    const oneClick=await detailReload();const migration=await migrations();const previous=await upgrades();
    await installingRace();
    return {...migration,previous,...fixes,detail404:oneClick,rollback:['cancel','quota','checksum','gzip','shard closure','sources.json','schema 99'],repair:['shell','equal length','missing','cancel','quota'],installingRace:true};
  });
  await test('T-A8',async()=>{
    if (fixture) {
      const second=path.join(work,'repeat');makeFixture(second);
      const first=await hashes(dist);assert.deepEqual(await hashes(second),first);return {identicalFiles:Object.keys(first).length};
    }
    if (!await readFile(path.join(evidence,'determinism.json')).catch(()=>null)) {
      const args=['-B',path.join(root,'tests/rebuild.py'),evidence];
      if (process.env.ATLAS_FROZEN_PACK) args.push('--reference',process.env.ATLAS_FROZEN_PACK);
      execFileSync(process.env.ATLAS_PYTHON || 'python3',args,{stdio:'inherit'});
    }
    const receipt=JSON.parse(await readFile(path.join(evidence,'determinism.json')));
    assert.equal(receipt.release,base.id);assert.deepEqual(receipt.commands,{build:[0,0],verify:[0,0]});
    const first=JSON.parse(await readFile(path.join(evidence,'offline-1-hashes.json')));
    const second=JSON.parse(await readFile(path.join(evidence,'offline-2-hashes.json')));
    assert.deepEqual(first,second);assert.deepEqual(await hashes(dist),second);
    return receipt;
  });
  if (process.platform!=='darwin' && (fixture || (!process.env.DISPLAY && !headlessPWA))) {
    report.cases['T-A5b']={status:'not applicable',platform:process.platform,
      reason:fixture?'Installation uses the full site.':'No display or headless PWA test requested.'};
  } else {
    await test('T-A5b',async()=>{
      page=await launch(profile,false,true);await openAtlas(page);return installed(page);
    });
  }
  await test('WebGL2 disabled',withoutWebGL);
  assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.csp,[]);assert.deepEqual(report.consoleErrors,[]);assert.deepEqual(report.thirdParty,[]);
  report.status='pass';
} catch (error) {
  report.status='fail';report.error=error.message;
  const page=context?.pages().at(-1);
  if (page) report.screenState=await page.evaluate(()=>({map:document.querySelector('#map-error')?.textContent,
    storage:document.querySelector('#storage-status')?.textContent,record:document.querySelector('#record-panel')?.dataset.loaded})).catch(()=>null);
  console.error(error);process.exitCode=1;
} finally {
  await close();await stop();await save();await rm(work,{recursive:true,force:true});
}
