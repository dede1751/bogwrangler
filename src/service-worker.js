const CACHE = __CACHE_VERSION__;
const ASSETS = __PRECACHE_ASSETS__;

self.addEventListener("install", (event) => {
  // Hashed assets may already be in the HTTP cache from loading this page.
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS.map((url) =>
    new Request(url, { cache: url.startsWith("/assets/") ? "default" : "reload" })))));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const older = (await caches.keys()).filter((key) => key.startsWith("bogwrangler-") && key !== CACHE);
    // Keep the previous assets for pages already loading during activation.
    await Promise.all(older.slice(0, -1).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Map tiles are read in byte ranges, which a cached whole file would not answer.
  if (event.request.method !== "GET" || url.origin !== self.location.origin || /^\/(api|maps)\//.test(url.pathname)) return;
  if (event.request.mode === "navigate") {
    const page = fetch(event.request), cached = () => caches.open(CACHE).then((cache) => cache.match("/index.html"));
    // A stalled connection doesn't fail, so the app opens from the cache after a while. The sign-in page has no copy to open.
    const waited = url.pathname === "/" ? [new Promise((resolve) => setTimeout(resolve, 2500)).then(cached)] : [];
    event.respondWith(Promise.race([page, ...waited]).then((found) => found || page).catch(cached));
    return;
  }
  // An open page can still request a hashed module from the preceding build.
  event.respondWith(caches.open(CACHE).then(async (cache) => await cache.match(event.request) ||
    (url.pathname.startsWith("/assets/") && await caches.match(event.request)) || fetch(event.request)));
});
