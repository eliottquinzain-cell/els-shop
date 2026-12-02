/**
 * ELS.SHOP - API des Commandes, Suivi Automatique & Configuration Groupe WhatsApp
 * Permet à Eliott & Ilies de :
 * - Gérer les commandes et voir les paiements Stripe vérifiés
 * - Saisir un numéro de suivi -> Envoi automatique par message au numéro de téléphone de la commande
 * - Configurer et tester le système de Ticket Groupe WhatsApp automatique
 */

const { getOrders, saveOrders, getProducts, saveProducts, getSettings, saveSettings } = require('./lib/storage');
const {
  requireAdmin,
  requireSupplier,
  verifySupplierPassword,
  generateToken
} = require('./lib/auth');
const {
  sendEmailNotification,
  generateShippingEmailHtml,
  sendWhatsAppGroupOrderTicket,
  sendTrackingMessageToCustomer,
  formatWhatsAppGroupTicket
} = require('./lib/notifications');
const { VAPID_PUBLIC_KEY, sendPushToSubscriptions } = require('../lib/push');

// Rate-limiting anti-bruteforce sur le login fournisseur (max 8 essais / 15 min par IP)
const supplierLoginAttempts = new Map();
function checkSupplierRateLimit(ip) {
  const now = Date.now();
  const win = 15 * 60 * 1000;
  const rec = supplierLoginAttempts.get(ip) || { count: 0, resetAt: now + win };
  if (now > rec.resetAt) {
    rec.count = 0;
    rec.resetAt = now + win;
  }
  if (rec.count >= 8) return false;
  rec.count += 1;
  supplierLoginAttempts.set(ip, rec);
  return true;
}

function resolveOrderItemImage(item, catalogProducts = []) {
  const prod = catalogProducts.find((p) => p.id === item.id);
  if (prod) {
    if (prod.colorImages && item.color) {
      const mk = Object.keys(prod.colorImages).find(
        (k) => k.toLowerCase() === String(item.color || '').trim().toLowerCase()
      );
      if (mk && prod.colorImages[mk]) return prod.colorImages[mk];
    }
    if (prod.image) return prod.image;
  }
  if (item.image) return item.image;
  if (item.id) return `/api/products?productImg=${encodeURIComponent(item.id)}`;
  return '';
}

