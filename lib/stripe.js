/**
 * ELS.SHOP - Module Stripe Checkout & Finalisation Sécurisée de Commande
 * Placé dans /lib (hors /api) pour ne pas consommer de slot Serverless Function sur Vercel.
 * Utilise uniquement les modules natifs Node.js (fetch + crypto).
 */

const crypto = require('crypto');
const { getOrders, saveOrders, getProducts, saveProducts, getSettings, saveSettings } = require('../api/lib/storage');
const { sanitizeString, validateEmail } = require('../api/lib/security');
const {
  sendEmailNotification,
  generateOrderConfirmationEmail,
  sendWhatsAppGroupOrderTicket
} = require('../api/lib/notifications');
const { sendPushToSubscriptions, sendNewOrderPushNotifications, sendNewOrderSupplierPush } = require('./push');

const STANDARD_SHIPPING_COST = 5.00;
const FIXED_SHIPPING_COST = STANDARD_SHIPPING_COST;
const FREE_SHIPPING_MIN_AMOUNT = 170; // Garantit >= 100 € de coût fournisseur réel
const FREE_SHIPPING_MIN_ITEMS = 10;
const STRIPE_API_BASE = 'https://api.stripe.com/v1';

const RAFFLE_CONFIG = {
  id: 'burberry-puffer-2026',
  prizeName: 'Doudoune Burberry Puffer Jacket',
  prizeValue: 110,
  prizeProductId: 'gs-burberry-doudoune-burberry-pu',
  prizeImage: '/api/products?productImg=gs-burberry-doudoune-burberry-pu',
  ticketPrice: 3.00,
  startsAt: '2026-12-05T11:00:00+01:00',
  drawAt: '2027-01-10T20:00:00+01:00'
};

function calculateShippingCost(subtotal = 0, totalItems = 0) {
  if (Number(subtotal) >= FREE_SHIPPING_MIN_AMOUNT || Number(totalItems) >= FREE_SHIPPING_MIN_ITEMS) {
    return 0;
  }
  return STANDARD_SHIPPING_COST;
}

function getStripeSecretKey() {
  const key = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (!key) {
    throw new Error('Clé API Stripe (STRIPE_SECRET_KEY) non configurée sur le serveur.');
  }
  return key;
}

/**
 * Encode récursivement un objet JS au format form-urlencoded attendu par l'API Stripe
 */
function appendFormParam(params, key, value) {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      appendFormParam(params, `${key}[${index}]`, item);
    });
  } else if (typeof value === 'object') {
    Object.keys(value).forEach((subKey) => {
      appendFormParam(params, `${key}[${subKey}]`, value[subKey]);
    });
  } else {
    params.append(key, String(value));
  }
}

function encodeStripeForm(data = {}) {
  const params = new URLSearchParams();
  Object.keys(data).forEach((key) => {
    appendFormParam(params, key, data[key]);
  });
  return params.toString();
}

/**
 * Appel authentifié à l'API REST Stripe v1
 */
async function stripeRequest(method, path, payload = null) {
  const secretKey = getStripeSecretKey();
  const url = `${STRIPE_API_BASE}${path}`;
  const headers = {
    'Authorization': `Bearer ${secretKey}`,
    'Stripe-Version': '2024-06-20'
  };

  const options = { method, headers };
  if (payload && method !== 'GET') {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    options.body = encodeStripeForm(payload);
  }

  const resp = await fetch(url, options);
  const data = await resp.json().catch(() => ({}));

  if (!resp.ok) {
    const errMsg = data?.error?.message || `Erreur Stripe (${resp.status})`;
    const err = new Error(errMsg);
    err.statusCode = resp.status;
    err.stripeCode = data?.error?.code;
    throw err;
  }

  return data;
}

/**
 * Vérification cryptographique HMAC-SHA256 de la signature Webhook Stripe
 */
