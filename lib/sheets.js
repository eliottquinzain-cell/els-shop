/**
 * ELS.SHOP - Synchronisation Directe en Temps Réel avec Google Sheets (Catalogue & Photos HD)
 * Placé dans /lib (hors /api) pour ne pas consommer de slot Serverless Function sur Vercel.
 * Lit directement la feuille Google Sheets (noms, marques, catégories, coloris, prix, statuts et photos).
 */

const DEFAULT_SHEET_ID = '10aBbbeJHAOUr1piEVviKenPUWs71jveLsX3diz4SmN4';
const DEFAULT_SHEET_GID = '1039717061';

let cachedSheetProducts = null;
let lastSheetFetchTime = 0;
const SHEET_CACHE_TTL_MS = 30000; // 30 secondes de cache live

function decodeHtmlEntities(str = '') {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(parseInt(num, 10)))
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(html = '') {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' '));
}

function formatBrandName(raw = '') {
  const cleaned = String(raw || '').trim();
  const upper = cleaned.toUpperCase();
  const known = {
    'MONCLER': 'Moncler',
    'CANADA GOOSE': 'Canada Goose',
    'ON CLOUD': 'On Cloud',
    'BURBERRY': 'Burberry',
    'STONE ISLAND': 'Stone Island',
    'CP COMPANY': 'CP Company',
    'C.P. COMPANY': 'CP Company',
    'VESTE PAYS': 'Veste Pays',
    'CORTEIZ': 'Corteiz',
    'ARCTERYX': "Arc'teryx",
    "ARC'TERYX": "Arc'teryx",
    'NIKE': 'Nike',
    'JORDAN': 'Jordan',
    'ADIDAS': 'Adidas',
    'NEW BALANCE': 'New Balance',
    'ASICS': 'ASICS',
    'BALENCIAGA': 'Balenciaga',
    'DIOR': 'Dior',
    'LOUIS VUITTON': 'Louis Vuitton',
    'PRADA': 'Prada',
    'RALPH LAUREN': 'Ralph Lauren',
    'THE NORTH FACE': 'The North Face',
    'STUSSY': 'Stüssy',
    'STÜSSY': 'Stüssy'
  };
  if (known[upper]) return known[upper];
  return cleaned
    .toLowerCase()
    .replace(/(^|[\s\-'])\S/g, (ch) => ch.toUpperCase());
}

function parseEuroPrice(raw = '') {
  const cleaned = String(raw || '')
    .replace(/[€\s\u00A0]/g, '')
    .replace(',', '.');
  const num = parseFloat(cleaned);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 100) / 100 : 0;
}

function mapCategory(sheetCategory = '', section = 'habits') {
  const c = String(sheetCategory || '').toLowerCase();
  if (section === 'chaussures' || /chaussure|sneaker|basket|shoe|botte|claquet|slide/.test(c)) {
    return 'chaussures';
  }
  if (/doudoune|veste|parka|manteau|blouson|coupe-vent|gilet|anorak|bomber|trench|cardigan/.test(c)) {
    return 'vestes';
  }
  if (/sweat|hoodie|pull|knit|polaire|zip/.test(c)) {
    return 'sweats';
  }
  if (/t-shirt|tshirt|tee|polo|maillot|chemise|top/.test(c)) {
    return 't-shirts';
  }
  if (/pantalon|cargo|jean|jogging|short|survêtement|survetement|ensemble/.test(c)) {
    return 'pantalons';
  }
  if (/accessoire|casquette|bonnet|sac|bag|écharpe|echarpe|ceinture|lunette|gant/.test(c)) {
    return 'accessoires';
  }
  return 'vestes';
}

function extractNameAndColors(rawName = '') {
  let cleanName = String(rawName || '').trim();
  // Nettoie un éventuel préfixe doublé ex: "Veste Veste Pays ..." -> "Veste Pays ..."
  cleanName = cleanName.replace(/^Veste\s+Veste\s+Pays\b/i, 'Veste Pays');

  let colors = [];
  const parenMatch = cleanName.match(/\(([^()]+)\)\s*$/);
  if (parenMatch) {
    const colorRaw = parenMatch[1].trim();
    colors = colorRaw
      .split(/\s*[\/,&]\s*/)
      .map((c) => c.trim())
      .filter((c) => c.length > 0 && c.length < 40);
    const stripped = cleanName.replace(/\s*\([^()]+\)\s*$/, '').trim();
    if (stripped.length >= 3) {
      cleanName = stripped;
    }
  }

  if (colors.length === 0) {
    colors = ['Standard'];
  }

  return { name: cleanName, colors };
}

function slugify(str = '') {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function isStatusAvailable(statusRaw = '') {
  const s = String(statusRaw || '').trim().toLowerCase();
  if (!s) return true;
  if (/sold\s*out|indisponible|rupture|masqu|hidden|inactive|inactif|brouillon|draft|archiv|épuis|epuis|non\s*dispo/.test(s)) {
    return false;
  }
  return true;
}

/**
 * Parse le HTML public du Google Sheet (lignes + images ancrées ou inline)
 */
function parseGoogleSheetHtml(html = '') {
  // 1. Extraire toutes les images intégrées (overlays embed_XXXX)
  const embedSrcMap = new Map();
  const embedRegex = /<div\s+id=['"](embed_\d+)['"][^>]*>\s*<img\s+[^>]*src=['"]([^'"]+)['"]/gi;
  let m;
  while ((m = embedRegex.exec(html)) !== null) {
    embedSrcMap.set(m[1], decodeHtmlEntities(m[2]));
  }

  // 2. Associer chaque embed_XXXX à son index de ligne exact via posObj(gid, 'embed_XXXX', rowIdx, colIdx, ...)
  const rowImgMap = new Map();
  const posRegex = /posObj\(\s*['"]\d+['"]\s*,\s*['"](embed_\d+)['"]\s*,\s*(\d+)\s*,\s*(\d+)/gi;
  while ((m = posRegex.exec(html)) !== null) {
    const embedId = m[1];
    const rowIdx = parseInt(m[2], 10);
    if (embedSrcMap.has(embedId) && !rowImgMap.has(rowIdx)) {
      rowImgMap.set(rowIdx, embedSrcMap.get(embedId));
    }
  }

  // 3. Parcourir chaque ligne <tr> du tableau
  const products = [];
  const seenIdCounts = new Map();

  let inCatalog = false;
  let currentSection = 'habits';
  let currentBrand = '';

  const trRegex = /<tr[^>]*><th\s+id="\d+R(\d+)"[^>]*>[\s\S]*?<\/th>([\s\S]*?)<\/tr>/gi;
  while ((m = trRegex.exec(html)) !== null) {
    const rowIdx = parseInt(m[1], 10);
    const rowInner = m[2];

    const tdRawList = [];
    const tdRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    let tdMatch;
    while ((tdMatch = tdRegex.exec(rowInner)) !== null) {
      tdRawList.push(tdMatch[1]);
    }

    if (tdRawList.length < 2) continue;

    const cells = tdRawList.map((raw) => stripTags(raw));
    const colB = cells[1] || '';
    const colCRaw = tdRawList[2] || '';
    const colD = cells[3] || '';
    const colE = cells[4] || '';
    const colF = cells[5] || '';
    const colI = cells[8] || '';

    // Détection de l'en-tête de tableau ou des sections
    if (/^Nom de l['’]article$/i.test(colB)) {
      inCatalog = true;
      continue;
    }
    if (/SECTION\s+CHAUSSURES/i.test(colB)) {
      inCatalog = true;
      currentSection = 'chaussures';
      currentBrand = '';
      continue;
    }
    if (/SECTION\s+HABITS/i.test(colB)) {
      inCatalog = true;
      currentSection = 'habits';
      currentBrand = '';
      continue;
    }

    if (!inCatalog) continue;
    if (!colB) continue;

    // Détection d'une bannière de marque : ex "MONCLER (10 articles)" ou ligne de titre sans catégorie ni image ni statut
    const brandHeaderMatch = colB.match(/^([A-Za-zÀ-ÿ0-9'’\-\.& ]+?)\s*\(\s*\d+\s*articles?\s*\)\s*$/i);
    if (brandHeaderMatch) {
      currentBrand = formatBrandName(brandHeaderMatch[1]);
      continue;
    }

    // Ignore les lignes de sous-titre / séparateur éventuelles
    if (!colD && !colI && !rowImgMap.has(rowIdx) && !/<img\s/i.test(colCRaw)) {
      continue;
    }

    // Vérification du statut
    if (!isStatusAvailable(colI)) {
      continue;
    }

    // Récupération de la photo (overlay ancré sur la ligne OU image inline dans colonne C)
    let imageUrl = rowImgMap.get(rowIdx) || '';
    if (!imageUrl) {
      const inlineImgMatch = colCRaw.match(/<img[^>]+src=['"]([^'"]+)['"]/i);
      if (inlineImgMatch) {
        imageUrl = decodeHtmlEntities(inlineImgMatch[1]);
      } else {
        const rawUrlMatch = stripTags(colCRaw).match(/https?:\/\/\S+/i);
        if (rawUrlMatch) imageUrl = rawUrlMatch[0];
      }
    }

    const { name, colors } = extractNameAndColors(colB);
    const brand = currentBrand || 'ELS';
    const sheetCategory = colD || (currentSection === 'chaussures' ? 'Chaussures' : 'Veste');
    const siteCategory = mapCategory(sheetCategory, currentSection);
    const costPrice = parseEuroPrice(colE);
    const price = parseEuroPrice(colF);
    const hasPrice = price > 0;

    // ID déterministe, compact (<= 36 car.) & unique
    const brandSlug = slugify(brand).slice(0, 10).replace(/-+$/, '') || 'els';
    const itemSlug = slugify(name).slice(0, 20).replace(/-+$/, '') || `row${rowIdx}`;
    const baseSlug = `gs-${brandSlug}-${itemSlug}`;
    const dupCount = (seenIdCounts.get(baseSlug) || 0) + 1;
    seenIdCounts.set(baseSlug, dupCount);
    const id = dupCount > 1 ? `${baseSlug}-${dupCount}` : baseSlug;

    const sizes = siteCategory === 'chaussures'
      ? ['38', '39', '40', '41', '42', '43', '44', '45']
      : ['XS', 'S', 'M', 'L', 'XL'];

    const stock = {};
    sizes.forEach((sz) => { stock[sz] = 99; });

    const colorSummary = colors.length > 1
      ? `Coloris disponibles : ${colors.join(', ')}.`
      : (colors[0] && colors[0] !== 'Standard' ? `Coloris : ${colors[0]}.` : '');

    const description = [
      `${brand} — ${name} (${sheetCategory}).`,
      colorSummary,
      'Qualité 1:1 Miroir certifiée, finitions fidèles et contrôle qualité avant expédition Colissimo.'
    ].filter(Boolean).join('\n');

    const proxyImageUrl = imageUrl ? `/api/products?productImg=${encodeURIComponent(id)}` : '';

    products.push({
      id,
      name,
      brand,
      category: siteCategory,
      sheetCategory,
      price,
      priceOnRequest: !hasPrice,
      costPrice: costPrice || undefined,
      condition: 'Neuf avec étiquettes (1:1)',
      conditionGrade: '1:1 Miroir',
      color: colors[0] || 'Standard',
      colors,
      sizes,
      stock,
      unlimitedStock: true,
      badge: sheetCategory.toUpperCase(),
      featured: hasPrice,
      image: proxyImageUrl,
      images: proxyImageUrl ? [proxyImageUrl] : [],
      rawImageUrl: imageUrl,
      description,
      source: 'google_sheets',
      sheetRow: rowIdx + 1,
      status: colI || 'Available'
    });
  }

  return products;
}

/**
 * Récupère en direct tous les articles du Google Sheet (avec cache court de 30s)
 */
async function getSheetProducts(options = {}) {
  const bypassCache = Boolean(options && options.bypassCache);
  const now = Date.now();

  if (!bypassCache && cachedSheetProducts && (now - lastSheetFetchTime < SHEET_CACHE_TTL_MS)) {
    return cachedSheetProducts;
  }

  const sheetId = (process.env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID).trim();
  const sheetGid = (process.env.GOOGLE_SHEET_GID || DEFAULT_SHEET_GID).trim();
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/htmlview/sheet?headers=true&gid=${encodeURIComponent(sheetGid)}`;

  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; ELS-Shop-Sync/1.0)'
      }
    });

    if (!resp.ok) {
      console.error(`Erreur Google Sheets fetch (${resp.status})`);
      return cachedSheetProducts || [];
    }

    const html = await resp.text();
    const parsed = parseGoogleSheetHtml(html);

    if (parsed.length > 0 || !cachedSheetProducts) {
      cachedSheetProducts = parsed;
      lastSheetFetchTime = now;
    }

    return cachedSheetProducts || [];
  } catch (err) {
    console.error('getSheetProducts exception:', err);
    return cachedSheetProducts || [];
  }
}

module.exports = {
  DEFAULT_SHEET_ID,
  DEFAULT_SHEET_GID,
  parseGoogleSheetHtml,
  getSheetProducts
};
