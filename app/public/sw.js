const LEGACY_CACHE_PREFIX = "shell-";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => event.waitUntil((async () => {

  const keys = await caches.keys();
  await Promise.all(keys.filter((key) => key.startsWith(LEGACY_CACHE_PREFIX)).map((key) => caches.delete(key)));
  await self.clients.claim();
})()));

function ownPath(value) {
  if (typeof value !== "string") return "/";
  try {
    const url = new URL(value, self.location.origin);
    return url.origin === self.location.origin ? url.pathname + url.search + url.hash : "/";
  } catch {
    return "/";
  }
}

self.addEventListener("push", (event) => {
  const data = event.data?.json() || { title: "Slirc", body: "New message" };
  const badge = Promise.resolve(self.navigator?.setAppBadge?.()).catch(() => {});
  event.waitUntil(Promise.all([self.registration.showNotification(data.title, { body: data.body, tag: data.tag, data: { url: ownPath(data.url) } }), badge]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = ownPath(event.notification.data?.url);
  event.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
    const open = windows[0];
    if (!open) return clients.openWindow(url);
    await open.focus();
    if (url !== "/") await Promise.resolve(open.navigate?.(url)).catch(() => {});
  }));
});
