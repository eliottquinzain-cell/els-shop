/**
 * ELS.SHOP - Webhook Officiel Stripe
 * Reçoit les événements checkout.session.completed / async_payment_succeeded,
 * vérifie la signature cryptographique HMAC-SHA256 et finalise la commande automatiquement.
 */

const { verifyStripeWebhookSignature, finalizePaidStripeSession } = require('./lib/stripe');

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    if (Buffer.isBuffer(req.body)) {
      return resolve(req.body);
    }
    if (typeof req.body === 'string') {
      return resolve(Buffer.from(req.body, 'utf8'));
    }
    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const handler = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Méthode non autorisée.' });
  }

  const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
  if (!webhookSecret) {
    console.error('STRIPE_WEBHOOK_SECRET manquant.');
    return res.status(500).json({ error: 'Webhook Stripe non configuré.' });
  }

  const sigHeader = req.headers['stripe-signature'];
  if (!sigHeader) {
    return res.status(400).json({ error: 'En-tête Stripe-Signature manquant.' });
  }

  let rawBody;
  try {
    rawBody = await readRawBody(req);
  } catch (err) {
    return res.status(400).json({ error: 'Impossible de lire le corps de la requête.' });
  }

  const isValid = verifyStripeWebhookSignature(rawBody, sigHeader, webhookSecret);
  if (!isValid) {
    console.warn('Signature Webhook Stripe invalide.');
    return res.status(400).json({ error: 'Signature Stripe invalide.' });
  }

  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch (err) {
    return res.status(400).json({ error: 'Payload JSON invalide.' });
  }

  try {
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      const session = event.data && event.data.object;
      if (session && session.payment_status === 'paid') {
        const host = req.headers['x-forwarded-host'] || req.headers.host || 'els-shop.vercel.app';
        const proto = req.headers['x-forwarded-proto'] || 'https';
        const origin = `${proto}://${host}`;
        await finalizePaidStripeSession(session, origin);
      }
    }

    return res.status(200).json({ received: true });
  } catch (err) {
    console.error('Erreur traitement Webhook Stripe:', err);
    return res.status(500).json({ error: 'Erreur lors du traitement du webhook Stripe.' });
  }
};

handler.config = {
  api: {
    bodyParser: false
  }
};

module.exports = handler;
module.exports.config = handler.config;
