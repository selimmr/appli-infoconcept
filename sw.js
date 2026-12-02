// Service worker : rend l'appli installable et garde l'interface en cache.
// Les données (Supabase) ne sont jamais mises en cache : elles viennent toujours du serveur.
// Quand tu modifies l'appli, augmente le numéro de version ci-dessous.
const VERSION = "infoconcept-v27";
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

// Toucher la notification « fin de pause » rouvre l'appli
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    const c = list.find((x) => "focus" in x);
    return c ? c.focus() : self.clients.openWindow("./");
  }));
});
