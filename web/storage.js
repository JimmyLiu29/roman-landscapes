import { registry } from './layers.js';
const SUPPORTED_APP_SCHEMAS = new Set([2]);
const DB = 'roman-atlas';
const STORE = 'state';
const ROOT = 'atlas-packages';

function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readState(key) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE);
    const request = transaction.objectStore(STORE).get(key);
    transaction.oncomplete = () => { db.close(); resolve(request.result); };
    transaction.onerror = transaction.onabort = () => {
      db.close();
      reject(transaction.error || new DOMException('IndexedDB transaction aborted', 'AbortError'));
    };
  });
}

export async function writeState(key, value) {
  return writeStates({ [key]: value });
}

async function writeStates(values) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, 'readwrite');
    for (const [key, value] of Object.entries(values)) transaction.objectStore(STORE).put(value, key);
    transaction.oncomplete = () => { db.close(); resolve(); };
    transaction.onerror = transaction.onabort = () => {
      db.close();
      reject(transaction.error || new DOMException('IndexedDB transaction aborted', 'AbortError'));
    };
  });
}

export function validateManifest(release) {
  if (release?.schema !== 1 || !SUPPORTED_APP_SCHEMAS.has(release.app_schema) || typeof release.id !== 'string' || !/^[a-z0-9-]+$/.test(release.id)) {
    throw new Error('This data version needs a compatible application update or a new download of the current scope.');
  }
  if (!Array.isArray(release.files) || !release.files.length) throw new Error('Empty content package.');
  if (!Array.isArray(release.scope) || release.scope.some(s => typeof s !== 'string')
      || (release.datasets !== undefined && (!Array.isArray(release.datasets)
          || release.datasets.some(d => typeof d?.id !== 'string' || typeof d.label !== 'string')))) {
    throw new Error('Invalid package scope or datasets.');
  }
  const paths = new Set();
  let total = 0;
  for (const file of release.files) {
    if (typeof file?.path !== 'string' || !file.path.startsWith(`packs/${release.id}/`) || !/^[a-zA-Z0-9_./-]+$/.test(file.path)
      || file.path.split('/').some(part => !part || part === '.') || typeof file.sha256 !== 'string'
      || file.path.includes('..') || paths.has(file.path) || !/^[a-f0-9]{64}$/.test(file.sha256)
      || !Number.isSafeInteger(file.bytes) || file.bytes <= 0) throw new Error('Invalid package manifest.');
    paths.add(file.path);
    total += file.bytes;
  }
  if (total !== release.bytes) throw new Error('Package size does not match the manifest.');
  const required = ['land.geojson', 'ocean.geojson', 'lakes.geojson', 'rivers.geojson', 'relief.pmtiles', 'sources.json'];
  const ids=new Set(release.datasets?.map(d=>d.id));
  if (ids.size!==12 || release.datasets.length!==12 || !Array.isArray(release.archives) || release.archives.length!==3 ||
      new Set(release.archives.map(a=>a.id)).size!==3 || release.archives.some(a=>!ids.has(a.id) ||
        !Number.isSafeInteger(a.record_count) || !Array.isArray(a.collection_notices))) throw new Error('Invalid archive inventory.');
  const {datasets,groups}=registry(release);
  if (groups.length!==7) throw new Error('Incomplete layer inventory.');
  const active=datasets.map(d=>d.id);
  required.push('coast.geojson','catalog.json.gz','relations.json.gz',...groups.flatMap(g=>g.sources.map(s=>s.id+'.geojson.gz')));
  const names=[...paths].map(path=>path.slice(('packs/'+release.id+'/').length));
  if (required.some(name=>!names.includes(name))
      || active.some(source=>!names.some(name=>name.startsWith('details-'+source+'-')))) {
    throw new Error('Unexpected map package contents.');
  }
  return release;
}

export async function fileHash(file) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function packageRoot() {
  if (!navigator.storage?.getDirectory) throw new Error('Offline files are unavailable in this browser.');
  return (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT, { create: true });
}

function storageFailure(cause) {
  if (['NotFoundError', 'NotReadableError', 'TypeMismatchError'].includes(cause.name)) {
    return new Error('Browser storage was cleared or damaged. Remove the saved maps and reconnect to download them again.', {cause});
  }
  return cause;
}

async function storedFile(release, file) {
  try {
    const directory = await (await packageRoot()).getDirectoryHandle(release.storageDirectory);
    return await (await directory.getFileHandle(file.sha256)).getFile();
  } catch (cause) {
    throw storageFailure(cause);
  }
}

