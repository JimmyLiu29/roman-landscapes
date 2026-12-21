import { element, externalLink } from './details.js';
import { mountFoundation } from './foundation.js';
import * as maplibregl from './vendor/maplibre-gl/maplibre-gl.mjs';
import { activeRelease, downloadRelease, fileHash, localFile, readState, recoverDownloads,
  removeDownloads, storedContentStatus, tabId, validateManifest, writeState } from './storage.js';

maplibregl.setWorkerUrl('/vendor/maplibre-gl/maplibre-gl-worker.mjs');
const $ = selector => document.querySelector(selector);
// A reader can submit while the catalog is still downloading.
const launcher = $('#search-launch');
const queueSearch = event => {
  event.preventDefault();
  launcher.dataset.pending = 'true';
};
launcher.onsubmit = queueSearch;
$('#query-launch').oninput = queueSearch;
launcher.querySelector('button').disabled = false;
const mission = $('#mission-dialog');
const missionButton = $('#open-mission');
const ALWAYS_SHOW_MISSION_ON_LAUNCH = true;
const seenKey = 'roman_landscapes_mission_seen_v1';
let missionSeen = false;
if (!ALWAYS_SHOW_MISSION_ON_LAUNCH) {
  try { missionSeen = localStorage.getItem(seenKey) === '1'; } catch { /* Storage may be unavailable. */ }
}
function showMission() {
  mission.showModal();
  missionSeen = true;
  try { localStorage.setItem(seenKey, '1'); } catch { /* Remember for this visit. */ }
}
missionButton.onclick = showMission;
mission.addEventListener('close', () => {
  if (!$('#workspace').matches(':modal')) missionButton.focus({preventScroll:true});
});
mission.addEventListener('click', event => {
  if (event.target !== mission) return;
  const box = mission.getBoundingClientRect();
  if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) mission.close();
});
const protocol = new pmtiles.Protocol();
maplibregl.addProtocol('pmtiles', protocol.tile);
let map, release, saved, abort, registration, installPrompt;
let repair=false, mountedReleaseId;
const damagedNotice = 'The saved offline atlas is damaged.';
let natural = true, modeChosen = false, hasStoredContent = false, latest, offlineRemoved = false;
const viewBounds = [[-27, 8], [65, 67]];
const naturalCredit = '<a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener noreferrer">Natural Earth</a>';
const region = [[-17, 15], [55, 63]];

// MapLibre constrains the whole viewport to maxBounds. Extend only the camera
// margins needed for a padded overview, leaving the raster tile bounds intact.
function cameraBounds() {
  const {clientWidth:width, clientHeight:height} = $('#map');
  const [sw, ne] = region.map(point => maplibregl.MercatorCoordinate.fromLngLat(point));
  const scale = Math.max((ne.x-sw.x)/Math.max(1,width-32), (sw.y-ne.y)/Math.max(1,height-32));
  const x = (sw.x+ne.x)/2, y = (sw.y+ne.y)/2;
  const dx = (width/2+1)*scale, dy = (height/2+1)*scale;
  const low = new maplibregl.MercatorCoordinate(x-dx,y+dy).toLngLat();
  const high = new maplibregl.MercatorCoordinate(x+dx,y-dy).toLngLat();
  return [[Math.max(-180,Math.min(viewBounds[0][0],low.lng)), Math.max(-85,Math.min(viewBounds[0][1],low.lat))],
    [Math.min(180,Math.max(viewBounds[1][0],high.lng)), Math.min(85,Math.max(viewBounds[1][1],high.lat))]];
}

function status(message, error = false) {
  $('#storage-status').textContent = message;
  $('#storage-status').dataset.error = error;
}

function mode(value) {
  if (!['natural','simple'].includes(value) || (offlineRemoved && value==='natural')) return;
  natural = value === 'natural';
  for (const id of ['relief', 'rivers', 'lakes']) {
    if (map?.getLayer(id)) map.setLayoutProperty(id, 'visibility', natural ? 'visible' : 'none');
  }
  $('#mode-caption').textContent = natural ? 'Natural' : 'Simple';
  document.querySelectorAll('[data-natural]').forEach(item => { item.hidden = !natural; });
  document.querySelector(`input[value="${value}"]`).checked = true;
}

