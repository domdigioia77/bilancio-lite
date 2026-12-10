/* Bilancio Lite: solo i file dell'app passano dalla cache (prima la rete, poi la copia salvata).
   I dati (Google Drive) non passano mai di qui. Aumentare CACHE se cambia l'elenco dei file. */
const CACHE = "bilancio-lite-v1";
const FILE = ["./", "index.html", "app.js", "stile.css", "manifest.webmanifest", "lib/libsodium-sumo.js", "lib/libsodium-wrappers.js",
  "icone/icona-192.png", "icone/icona-512.png", "icone/icona-maskable-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILE.map((f) => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((n) => n !== CACHE).map((n) => caches.delete(n)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const r = e.request;
  if (r.method !== "GET" || new URL(r.url).origin !== self.location.origin) return;   // Google: mai in cache
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const rete = await Promise.race([fetch(r.url, { cache: "no-cache" }), new Promise((_, ko) => setTimeout(() => ko(new Error("lenta")), 4000))]);
      if (rete.ok) c.put(r, rete.clone());
      return rete;
    } catch (err) {
      return (await c.match(r, { ignoreSearch: true })) || (r.mode === "navigate" ? c.match("index.html") : Response.error());
    }
  })());
});
