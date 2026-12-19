// Offline trial: the phone's own copy of the page.
//
// Every request for one of FILES is answered from the stored copy, with a
// signal or without. After the page has loaded it asks for a refresh, and the
// whole set is fetched again. addAll stores all of them or none, so a weak
// signal can't leave half of a new version behind. "reload" goes past the
// browser's own cache: asking "changed since?" once brought back a stale page.
const CACHE = "trial-offline";
const FILES = ["./", "index.html", "version.js"];

const fetchAll = async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(FILES.map(f => new Request(f, { cache: "reload" })));
};

self.addEventListener("install", ev => ev.waitUntil(fetchAll()));
self.addEventListener("message", ev => {
  if (ev.data !== "refresh") return;
  ev.waitUntil(fetchAll().then(() => "fetched", e => `not fetched (${e.name})`)
    .then(how => ev.ports[0].postMessage(how)));
});
self.addEventListener("fetch", ev => {
  if (ev.request.method !== "GET") return;
  ev.respondWith(caches.open(CACHE)
    .then(cache => cache.match(ev.request, { ignoreSearch: true }))
    .then(stored => stored || fetch(ev.request)));
});