// Keep the verified snapshot, never a bare "verified" flag followed by a new read.
const snapshots = new Map();
export async function localFile(release, file) {
  const key = [release.storageDirectory, file.path, file.sha256].join(':');
  if (!snapshots.has(key)) {
    const read = (async () => {
      const stored = await storedFile(release, file);
      const snapshot = new File([await stored.arrayBuffer()], file.sha256);
      if (snapshot.size !== file.bytes || await fileHash(snapshot) !== file.sha256) {
        throw new Error('Saved map checksum mismatch. Repair offline maps before use.');
      }
      return snapshot;
    })();
    snapshots.set(key, read);
    read.catch(() => snapshots.delete(key));
  }
  return snapshots.get(key);
}

export async function storedContentStatus() {
  const states = await Promise.all(['active', 'completed', 'transfer'].map(readState));
  if (states[0] || states[1]?.length || states[2]) return true;
  for await (const name of (await packageRoot()).keys()) return true;
  return false;
}

export async function activeRelease(verifyHashes = false) {
  const active = await readState('active');
  if (!active) return null;
  validateManifest(active);
  if (typeof active.storageDirectory !== 'string' || !/^download-[a-z0-9-]+$/.test(active.storageDirectory)) {
    throw new Error('Invalid saved map directory. Remove the saved maps and download them again.');
  }
  for (const file of active.files) {
    // Explicit verification must recheck disk even when a snapshot was used earlier.
    const stored = await storedFile(active, file);
    if (stored.size !== file.bytes) throw new Error('Saved content is incomplete. Remove the maps and download them again.');
    if (verifyHashes && await fileHash(stored).catch(cause => { throw storageFailure(cause); }) !== file.sha256) throw new Error('Saved map checksum mismatch. Remove and download the maps again.');
  }
  return active;
}

function checkSources(data, release) {
  const expected = new Set([...release.datasets.map(d=>d.id),
    'natural-earth-land', 'natural-earth-rivers', 'natural-earth-lakes', 'natural-earth-relief']);
  if (!Array.isArray(data?.sources) || !data.sources.length || data.sources.length !== expected.size ||
      data.sources.some(s => !expected.delete(s?.id) ||
        !['citation','terms','terms_url','landing_url'].every(k => typeof s[k] === 'string' && s[k].trim()) ||
        !Array.isArray(s.limitations) || !s.limitations.length)) {
    throw new Error('Invalid source inventory.');
  }
}

function checkFeatures(data, required) {
  if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features) ||
      (required && !data.features.length) ||
      data.features.some(f => f?.type !== 'Feature' || !Array.isArray(f.geometry?.coordinates) ||
        !f.geometry.coordinates.length)) {
    throw new Error('Invalid map geometry.');
  }
}

async function verifyContents(release, directory, signal, progress) {
  const prefix = 'packs/' + release.id + '/';
  const names = new Set(release.files.map(f => f.path.slice(prefix.length)));
  let checked=0;
  const members=new Map();
  for (const entry of [...release.files].sort((a,b)=>a.path.localeCompare(b.path))) {
    progress?.({verifying:++checked, count:release.files.length});
    signal?.throwIfAborted();
    const name = entry.path.slice(prefix.length);
    const file = await (await directory.getFileHandle(entry.sha256)).getFile();
    try {
      if (!file.size || file.size !== entry.bytes) throw new Error('Incomplete file.');
      if (name === 'sources.json') {
        checkSources(await new Response(file).json(), release);
        continue;
      }
      if (name.endsWith('.geojson')) {
        checkFeatures(await new Response(file).json(), true);
        continue;
      }
      if (name === 'relief.pmtiles') {
        const header = new Uint8Array(await file.slice(0, 127).arrayBuffer());
        const view = new DataView(header.buffer);
        if (header.length < 127 || new TextDecoder().decode(header.slice(0, 7)) !== 'PMTiles' ||
            header[7] !== 3 || !view.getBigUint64(72, true) || !view.getBigUint64(64, true) ||
            view.getBigUint64(56, true) + view.getBigUint64(64, true) > BigInt(file.size)) {
          throw new Error('Invalid or empty relief archive.');
        }
        continue;
      }
      if (!name.endsWith('.gz')) throw new Error('Unknown map file.');
      const response = new Response(file.stream().pipeThrough(new DecompressionStream('gzip')));
      if (!name.endsWith('.json.gz') && !name.endsWith('.geojson.gz')) {
        await response.arrayBuffer();
        continue;
      }
      const data = await response.json();
      if (name.endsWith('.geojson.gz')) checkFeatures(data, false);
      else if (name === 'relations.json.gz' && !Array.isArray(data)) throw new Error('Invalid relations.');
      else if (name==='catalog.json.gz') {
        if (data.schema!==2 || !Array.isArray(data.records) || !data.records.length) throw new Error('Invalid catalog schema.');
        const ids=new Set();
        for (const r of data.records) {
          if (!names.has(r.detail) || !r.detail.startsWith('details-'+r.source+'-') || ids.has(r.id)) throw new Error('Missing detail shard or duplicate ID.');
          ids.add(r.id);
          if (!members.has(r.detail)) members.set(r.detail,new Set());
          members.get(r.detail).add(r.id);
        }
      } else if (name.startsWith('details-')) {
        const ids=members.get(name);
        if (!ids || ids.size!==Object.keys(data).length || Object.keys(data).some(id=>!ids.has(id) || data[id].id!==id))
          throw new Error('Invalid detail shard membership.');
        members.delete(name);
      }
    } catch (cause) {
      if (!name.endsWith('.gz')) throw new Error('Invalid map package content: ' + name + '. Existing offline content has been kept.', {cause});
      throw new Error('Invalid compressed package content or missing detail shard: ' + name, {cause});
    }
  }
  if (members.size) throw new Error('Incomplete detail inventory.');
}