function verifyStripeWebhookSignature(rawBody, sigHeader, webhookSecret, toleranceSeconds = 300) {
  if (!rawBody || !sigHeader || !webhookSecret) {
    return false;
  }

  const parts = String(sigHeader).split(',');
  let timestamp = '';
  const signatures = [];

  for (const part of parts) {
    const [k, v] = part.trim().split('=');
    if (k === 't') timestamp = v;
    if (k === 'v1' && v) signatures.push(v);
  }

  if (!timestamp || signatures.length === 0) {
    return false;
  }

  const tsNum = parseInt(timestamp, 10);
  if (Number.isNaN(tsNum)) return false;

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > toleranceSeconds) {
    return false;
  }

  const payloadString = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
  const signedPayload = `${timestamp}.${payloadString}`;
  const expectedSig = crypto
    .createHmac('sha256', webhookSecret.trim())
    .update(signedPayload, 'utf8')
    .digest('hex');

  const expectedBuf = Buffer.from(expectedSig, 'hex');

  for (const sig of signatures) {
    try {
      const sigBuf = Buffer.from(sig, 'hex');
      if (sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf)) {
        return true;
      }
    } catch (e) {}
  }

  return false;
}

/**
 * Compacte les détails de commande dans les métadonnées Stripe (limite 500 car. / clé)
 */
function packOrderMetadata({ orderNumber, customer, items, promoCode, subtotal, shippingCost, total }) {
  const metadata = {
    order_id: String(orderNumber || '').slice(0, 80),
    cust_name: String(customer?.name || '').slice(0, 120),
    cust_phone: String(customer?.phone || '').slice(0, 50),
    cust_address: String(customer?.address || '').slice(0, 300),
    cust_country: String(customer?.country || 'France').slice(0, 60),
    cust_street: String(customer?.street || '').slice(0, 160),
    cust_comp: String(customer?.complement || '').slice(0, 120),
    cust_postal: String(customer?.postalCode || '').slice(0, 25),
    cust_city: String(customer?.city || '').slice(0, 80),
    cust_dept: String(customer?.department || '').slice(0, 80),
    cust_email: String(customer?.email || '').slice(0, 120),
    promo_code: String(promoCode || '').slice(0, 40),
    subtotal: String(subtotal ?? 0),
    shipping_cost: String(shippingCost ?? FIXED_SHIPPING_COST),
    total: String(total ?? 0)
  };

  const compactItems = (items || []).map((it) => {
    const entry = {
      i: String(it.id || '').slice(0, 40),
      n: String(it.name || 'Article').slice(0, 90),
      b: String(it.brand || 'ELS').slice(0, 40),
      c: String(it.color || 'Standard').slice(0, 35),
      s: String(it.size || 'M').slice(0, 20),
      p: Math.round(Number(it.price || 0) * 100) / 100,
      q: parseInt(it.quantity, 10) || 1
    };
    if (it.option) entry.o = String(it.option).slice(0, 60);
    if (it.costPrice !== undefined && it.costPrice !== null && !Number.isNaN(Number(it.costPrice))) {
      entry.cp = Math.round(Number(it.costPrice) * 100) / 100;
    }
    return entry;
  });

  const serialized = JSON.stringify(compactItems);
  const chunkSize = 480;
  const chunkCount = Math.ceil(serialized.length / chunkSize);
  metadata.items_chunks = String(chunkCount);

  for (let idx = 0; idx < chunkCount && idx < 30; idx++) {
    metadata[`items_${idx}`] = serialized.slice(idx * chunkSize, (idx + 1) * chunkSize);
  }

  return metadata;
}

/**
 * Reconstruit les détails de commande à partir des métadonnées Stripe
 */
