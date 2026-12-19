/*
 * Three Thirteen — the phone's own copy of the app.
 *
 * A service worker: a small program the browser keeps beside the page. It
 * answers every request for the app's files from a copy stored on the phone,
 * so the app opens with no signal. SPEC.md, 1.1, has the rules.
 *
 * Mainframe analogy: the app runs from a local load library. After each start
 * the whole library is copied again from the master, all members or none, and
 * the next start picks it up.
 *
 * A NEW FILE THAT THE PAGE LOADS MUST BE ADDED TO THIS LIST. test-app.mjs
 * compares the list with index.html and fails if one is missing.
 */
const CACHE = "three-thirteen-app";
const FILES = ["./", "index.html", "three-thirteen.js", "saved-games.js", "apple-touch-icon.png"];

// addAll stores every file or none, so an update that breaks off leaves the
// old copy whole. "reload" goes past the browser's own cache: asking "changed
// since?" once brought back part of an update that had been refused.
const fetchAll = async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(FILES.map(f => new Request(f, { cache: "reload" })));
};

self.addEventListener("install", ev => {
  self.skipWaiting();
  ev.waitUntil(fetchAll());
});

// The page asks for this once it has finished loading, so files are never
// swapped under a page that is still being read.
self.addEventListener("message", ev => {
  if (ev.data === "refresh") ev.waitUntil(fetchAll().catch(() => {}));
});

// From the stored copy. With none, or with one that can't be read, from the
// network: a fault in the phone's storage must not keep the app from opening.
self.addEventListener("fetch", ev => {
  if (ev.request.method !== "GET") return;
  ev.respondWith(caches.open(CACHE)
    .then(cache => cache.match(ev.request, { ignoreSearch: true }))
    .catch(() => undefined)
    .then(stored => stored || fetch(ev.request)));
});