async function content(name) {
  const file = release.files.find(entry => entry.path.endsWith('/' + name));
  if (saved) {
    const current = saved;
    try { return await localFile(current, file); }
    catch (cause) {
      if (saved === current) await showDamagedPackage();
      throw new Error(damagedNotice, {cause});
    }
  }
  const response = await fetch('/' + file.path);
  if (response.status === 404) {
    if (name.startsWith('details-')) void registration?.update().catch(() => {});
    else await recoverShell();
    const error = new Error('A newer atlas release is online. Reload to open this record.');
    error.status = 404;
    throw error;
  }
  if (!response.ok) throw new Error('Map content is unavailable. Reconnect and open the atlas again.');
  const blob = await response.blob();
  if (blob.size !== file.bytes || await fileHash(blob) !== file.sha256) throw new Error('Map checksum mismatch.');
  return new File([blob], file.sha256);
}

async function waitingWorker() {
  if (!registration?.waiting) {
    await registration?.update().catch(() => {});
    const worker = registration?.installing;
    if (worker) await new Promise(resolve => {
      function finish() {
        clearTimeout(timer);
        worker.removeEventListener('statechange', changed);
        resolve();
      }
      function changed() {
        if (['installed', 'activating', 'activated', 'redundant'].includes(worker.state)) finish();
      }
      const timer = setTimeout(finish, 5000);
      worker.addEventListener('statechange', changed);
      changed();
    });
  }
  return registration?.waiting;
}

let recovery;
function recoverShell() {
  if (!recovery) recovery = (async () => {
    if (!registration || sessionStorage.getItem('retry-shell') === release.id) return;
    if (await waitingWorker()) {
      sessionStorage.setItem('retry-shell', release.id);
      await reloadAtlas();
    }
  })();
  return recovery;
}

async function mountRecords(sources) {
  return mountFoundation(map,release,async name => {
    if (repair) throw new Error(damagedNotice);
    try {
      const file=await content(name);
      const stream=file.stream().pipeThrough(new DecompressionStream('gzip'));
      return await new Response(stream).json();
    } catch (error) {
      const failedPackage=saved;
      if (failedPackage && !await activeRelease(true).catch(() => null) && saved===failedPackage) {
        await showDamagedPackage();
        throw new Error(damagedNotice, {cause:error});
      }
      throw error;
    }
  },await readState('layers').catch(()=>null),layers=>writeState('layers',layers).catch(()=>{}),
    new Map(sources.sources.map(source=>[source.id,source])),reloadAtlas);
}