function extractId(req, body) {
  if (body && body.id) return String(body.id).trim();
  if (body && body.orderId) return String(body.orderId).trim();
  if (req.query && req.query.id) return String(req.query.id).trim();
  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const paramId = parsed.searchParams.get('id');
      if (paramId) return String(paramId).trim();
    } catch (e) {}
  }
  return null;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token, x-supplier-token');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  let parsedBody = req.body;
  if (typeof parsedBody === 'string') {
    try { parsedBody = JSON.parse(parsedBody); } catch (e) { parsedBody = {}; }
  }
  parsedBody = parsedBody || {};

  let portalParam = '';
  try {
    const u = new URL(req.url || '', 'http://localhost');
    portalParam = u.searchParams.get('portal') || '';
  } catch (e) {}

  // =========================================================================
  // PORTAIL FOURNISSEUR ISOLÉ & SÉCURISÉ (ZÉRO DONNÉE DE VENTE OU MARGE)
  // =========================================================================
  if (req.method === 'POST' && parsedBody.action === 'supplier_login') {
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    if (!checkSupplierRateLimit(ip)) {
      return res.status(429).json({
        success: false,
        error: 'Too many attempts. Please try again in 15 minutes.'
      });
    }
    const settings = await getSettings();
    const ok = verifySupplierPassword(parsedBody.password, settings.supplierPortalPassword || '');
    if (!ok) {
      return res.status(401).json({ success: false, error: 'Invalid supplier password.' });
    }
    supplierLoginAttempts.delete(ip);
    const token = generateToken({ username: 'supplier', displayName: settings.supplierName || 'Supplier', role: 'Supplier' }, 7);
    return res.status(200).json({
      success: true,
      token,
      supplierName: settings.supplierName || 'Supplier'
    });
  }

  if (portalParam === 'supplier' || (req.method === 'POST' && parsedBody.action === 'supplier_set_tracking')) {
    const supplier = requireSupplier(req);
    if (!supplier) {
      return res.status(401).json({ success: false, error: 'Unauthorized. Please log in to Supplier Portal.' });
    }

    try {
      const [ordersList, catalogProducts, settings] = await Promise.all([
        getOrders({ bypassCache: true }),
        getProducts().catch(() => []),
        getSettings().catch(() => ({}))
      ]);
      const safeOrders = Array.isArray(ordersList) ? ordersList : [];

      if (req.method === 'GET') {
        const sorted = [...safeOrders]
          .filter((o) => o && o.status !== 'annule')
          .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

        let toShipCount = 0;
        let unpaidTotal = 0;
        let paidTotal = 0;

        const isDoudouneItem = (it) => {
          const prod = catalogProducts.find((p) => p.id === it.id);
          const cat = String(prod?.category || '').toLowerCase();
          const sheetCat = String(prod?.sheetCategory || '').toLowerCase();
          const name = String(it?.name || prod?.name || '').toLowerCase();
          return cat === 'doudounes' || /doudoune|puffer/.test(sheetCat) || /doudoune|puffer/.test(name);
        };

        const sizeUpOne = (rawSize = '') => {
          const s = String(rawSize || '').trim().toUpperCase();
          const map = {
            'XXS': 'XS',
            'XS': 'S',
            'S': 'M',
            'M': 'L',
            'L': 'XL',
            'XL': 'XXL',
            'XXL': 'XXXL',
            '2XL': '3XL',
            '3XL': '4XL'
          };
          return map[s] || String(rawSize || '').trim();
        };

        // Whitelist fournisseur : toutes les infos client & livraison (y compris email), sans prix de vente ni marge
        const supplierOrders = sorted.map((o) => {
          const items = (o.items || []).map((it) => {
            const unitCost = Number(it.costPrice) > 0
              ? Number(it.costPrice)
              : (Number(o.supplierCost) > 0 && (o.items || []).length === 1
                ? Math.round((Number(o.supplierCost) / Math.max(1, Number(it.quantity) || 1)) * 100) / 100
                : 0);
            const rawSize = String(it.size || '').trim();
            const isPuffer = isDoudouneItem(it);
            const supplierSize = isPuffer && rawSize ? sizeUpOne(rawSize) : rawSize;
            const sizeAdjustedUp = Boolean(isPuffer && supplierSize && supplierSize !== rawSize);
            return {
              id: it.id || '',
              brand: it.brand || '',
              name: it.name || 'Item',
              color: it.color || 'Standard',
              size: supplierSize,
              originalSize: rawSize,
              sizeAdjustedUp,
              option: it.option || '',
              quantity: Number(it.quantity) || 1,
              unitCost,
              image: resolveOrderItemImage(it, catalogProducts)
            };
          });

          const computedCost = Number(o.supplierCost) > 0
            ? Number(o.supplierCost)
            : Math.round(items.reduce((s, it) => s + (it.unitCost * it.quantity), 0) * 100) / 100;

          const isShipped = Boolean(o.trackingNumber) || o.status === 'expedie' || o.status === 'livre';
          if (!isShipped) toShipCount += 1;
          if (o.supplierPaid) paidTotal += computedCost;
          else unpaidTotal += computedCost;

          return {
            id: o.id,
            createdAt: o.createdAt,
            customerName: o.customerName || '',
            customerEmail: o.customerEmail || '',
            customerPhone: o.customerPhone || '',
            customerAddress: o.customerAddress || '',
            customerAddressDetails: o.customerAddressDetails || null,
            items,
            supplierCost: Math.round(computedCost * 100) / 100,
            supplierPaid: Boolean(o.supplierPaid),
            supplierPaidAt: o.supplierPaidAt || '',
            westernUnionMtcn: o.westernUnionMtcn || '',
            status: o.status || 'en_preparation',
            trackingNumber: o.trackingNumber || '',
            carrier: o.carrier || '',
            shippedAt: o.shippedAt || ''
          };
        });

        return res.status(200).json({
          success: true,
          supplierName: settings.supplierName || 'Supplier',
          stats: {
            totalOrders: supplierOrders.length,
            toShipCount,
            unpaidTotal: Math.round(unpaidTotal * 100) / 100,
            paidTotal: Math.round(paidTotal * 100) / 100
          },
          orders: supplierOrders
        });
      }

      if (req.method === 'POST' && parsedBody.action === 'supplier_set_tracking') {
        const orderId = String(parsedBody.orderId || '').trim();
        const trackingNumber = String(parsedBody.trackingNumber || '').trim().slice(0, 100);
        const carrier = String(parsedBody.carrier || 'Colissimo').trim().slice(0, 50);

        if (!orderId || !trackingNumber) {
          return res.status(400).json({ success: false, error: 'Order ID and Tracking Number are required.' });
        }

        const idx = safeOrders.findIndex((o) => o.id === orderId);
        if (idx === -1) {
          return res.status(404).json({ success: false, error: 'Order not found.' });
        }

        const target = safeOrders[idx];
        target.trackingNumber = trackingNumber;
        target.carrier = carrier;
        target.supplierOrdered = true;
        if (!target.supplierOrderedAt) target.supplierOrderedAt = new Date().toISOString();
        if (target.status !== 'livre') {
          target.status = 'expedie';
          target.statusLabel = 'Expédiée';
        }
        target.shippedAt = new Date().toISOString();
        target.updatedAt = new Date().toISOString();
        target.updatedBy = 'Supplier Portal';

        await saveOrders(safeOrders, 'Supplier Portal');

        // Notifier automatiquement le client (Email + WhatsApp si configuré)
        try {
          if (target.customerEmail) {
            const html = generateShippingEmailHtml(target);
            await sendEmailNotification({
              to: target.customerEmail,
              subject: `Votre commande ${target.id} a été expédiée — ELS.SHOP`,
              html
            });
          }
          await sendTrackingMessageToCustomer(target, settings);
        } catch (notifyErr) {
          console.error('Supplier tracking notify error:', notifyErr);
        }

        return res.status(200).json({
          success: true,
          message: `Tracking saved for ${orderId} & customer notified.`
        });
      }

      return res.status(405).json({ success: false, error: 'Method not allowed' });
    } catch (supErr) {
      console.error('Supplier portal error:', supErr);
      return res.status(500).json({ success: false, error: 'Server error' });
    }
  }

  const admin = requireAdmin(req);
  if (!admin) {
    return res.status(401).json({
      success: false,
      error: 'Accès non autorisé. Veuillez vous connecter avec votre compte Eliott ou Ilies.'
    });
  }

  try {
    let orders = await getOrders({ bypassCache: req.method !== 'GET' });
    if (!Array.isArray(orders)) {
      orders = [];
    }

    let body = parsedBody;

    // -------------------------------------------------------------
    // GET: Liste de toutes les commandes + stats + settings
    // -------------------------------------------------------------
    if (req.method === 'GET') {
      const settings = await getSettings();
      orders.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

      const productStats = {};
      const sizeStats = {};
      const colorStats = {};
      const brandStats = {};
      const channelStats = {
        'Boutique Web (Stripe)': 0,
        'Vente Directe': 0
      };

      let totalSoldUnits = 0;
      let validOrdersCount = 0;
      let totalSalesRevenue = 0;
      let totalSupplierCost = 0;
      let totalWesternUnionFees = 0;
      let totalStripeFees = 0;
      let eliottAdvancedWU = 0;
      let iliesAdvancedWU = 0;

      const todoCounts = {
        toOrderSupplier: 0,
        toPayWU: 0,
        toShip: 0
      };

      orders.forEach(o => {
        if (o.status === 'annule') return;
        validOrdersCount++;
        const rev = parseFloat(o.total || 0) || 0;
        totalSalesRevenue += rev;

        const itemsCost = (o.items || []).reduce((acc, it) => acc + ((parseFloat(it.costPrice) || 0) * (parseInt(it.quantity, 10) || 1)), 0);
        const suppCost = o.supplierCost !== undefined && o.supplierCost !== null ? (parseFloat(o.supplierCost) || 0) : itemsCost;
        const wuFee = parseFloat(o.westernUnionFee || 0) || 0;
        const isStripe = (o.paymentMethod || '').toLowerCase().includes('stripe') || (o.createdBy || '').toLowerCase().includes('web');
        const stFee = o.stripeFee !== undefined && o.stripeFee !== null
          ? (parseFloat(o.stripeFee) || 0)
          : (isStripe && rev > 0 ? Math.round(((rev * 0.015) + 0.25) * 100) / 100 : 0);

        totalSupplierCost += suppCost;
        totalWesternUnionFees += wuFee;
        totalStripeFees += stFee;

        if (o.supplierPaid) {
          const payer = String(o.supplierPaidBy || '').toLowerCase();
          if (payer.includes('eliott')) eliottAdvancedWU += (suppCost + wuFee);
          else if (payer.includes('ilies')) iliesAdvancedWU += (suppCost + wuFee);
        }

        if (o.status !== 'livre') {
          if (!o.supplierOrdered) todoCounts.toOrderSupplier++;
          if (!o.supplierPaid) todoCounts.toPayWU++;
          if (!o.trackingNumber) todoCounts.toShip++;
        }

        const channel = isStripe ? 'Boutique Web (Stripe)' : 'Vente Directe';
        channelStats[channel] = (channelStats[channel] || 0) + 1;

        (o.items || []).forEach(it => {
          const qty = parseInt(it.quantity, 10) || 1;
          totalSoldUnits += qty;

          const prodKey = `${it.brand || 'ELS'} - ${it.name}`;
          if (!productStats[prodKey]) {
            productStats[prodKey] = {
              name: it.name,
              brand: it.brand || 'ELS',
              units: 0,
              revenue: 0
            };
          }
          productStats[prodKey].units += qty;
          productStats[prodKey].revenue += (parseFloat(it.price || 0) * qty);

          const sz = (it.size || 'M').toUpperCase();
          sizeStats[sz] = (sizeStats[sz] || 0) + qty;

          if (it.color) {
            const clr = it.color.trim();
            colorStats[clr] = (colorStats[clr] || 0) + qty;
          }

          const br = (it.brand || 'ELS').trim();
          brandStats[br] = (brandStats[br] || 0) + qty;
        });
      });

      const topProducts = Object.values(productStats).sort((a, b) => b.units - a.units);
      const topSizes = Object.entries(sizeStats)
        .map(([size, count]) => ({ size, count }))
        .sort((a, b) => b.count - a.count);
      const topColors = Object.entries(colorStats)
        .map(([color, count]) => ({ color, count }))
        .sort((a, b) => b.count - a.count);
      const topBrands = Object.entries(brandStats)
        .map(([brand, count]) => ({ brand, count }))
        .sort((a, b) => b.count - a.count);

      const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
      const netProfit = round2(totalSalesRevenue - totalSupplierCost - totalWesternUnionFees - totalStripeFees);
      const netMarginPercent = totalSalesRevenue > 0 ? Math.round((netProfit / totalSalesRevenue) * 1000) / 10 : 0;

      const stats = {
        totalOrders: orders.length,
        validOrdersCount,
        pendingCount: orders.filter(o => o.status === 'en_attente' || o.status === 'en_preparation').length,
        shippedCount: orders.filter(o => o.status === 'expedie').length,
        deliveredCount: orders.filter(o => o.status === 'livre').length,
        canceledCount: orders.filter(o => o.status === 'annule').length,
        totalSalesRevenue: round2(totalSalesRevenue),
        totalSupplierCost: round2(totalSupplierCost),
        totalWesternUnionFees: round2(totalWesternUnionFees),
        totalStripeFees: round2(totalStripeFees),
        netProfit,
        netMarginPercent,
        perPartnerProfit: round2(netProfit / 2),
        eliottAdvancedWU: round2(eliottAdvancedWU),
        iliesAdvancedWU: round2(iliesAdvancedWU),
        todoCounts,
        averageOrderValue: validOrdersCount > 0 ? round2(totalSalesRevenue / validOrdersCount) : 0,
        totalSoldUnits,
        topProducts,
        topSizes,
        topColors,
        topBrands,
        channelStats
      };

      return res.status(200).json({
        success: true,
        count: orders.length,
        stats,
        settings,
        vapidPublicKey: VAPID_PUBLIC_KEY,
        orders
      });
    }

    // -------------------------------------------------------------
    // POST: Actions spéciales (save_settings, fetch_whatsapp_groups, send_group_ticket) ou Création commande
    // -------------------------------------------------------------
    if (req.method === 'POST') {
      const action = body?.action || '';

      // Action 1a: Vérifier l'état de connexion WhatsApp ou récupérer le QR Code directement dans l'Admin
      if (action === 'get_whatsapp_qr') {
        const instanceId = String(body.greenApiInstanceId || '').trim();
        const apiToken = String(body.greenApiToken || '').trim();
        const apiHost = String(body.greenApiHost || 'https://api.green-api.com').trim().replace(/\/$/, '');

        if (!instanceId || !apiToken) {
          return res.status(400).json({
            success: false,
            error: 'Veuillez renseigner votre idInstance et apiTokenInstance.'
          });
        }

        try {
          const stateResp = await fetch(`${apiHost}/waInstance${instanceId}/getStateInstance/${apiToken}`);
          const stateData = await stateResp.json().catch(() => ({}));
          if (stateData && stateData.stateInstance === 'authorized') {
            return res.status(200).json({
              success: true,
              stateInstance: 'authorized',
              message: 'Votre compte WhatsApp est déjà connecté et actif 24h/24 !'
            });
          }

          const qrResp = await fetch(`${apiHost}/waInstance${instanceId}/qr/${apiToken}`);
          const qrData = await qrResp.json().catch(() => ({}));
          return res.status(200).json({
            success: true,
            stateInstance: stateData.stateInstance || 'notAuthorized',
            qrType: qrData.type || '',
            qrMessage: qrData.message || ''
          });
        } catch (err) {
          return res.status(500).json({
            success: false,
            error: 'Erreur lors de la récupération du QR Code : ' + err.message
          });
        }
      }

      // Action 1b: Obtenir un code d'appairage à 8 caractères sur iPhone (sans scanner de QR Code)
      if (action === 'get_whatsapp_pairing_code') {
        const instanceId = String(body.greenApiInstanceId || '').trim();
        const apiToken = String(body.greenApiToken || '').trim();
        const apiHost = String(body.greenApiHost || 'https://api.green-api.com').trim().replace(/\/$/, '');
        let rawPhone = String(body.phoneNumber || '').replace(/\D/g, '');
        if (rawPhone.startsWith('0') && rawPhone.length === 10) {
          rawPhone = '33' + rawPhone.substring(1);
        }

        if (!instanceId || !apiToken || rawPhone.length < 9) {
          return res.status(400).json({
            success: false,
            error: 'Veuillez renseigner idInstance, apiTokenInstance et votre numéro de téléphone mobile.'
          });
        }

        try {
          const codeResp = await fetch(`${apiHost}/waInstance${instanceId}/getAuthorizationCode/${apiToken}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: Number(rawPhone) })
          });
          const codeData = await codeResp.json().catch(() => ({}));
          if (codeData && codeData.code) {
            return res.status(200).json({
              success: true,
              code: codeData.code,
              phoneNumber: rawPhone
            });
          }
          return res.status(400).json({
            success: false,
            error: codeData.message || 'Impossible de générer le code d\'appairage. Vérifiez que l\'instance n\'est pas déjà connectée.'
          });
        } catch (err) {
          return res.status(500).json({
            success: false,
            error: 'Erreur code d\'appairage WhatsApp : ' + err.message
          });
        }
      }

      // Action 1: Lister automatiquement les groupes WhatsApp depuis Green-API
      if (action === 'fetch_whatsapp_groups') {
        const instanceId = String(body.greenApiInstanceId || '').trim();
        const apiToken = String(body.greenApiToken || '').trim();
        const apiHost = String(body.greenApiHost || 'https://api.green-api.com').trim().replace(/\/$/, '');

        if (!instanceId || !apiToken) {
          return res.status(400).json({
            success: false,
            error: 'Veuillez renseigner votre idInstance et apiTokenInstance Green-API.'
          });
        }

        try {
          const contactsUrl = `${apiHost}/waInstance${instanceId}/getContacts/${apiToken}`;
          const resp = await fetch(contactsUrl);
          if (!resp.ok) {
            return res.status(400).json({
              success: false,
              error: `Impossible de récupérer les groupes Green-API (Code ${resp.status}). Vérifiez que votre instance est bien connectée par QR Code.`
            });
          }
          const contacts = await resp.json();
          const groups = (Array.isArray(contacts) ? contacts : [])
            .filter(c => c && c.id && String(c.id).endsWith('@g.us'))
            .map(g => ({
              id: g.id,
              name: g.name || g.contactName || g.id
            }));

          return res.status(200).json({
            success: true,
            groups
          });
        } catch (err) {
          return res.status(500).json({
            success: false,
            error: 'Erreur de connexion à Green-API : ' + err.message
          });
        }
      }

      // Action 2: Sauvegarder la configuration Groupe WhatsApp & SMS Automatique
      if (action === 'save_settings') {
        const saved = await saveSettings(body.settings || {}, admin.displayName || admin.username);
        let testResult = null;
        if (body.sendTest) {
          const sampleOrder = {
            id: 'ELS-TEST-' + Math.floor(1000 + Math.random() * 9000),
            customerName: 'Client Test ELS',
            customerPhone: '06 12 34 56 78',
            customerAddress: '15 Avenue des Champs-Élysées, 75008 Paris',
            customerEmail: 'client.test@gmail.com',
            paymentMethod: 'Stripe (CB / Apple Pay / Google Pay)',
            paymentVerified: true,
            stripePaymentIntentId: 'pi_test_99281',
            shippingCost: 4.90,
            total: 124.90,
            items: [{ id: 'els-001', brand: 'Corteiz', name: 'Alcatraz Pullover Hoodie (Test Ticket)', size: 'M', color: 'Triple Black', price: 120, quantity: 1 }],
            createdAt: new Date().toISOString()
          };
          testResult = await sendWhatsAppGroupOrderTicket(sampleOrder, saved.settings);
        }
        return res.status(200).json({
          success: true,
          message: 'Configuration WhatsApp Groupe & SMS enregistrée avec succès.',
          settings: saved.settings,
          testResult
        });
      }

      // Action 2b: Enregistrer le recadrage visuel d'une photo produit (mis à jour en direct sur le site)
      if (action === 'save_image_crop') {
        const productId = String(body.productId || '').trim();
        if (!productId) {
          return res.status(400).json({ success: false, error: 'productId requis.' });
        }
        const currentSettings = await getSettings();
        const imageCrops = { ...(currentSettings.imageCrops || {}) };
        if (body.reset) {
          delete imageCrops[productId];
        } else {
          const zoom = Math.min(3, Math.max(0.5, Number(body.zoom) || 1));
          const x = Math.min(60, Math.max(-60, Number(body.x) || 0));
          const y = Math.min(60, Math.max(-60, Number(body.y) || 0));
          const fit = body.fit === 'cover' ? 'cover' : 'contain';
          imageCrops[productId] = {
            zoom: Math.round(zoom * 100) / 100,
            x: Math.round(x * 10) / 10,
            y: Math.round(y * 10) / 10,
            fit
          };
        }
        const saved = await saveSettings({ imageCrops }, admin.displayName || admin.username);
        return res.status(200).json({
          success: true,
          message: body.reset ? 'Recadrage réinitialisé.' : 'Recadrage enregistré et appliqué sur le site !',
          imageCrop: imageCrops[productId] || null,
          imageCrops: saved.settings.imageCrops || {}
        });
      }

      // Action 2c: Créer / modifier une Offre ou un Lot (Accueil + Panier + Stripe)
      if (action === 'save_offer') {
        const offerInput = body.offer || {};
        const title = String(offerInput.title || '').trim().slice(0, 120);
        if (!title) {
          return res.status(400).json({ success: false, error: 'Le titre de l\'offre est requis.' });
        }
        const currentSettings = await getSettings();
        const offers = Array.isArray(currentSettings.offers) ? [...currentSettings.offers] : [];
        const id = String(offerInput.id || '').trim() || ('offer-' + Date.now());
        const record = {
          id,
          title,
          subtitle: String(offerInput.subtitle || '').trim().slice(0, 220),
          badge: String(offerInput.badge || '').trim().slice(0, 32) || (offerInput.discountType === 'fixed' ? `-${Number(offerInput.discountValue) || 10} €` : `-${Number(offerInput.discountValue) || 15}%`),
          discountType: offerInput.discountType === 'fixed' ? 'fixed' : 'percent',
          discountValue: Math.max(1, Number(offerInput.discountValue) || 15),
          conditionType: ['bundle_categories', 'min_items', 'min_amount', 'all'].includes(offerInput.conditionType) ? offerInput.conditionType : 'all',
          bundleCatA: String(offerInput.bundleCatA || '').trim(),
          bundleCatB: String(offerInput.bundleCatB || '').trim(),
          minItems: Math.max(0, parseInt(offerInput.minItems, 10) || 0),
          minAmount: Math.max(0, Number(offerInput.minAmount) || 0),
          expiresAt: String(offerInput.expiresAt || '').trim(),
          accent: ['emerald', 'amber', 'violet', 'rose'].includes(offerInput.accent) ? offerInput.accent : 'emerald',
          active: offerInput.active !== false,
          createdAt: offerInput.createdAt || new Date().toISOString()
        };
        const idx = offers.findIndex((o) => o.id === id);
        if (idx >= 0) offers[idx] = record;
        else offers.unshift(record);
        const saved = await saveSettings({ offers }, admin.displayName || admin.username);
        return res.status(200).json({ success: true, message: 'Offre enregistrée et publiée !', offer: record, offers: saved.settings.offers || [] });
      }

      if (action === 'toggle_offer') {
        const offerId = String(body.offerId || '').trim();
        const currentSettings = await getSettings();
        const offers = (Array.isArray(currentSettings.offers) ? currentSettings.offers : []).map((o) =>
          o.id === offerId ? { ...o, active: !o.active } : o
        );
        const saved = await saveSettings({ offers }, admin.displayName || admin.username);
        return res.status(200).json({ success: true, message: 'Statut de l\'offre mis à jour.', offers: saved.settings.offers || [] });
      }

      if (action === 'delete_offer') {
        const offerId = String(body.offerId || '').trim();
        const currentSettings = await getSettings();
        const offers = (Array.isArray(currentSettings.offers) ? currentSettings.offers : []).filter((o) => o.id !== offerId);
        const saved = await saveSettings({ offers }, admin.displayName || admin.username);
        return res.status(200).json({ success: true, message: 'Offre supprimée.', offers: saved.settings.offers || [] });
      }

      // Action 2d: Créer / modifier / activer / supprimer un Code Promo
      if (action === 'save_promo') {
        const promoInput = body.promo || {};
        const code = String(promoInput.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
        if (!code || code.length < 2) {
          return res.status(400).json({ success: false, error: 'Code promo invalide (minimum 2 caractères).' });
        }
        const currentSettings = await getSettings();
        const promoCodes = Array.isArray(currentSettings.promoCodes) ? [...currentSettings.promoCodes] : [];
        const id = String(promoInput.id || '').trim() || ('promo-' + Date.now());
        const existingIdx = promoCodes.findIndex((p) => p.id === id || String(p.code || '').toUpperCase() === code);
        const prev = existingIdx >= 0 ? promoCodes[existingIdx] : null;
        const record = {
          id: prev ? prev.id : id,
          code,
          description: String(promoInput.description || '').trim().slice(0, 140),
          discountType: promoInput.discountType === 'fixed' ? 'fixed' : 'percent',
          discountValue: Math.max(1, Number(promoInput.discountValue) || 10),
          minAmount: Math.max(0, Number(promoInput.minAmount) || 0),
          minItems: Math.max(0, parseInt(promoInput.minItems, 10) || 0),
          maxUses: Math.max(0, parseInt(promoInput.maxUses, 10) || 0),
          usedCount: prev ? (Number(prev.usedCount) || 0) : 0,
          expiresAt: String(promoInput.expiresAt || '').trim(),
          combinable: promoInput.combinable !== false,
          active: promoInput.active !== false,
          createdAt: prev ? prev.createdAt : new Date().toISOString()
        };
        if (existingIdx >= 0) promoCodes[existingIdx] = record;
        else promoCodes.unshift(record);
        const saved = await saveSettings({ promoCodes }, admin.displayName || admin.username);
        return res.status(200).json({ success: true, message: `Code promo ${code} enregistré !`, promo: record, promoCodes: saved.settings.promoCodes || [] });
      }

      if (action === 'toggle_promo') {
        const promoId = String(body.promoId || '').trim();
        const currentSettings = await getSettings();
        const promoCodes = (Array.isArray(currentSettings.promoCodes) ? currentSettings.promoCodes : []).map((p) =>
          p.id === promoId ? { ...p, active: !p.active } : p
        );
        const saved = await saveSettings({ promoCodes }, admin.displayName || admin.username);
        return res.status(200).json({ success: true, message: 'Statut du code promo mis à jour.', promoCodes: saved.settings.promoCodes || [] });
      }

      if (action === 'delete_promo') {
        const promoId = String(body.promoId || '').trim();
        const currentSettings = await getSettings();
        const promoCodes = (Array.isArray(currentSettings.promoCodes) ? currentSettings.promoCodes : []).filter((p) => p.id !== promoId);
        const saved = await saveSettings({ promoCodes }, admin.displayName || admin.username);
        return res.status(200).json({ success: true, message: 'Code promo supprimé.', promoCodes: saved.settings.promoCodes || [] });
      }

      // Action 2e: Enregistrer l'abonnement Web Push PWA d'un téléphone Admin (iPhone / Android)
      if (action === 'save_push_subscription') {
        const sub = body.subscription;
        if (!sub || !sub.endpoint) {
          return res.status(400).json({ success: false, error: 'Abonnement push invalide.' });
        }
        const currentSettings = await getSettings();
        const existing = Array.isArray(currentSettings.pushSubscriptions) ? [...currentSettings.pushSubscriptions] : [];
        const filtered = existing.filter((s) => (s.subscription ? s.subscription.endpoint : s.endpoint) !== sub.endpoint);
        filtered.push({
          user: admin.displayName || admin.username,
          device: String(body.device || 'Mobile').slice(0, 80),
          createdAt: new Date().toISOString(),
          subscription: sub
        });
        await saveSettings({ pushSubscriptions: filtered }, admin.displayName || admin.username);
        return res.status(200).json({
          success: true,
          message: '🔔 Notifications push activées sur cet appareil !',
          count: filtered.length,
          vapidPublicKey: VAPID_PUBLIC_KEY
        });
      }

      // Action 2f: Envoyer une notification Push de test (uniquement à l'appareil / compte qui teste)
      if (action === 'test_push_notification') {
        const currentSettings = await getSettings();
        const subs = Array.isArray(currentSettings.pushSubscriptions) ? currentSettings.pushSubscriptions : [];
        if (subs.length === 0) {
          return res.status(400).json({ success: false, error: 'Aucun appareil abonné. Activez d\'abord les notifications.' });
        }
        const reqEndpoint = String(body.endpoint || '').trim();
        const adminName = String(admin.displayName || admin.username || '').toLowerCase();
        let targetSubs = reqEndpoint
          ? subs.filter((s) => (s.subscription ? s.subscription.endpoint : s.endpoint) === reqEndpoint)
          : [];
        if (targetSubs.length === 0) {
          targetSubs = subs.filter((s) => String(s.user || '').toLowerCase() === adminName);
        }
        if (targetSubs.length === 0) {
          return res.status(400).json({ success: false, error: 'Activez d\'abord les notifications sur cet appareil.' });
        }
        const result = await sendPushToSubscriptions(targetSubs, {
          title: '🛍️ Test ELS HQ — Notifications actives !',
          body: `Bonjour ${admin.displayName || admin.username}, vous recevrez 1 alerte ici à chaque nouvelle commande.`,
          url: '/els-hq-vault',
          tag: 'els-test-' + Date.now()
        });
        if (result.expiredEndpoints.length > 0) {
          const alive = subs.filter((s) => !result.expiredEndpoints.includes(s.subscription ? s.subscription.endpoint : s.endpoint));
          await saveSettings({ pushSubscriptions: alive }, 'Push Cleanup');
        }
        return res.status(200).json({
          success: result.sent > 0,
          message: result.sent > 0 ? '🔔 Notification test envoyée sur votre appareil !' : 'Échec de l\'envoi push.',
          sent: result.sent
        });
      }

      // Action 3: Envoyer / Renvoyer un Ticket de commande sur le Groupe WhatsApp
      if (action === 'send_group_ticket') {
        const orderId = body.orderId;
        const targetOrder = orders.find(o => o.id === orderId);
        if (!targetOrder) {
          return res.status(404).json({ success: false, error: 'Commande introuvable.' });
        }
        const settings = await getSettings();
        const ticketRes = await sendWhatsAppGroupOrderTicket(targetOrder, settings);
        return res.status(200).json({
          success: true,
          ...ticketRes
        });
      }

      // Action 4: Paiement groupé Western Union d'un lot de commandes en 1 clic
      if (action === 'batch_pay_wu') {
        const orderIds = Array.isArray(body.orderIds) ? body.orderIds.map((x) => String(x).trim()).filter(Boolean) : [];
        if (orderIds.length === 0) {
          return res.status(400).json({ success: false, error: 'Sélectionnez au moins une commande à payer.' });
        }

        const paidBy = String(body.paidBy || admin.displayName || admin.username).trim();
        const totalWuFee = Math.max(0, parseFloat(body.totalWuFee) || 0);
        const mtcn = String(body.mtcn || '').trim().toUpperCase();
        const perOrderCosts = (body.perOrderCosts && typeof body.perOrderCosts === 'object') ? body.perOrderCosts : {};
        const perOrderWuFee = Math.round((totalWuFee / orderIds.length) * 100) / 100;
        const nowIso = new Date().toISOString();

        let updatedCount = 0;
        orders.forEach((o) => {
          if (orderIds.includes(o.id)) {
            if (perOrderCosts[o.id] !== undefined && perOrderCosts[o.id] !== '') {
              o.supplierCost = Math.max(0, parseFloat(perOrderCosts[o.id]) || 0);
            }
            o.supplierOrdered = true;
            if (!o.supplierOrderedAt) o.supplierOrderedAt = nowIso;
            if (!o.supplierOrderedBy) o.supplierOrderedBy = paidBy;
            o.supplierPaid = true;
            o.supplierPaidAt = nowIso;
            o.supplierPaidBy = paidBy;
            o.westernUnionFee = perOrderWuFee;
            if (mtcn) o.westernUnionMtcn = mtcn;
            o.updatedAt = nowIso;
            o.updatedBy = admin.displayName;
            updatedCount++;
          }
        });

        await saveOrders(orders, `${admin.displayName} (Lot Western Union ${updatedCount} cmd)`);

        return res.status(200).json({
          success: true,
          updatedCount,
          message: `${updatedCount} commande${updatedCount > 1 ? 's marquées' : ' marquée'} payée${updatedCount > 1 ? 's' : ''} via Western Union (${paidBy}).`
        });
      }

      // Création d'une commande depuis l'Admin
      const {
        customerName,
        customerEmail,
        customerPhone,
        customerAddress,
        items,
        total,
        supplierCost,
        westernUnionFee = 0,
        paymentMethod = 'Stripe (CB / Apple Pay / Google Pay)',
        notes = '',
        status = 'en_preparation',
        trackingNumber = '',
        carrier = 'Colissimo',
        deductStock = true
      } = body || {};

      if (!items || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'La commande doit comporter au moins un article.'
        });
      }

      const orderId = 'ELS-CMD-' + Math.floor(1000 + Math.random() * 9000);

      const statusLabels = {
        'en_attente': 'En attente',
        'en_preparation': 'En préparation',
        'expedie': 'Expédiée',
        'livre': 'Livrée',
        'annule': 'Annulée'
      };

      const computedTotal = parseFloat(total) || items.reduce((acc, it) => acc + (parseFloat(it.price || 0) * (parseInt(it.quantity, 10) || 1)), 0);
      const computedCost = supplierCost !== undefined && supplierCost !== ''
        ? (parseFloat(supplierCost) || 0)
        : items.reduce((acc, it) => acc + ((parseFloat(it.costPrice || 0)) * (parseInt(it.quantity, 10) || 1)), 0);

      const newOrder = {
        id: orderId,
        customerName: (customerName || 'Client').trim(),
        customerEmail: (customerEmail || '').trim().toLowerCase(),
        customerPhone: (customerPhone || '').trim(),
        customerAddress: (customerAddress || 'Adresse non renseignée').trim(),
        items: items.map(it => ({
          id: it.id || '',
          name: it.name || 'Article',
          brand: it.brand || '',
          color: it.color || 'Standard',
          size: it.size || 'M',
          price: parseFloat(it.price) || 0,
          costPrice: it.costPrice !== undefined ? (parseFloat(it.costPrice) || 0) : undefined,
          quantity: parseInt(it.quantity, 10) || 1
        })),
        shippingCost: 4.90,
        total: computedTotal,
        supplierCost: Math.round(computedCost * 100) / 100,
        westernUnionFee: Math.max(0, parseFloat(westernUnionFee) || 0),
        stripeFee: paymentMethod.toLowerCase().includes('stripe') ? Math.round(((computedTotal * 0.015) + 0.25) * 100) / 100 : 0,
        supplierOrdered: false,
        supplierOrderedAt: '',
        supplierOrderedBy: '',
        supplierPaid: false,
        supplierPaidAt: '',
        supplierPaidBy: '',
        westernUnionMtcn: '',
        paymentMethod,
        paymentVerified: true,
        status,
        statusLabel: statusLabels[status] || 'En préparation',
        trackingNumber: (trackingNumber || '').trim(),
        carrier: (carrier || 'Colissimo').trim(),
        notes: (notes || '').trim(),
        createdAt: new Date().toISOString(),
        createdBy: admin.displayName || admin.username
      };

      orders.unshift(newOrder);
      await saveOrders(orders, admin.displayName);

      if (deductStock) {
        try {
          const products = await getProducts();
          let stockUpdated = false;
          for (const item of newOrder.items) {
            const product = products.find(p => p.id === item.id || (p.name.toLowerCase() === item.name.toLowerCase() && p.brand.toLowerCase() === item.brand.toLowerCase()));
            if (product && !product.unlimitedStock && product.stock && product.stock[item.size] !== undefined) {
              const currentStock = parseInt(product.stock[item.size], 10) || 0;
              product.stock[item.size] = Math.max(0, currentStock - (item.quantity || 1));
              stockUpdated = true;
            }
          }
          if (stockUpdated) {
            await saveProducts(products, `${admin.displayName} (Déduction Stock ${orderId})`);
          }
        } catch (stockErr) {
          console.error('Erreur déduction stock:', stockErr);
        }
      }

      // Envoyer également le ticket sur le groupe WhatsApp si configuré
      try {
        const settings = await getSettings();
        await sendWhatsAppGroupOrderTicket(newOrder, settings);
      } catch (e) {}

      return res.status(201).json({
        success: true,
        message: `Commande ${orderId} créée avec succès.`,
        order: newOrder
      });
    }

    // -------------------------------------------------------------
    // PUT / PATCH: MODIFIER UNE COMMANDE / PIPELINE FOURNISSEUR & WU / SUIVI
    // Dès qu'un numéro de suivi est ajouté -> Envoi automatique au téléphone de la commande !
    // -------------------------------------------------------------
    if (req.method === 'PUT' || req.method === 'PATCH') {
      const id = extractId(req, body);
      if (!id) {
        return res.status(400).json({ success: false, error: 'Identifiant de commande manquant.' });
      }

      const orderIndex = orders.findIndex(o => o.id === id);
      if (orderIndex === -1) {
        return res.status(404).json({ success: false, error: `Commande ${id} introuvable.` });
      }

      const statusLabels = {
        'en_attente': 'En attente',
        'en_preparation': 'En préparation',
        'expedie': 'Expédiée',
        'livre': 'Livrée',
        'annule': 'Annulée'
      };

      const order = orders[orderIndex];
      const previousTracking = (order.trackingNumber || '').trim();

      if (body.customerName !== undefined) order.customerName = String(body.customerName).trim();
      if (body.customerEmail !== undefined) order.customerEmail = String(body.customerEmail).trim().toLowerCase();
      if (body.customerPhone !== undefined) order.customerPhone = String(body.customerPhone).trim();
      if (body.customerAddressDetails && typeof body.customerAddressDetails === 'object') {
        const d = body.customerAddressDetails;
        const prev = order.customerAddressDetails || {};
        order.customerAddressDetails = {
          street: d.street !== undefined ? String(d.street).trim() : (prev.street || ''),
          complement: d.complement !== undefined ? String(d.complement).trim() : (prev.complement || ''),
          postalCode: d.postalCode !== undefined ? String(d.postalCode).trim() : (prev.postalCode || ''),
          city: d.city !== undefined ? String(d.city).trim() : (prev.city || ''),
          department: d.department !== undefined ? String(d.department).trim() : (prev.department || ''),
          country: d.country !== undefined ? String(d.country).trim() : (prev.country || 'France')
        };
        const rebuilt = [
          order.customerAddressDetails.street,
          order.customerAddressDetails.complement ? `(${order.customerAddressDetails.complement})` : '',
          `${order.customerAddressDetails.postalCode} ${order.customerAddressDetails.city}`.trim(),
          order.customerAddressDetails.department,
          order.customerAddressDetails.country
        ].filter(Boolean).join(', ');
        if (rebuilt) order.customerAddress = rebuilt;
      }
      if (body.customerAddress !== undefined && !body.customerAddressDetails) {
        order.customerAddress = String(body.customerAddress).trim();
      }
      if (body.total !== undefined) order.total = parseFloat(body.total) || order.total;
      if (body.paymentMethod !== undefined) order.paymentMethod = String(body.paymentMethod).trim();
      if (body.carrier !== undefined) order.carrier = String(body.carrier).trim();
      if (body.trackingNumber !== undefined) order.trackingNumber = String(body.trackingNumber).trim();
      if (body.notes !== undefined) order.notes = String(body.notes).trim();

      // Champs workflow Fournisseur & Western Union & Comptabilité
      if (body.supplierCost !== undefined && body.supplierCost !== '') {
        order.supplierCost = Math.max(0, parseFloat(body.supplierCost) || 0);
      }
      if (body.westernUnionFee !== undefined && body.westernUnionFee !== '') {
        order.westernUnionFee = Math.max(0, parseFloat(body.westernUnionFee) || 0);
      }
      if (body.stripeFee !== undefined && body.stripeFee !== '') {
        order.stripeFee = Math.max(0, parseFloat(body.stripeFee) || 0);
      }
      if (body.westernUnionMtcn !== undefined) {
        order.westernUnionMtcn = String(body.westernUnionMtcn).trim().toUpperCase();
      }
      if (body.supplierOrdered !== undefined) {
        order.supplierOrdered = Boolean(body.supplierOrdered);
        if (order.supplierOrdered) {
          order.supplierOrderedAt = order.supplierOrderedAt || new Date().toISOString();
          order.supplierOrderedBy = String(body.supplierOrderedBy || order.supplierOrderedBy || admin.displayName).trim();
        } else {
          order.supplierOrderedAt = '';
          order.supplierOrderedBy = '';
        }
      }
      if (body.supplierPaid !== undefined) {
        order.supplierPaid = Boolean(body.supplierPaid);
        if (order.supplierPaid) {
          order.supplierPaidAt = order.supplierPaidAt || new Date().toISOString();
          order.supplierPaidBy = String(body.supplierPaidBy || order.supplierPaidBy || admin.displayName).trim();
          order.supplierOrdered = true;
          order.supplierOrderedAt = order.supplierOrderedAt || new Date().toISOString();
          order.supplierOrderedBy = order.supplierOrderedBy || order.supplierPaidBy;
        } else {
          order.supplierPaidAt = '';
          order.supplierPaidBy = '';
        }
      } else if (body.supplierPaidBy !== undefined) {
        order.supplierPaidBy = String(body.supplierPaidBy).trim();
      }

      const newTracking = (order.trackingNumber || '').trim();
      const trackingJustSetOrChanged = Boolean(newTracking && (newTracking !== previousTracking || body.sendTrackingMessage === true));

      // Si un numéro de suivi vient d'être mis, on passe automatiquement la commande en "Expédiée"
      if (trackingJustSetOrChanged && (!body.status || body.status === 'en_preparation' || body.status === 'en_attente')) {
        order.status = 'expedie';
        order.statusLabel = 'Expédiée';
      } else if (body.status !== undefined) {
        order.status = body.status;
        order.statusLabel = statusLabels[body.status] || body.status;
      }

      if (body.items && Array.isArray(body.items)) {
        order.items = body.items.map(it => {
          const itemObj = {
            id: it.id || '',
            name: String(it.name || 'Article').trim(),
            brand: String(it.brand || '').trim(),
            color: String(it.color || 'Standard').trim(),
            size: String(it.size || 'M').trim(),
            price: parseFloat(it.price) || 0,
            quantity: Math.max(1, parseInt(it.quantity, 10) || 1)
          };
          if (it.option !== undefined && String(it.option).trim()) {
            itemObj.option = String(it.option).trim();
          }
          if (it.costPrice !== undefined && it.costPrice !== '' && it.costPrice !== null) {
            itemObj.costPrice = Math.max(0, parseFloat(it.costPrice) || 0);
          }
          if (it.image) {
            itemObj.image = String(it.image).trim();
          }
          return itemObj;
        });
      }

      // ENVOI AUTOMATIQUE DU NUMÉRO DE SUIVI PAR MESSAGE AU NUMÉRO DE TÉLÉPHONE DE LA COMMANDE
      let trackingDispatch = null;
      if (trackingJustSetOrChanged) {
        try {
          const settings = await getSettings();
          trackingDispatch = await sendTrackingMessageToCustomer(order, settings);
          order.trackingSentAt = new Date().toISOString();
          order.trackingSentTo = order.customerPhone || '';
        } catch (err) {
          console.error('Erreur envoi automatique suivi client:', err);
        }

        // Envoi en parallèle par email si le client avait laissé son email
        if (order.customerEmail) {
          try {
            const emailHtml = generateShippingEmailHtml(order);
            sendEmailNotification({
              to: order.customerEmail,
              subject: `Votre numéro de suivi pour la commande ${order.id} — ELS.SHOP`,
              html: emailHtml
            }).catch(() => {});
          } catch (e) {}
        }
      }

      order.updatedAt = new Date().toISOString();
      order.updatedBy = admin.displayName;

      await saveOrders(orders, admin.displayName);

      return res.status(200).json({
        success: true,
        message: trackingJustSetOrChanged
          ? `Numéro de suivi enregistré et envoyé au ${order.customerPhone || 'client'} !`
          : `Commande ${id} modifiée avec succès.`,
        order: orders[orderIndex],
        trackingDispatch
      });
    }

    // -------------------------------------------------------------
    // DELETE: SUPPRIMER DÉFINITIVEMENT UNE COMMANDE
    // -------------------------------------------------------------
    if (req.method === 'DELETE') {
      const id = extractId(req, body);
      if (!id) {
        return res.status(400).json({ success: false, error: 'ID de commande manquant.' });
      }

      const initialCount = orders.length;
      orders = orders.filter(o => o.id !== id);

      if (orders.length === initialCount) {
        return res.status(404).json({ success: false, error: `Commande ${id} introuvable.` });
      }

      await saveOrders(orders, `${admin.displayName} (Suppression Commande ${id})`);

      return res.status(200).json({
        success: true,
        message: `Commande ${id} supprimée définitivement.`
      });
    }

    return res.status(405).json({ success: false, error: 'Méthode non autorisée.' });

  } catch (error) {
    console.error('Erreur API Commandes:', error);
    return res.status(500).json({
      success: false,
      error: error.message || 'Erreur interne du serveur lors de la gestion des commandes.'
    });
  }
};
