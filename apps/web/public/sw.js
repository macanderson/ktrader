/*
 * Two jobs, and no more. It shows the offline page when a page cannot be
 * reached, and it opens the right page after a click on a notification.
 *
 * It never stores a price, a page or an answer from /api. An old price would
 * look like a live one, and a kept page would outlive the owner's session.
 */
const OFFLINE = "/offline.html"
const CACHE = "ktrader-offline-1"

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(new Request(OFFLINE, { cache: "reload" })))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name !== CACHE)
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  )
})

self.addEventListener("fetch", (event) => {
  const { request } = event
  // Everything but opening a page goes to the network as if this file were not here.
  if (request.mode !== "navigate" || request.method !== "GET") return
  event.respondWith(
    fetch(request).catch(async () => {
      const page = await caches.match(OFFLINE)
      return page ?? Response.error()
    })
  )
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const url = new URL(event.notification.data?.url ?? "/", self.location.origin)
  event.waitUntil(
    url.origin === self.location.origin
      ? show(url)
      : self.clients.openWindow(url.href)
  )
})

/** Brings the open app to the front, or opens it. */
async function show(url) {
  const open = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  })
  const [first] = open
  return first ? first.focus() : self.clients.openWindow(url.href)
}