async function render() {
  const sources=JSON.parse(await (await content('sources.json')).text());
  const probe=document.createElement('canvas').getContext('webgl2',{failIfMajorPerformanceCaveat:false});
  if (!probe) {
    $('#map-error').textContent='The interactive map requires WebGL2. Search and archives are available.';
    $('#map-error').hidden=false;
    await mountRecords(sources);
    return;
  }
  probe.getExtension('WEBGL_lose_context')?.loseContext();

  const reliefFile=await content('relief.pmtiles');
  const source = new pmtiles.FileSource(reliefFile);
  protocol.add(new pmtiles.PMTiles(source));
  const [land, rivers, lakes, ocean] = await Promise.all(
    ['land.geojson', 'rivers.geojson', 'lakes.geojson', 'ocean.geojson']
      .map(async name => JSON.parse(await (await content(name)).text())));
  const coast = release.files.some(f=>f.path.endsWith('/coast.geojson'))
    ? JSON.parse(await (await content('coast.geojson')).text()) : land;
  const visibility = natural ? 'visible' : 'none';
  map = new maplibregl.Map({
    container: 'map', bounds: region, fitBoundsOptions: { padding: 16 }, minZoom: 1, maxZoom: 7,
    maxBounds: cameraBounds(),
    renderWorldCopies: false, attributionControl: false, fadeDuration: 0, dragRotate: false, pitchWithRotate: false, maxPitch: 0,
    style: {
      version: 8,
      sources: {
        land: { type: 'geojson', data: land, attribution: naturalCredit }, coast: {type:'geojson', data:coast}, ocean: { type: 'geojson', data: ocean },
        lakes: { type: 'geojson', data: lakes }, rivers: { type: 'geojson', data: rivers },
        relief: { type: 'raster', url: `pmtiles://${source.getKey()}`, tileSize: 256, bounds:viewBounds.flat(),
          minzoom:release.tile_zoom[0], maxzoom:release.tile_zoom[1],
          attribution: naturalCredit }
      },
      layers: [
        { id: 'background', type: 'background', paint: { 'background-color': '#bed6d9' } },
        { id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': '#ecebdc' } },
        { id: 'relief', type: 'raster', source: 'relief', layout: { visibility }, paint: { 'raster-opacity': 0.68, 'raster-saturation': -1 } },
        { id: 'ocean', type: 'fill', source: 'ocean', paint: { 'fill-color': '#bed6d9' } },
        { id: 'coast', type: 'line', source: 'coast', paint: { 'line-color': '#9cafaa', 'line-width': 0.65 } },
        { id: 'lakes', type: 'fill', source: 'lakes', layout: { visibility }, paint: { 'fill-color': '#96bbc3' } },
        { id: 'rivers', type: 'line', source: 'rivers', layout: { visibility }, paint: { 'line-color': '#679dad', 'line-width': ['interpolate', ['linear'], ['zoom'], 2, 0.3, 6, 0.8] } }
      ]
    }
  });
  map.addControl(new maplibregl.AttributionControl({compact:true}));
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ maxWidth: 90 }), 'bottom-left');
  function coordinates() {
    const { lng, lat } = map.getCenter();
    $('#coordinates').textContent = `${Math.abs(lng).toFixed(2)}°${lng < 0 ? 'W' : 'E'}  ${Math.abs(lat).toFixed(2)}°${lat < 0 ? 'S' : 'N'}  ·  z${map.getZoom().toFixed(2)}`;
  }
  map.on('move', coordinates);
  map.on('resize', () => map.setMaxBounds(cameraBounds()));
  let mapErrorSinceIdle = false;
  map.on('error', event => {
    mapErrorSinceIdle = true;
    $('#map').dataset.ready = 'false';
    $('#map-error').textContent = event.error?.message || 'Map rendering failed.';
    $('#map-error').hidden = false;
  });
  await new Promise(resolve => map.once('load',resolve));
  mode(natural ? 'natural' : 'simple');
  const deepLink = await mountRecords(sources);
  const ready = () => {
    if (!mapErrorSinceIdle && !repair) $('#map-error').hidden = true;
    $('#map').dataset.ready = String($('#map-error').hidden);
    mapErrorSinceIdle = false;
  };
  if (!deepLink && !missionSeen && !mission.open && !$('#workspace').open && !mapErrorSinceIdle) showMission();
  map.on('idle',ready);
  if (map.loaded()) ready();
  $('#reset').disabled=false; coordinates();
  $('#reset').onclick = () => {
    map.resize().setMaxBounds(cameraBounds());
    map.fitBounds(region, { padding: 16, duration: 0, bearing: 0 });
    if (matchMedia('(max-width:740px)').matches) $('.map-panel').scrollIntoView({block:'start'});
  };
}

function size(bytes) {
  return bytes.toLocaleString('en-US')+' bytes ('+(bytes/1048576).toFixed(1)+' MiB)';
}

function packageControls() {
  $('#download').textContent = repair ? 'Repair offline maps' : saved ? 'Verify saved maps' : 'Enable offline use';
  $('#remove').hidden = !hasStoredContent;
  $('#update-maps').hidden = !saved || !latest || latest.id===saved.id;
  if (release) $('#package-description').textContent = release.id+' · '+size(release.bytes)
    + ($('#update-maps').hidden ? '' : ' · Available: '+latest.id+' · '+size(latest.bytes));
}

for (const radio of document.querySelectorAll('[name=mode]')) {
  radio.onchange = () => { modeChosen=true; mode(radio.value); writeState('mode', radio.value).catch(() => {}); };
}
$('#cancel').onclick = () => abort?.abort();

