/**
 * Service worker for the web app installed on a phone (PWA, "Add to Home Screen").
 * - Never touches /api: data and the offline queue are handled by the app itself (IndexedDB).
 * - Pages: network first, the last copy when offline, so a new release shows on the next open.
 * - /assets/*: file names carry a hash, so a cached copy is always right (cache first).
 */
const CACHE = "jc-web-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Pings from the shop (التنبيهات): shown even when the app is closed. One notification per ping, replaced on each repeat.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { /* not ours */ }
  e.waitUntil(self.registration.showNotification(d.title || "Jeep City", {
    body: d.body || "", tag: d.tag || "jc", renotify: true, requireInteraction: true,
    icon: "/icon-192.png", badge: "/icon-192.png", data: { url: d.url || "/#/" }, vibrate: [300, 100, 300, 100, 300],
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/#/";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    const c = cs[0];
    if (c) return c.focus().then(() => c.navigate ? c.navigate(url) : undefined).catch(() => undefined);
    return self.clients.openWindow(url);
  }));
});

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put("/index.html", copy)); return res; })
      .catch(() => caches.match("/index.html")));
    return;
  }
  // shortcut: old hashed assets stay cached until the cache name changes; bump CACHE if the phone cache ever grows too big.
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
    if (res.ok && (url.pathname.startsWith("/assets/") || /\.(png|svg|ico|webmanifest|woff2?)$/.test(url.pathname))) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  })));
});
