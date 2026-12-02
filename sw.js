/**
 * ELS.SHOP — Service Worker PWA pour Notifications Push Natives (Admin & Fournisseur)
 */

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: '🛍️ Nouvelle commande ELS.SHOP !',
    body: 'Une nouvelle commande vient d\'être payée.',
    url: '/els-hq-vault',
    tag: 'els-order',
    type: 'info'
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch (e) {
      payload.body = event.data.text() || payload.body;
    }
  }

  const isNewOrder = payload.type === 'new_order';
  const isUrgent = payload.type === 'urgent_unpaid';

  const options = {
    body: payload.body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: payload.tag || 'els-order',
    renotify: true,
    requireInteraction: isUrgent,
    vibrate: isNewOrder ? [120, 60, 120, 60, 260] : (isUrgent ? [300, 100, 300, 100, 300] : [200, 100, 200]),
    data: { url: payload.url || '/els-hq-vault', type: payload.type || 'info', orderId: payload.orderId || '' }
  };

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(payload.title, options),
      // Si l'app Admin est déjà ouverte, jouer immédiatement le bruit d'encaissement Shopify (Ka-Ching!)
      isNewOrder
        ? self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
            clients.forEach((c) => {
              if (c.url && c.url.includes('/els-hq-vault')) {
                c.postMessage({ type: 'PLAY_KACHING', orderId: payload.orderId || '' });
              }
            });
          })
        : Promise.resolve()
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/els-hq-vault';
  const targetPath = targetUrl.split('?')[0];

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url && client.url.includes(targetPath) && 'focus' in client) {
          if (event.notification.data && event.notification.data.type === 'new_order') {
            client.postMessage({ type: 'PLAY_KACHING', orderId: event.notification.data.orderId || '' });
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