const installFailure = 'Offline preparation failed. Reconnect and reload the page to retry.';
const incompleteShell = 'Offline pages or application files are missing. Reconnect and select Verify saved maps, or reload the updated atlas.';
function installedWorker() {
  if (registration.active?.state === 'activated') return Promise.resolve(registration.active);
  return new Promise((resolve, reject) => {
    const worker = registration.installing || registration.waiting || registration.active;
    const finish = active => {
      clearTimeout(timer);
      worker?.removeEventListener('statechange', changed);
      if (active) resolve(active);
      else reject(new Error(installFailure));
    };
    function changed() {
      if (!worker || worker.state === 'redundant') finish(null);
      else if (worker.state === 'activated') finish(worker);
    }
    const timer = setTimeout(() => finish(null), 15000);
    worker?.addEventListener('statechange', changed);
    changed();
  });
}

async function verifyShell() {
  const worker = await installedWorker();
  const {port1, port2} = new MessageChannel();
  let timer;
  try {
    await new Promise((resolve, reject) => {
      const unavailable = () => reject(new Error(incompleteShell));
      timer = setTimeout(unavailable, 15000);
      port1.onmessage = ({data}) => data?.complete ? resolve() : unavailable();
      worker.postMessage({type:'check-shell', repair:navigator.onLine}, [port2]);
    });
  } finally {
    clearTimeout(timer);
    port1.close();
  }
}

async function transfer(manifest, update) {
  abort = new AbortController();
  $('#cancel').hidden = $('#progress').hidden = false;
  $('#progress').value = 0;
  const persistent = await navigator.storage.persist?.();
  saved = await downloadRelease(manifest, ({ received, total, files, verifying, count }) => {
    if (verifying) {status('Verifying saved files: '+verifying+' / '+count); return;}
    $('#progress').max = total; $('#progress').value = received;
    status(files+' / '+manifest.files.length+' files · '+(received/1048576).toFixed(1)+' / '+(total/1048576).toFixed(1)+' MiB');
  }, abort.signal);
  const shouldReload = Boolean(update || repair || (mountedReleaseId && manifest.id !== mountedReleaseId));
  repair=false; release=saved;
  hasStoredContent = true;
  packageControls();
  await verifyShell();
  status('The complete offline atlas is verified and ready offline.' + (persistent===false ? ' The browser may evict offline data under storage pressure.' : ''));
  if (shouldReload) location.reload();
}

async function runAction(action) {
  $('#download').disabled = $('#update-maps').disabled = $('#remove').disabled = true;
  try { await action(); }
  catch (error) {
    status(error.name === 'AbortError' ? 'Download cancelled.' : error.message, true);
    hasStoredContent = await storedContentStatus().catch(()=>hasStoredContent);
    packageControls();
  } finally {
    abort=null;
    $('#cancel').hidden = $('#progress').hidden = true;
    $('#download').disabled = repair && !latest;
    $('#update-maps').disabled = $('#remove').disabled = false;
  }
}

$('#download').onclick = () => runAction(async () => {
  if (!saved) return transfer(latest || release, false);
  try {
    if (!await activeRelease(true)) throw new Error('The saved maps were removed.');
  } catch (error) {
    await showDamagedPackage();
    return;
  }
  await verifyShell();
  status('All saved map files passed SHA-256 verification. All offline pages and application files are present.');
});
$('#update-maps').onclick = () => runAction(()=>transfer(latest, true));

async function networkManifest() {
  if (!navigator.onLine) return null;
  try {
    const response=await fetch('/release.json?check=1',{cache:'no-store',signal:AbortSignal.timeout(5000)});
    return response.ok ? await response.json() : null;
  } catch { return null; }
}

async function showDamagedPackage() {
  repair = true;
  saved = null;
  latest = null;
  status(damagedNotice, true);
  $('#download').disabled = true;
  const candidate = await networkManifest();
  if (candidate) {
    try { latest = validateManifest(candidate); } catch { /* The offered release cannot repair this package. */ }
  }
  if (latest) release = latest;
  packageControls();
  $('#download').disabled = !latest;
  const message = damagedNotice + ' ' + (latest
    ? 'Select Repair offline maps to download it again.'
    : 'Reconnect and reload to repair it, or remove the saved maps.');
  status(message, true);
  $('#map-error').textContent = message;
  $('#map-error').hidden = false;
}