function unpackOrderMetadata(metadata = {}, origin = 'https://els-shop.shop') {
  const chunkCount = parseInt(metadata.items_chunks || '0', 10) || 0;
  let rawItemsStr = '';
  for (let idx = 0; idx < chunkCount; idx++) {
    if (metadata[`items_${idx}`]) {
      rawItemsStr += metadata[`items_${idx}`];
    }
  }

  let parsedItems = [];
  try {
    const arr = JSON.parse(rawItemsStr || '[]');
    if (Array.isArray(arr)) {
      parsedItems = arr.map((it) => ({
        id: sanitizeString(it.i || '', 80),
        name: sanitizeString(it.n || 'Article', 100),
        brand: sanitizeString(it.b || 'ELS', 50),
        color: sanitizeString(it.c || 'Standard', 40),
        size: sanitizeString(it.s || 'M', 20),
        option: it.o ? sanitizeString(it.o, 80) : undefined,
        image: `${origin}/api/products?productImg=${encodeURIComponent(it.i || 'els-001')}`,
        price: Math.round(Number(it.p || 0) * 100) / 100,
        costPrice: it.cp !== undefined ? Number(it.cp) : undefined,
        quantity: parseInt(it.q, 10) || 1
      }));
    }
  } catch (e) {
    parsedItems = [];
  }

  return {
    orderNumber: metadata.order_id || '',
    customer: {
      name: sanitizeString(metadata.cust_name || '', 80),
      phone: sanitizeString(metadata.cust_phone || '', 35),
      address: sanitizeString(metadata.cust_address || '', 300),
      country: sanitizeString(metadata.cust_country || 'France', 60),
      street: sanitizeString(metadata.cust_street || '', 160),
      complement: sanitizeString(metadata.cust_comp || '', 120),
      postalCode: sanitizeString(metadata.cust_postal || '', 25),
      city: sanitizeString(metadata.cust_city || '', 80),
      department: sanitizeString(metadata.cust_dept || '', 80),
      email: (metadata.cust_email && validateEmail(metadata.cust_email)) ? metadata.cust_email.trim().toLowerCase() : ''
    },
    promoCode: metadata.promo_code || '',
    subtotal: parseFloat(metadata.subtotal || '0') || 0,
    shippingCost: (metadata.shipping_cost !== undefined && Number.isFinite(parseFloat(metadata.shipping_cost)))
      ? parseFloat(metadata.shipping_cost)
      : STANDARD_SHIPPING_COST,
    total: parseFloat(metadata.total || '0') || 0,
    items: parsedItems
  };
}

/**
 * Finalise une session Stripe payée de manière 100% idempotente :
 * - Crée la commande dans orders.json si pas encore créée
 * - Calcule les coûts fournisseurs & frais Stripe estimés pour le tableau de bord bénéfices
 * - Envoie le ticket dans le Groupe WhatsApp Admin
 * - Envoie l'email de confirmation au client
 */
