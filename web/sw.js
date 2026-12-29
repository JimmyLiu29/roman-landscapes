const SHELL = 'atlas-shell-__SHELL_VERSION__';
// Cache the canonical root; static hosts may redirect /index.html to /.
const FILES = __SHELL_FILES__.map(file => file === '/index.html' ? '/' : file);
const INTEGRITY = __SHELL_INTEGRITY__;
const STYLE = FILES.find(path => path.startsWith('/style.css?'));
let legacyTakeover = false;

async function checkShell(repair) {
  const cache = await caches.open(SHELL);
  const present = await Promise.all(FILES.map(path => cache.match(path)));
  const missing = FILES.filter((_, i) => !present[i]);
  if (!missing.length) return true;
  if (!repair) return false;
  // One atomic cache operation. A different deployment cannot patch an older shell.
  await cache.addAll(missing.map(path => new Request(path, {
    cache: 'reload', integrity: INTEGRITY[path]
  })));
  return (await Promise.all(FILES.map(path => cache.match(path)))).every(Boolean);
}

async function previousShells() {
  return (await caches.keys()).filter(key => key.startsWith('atlas-shell-') && key !== SHELL);
}

async function savedSchema() {
  return new Promise(resolve=>{
    const open=indexedDB.open('roman-atlas');
    open.onupgradeneeded=()=>open.transaction.abort();
    open.onerror=()=>resolve(null);
    open.onsuccess=()=>{
      const db=open.result;
      if (!db.objectStoreNames.contains('state')) {db.close();resolve(null);return;}
      const tx=db.transaction('state','readonly');
      const get=tx.objectStore('state').get('active');
      tx.oncomplete=()=>{db.close(); resolve(get.result?.app_schema);};
      tx.onabort=tx.onerror=()=>{db.close();resolve(null);};
    };
  });
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // Pin the artwork and stylesheet to the same deployment as the reading page.
    await cache.addAll(FILES.map(path => new Request(path, {
      cache: 'reload', integrity: path === '/release.json' ? '' : INTEGRITY[path]
    })));
    const schema=await savedSchema();
    for (const key of await previousShells()) {
      const response = await caches.match('/release.json', { cacheName: key });
      const manifest = await response?.json().catch(() => null);
      if (manifest && typeof manifest === 'object' && schema!==1 && (!('view_bounds' in manifest) || manifest.app_schema!==2)) {
        legacyTakeover = true;
        await self.skipWaiting();
        break;
      }
    }
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    await Promise.all((await previousShells()).map(key => caches.delete(key)));
    await self.clients.claim();
    if (legacyTakeover) {
      const clients = await self.clients.matchAll({ type: 'window' });
      // Navigations can fetch through this worker once activation finishes.
      for (const client of clients) client.navigate(client.url).catch(() => {}); // A tab may have closed.
    }
  })());
});
self.addEventListener('message', event => {
  if (event.data === 'activate') self.skipWaiting();
  if (event.data?.type === 'check-shell' && event.ports[0]) {
    event.waitUntil(checkShell(event.data.repair).catch(() => false).then(complete => {
      event.ports[0].postMessage({complete, shell: SHELL, count: FILES.length});
    }));
  }
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return;
  if (url.pathname.startsWith('/packs/')) return;
  if (url.pathname === '/release.json' && url.searchParams.has('check')) {
    return; // Network-only update checks must also surface a disconnected network.
  }
  event.respondWith((async () => {
    const cache = await caches.open(SHELL);
    let path = url.pathname === '/index.html' ? '/' : url.pathname;
    // Bare links from older pages can use this shell. A different CSS revision
    // must reach the network, never an unrelated cache entry.
    if (path === '/style.css') path = url.search ? path + url.search : STYLE;
    if (!FILES.includes(path)) return fetch(event.request);
    const cached = await cache.match(path);
    if (cached) return cached;
    try {
      await cache.add(new Request(path, {cache:'reload', integrity:INTEGRITY[path]}));
      return await cache.match(path) || fetch(event.request);
    } catch {
      // Online navigation may still reach a newer deployment. Never cache that response here.
      return fetch(event.request);
    }
  })());
});
