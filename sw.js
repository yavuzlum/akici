// Akıcı service worker: offline cache + update flow.
// Bump VERSION on every release so phones pick up the new files.
const VERSION = "akici-v1.5.0";
const FILES = [
  "./", "index.html", "manifest.webmanifest", "css/app.css",
  "js/app.js", "js/store.js", "js/srs.js", "js/speech.js", "js/lesson.js", "js/ui.js", "js/ai.js",
  "js/vendor/ts-fsrs.mjs", "js/data/units.json", "js/data/patterns.json", "js/data/temeller.json", "js/data/freq.json", "js/data/corpus.js",
  "icons/sprite.svg", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-512-maskable.png",
  "sfx/correct.m4a", "sfx/wrong.m4a", "sfx/done.m4a", "sfx/tap.m4a"
];

self.addEventListener("install", (e) => {
  // cache: "reload" skips the HTTP cache so a new release never stores stale files
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (e) => {
  if (e.data === "skip-waiting") self.skipWaiting();
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request))
  );
});
