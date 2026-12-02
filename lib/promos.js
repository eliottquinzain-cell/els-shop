/**
 * ELS.SHOP - Moteur d'Offres, Lots & Codes Promo (partagé hors /api)
 * Évalue les offres actives (bundles, seuils, dates limites) et valide les codes promo
 * côté serveur (Stripe Checkout) comme pour le panier.
 */

function normalizePromoCode(code = '') {
  return String(code || '').trim().toUpperCase().replace(/\s+/g, '');
}

function isNotExpired(expiresAt) {
  if (!expiresAt) return true;
  const t = Date.parse(expiresAt);
  if (!Number.isFinite(t)) return true;
  // Si format YYYY-MM-DD (sans heure), valide jusqu'à 23:59:59 ce jour-là
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(expiresAt).trim())) {
    return Date.now() <= (t + 24 * 60 * 60 * 1000 - 1000);
  }
  return Date.now() <= t;
}

function getActiveOffers(settings = {}) {
  const list = Array.isArray(settings.offers) ? settings.offers : [];
  return list.filter((o) => o && o.active !== false && isNotExpired(o.expiresAt));
}

function itemMatchesRule(item, ruleValue = '') {
  const target = String(ruleValue || '').trim().toLowerCase();
  if (!target || target === 'any' || target === 'all') return true;
  const cat = String(item.category || '').toLowerCase();
  const sheetCat = String(item.sheetCategory || '').toLowerCase();
  const name = String(item.name || '').toLowerCase();
  const brand = String(item.brand || '').toLowerCase();
  if (target === 'doudoune' || target === 'doudounes') {
    return cat === 'doudounes' || /doudoune|puffer|parka/.test(sheetCat) || /doudoune|puffer|parka/.test(name);
  }
  if (target === 'veste' || target === 'vestes') {
    return cat === 'vestes' || /veste|blouson|manteau/.test(sheetCat) || /veste/.test(name);
  }
  return cat === target || sheetCat.includes(target) || name.includes(target) || brand.includes(target);
}

/**
 * Vérifie si un panier remplit les conditions d'une offre / d'un lot
 */
function doesOfferApply(offer, items = [], subtotal = 0) {
  if (!offer || offer.active === false || !isNotExpired(offer.expiresAt)) return false;
  const totalQty = items.reduce((s, it) => s + (Number(it.quantity) || 1), 0);
  if (totalQty <= 0 || subtotal <= 0) return false;

  const condType = offer.conditionType || 'all';
  if (condType === 'min_items') {
    return totalQty >= Math.max(1, Number(offer.minItems) || 2);
  }
  if (condType === 'min_amount') {
    return subtotal >= Math.max(1, Number(offer.minAmount) || 100);
  }
  if (condType === 'bundle_categories') {
    const catA = String(offer.bundleCatA || '').trim().toLowerCase();
    const catB = String(offer.bundleCatB || '').trim().toLowerCase();
    if (!catA && !catB) return totalQty >= 2;
    if (catA && catB && catA === catB) {
      const matchingQty = items.reduce((s, it) => s + (itemMatchesRule(it, catA) ? (Number(it.quantity) || 1) : 0), 0);
      return matchingQty >= 2;
    }
    const hasA = !catA || items.some((it) => itemMatchesRule(it, catA));
    const hasB = !catB || items.some((it) => itemMatchesRule(it, catB));
    return hasA && hasB && totalQty >= 2;
  }
  return true;
}

function computeDiscountAmount(discountType, discountValue, subtotal) {
  const val = Number(discountValue) || 0;
  if (val <= 0 || subtotal <= 0) return 0;
  if (discountType === 'fixed') {
    return Math.min(subtotal, Math.round(val * 100) / 100);
  }
  const pct = Math.min(90, Math.max(0, val));
  return Math.round(subtotal * (pct / 100) * 100) / 100;
}

/**
 * Retourne la meilleure offre active applicable au panier
 */
function evaluateBestOffer(items = [], subtotal = 0, settings = {}) {
  const activeOffers = getActiveOffers(settings);
  let bestOffer = null;
  let bestDiscount = 0;

  for (const offer of activeOffers) {
    if (!doesOfferApply(offer, items, subtotal)) continue;
    const disc = computeDiscountAmount(offer.discountType, offer.discountValue, subtotal);
    if (disc > bestDiscount) {
      bestDiscount = disc;
      bestOffer = offer;
    }
  }

  return {
    offer: bestOffer,
    discountAmount: bestDiscount
  };
}

/**
 * Valide un code promo saisi par un client
 */
function validatePromoCode(rawCode, items = [], subtotal = 0, settings = {}, hasActiveOffer = false) {
  const code = normalizePromoCode(rawCode);
  if (!code) {
    return { valid: false, error: 'Veuillez saisir un code promo.' };
  }

  const promoList = Array.isArray(settings.promoCodes) ? settings.promoCodes : [];
  let promo = promoList.find((p) => p && normalizePromoCode(p.code) === code);

  // Rétrocompatibilité si aucun code n'a encore été créé et que l'utilisateur teste ELS10
  if (!promo && promoList.length === 0 && code === 'ELS10') {
    promo = {
      id: 'default-els10',
      code: 'ELS10',
      discountType: 'percent',
      discountValue: 10,
      minAmount: 0,
      minItems: 0,
      maxUses: 0,
      usedCount: 0,
      combinable: true,
      active: true
    };
  }

  if (!promo) {
    return { valid: false, error: 'Code promo invalide ou inexistant.' };
  }
  if (promo.active === false) {
    return { valid: false, error: 'Ce code promo est actuellement désactivé.' };
  }
  if (!isNotExpired(promo.expiresAt)) {
    return { valid: false, error: 'Ce code promo a expiré.' };
  }
  const maxUses = Number(promo.maxUses) || 0;
  const usedCount = Number(promo.usedCount) || 0;
  if (maxUses > 0 && usedCount >= maxUses) {
    return { valid: false, error: 'Ce code promo a atteint sa limite d\'utilisations.' };
  }
  const totalQty = items.reduce((s, it) => s + (Number(it.quantity) || 1), 0);
  const minItems = Number(promo.minItems) || 0;
  if (minItems > 0 && totalQty < minItems) {
    return { valid: false, error: `Ce code nécessite au moins ${minItems} article${minItems > 1 ? 's' : ''}.` };
  }
  const minAmount = Number(promo.minAmount) || 0;
  if (minAmount > 0 && subtotal < minAmount) {
    return { valid: false, error: `Commande minimum de ${minAmount} € requise pour ce code.` };
  }
  if (hasActiveOffer && promo.combinable === false) {
    return { valid: false, error: 'Ce code n\'est pas cumulable avec l\'offre déjà appliquée.' };
  }

  const discountAmount = computeDiscountAmount(promo.discountType || 'percent', promo.discountValue, subtotal);
  return {
    valid: true,
    promo: {
      code: normalizePromoCode(promo.code),
      discountType: promo.discountType || 'percent',
      discountValue: Number(promo.discountValue) || 0,
      combinable: promo.combinable !== false,
      label: (promo.discountType === 'fixed')
        ? `-${promo.discountValue} €`
        : `-${promo.discountValue}%`
    },
    discountAmount
  };
}

module.exports = {
  normalizePromoCode,
  isNotExpired,
  getActiveOffers,
  doesOfferApply,
  computeDiscountAmount,
  evaluateBestOffer,
  validatePromoCode
};
