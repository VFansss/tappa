import { immutable, assets as staticAssets, prerendered } from '$app/manifest';
import { version } from '$app/env';
import { MAP_CACHE } from '../lib/offline';

const base = new URL(self.registration.scope).pathname.replace(/\/$/, '');
const prefix = 'tappa-shell-';
const shell = prefix + version;
const assets = new Set([...immutable, ...staticAssets, ...prerendered]
  .map(({ path }) => base + '/' + path.replace(/^\//, '')));
assets.add(base + '/');

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(shell).then((cache) => cache.addAll([...assets]))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== shell) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin === 'https://tiles.openfreemap.org') {
    event.respondWith(caches.open(MAP_CACHE)
      .then(async (cache) => (await cache.match(event.request)) ?? fetch(event.request)));
  } else if (url.origin === self.location.origin && assets.has(url.pathname)) {
    event.respondWith(caches.open(shell)
      .then(async (cache) => (await cache.match(url.pathname)) ?? fetch(event.request)));
  } else if (event.request.mode === 'navigate' && url.origin === self.location.origin &&
    (url.pathname === base || url.pathname === base + '/')) {
    event.respondWith(caches.open(shell)
      .then(async (cache) => (await cache.match(base + '/')) ?? fetch(event.request)));
  }
});
