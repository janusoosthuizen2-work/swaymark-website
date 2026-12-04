self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

// The browser fetches the live HQ and its private records directly.
self.addEventListener("push", event => {
  event.waitUntil(self.registration.showNotification("Swaymark HQ · Enquiries", {
    body:"Open HQ to review your website enquiries.",
    icon:"/app/icon-192.png"
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({type:"window", includeUncontrolled:true});
    const client = windows.find(item => {
      const url = new URL(item.url);
      return url.origin === self.location.origin && url.pathname === "/hq/";
    });
    if (client) {
      await client.focus();
      client.postMessage({type:"open-enquiries"});
    } else {
      await self.clients.openWindow("/hq/#enquiries");
    }
  })());
});
