/**
 * Opens the interface without waiting for the server, which may be asleep.
 *
 * The cache is written in one place only, during the installation, and only with the
 * files of the build. Every other request passes by untouched, so that no answer of the
 * API, and with it no price, balance or token, can ever be stored.
 */
export {};
declare const self: ServiceWorkerGlobalScope;

/** Filled in by the build: `/` and the files in `/assets/`. */
declare const __SHELL__: readonly string[];
/** Filled in by the build. Changes with the content of any of these files. */
declare const __VERSION__: string;

const SHELL = __SHELL__;
const PREFIX = 'tickforge-shell-';
const CACHE = PREFIX + __VERSION__;
const PAGE = '/';

/**
 * During a deployment the page can come from another version than this file, and a proxy
 * can answer with a page of its own. Neither may be stored.
 */
async function check(path: string, response: Response): Promise<void> {
  if (!response.ok || response.redirected) {
    throw new Error(`${path}: ${response.status}`);
  }
  if (path === PAGE) {
    const assets = (await response.clone().text()).match(/\/assets\/[^"]+/g) ?? [];
    if (assets.length === 0 || !assets.every((asset) => SHELL.includes(asset))) {
      throw new Error('The page belongs to another version');
    }
  }
}

async function install(): Promise<void> {
  try {
    const cache = await caches.open(CACHE);
    await Promise.all(
      SHELL.map(async (path) => {
        const response = await fetch(path, {
          credentials: 'omit',
          cache: path === PAGE ? 'no-store' : 'default',
        });
        await check(path, response);
        await cache.put(path, response);
      }),
    );
  } catch (error) {
    await caches.delete(CACHE);
    throw error; // The browser tries again later, and the old version stays.
  }
}

async function removeOldVersions(): Promise<void> {
  const names = await caches.keys();
  await Promise.all(
    names
      .filter((name) => name.startsWith(PREFIX) && name !== CACHE)
      .map((name) => caches.delete(name)),
  );
}

async function answer(path: string, request: Request): Promise<Response> {
  const stored = await caches.match(path, { cacheName: CACHE, ignoreVary: true });
  return stored ?? fetch(request);
}

self.addEventListener('install', (event) => {
  event.waitUntil(install());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(removeOldVersions());
});

/** A new version waits until the page asks for it, which it does only on request. */
self.addEventListener('message', (event) => {
  if (event.data === 'activate') {
    void self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (
    request.method === 'GET' &&
    origin === self.location.origin &&
    SHELL.includes(pathname)
  ) {
    event.respondWith(answer(pathname, request));
  }
});
