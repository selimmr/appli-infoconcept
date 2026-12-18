// Service worker : rend l'appli installable et garde l'interface en cache.
// Les données (Supabase) ne sont jamais mises en cache : elles viennent toujours du serveur.
// Quand tu modifies l'appli, augmente le numéro de version ci-dessous.
const VERSION = "infoconcept-v34";
const SHELL = ["./", "index.html", "styles.css", "app.js", "config.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/logo-light.png", "icons/logo-dark.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Réseau d'abord (pour avoir toujours la dernière version), cache si pas de réseau
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith(
    // cache: "no-cache" : on redemande toujours au serveur s'il y a une nouvelle version
    fetch(url.href, { cache: "no-cache", credentials: "same-origin" })
      .then((res) => { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("index.html")))
  );
});

// Notification push envoyée par Supabase (arrive même appli fermée)
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "InfoConcept", {
    body: d.body || "",
    icon: "icons/icon-192.png",
    badge: "icons/icon-192.png",
    tag: d.tag || undefined,
    renotify: !!d.tag,
    vibrate: [90, 60, 90, 60, 220],   // vibration propre à InfoConcept (Android)
    lang: "fr",
    data: { url: d.url || "" },
  }));
});

// Toucher une notification rouvre l'appli (sur le bon onglet si indiqué)
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const hash = (e.notification.data && e.notification.data.url) || "";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    const c = list.find((x) => "focus" in x);
    if (c) { if (hash && "navigate" in c) c.navigate(new URL("./" + hash, self.registration.scope).href).catch(() => {}); return c.focus(); }
    return self.clients.openWindow("./" + hash);
  }));
});