function digests(release) {
  return release.files.map(f => f.path + ':' + f.sha256).sort().join(' ');
}

export const tabId = crypto.randomUUID();
function broadcast(event) {
  const channel = new BroadcastChannel('atlas-storage');
  channel.postMessage({sender: tabId, event});
  channel.close();
}

async function prune(root, retained) {
  for await (const name of root.keys()) {
    if (name !== retained) await root.removeEntry(name, {recursive: true});
  }
}

async function locked(operation) {
  if (!navigator.locks) throw new Error('Safe offline downloads are unavailable in this browser.');
  return navigator.locks.request('atlas-download', { ifAvailable: true }, lock => {
    if (!lock) throw new Error('Another atlas tab is updating offline content.');
    return operation();
  });
}

export async function recoverDownloads() {
  return locked(async () => {
    const root = await packageRoot();
    const active = await readState('active');
    await prune(root, active?.storageDirectory);
    await writeStates({completed: active ? [active.storageDirectory] : [], transfer: null});
  });
}

export async function downloadRelease(manifest, progress, signal) {
  validateManifest(manifest);
  return locked(async () => {
    const previous = await activeRelease(true).catch(() => null);
    if (previous?.id === manifest.id && digests(previous) === digests(manifest)) {
      return previous;
    }
    const estimate = await navigator.storage.estimate();
    const required = manifest.bytes * 1.15 + 4 * 1024 * 1024;
    if (Number.isFinite(estimate.quota) && estimate.quota - (estimate.usage || 0) < required) {
      throw new Error('Not enough browser storage. Existing offline content has been kept.');
    }
    const root = await packageRoot();
    const name = `download-${crypto.randomUUID()}`;
    const directory = await root.getDirectoryHandle(name, { create: true });
    let files = 0;
    let received = 0;
    let committed = false;
    try {
      await writeState('transfer', { id: manifest.id, directory: name, received: 0 });
      for (const file of manifest.files) {
        signal?.throwIfAborted();
        const response = await fetch(`/${file.path}`, { cache: 'no-store', signal });
        if (!response.ok || response.status === 206) throw new Error('A complete content file could not be downloaded.');
        const handle = await directory.getFileHandle(file.sha256, { create: true });
        const writer = await handle.createWritable();
        let size = 0;
        try {
          const reader = response.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > file.bytes) { await reader.cancel(); throw new Error('Downloaded content exceeds its declared size.'); }
            await writer.write(value);
            received += value.length;
            progress?.({ received, total: manifest.bytes, files, file: file.path });
          }
          await writer.close();
        } catch (error) {
          await writer.abort().catch(() => {});
          throw error;
        }
        if (size !== file.bytes) throw new Error('Content download was incomplete.');
        const stored = await handle.getFile();
        const hash = await fileHash(stored);
        if (hash !== file.sha256) throw new Error('Content checksum failed. Existing offline content has been kept.');
        files++;
        progress?.({received, total: manifest.bytes, files, file: file.path});
      }
      await verifyContents(manifest, directory, signal, progress);
      const active = { ...manifest, storageDirectory: name };
      // This single IndexedDB transaction is the activation point.
      signal?.throwIfAborted();
      await writeStates({ active, completed: [name], transfer: null });
      committed = true;
      snapshots.clear();
      broadcast({active: active.id, directory: name});
      // An interrupted cleanup is retried under the lock at the next startup.
      await prune(root, name).catch(() => {});
      return active;
    } catch (error) {
      if (!committed) await root.removeEntry(name, { recursive: true }).catch(() => {});
      await writeState('transfer', null).catch(() => {});
      throw error;
    }
  });
}

export async function removeDownloads() {
  return locked(async () => {
    await writeStates({ active: null, completed: [], transfer: null });
    snapshots.clear();
    const root = await packageRoot();
    for await (const [name] of root.entries()) await root.removeEntry(name, { recursive: true });
    broadcast('removed');
  });
}