async function finalizePaidStripeSession(session, origin = 'https://els-shop.shop') {
  if (!session || !session.id) {
    throw new Error('Session Stripe invalide.');
  }

  if (session.payment_status !== 'paid') {
    return {
      paid: false,
      alreadyFinalized: false,
      order: null
    };
  }

  // =========================================================================
  // FINALISATION TICKET TIRAGE AU SORT (DOUDOUNE BURBERRY — 3 €)
  // =========================================================================
  const meta = session.metadata || {};
  if (meta.order_type === 'raffle') {
    const settings = await getSettings();
    const entries = Array.isArray(settings.raffleEntries) ? [...settings.raffleEntries] : [];
    const existingEntry = entries.find((e) => e && e.stripeSessionId === session.id);
    if (existingEntry) {
      return {
        paid: true,
        alreadyFinalized: true,
        isRaffle: true,
        order: {
          id: existingEntry.id,
          isRaffle: true,
          customerName: existingEntry.name,
          customerEmail: existingEntry.email,
          customerPhone: existingEntry.phone,
          customerAddress: `Tirage au sort le 10/01/2027 • Taille souhaitée : ${existingEntry.size}`,
          items: [{
            id: RAFFLE_CONFIG.prizeProductId,
            name: `Ticket Tirage au Sort — ${RAFFLE_CONFIG.prizeName}`,
            brand: 'Burberry',
            color: 'Noir',
            size: existingEntry.size,
            price: RAFFLE_CONFIG.ticketPrice,
            quantity: existingEntry.ticketsCount,
            image: `${origin}${RAFFLE_CONFIG.prizeImage}`
          }],
          shippingCost: 0,
          total: existingEntry.amountPaid,
          status: 'en_preparation',
          statusLabel: 'Participation validée 🎟️',
          createdAt: existingEntry.createdAt
        }
      };
    }

    const ticketsCount = Math.max(1, parseInt(meta.tickets_count || '1', 10) || 1);
    const amountPaid = typeof session.amount_total === 'number'
      ? Math.round(session.amount_total) / 100
      : Math.round(ticketsCount * RAFFLE_CONFIG.ticketPrice * 100) / 100;
    const participantEmail = (meta.cust_email && validateEmail(meta.cust_email))
      ? meta.cust_email.trim().toLowerCase()
      : ((session.customer_details?.email && validateEmail(session.customer_details.email)) ? session.customer_details.email.trim().toLowerCase() : '');
    const participantName = sanitizeString(meta.cust_name || session.customer_details?.name || 'Participant', 80);
    const participantPhone = sanitizeString(meta.cust_phone || session.customer_details?.phone || '', 35);
    const desiredSize = sanitizeString(meta.size || 'M', 15);
    const ticketId = meta.ticket_id || ('ELS-TICKET-' + String(entries.length + 1).padStart(3, '0'));

    const newEntry = {
      id: ticketId,
      raffleId: meta.raffle_id || RAFFLE_CONFIG.id,
      stripeSessionId: session.id,
      name: participantName,
      email: participantEmail,
      phone: participantPhone,
      size: desiredSize,
      ticketsCount,
      amountPaid,
      createdAt: new Date().toISOString()
    };

    entries.push(newEntry);
    await saveSettings({ raffleEntries: entries }, `Tirage Burberry (${ticketId})`);

    // Notifier Eliott & Ilies par Push
    try {
      const subs = Array.isArray(settings.pushSubscriptions) ? settings.pushSubscriptions : [];
      const totalTickets = entries.reduce((s, e) => s + (Number(e.ticketsCount) || 1), 0);
      await sendPushToSubscriptions(subs, {
        title: `🎟️ Nouveau ticket Tirage Burberry — +${amountPaid.toFixed(2)} €`,
        body: `${participantName} (${ticketsCount} ticket${ticketsCount > 1 ? 's' : ''}, taille ${desiredSize}) • Total : ${entries.length} participants (${totalTickets} tickets)`,
        url: '/els-hq-vault?chime=1',
        tag: `raffle-${ticketId}`,
        type: 'new_order'
      });
    } catch (e) {}

    // Envoyer l'email de confirmation au participant
    if (participantEmail) {
      try {
        await sendEmailNotification({
          to: participantEmail,
          subject: `🎟️ Participation validée (${ticketId}) — Tirage Doudoune Burberry ELS.SHOP`,
          html: `<div style="background:#07070a;color:#f4f4f5;font-family:-apple-system,sans-serif;padding:24px;"><div style="max-width:560px;margin:0 auto;background:#101015;border:1px solid #27272a;border-radius:16px;padding:24px;"><div style="font-size:11px;font-weight:800;color:#34d399;text-transform:uppercase;letter-spacing:1px;">ELS.SHOP • TIRAGE AU SORT</div><h1 style="margin:8px 0 12px;font-size:22px;color:#fff;">🎟️ Participation confirmée !</h1><p style="font-size:14px;color:#d4d4d8;line-height:1.6;">Bonjour <strong>${participantName}</strong>,<br>Votre participation pour tenter de gagner la <strong>${RAFFLE_CONFIG.prizeName}</strong> est bien enregistrée !</p><div style="margin:18px 0;padding:14px;background:#09090d;border:1px solid #27272a;border-radius:12px;font-size:13px;"><div><strong>N° de Ticket :</strong> <span style="color:#34d399;font-family:monospace;">${ticketId}</span></div><div style="margin-top:6px;"><strong>Chances :</strong> ${ticketsCount} ticket${ticketsCount > 1 ? 's' : ''} (${amountPaid.toFixed(2)} €)</div><div style="margin-top:6px;"><strong>Taille demandée :</strong> ${desiredSize}</div><div style="margin-top:6px;"><strong>Date du tirage au sort :</strong> 10 Janvier 2027</div></div><p style="font-size:12px;color:#a1a1aa;">Le gagnant sera contacté par email et téléphone le 10/01/2027. Bonne chance ! 🍀</p></div></div>`
        });
      } catch (e) {}
    }

    return {
      paid: true,
      alreadyFinalized: false,
      isRaffle: true,
      order: {
        id: ticketId,
        isRaffle: true,
        customerName: participantName,
        customerEmail: participantEmail,
        customerPhone: participantPhone,
        customerAddress: `Tirage au sort le 10/01/2027 • Taille souhaitée : ${desiredSize}`,
        items: [{
          id: RAFFLE_CONFIG.prizeProductId,
          name: `Ticket Tirage au Sort — ${RAFFLE_CONFIG.prizeName}`,
          brand: 'Burberry',
          color: 'Noir',
          size: desiredSize,
          price: RAFFLE_CONFIG.ticketPrice,
          quantity: ticketsCount,
          image: `${origin}${RAFFLE_CONFIG.prizeImage}`
        }],
        shippingCost: 0,
        total: amountPaid,
        status: 'en_preparation',
        statusLabel: 'Participation validée 🎟️',
        createdAt: newEntry.createdAt
      }
    };
  }

  const unpacked = unpackOrderMetadata(meta, origin);
  const orderNumber = unpacked.orderNumber || session.client_reference_id || ('ELS-CMD-' + Math.floor(1000 + Math.random() * 9000));

  const existingOrders = await getOrders({ bypassCache: true });
  const alreadyExists = existingOrders.find(
    (o) => (o.stripeSessionId && o.stripeSessionId === session.id) || (o.id && o.id === orderNumber)
  );
  if (alreadyExists) {
    return {
      paid: true,
      alreadyFinalized: true,
      order: alreadyExists,
      whatsappTicketSent: true
    };
  }

  const stripeEmail = (session.customer_details?.email && validateEmail(session.customer_details.email))
    ? session.customer_details.email.trim().toLowerCase()
    : '';
  const stripeName = sanitizeString(session.customer_details?.name || '', 80);
  const stripePhone = sanitizeString(session.customer_details?.phone || '', 35);

  const stripeAmountTotal = typeof session.amount_total === 'number'
    ? Math.round(session.amount_total) / 100
    : unpacked.total;

  const paymentIntentId = typeof session.payment_intent === 'string'
    ? session.payment_intent
    : (session.payment_intent?.id || '');

  const estimatedSupplierCost = Math.round(
    (unpacked.items || []).reduce((acc, it) => acc + ((Number(it.costPrice) || 0) * (Number(it.quantity) || 1)), 0) * 100
  ) / 100;
  const estimatedStripeFee = Math.round(((stripeAmountTotal * 0.015) + 0.25) * 100) / 100;

  const newOrder = {
    id: orderNumber,
    customerName: unpacked.customer.name || stripeName || 'Client',
    customerEmail: unpacked.customer.email || stripeEmail,
    customerPhone: unpacked.customer.phone || stripePhone,
    customerAddress: unpacked.customer.address || 'Adresse non renseignée',
    customerAddressDetails: {
      country: unpacked.customer.country || 'France',
      street: unpacked.customer.street || '',
      complement: unpacked.customer.complement || '',
      postalCode: unpacked.customer.postalCode || '',
      city: unpacked.customer.city || '',
      department: unpacked.customer.department || ''
    },
    items: unpacked.items,
    subtotal: unpacked.subtotal || Math.max(0, Math.round((stripeAmountTotal - (Number.isFinite(unpacked.shippingCost) ? unpacked.shippingCost : STANDARD_SHIPPING_COST)) * 100) / 100),
    shippingCost: Number.isFinite(unpacked.shippingCost) ? unpacked.shippingCost : STANDARD_SHIPPING_COST,
    total: stripeAmountTotal,
    supplierCost: estimatedSupplierCost,
    westernUnionFee: 0,
    stripeFee: estimatedStripeFee,
    supplierOrdered: false,
    supplierOrderedAt: '',
    supplierOrderedBy: '',
    supplierPaid: false,
    supplierPaidAt: '',
    supplierPaidBy: '',
    westernUnionMtcn: '',
    paymentMethod: 'Stripe (CB / Apple Pay / Google Pay)',
    paymentVerified: true,
    paymentVerifiedAt: new Date().toISOString(),
    stripeSessionId: session.id,
    stripePaymentIntentId: paymentIntentId,
    promoCode: unpacked.promoCode || undefined,
    status: 'en_preparation',
    statusLabel: 'En préparation',
    trackingNumber: '',
    carrier: 'Colissimo',
    notes: `Paiement Stripe confirmé (${stripeAmountTotal.toFixed(2)} €${paymentIntentId ? ` • Réf: ${paymentIntentId}` : ''})`,
    createdAt: new Date().toISOString(),
    createdBy: 'Boutique Web (Stripe)'
  };

  let savedNewOrder = false;
  try {
    const updatedOrders = [newOrder, ...existingOrders];
    await saveOrders(updatedOrders, `Checkout Stripe (${orderNumber})`);
    savedNewOrder = true;
  } catch (saveErr) {
    const freshOrders = await getOrders({ bypassCache: true });
    const parallelOrder = freshOrders.find(
      (o) => (o.stripeSessionId && o.stripeSessionId === session.id) || (o.id && o.id === orderNumber)
    );
    if (parallelOrder) {
      return {
        paid: true,
        alreadyFinalized: true,
        order: parallelOrder,
        whatsappTicketSent: true
      };
    }
    const retryOrders = [newOrder, ...freshOrders];
    await saveOrders(retryOrders, `Checkout Stripe (${orderNumber})`);
    savedNewOrder = true;
  }

  if (!savedNewOrder) {
    return { paid: true, alreadyFinalized: true, order: newOrder };
  }

  // Déduction automatique du stock
  try {
    const products = await getProducts();
    let stockChanged = false;
    for (const item of newOrder.items) {
      const prod = products.find(
        (p) => p.id === item.id ||
          ((p.name || '').toLowerCase() === (item.name || '').toLowerCase() &&
           (p.brand || '').toLowerCase() === (item.brand || '').toLowerCase())
      );
      if (prod && !prod.unlimitedStock) {
        const qty = parseInt(item.quantity, 10) || 1;
        if (Array.isArray(prod.options) && prod.options.length > 0 && item.option) {
          const opt = prod.options.find(
            (o) => o.name === item.option || item.option.includes(o.name) || o.name.includes(item.option)
          );
          if (opt && opt.stock && opt.stock[item.size] !== undefined) {
            const optCur = parseInt(opt.stock[item.size], 10) || 0;
            opt.stock[item.size] = Math.max(0, optCur - qty);
            stockChanged = true;
          }
        }
        if (prod.stock && prod.stock[item.size] !== undefined) {
          const currentStock = parseInt(prod.stock[item.size], 10) || 0;
          prod.stock[item.size] = Math.max(0, currentStock - qty);
          stockChanged = true;
        }
      }
    }
    if (stockChanged) {
      await saveProducts(products, `Vente Stripe (${orderNumber})`);
    }
  } catch (stockErr) {
    console.error('Erreur déduction stock Stripe:', stockErr);
  }

  // Envoi automatique du Ticket sur le Groupe WhatsApp Admin + Notification Push PWA (iPhone/Android)
  let whatsappTicketSent = false;
  try {
    const settings = await getSettings();
    const [ticketRes] = await Promise.all([
      sendWhatsAppGroupOrderTicket(newOrder, settings, origin).catch(() => null),
      sendNewOrderPushNotifications(newOrder, settings).catch((e) => console.error('Push notify error:', e)),
      sendNewOrderSupplierPush(newOrder, settings).catch((e) => console.error('Supplier push notify error:', e))
    ]);
    whatsappTicketSent = Boolean(ticketRes && ticketRes.sentAutomatic);
  } catch (waErr) {
    console.error('Erreur envoi notifications admin:', waErr);
  }

  // Envoi email de confirmation au client si email renseigné
  if (newOrder.customerEmail) {
    try {
      const emailHtml = generateOrderConfirmationEmail(newOrder, origin);
      await sendEmailNotification({
        to: newOrder.customerEmail,
        subject: `Confirmation de votre commande ${newOrder.id} — ELS.SHOP`,
        html: emailHtml
      });
    } catch (emailErr) {}
  }

  return {
    paid: true,
    alreadyFinalized: false,
    order: newOrder,
    whatsappTicketSent
  };
}

module.exports = {
  FIXED_SHIPPING_COST,
  STANDARD_SHIPPING_COST,
  FREE_SHIPPING_MIN_AMOUNT,
  FREE_SHIPPING_MIN_ITEMS,
  RAFFLE_CONFIG,
  calculateShippingCost,
  getStripeSecretKey,
  stripeRequest,
  verifyStripeWebhookSignature,
  packOrderMetadata,
  unpackOrderMetadata,
  finalizePaidStripeSession
};
