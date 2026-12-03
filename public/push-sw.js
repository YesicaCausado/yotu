self.addEventListener("push", (event) => {
  let payload = {
    title: "Yotu",
    body: "Hay una novedad en vuestro espacio.",
    url: self.registration.scope,
  };

  if (event.data) {
    try {
      payload = { ...payload, ...event.data.json() };
    } catch {
      payload.body = event.data.text();
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      data: { url: payload.url },
      tag: payload.tag,
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = event.notification.data?.url;
  if (typeof target !== "string") return;
  event.waitUntil(self.clients.openWindow(target));
});
