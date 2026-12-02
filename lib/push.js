/**
 * ELS.SHOP — Envoi des Notifications Push PWA (iOS 16.4+ & Android)
 * Gère les push Admin (Eliott & Ilies) + Fournisseur (sans prix de revente)
 * + Alertes urgentes paiement WU + Récapitulatif mensuel.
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
 * Envoie une notification Push à une liste d'abonnements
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
    tag: payload.tag || 'els-order',
    type: payload.type || 'info',
    orderId: payload.orderId || ''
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
  const title = `💰 Nouvelle vente ${order.id} — +${totalEur} €`;
  const body = `${order.customerName || 'Client'} • ${itemsSummary || 'Voir les détails dans ELS HQ'}`;

  return sendPushToSubscriptions(subs, {
    title,
    body: body.slice(0, 180),
    url: '/els-hq-vault?chime=1',
    tag: `order-${order.id}`,
    type: 'new_order',
    orderId: order.id
  });
}

/**
 * Notifie le Fournisseur dès qu'une nouvelle commande arrive (ZÉRO prix de revente !)
 */
async function sendNewOrderSupplierPush(order, settings = {}) {
  const subs = Array.isArray(settings.supplierPushSubscriptions) ? settings.supplierPushSubscriptions : [];
  if (subs.length === 0) return { sent: 0 };

  const itemsSummary = (order.items || [])
    .map((it) => `${it.quantity || 1}x ${it.brand ? it.brand + ' ' : ''}${it.name || 'Item'}`)
    .join(' + ');

  return sendPushToSubscriptions(subs, {
    title: `📦 New Order ${order.id} — ELS.SHOP`,
    body: `${itemsSummary || 'New order ready to prepare'} — Open Supplier Portal`.slice(0, 180),
    url: '/supplier',
    tag: `sup-order-${order.id}`,
    type: 'supplier_order',
    orderId: order.id
  });
}

/**
 * Alerte urgente à Eliott & Ilies si des commandes attendent un paiement fournisseur depuis trop longtemps
 */
async function sendUrgentUnpaidPush(unpaidOrders = [], settings = {}) {
  const subs = Array.isArray(settings.pushSubscriptions) ? settings.pushSubscriptions : [];
  if (subs.length === 0 || unpaidOrders.length === 0) return { sent: 0 };

  const totalCost = unpaidOrders.reduce((s, o) => s + (Number(o.supplierCost) || 0), 0);
  const ids = unpaidOrders.slice(0, 4).map((o) => o.id).join(', ');
  const extra = unpaidOrders.length > 4 ? ` (+${unpaidOrders.length - 4})` : '';

  return sendPushToSubscriptions(subs, {
    title: `🚨 URGENT — ${unpaidOrders.length} commande${unpaidOrders.length > 1 ? 's' : ''} à payer au fournisseur !`,
    body: `${ids}${extra} • Total WU : ${totalCost.toFixed(2)} € — À régler vite pour éviter tout retard.`.slice(0, 180),
    url: '/els-hq-vault',
    tag: 'els-urgent-unpaid',
    type: 'urgent_unpaid'
  });
}

/**
 * Notification Push du récapitulatif mensuel à Eliott & Ilies
 */
async function sendMonthlyRecapPush(recap, settings = {}) {
  const subs = Array.isArray(settings.pushSubscriptions) ? settings.pushSubscriptions : [];
  if (subs.length === 0 || !recap) return { sent: 0 };

  return sendPushToSubscriptions(subs, {
    title: `📊 Récap ${recap.monthLabel} — ELS.SHOP`,
    body: `${recap.validOrdersCount} cmd • CA : ${recap.totalSalesRevenue.toFixed(2)} € • Bénéfice Net : ${recap.netProfit.toFixed(2)} € (${recap.perPartnerProfit.toFixed(2)} €/pers)`.slice(0, 180),
    url: '/els-hq-vault',
    tag: `els-recap-${recap.monthKey}`,
    type: 'monthly_recap'
  });
}

module.exports = {
  VAPID_PUBLIC_KEY,
  sendPushToSubscriptions,
  sendNewOrderPushNotifications,
  sendNewOrderSupplierPush,
  sendUrgentUnpaidPush,
  sendMonthlyRecapPush
};
