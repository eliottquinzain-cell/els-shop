/**
 * ELS.SHOP - API de Checkout & Webhook 100% Stripe (CB, Apple Pay, Google Pay)
 * - POST /api/checkout (action: create_stripe_session) -> Crée une session Stripe Checkout sécurisée
 * - POST /api/checkout (action: verify_stripe_session) -> Vérifie la session au retour sur /confirmation.html
 * - POST /api/stripe-webhook (rewrité ici) -> Reçoit les webhooks Stripe signés (HMAC-SHA256)
 */

const { getProducts } = require('./lib/storage');
const { sanitizeString, validateEmail } = require('./lib/security');
const {
  FIXED_SHIPPING_COST,
  calculateShippingCost,
  stripeRequest,
  verifyStripeWebhookSignature,
  packOrderMetadata,
  finalizePaidStripeSession
} = require('../lib/stripe');

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    if (Buffer.isBuffer(req.body)) {
      return resolve(req.body);
    }
    if (typeof req.body === 'string') {
      return resolve(Buffer.from(req.body, 'utf8'));
    }
    if (req.body && typeof req.body === 'object') {
      return resolve(Buffer.from(JSON.stringify(req.body), 'utf8'));
    }
    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const handler = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Stripe-Signature');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Méthode non autorisée. Utilisez POST.' });
  }

  const host = req.headers['x-forwarded-host'] || req.headers.host || 'els-shop.vercel.app';
  const proto = req.headers['x-forwarded-proto'] || (host.includes('localhost') ? 'http' : 'https');
  const origin = `${proto}://${host}`;

  try {
    const rawBody = await readRawBody(req);

    // =========================================================================
    // MODE WEBHOOK STRIPE (quand l'en-tête Stripe-Signature est présent)
    // =========================================================================
    const stripeSig = req.headers['stripe-signature'];
    if (stripeSig) {
      const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
      if (!webhookSecret) {
        console.error('STRIPE_WEBHOOK_SECRET manquant.');
        return res.status(500).json({ error: 'Webhook Stripe non configuré.' });
      }

      const isValid = verifyStripeWebhookSignature(rawBody, stripeSig, webhookSecret);
      if (!isValid) {
        console.warn('Signature Webhook Stripe invalide.');
        return res.status(400).json({ error: 'Signature Stripe invalide.' });
      }

      let event;
      try {
        event = JSON.parse(rawBody.toString('utf8'));
      } catch (err) {
        return res.status(400).json({ error: 'Payload Webhook JSON invalide.' });
      }

      if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
        const session = event.data && event.data.object;
        if (session && session.payment_status === 'paid') {
          await finalizePaidStripeSession(session, origin);
        }
      }

      return res.status(200).json({ received: true });
    }

    // =========================================================================
    // MODE CHECKOUT STANDARD (JSON)
    // =========================================================================
    let body = {};
    if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      body = req.body;
    } else {
      try {
        body = JSON.parse(rawBody.toString('utf8') || '{}');
      } catch (e) {
        body = {};
      }
    }

    const {
      action = 'create_stripe_session',
      sessionId,
      items,
      customer,
      promoCode
    } = body || {};

    // =========================================================================
    // ACTION 1 : VÉRIFICATION DE SESSION STRIPE AU RETOUR SUR CONFIRMATION.HTML
    // =========================================================================
    if (action === 'verify_stripe_session') {
      const cleanSessionId = String(sessionId || '').trim();
      if (!cleanSessionId || !/^cs_(live|test)_[A-Za-z0-9]+$/.test(cleanSessionId)) {
        return res.status(400).json({
          success: false,
          paid: false,
          error: 'Identifiant de session Stripe invalide.'
        });
      }

      const session = await stripeRequest('GET', `/checkout/sessions/${encodeURIComponent(cleanSessionId)}`);
      if (!session || session.payment_status !== 'paid') {
        return res.status(200).json({
          success: false,
          paid: false,
          paymentStatus: session?.payment_status || 'unpaid',
          error: 'Le paiement n\'a pas encore été confirmé par Stripe.'
        });
      }

      const result = await finalizePaidStripeSession(session, origin);
      const order = result.order;

      return res.status(200).json({
        success: true,
        paid: true,
        orderNumber: order.id,
        whatsappTicketSent: Boolean(result.whatsappTicketSent),
        order: {
          id: order.id,
          customerName: order.customerName,
          customerPhone: order.customerPhone,
          customerAddress: order.customerAddress,
          customerEmail: order.customerEmail,
          items: (order.items || []).map((it) => ({
            id: it.id,
            name: it.name,
            brand: it.brand,
            size: it.size,
            color: it.color,
            option: it.option,
            quantity: it.quantity,
            price: it.price
          })),
          subtotal: order.subtotal,
          shippingCost: order.shippingCost,
          total: order.total,
          paymentMethod: order.paymentMethod,
          stripePaymentIntentId: order.stripePaymentIntentId || '',
          status: order.status,
          statusLabel: order.statusLabel || 'En préparation',
          createdAt: order.createdAt
        }
      });
    }

    // =========================================================================
    // ACTION 2 : CRÉATION DE LA SESSION STRIPE CHECKOUT
    // =========================================================================
    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, error: 'Votre panier est vide.' });
    }

    const rawFullName = customer?.name || `${customer?.firstName || ''} ${customer?.lastName || ''}`.trim();
    const safeCustName = sanitizeString(rawFullName, 80);
    const safeCustPhone = sanitizeString(customer?.phone || '', 35);
    const safeCountry = sanitizeString(customer?.country || 'France', 60) || 'France';
    const safeStreet = sanitizeString(customer?.street || '', 160);
    const safeComplement = sanitizeString(customer?.complement || '', 120);
    const safePostalCode = sanitizeString(customer?.postalCode || '', 25);
    const safeCity = sanitizeString(customer?.city || '', 80);

    const formattedParts = [];
    if (safeStreet) formattedParts.push(safeStreet);
    if (safeComplement) formattedParts.push(`(${safeComplement})`);
    if (safePostalCode || safeCity) formattedParts.push(`${safePostalCode} ${safeCity}`.trim());
    if (safeCountry) formattedParts.push(safeCountry);

    const safeAddress = formattedParts.length >= 2
      ? sanitizeString(formattedParts.join(', '), 280)
      : sanitizeString(customer?.address || '', 280);

    const safeCustEmail = (customer?.email && validateEmail(customer.email))
      ? customer.email.trim().toLowerCase()
      : '';

    if (!safeCustName || safeCustName.length < 2) {
      return res.status(400).json({ success: false, error: 'Veuillez renseigner votre Prénom et Nom.' });
    }
    if (!safeCustPhone || safeCustPhone.replace(/\D/g, '').length < 8) {
      return res.status(400).json({ success: false, error: 'Veuillez renseigner un numéro de téléphone valide pour recevoir votre numéro de suivi.' });
    }
    if (!safeAddress || safeAddress.length < 5) {
      return res.status(400).json({ success: false, error: 'Veuillez renseigner votre adresse complète de livraison (Rue, Code Postal, Ville, Pays).' });
    }

    // Calcul réduction code promo éventuel
    let discountPercent = 0;
    const normalizedPromo = String(promoCode || '').trim().toUpperCase();
    if (normalizedPromo === 'ELS10' || normalizedPromo === 'STREET10') {
      discountPercent = 0.10;
    }

    // Vérification serveur des prix depuis le catalogue Google Sheets
    let catalogProducts = [];
    try {
      catalogProducts = await getProducts();
    } catch (e) {
      catalogProducts = [];
    }

    const verifiedItems = [];
    const stripeLineItems = [];

    for (const rawItem of items) {
      const qty = Math.max(1, Math.min(20, parseInt(rawItem.quantity, 10) || 1));
      const itemId = sanitizeString(rawItem.id || '', 80);
      const itemOption = rawItem.option ? sanitizeString(rawItem.option, 80) : undefined;
      const itemSize = sanitizeString(rawItem.size || 'M', 20);
      const itemColor = sanitizeString(rawItem.color || 'Standard', 40);

      const catalogProd = catalogProducts.find((p) => p.id === itemId);
      if (!catalogProd) {
        return res.status(400).json({
          success: false,
          error: `L'article « ${sanitizeString(rawItem.name || itemId, 80)} » n'est plus disponible dans le catalogue. Veuillez actualiser votre panier.`
        });
      }

      const prodName = sanitizeString(catalogProd.name || rawItem.name || 'Article', 100);
      const prodBrand = sanitizeString(catalogProd.brand || rawItem.brand || 'ELS', 50);
      let basePrice = 0;
      let baseCostPrice = catalogProd.costPrice !== undefined ? Number(catalogProd.costPrice) : undefined;

      const matchedOpt = (itemOption && Array.isArray(catalogProd.options))
        ? catalogProd.options.find((o) => o.name === itemOption)
        : null;
      if (matchedOpt && matchedOpt.price !== undefined && matchedOpt.price !== null) {
        basePrice = parseFloat(matchedOpt.price);
        if (matchedOpt.costPrice !== undefined) baseCostPrice = Number(matchedOpt.costPrice);
      } else if (catalogProd.price !== undefined && catalogProd.price !== null) {
        basePrice = parseFloat(catalogProd.price);
      }

      if (!Number.isFinite(basePrice) || basePrice <= 0) {
        return res.status(400).json({
          success: false,
          error: `Prix invalide pour l'article « ${prodName} ». Veuillez actualiser votre panier.`
        });
      }

      const discountedUnitPrice = Math.round(basePrice * (1 - discountPercent) * 100) / 100;
      const unitAmountCents = Math.max(50, Math.round(discountedUnitPrice * 100));

      verifiedItems.push({
        id: itemId,
        name: prodName,
        brand: prodBrand,
        color: itemColor,
        size: itemSize,
        option: itemOption,
        price: unitAmountCents / 100,
        costPrice: baseCostPrice,
        quantity: qty
      });

      const descParts = [`Taille : ${itemSize}`, `Coloris : ${itemColor}`];
      if (itemOption) descParts.push(`Option : ${itemOption}`);
      if (discountPercent > 0) descParts.push(`Code ${normalizedPromo} (-10%)`);

      const productData = {
        name: `${prodBrand} — ${prodName}`.slice(0, 120),
        description: descParts.join(' • ').slice(0, 250)
      };
      if (itemId && origin.startsWith('https://')) {
        productData.images = [`${origin}/api/products?productImg=${encodeURIComponent(itemId)}`];
      }

      stripeLineItems.push({
        price_data: {
          currency: 'eur',
          unit_amount: unitAmountCents,
          product_data: productData
        },
        quantity: qty
      });
    }

    const itemsSubtotal = Math.round(
      verifiedItems.reduce((acc, it) => acc + (it.price * it.quantity), 0) * 100
    ) / 100;
    const totalItemsQty = verifiedItems.reduce((acc, it) => acc + it.quantity, 0);
    const shippingCost = calculateShippingCost(itemsSubtotal, totalItemsQty);
    const finalTotal = Math.round((itemsSubtotal + shippingCost) * 100) / 100;
    const orderNumber = 'ELS-CMD-' + Math.floor(1000 + Math.random() * 9000);

    const metadata = packOrderMetadata({
      orderNumber,
      customer: {
        name: safeCustName,
        phone: safeCustPhone,
        address: safeAddress,
        country: safeCountry,
        street: safeStreet,
        complement: safeComplement,
        postalCode: safePostalCode,
        city: safeCity,
        email: safeCustEmail
      },
      items: verifiedItems,
      promoCode: discountPercent > 0 ? normalizedPromo : '',
      subtotal: itemsSubtotal,
      shippingCost,
      total: finalTotal
    });

    const sessionPayload = {
      mode: 'payment',
      locale: 'fr',
      client_reference_id: orderNumber,
      line_items: stripeLineItems,
      shipping_options: [
        {
          shipping_rate_data: {
            type: 'fixed_amount',
            fixed_amount: {
              amount: Math.round(shippingCost * 100),
              currency: 'eur'
            },
            display_name: shippingCost === 0
              ? 'Livraison Offerte (Dès 100 € ou 10 articles) • Sans taxes'
              : 'Livraison Sécurisée (5,00 € • Offerte dès 100 €) • Sans taxes',
            delivery_estimate: {
              minimum: { unit: 'business_day', value: 2 },
              maximum: { unit: 'business_day', value: 4 }
            }
          }
        }
      ],
      success_url: `${origin}/confirmation.html?session_id={CHECKOUT_SESSION_ID}&order=${encodeURIComponent(orderNumber)}`,
      cancel_url: `${origin}/?payment=cancelled`,
      metadata,
      payment_intent_data: {
        description: `Commande ${orderNumber} — ELS.SHOP (${safeCustName})`,
        metadata: {
          order_id: orderNumber,
          cust_name: safeCustName,
          cust_phone: safeCustPhone
        }
      }
    };

    if (safeCustEmail) {
      sessionPayload.customer_email = safeCustEmail;
    }

    const session = await stripeRequest('POST', '/checkout/sessions', sessionPayload);

    return res.status(200).json({
      success: true,
      paymentMethod: 'stripe',
      orderNumber,
      sessionId: session.id,
      checkoutUrl: session.url,
      subtotal: itemsSubtotal,
      shippingCost,
      total: finalTotal
    });

  } catch (error) {
    console.error('Stripe Checkout error:', error);
    return res.status(500).json({
      success: false,
      error: error.message || 'Une erreur est survenue lors de la création de la page de paiement Stripe.'
    });
  }
};

handler.config = {
  api: {
    bodyParser: false
  }
};

module.exports = handler;
module.exports.config = handler.config;
