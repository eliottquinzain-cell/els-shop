/**
 * ELS.SHOP — Envoi des Notifications Push PWA (iOS 16.4+ & Android)
 * Placé dans /lib (hors /api) pour ne consommer aucun slot serverless Vercel.
 */

const webpush = require('web-push');

const VAPID_PUBLIC_KEY = (process.env.VAPID_PUBLIC_KEY || 'BM5b5Kwdx2IvWcd8sSxB4b5nxFdUhiOyTLDpL8gap3XvmPCnkZxnEkWKSbgVt9VGlWLZpQe2-xwiY7ROYNZAqu8').trim();
const VAPID_PRIVATE_KEY = (process.env.VAPID_PRIVATE_KEY || 'Q9D8Z2BedS_ErOe7B3et0qGbYlXWiZFFYXqSKMFimxY').trim();
const VAPID_SUBJECT = 'mailto:contact@els.shop';

let vapidConfigured = false;
function ensureVapid() {
  if (vapidConfigured) return;
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  vapidConfigured = true;
}

/**
 * Envoie une notification Push à tous les appareils abonnés (Eliott & Ilies)
 * Retourne { sent, failed, expiredEndpoints }
 */
async function sendPushToSubscriptions(subscriptions = [], payload = {}) {
  ensureVapid();
  const list = Array.isArray(subscriptions) ? subscriptions : [];
  if (list.length === 0) return { sent: 0, failed: 0, expiredEndpoints: [] };

  const bodyStr = JSON.stringify({
    title: payload.title || '🛍️ Nouvelle commande ELS.SHOP !',
    body: payload.body || 'Une nouvelle commande vient d\'être payée.',
    url: payload.url || '/els-hq-vault',
    tag: payload.tag || 'els-order'
  });

  // Dédoublonnage strict par endpoint pour éviter tout doublon
  const uniqueSubs = [];
  const seenEndpoints = new Set();
  for (const entry of list) {
    const sub = entry && entry.subscription ? entry.subscription : entry;
    if (!sub || !sub.endpoint || seenEndpoints.has(sub.endpoint)) continue;
    seenEndpoints.add(sub.endpoint);
    uniqueSubs.push(sub);
  }

  let sent = 0;
  let failed = 0;
  const expiredEndpoints = [];

  await Promise.all(uniqueSubs.map(async (sub) => {
    try {
      await webpush.sendNotification(sub, bodyStr, { TTL: 86400 });
      sent += 1;
    } catch (err) {
      failed += 1;
      if (err && (err.statusCode === 410 || err.statusCode === 404)) {
        expiredEndpoints.push(sub.endpoint);
      } else {
        console.error('WebPush send error:', err && err.statusCode, err && err.message);
      }
    }
  }));

  return { sent, failed, expiredEndpoints };
}

/**
 * Notifie Eliott & Ilies dès qu'une nouvelle commande est payée sur Stripe
 */
async function sendNewOrderPushNotifications(order, settings = {}) {
  const subs = Array.isArray(settings.pushSubscriptions) ? settings.pushSubscriptions : [];
  if (subs.length === 0) return { sent: 0 };

  const itemsSummary = (order.items || [])
    .map((it) => `${it.quantity || 1}x ${it.name || it.brand} (${it.color || ''}${it.size ? ', ' + it.size : ''})`)
    .join(' + ');

  const totalEur = (Number(order.total) || 0).toFixed(2);
  const title = `🛍️ Nouvelle commande ${order.id} — ${totalEur} €`;
  const body = `${order.customerName || 'Client'} • ${itemsSummary || 'Voir les détails dans ELS HQ'}`;

  return sendPushToSubscriptions(subs, {
    title,
    body: body.slice(0, 180),
    url: '/els-hq-vault',
    tag: `order-${order.id}`
  });
}

module.exports = {
  VAPID_PUBLIC_KEY,
  sendPushToSubscriptions,
  sendNewOrderPushNotifications
};