async function removed() {
  repair=false; saved=null; latest=null; hasStoredContent=false;
  packageControls();
  if (await networkManifest()) { location.reload(); return; }
  offlineRemoved=true; mode('simple'); $('input[value=natural]').disabled=true;
  if (map?.getLayer('relief')) map.removeLayer('relief');
  if (map?.getSource('relief')) map.removeSource('relief');
  $('#download').disabled=true;
  const message='Saved maps removed. Reconnect and reload to use the full atlas.';
  $('#map-error').textContent=message;
  $('#map-error').hidden=Boolean(mountedReleaseId);
  status(message);
}

new BroadcastChannel('atlas-storage').onmessage = ({data:message}) => {
  if (message?.sender===tabId) return;
  const data=message?.event ?? message;
  if (data==='removed') removed();
  else if (saved && data.directory!==saved.storageDirectory) location.reload();
  else if (!saved && data.active) location.reload();
};
$('#remove').onclick = async () => {
  $('#remove').disabled=true;
  try { await removeDownloads(); await removed(); } catch (error) { status(error.message, true); }
  finally { $('#remove').disabled=false; }
};

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault(); installPrompt = event; $('#install').hidden = false;
});
$('#install').onclick = async () => { await installPrompt?.prompt(); $('#install').hidden = true; };
let reloading = false;
async function reloadAtlas() {
  if (reloading) return;
  reloading = true;
  $('#update-app').disabled=true;
  const worker = await waitingWorker();
  if (!worker) { location.reload(); return; }
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  worker.postMessage('activate');
}
$('#update-app').onclick = reloadAtlas;

async function checkForUpdate() {
  try {
    const candidate=await networkManifest();
    if (candidate) { latest=validateManifest(candidate); packageControls(); }
  } catch { /* The saved release remains available offline. */ }
}

async function start() {
  status('Preparing offline access…');
  try {
    registration = await navigator.serviceWorker.register('/sw.js');
    const check = () => { $('#update-app').hidden = !registration.waiting; };
    const watch = () => { registration.installing?.addEventListener('statechange',check); check(); };
    registration.addEventListener('updatefound',watch); watch();
  } catch { status('serviceWorker' in navigator ? installFailure : 'Offline storage is unavailable in this browser.', true); }
  try { await recoverDownloads(); } catch { /* A concurrent transfer owns its staging directory. */ }
  hasStoredContent=await storedContentStatus().catch(()=>false);
  packageControls();
  const legacy=(await readState('active').catch(()=>null))?.app_schema===1;
  if (legacy) {
    const candidate=await networkManifest();
    if (!candidate) {
      status('The saved offline package is from an earlier schema (v0.1). Reconnect and reload to upgrade to the current offline atlas package.',true);
      return;
    }
    release=validateManifest(candidate);
  } else {
    try { saved=await activeRelease(); }
    catch { await showDamagedPackage(); return; }
    if (saved) release=saved;
    else {
      const response=await fetch('/release.json');
      if (!response.ok) throw new Error('Connect to load the atlas or enable offline maps first.');
      release=validateManifest(await response.json());
    }
  }
  const preference=await readState('mode').catch(()=>null);
  if (!modeChosen) mode(preference==='simple'?'simple':'natural');
  packageControls();
  try {
    await render();
    mountedReleaseId = release.id;
  } catch (error) {
    if (repair) return;
    if (saved) {
      try { await activeRelease(true); }
      catch { await showDamagedPackage(); return; }
    }
    throw error;
  }
  if (repair) return;
  if (saved && navigator.onLine) void checkForUpdate();
  if (registration) {
    try { await installedWorker(); }
    catch { status(installFailure, true); return; }
    $('#download').disabled=false;
    try { await verifyShell(); }
    catch (error) { status(error.message, true); return; }
    if (repair || abort) return;
    status(saved ? 'Saved maps are ready offline.' : 'Save the full atlas for use without a connection.');
    if (legacy) status('A previous v0.1 offline package is stored. Select Enable offline use to save the current offline atlas package ('+release.id+', '+size(release.bytes)+').');
    if (saved && await navigator.storage.persisted?.()===false) {
      status('Saved maps are ready offline. The browser may evict offline data under storage pressure.');
    }
  }
}

start().catch(error => {
  status(error.message,true);
  $('#map-error').textContent=error.message; $('#map-error').hidden=false;
});
