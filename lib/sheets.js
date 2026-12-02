/**
 * ELS.SHOP - Synchronisation Directe en Temps Réel avec Google Sheets (Catalogue & Photos HD)
 * Placé dans /lib (hors /api) pour ne pas consommer de slot Serverless Function sur Vercel.
 * Lit directement la feuille Google Sheets (noms, marques, catégories, coloris, prix, statuts et photos).
 */

const DEFAULT_SHEET_ID = '10aBbbeJHAOUr1piEVviKenPUWs71jveLsX3diz4SmN4';
const DEFAULT_SHEET_GID = '1039717061';
const DEFAULT_DRIVE_FOLDER_ID = '1GaWx1ldU1ZgjBwkmW4MrwFuTcPqP_nCK';

// Correspondances HD Drive vérifiées pour les 4 Vestes Pays (1ère photo = tous les coloris + chaque coloris individuel)
const VERIFIED_DRIVE_VARIANTS = {
  'gs-veste-pays-veste-algerie': {
    name: 'Veste Algérie',
    price: 50,
    costPrice: 30,
    mainId: '1bZvKX-7BigfLJe_9ywf0XZ1mUay6uqKS',
    colors: [
      { name: 'Noir', id: '14zhopiwdB0QVP9XEGUTapy7SaFBf0ORB' },
      { name: 'Beige Clair', id: '1H2moYhOiDioPbtckeGE3TXKg7rCuKwLr' },
      { name: 'Bleu', id: '1RQoi6IQetNhvQxs2Dr0_AS9vvF-gaZEJ' },
      { name: 'Bleu Foncé', id: '1RuSAT-qm6p1BwAaXBv5ZLJ4f4A7iz-P3' },
      { name: 'Rose', id: '1P8X9OaONeZi2nt6UhyM1SwoOv_s0noR0' },
      { name: 'Vert', id: '1NwzrFwBP_IF9qIKimqT1YKX93xNaQoZW' }
    ]
  },
  'gs-veste-pays-veste-bresil': {
    name: 'Veste Brésil',
    price: 50,
    costPrice: 30,
    mainId: '1AFXD8nciVza5uJaeIpI5L9qTM6kGkxNn',
    colors: [
      { name: 'Noir', id: '1l0JcfGjApqWEr-MXdphMjboNBDt5k9tj' },
      { name: 'Blanc', id: '1fIm9CFEAVT5Sbp16ekFu2oREYOzIgqDa' },
      { name: 'Bleu', id: '1Sr31aRtsv1Vs53ibENTc6-YXQTFZW9NP' },
      { name: 'Rose', id: '1jFFekE7ZZ38qcLXllF1BRXZDEDGNk8zW' },
      { name: 'Vert', id: '1mBX08R8F2DZBOkA-PxP2ck1jMRZrR7Oq' }
    ]
  },
  'gs-veste-pays-veste-maroc': {
    name: 'Veste Maroc',
    price: 50,
    costPrice: 30,
    mainId: '1Qai8sSSJgs9e7G8uAw5k_8KUpX73LX5Z',
    colors: [
      { name: 'Noir', id: '1NgXOuEWbC91HMX2dJcMF1Ho4RqhJb6IR' },
      { name: 'Beige', id: '11Qajg_J6EEr0R5YK7d1mdTSyxYOdsVPy' },
      { name: 'Bleu Foncé', id: '1E-i1pX9OrS-z0J5vrelLl9iTUdQMwNSJ' },
      { name: 'Rose', id: '1CbUcpl2IEQx5vL2kfz_cWz37Xj05DlVZ' },
      { name: 'Vert', id: '1Mcl3u-WYVzX1HwcvPlXzop7JJKwIQZsS' }
    ]
  },
  'gs-veste-pays-veste-norvege': {
    name: 'Veste Norvège',
    price: 50,
    costPrice: 30,
    mainId: '1T_QH1svbk5bkODYKJHt96oWLDbtMjzDd',
    colors: [
      { name: 'Noir', id: '19mr-hqq6GV04zVGVmvjoFxEkn7tvqHu0' },
      { name: 'Beige Clair', id: '1vF4Ht7_kD16FxkCfqX3dS64dOZ2VFoEo' },
      { name: 'Bleu', id: '1oUvi02ac_mYFj0wqZl0HDueirFg1CgSx' },
      { name: 'Bleu Foncé', id: '1Co8LpIMLXuwrtVZJZfy5H0mRez_l5o9a' },
      { name: 'Rose', id: '1P0ipAq4un3KIKLsyCawQRl133mvj4DRx' },
      { name: 'Vert', id: '1v5uPeQPvC-ICtlkoDFV20ak1OTf4wNkd' }
    ]
  }
};

let cachedSheetProducts = null;
let lastSheetFetchTime = 0;
const SHEET_CACHE_TTL_MS = 30000; // 30 secondes de cache live

let cachedDriveIndex = null;
let lastDriveFetchTime = 0;
const DRIVE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes de cache pour l'index Drive HD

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

function mapCategory(sheetCategory = '', section = 'habits', itemName = '') {
  const c = String(sheetCategory || '').toLowerCase();
  const n = String(itemName || '').toLowerCase();
  if (section === 'chaussures' || /chaussure|sneaker|basket|shoe|botte|claquet|slide/.test(c)) {
    return 'chaussures';
  }
  if (/doudoune|puffer/.test(c) || /doudoune|puffer/.test(n)) {
    return 'doudounes';
  }
  if (/veste|parka|manteau|blouson|coupe-vent|gilet|anorak|bomber|trench|cardigan/.test(c)) {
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

    // Ignore les lignes de boutons d'action du Sheet (ex: "➕ Ajouter un article", "➕ Nouvelle marque")
    if (/^[➕+]\s*(ajouter|nouvelle)/i.test(colB) || /ajouter\s+un\s+article|nouvelle\s+marque|ajouter\s+une\s+marque/i.test(colB)) {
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

    // Normalise un lien Google Drive (ou lien google.com/url?q=...) vers une image HD 1600px
    const normalizeHdUrl = (url = '') => {
      let u = decodeHtmlEntities(String(url || '').trim());
      if (!u) return '';
      const redirectMatch = u.match(/google\.com\/url\?[^"']*?[?&]q=([^&]+)/i);
      if (redirectMatch) {
        try { u = decodeURIComponent(redirectMatch[1]); } catch (_) {}
      }
      const driveFileMatch = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?[^"']*id=|thumbnail\?[^"']*id=)([A-Za-z0-9_-]{20,})/i);
      if (driveFileMatch) {
        return `https://lh3.googleusercontent.com/d/${driveFileMatch[1]}=w1600`;
      }
      const lh3Match = u.match(/lh3\.googleusercontent\.com\/d\/([A-Za-z0-9_-]{20,})/i);
      if (lh3Match) {
        return `https://lh3.googleusercontent.com/d/${lh3Match[1]}=w1600`;
      }
      return u;
    };

    const extractUrlFromCell = (rawHtml = '', plainText = '') => {
      const hrefMatch = String(rawHtml || '').match(/href=['"](https?:\/\/[^'"]+)['"]/i);
      if (hrefMatch) return normalizeHdUrl(hrefMatch[1]);
      const textMatch = String(plainText || '').match(/https?:\/\/\S+/i);
      if (textMatch) return normalizeHdUrl(textMatch[0]);
      return '';
    };

    // Récupération de la photo principale (priorité à col J, puis col K si c'est une URL, puis col C / overlay)
    const colJRaw = tdRawList[9] || '';
    const colKRaw = tdRawList[10] || '';
    const colLRaw = tdRawList[11] || '';
    const colJ = cells[9] || '';
    const colK = cells[10] || '';
    const colL = cells[11] || '';
    let imageUrl = extractUrlFromCell(colJRaw, colJ);
    if (!imageUrl && /^https?:\/\//i.test(colK)) {
      imageUrl = extractUrlFromCell(colKRaw, colK);
    }

    if (!imageUrl) {
      imageUrl = extractUrlFromCell(colCRaw, stripTags(colCRaw));
    }
    if (!imageUrl) {
      imageUrl = rowImgMap.get(rowIdx) || '';
    }
    if (!imageUrl) {
      const inlineImgMatch = colCRaw.match(/<img[^>]+src=['"]([^'"]+)['"]/i);
      if (inlineImgMatch) {
        imageUrl = normalizeHdUrl(decodeHtmlEntities(inlineImgMatch[1]));
      }
    }

    const extracted = extractNameAndColors(colB);
    const name = extracted.name;
    let colors = extracted.colors;

    // Colonne K : Coloris dédiée (si renseignée et pas une URL) — préserve les retours à la ligne <br>
    const colKMultiline = String(colKRaw || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:div|p|li)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .trim();
    if (colKMultiline && !/^https?:\/\//i.test(colKMultiline)) {
      const colKColors = colKMultiline
        .split(/\s*[\/,&|;\r\n]+\s*/)
        .map((c) => c.replace(/\s+/g, ' ').trim())
        .filter((c) => c.length > 0 && c.length < 40);
      if (colKColors.length > 0) {
        colors = colKColors;
      }
    }

    // Colonne L : Photos par Coloris — format "Noir: https://drive.google.com/file/d/..." (une par ligne ou séparées par |)
    const parseColorPhotosCell = (rawHtml = '', plainText = '') => {
      const map = [];
      let normalizedText = String(rawHtml || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:div|p|li)>/gi, '\n')
        .replace(/<a[^>]+href=['"](https?:\/\/[^'"]+)['"][^>]*>[\s\S]*?<\/a>/gi, ' $1 ')
        .replace(/<[^>]+>/g, ' ');
      // Décoder les entités HTML SANS détruire les retours à la ligne \n !
      normalizedText = normalizedText
        .replace(/&amp;/g, '&')
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ')
        .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(parseInt(num, 10)))
        .replace(/\s*\|\s*/g, '\n');
      if (!normalizedText.trim() && plainText) {
        normalizedText = String(plainText).replace(/\s*\|\s*/g, '\n');
      }
      const lines = normalizedText.split(/\r?\n/);
      lines.forEach((line) => {
        const cleanLine = line.replace(/[ \t]+/g, ' ').trim();
        if (!cleanLine) return;
        const m = cleanLine.match(/^([^:=>|]{1,40}?)\s*[:=>]\s*(https?:\/\/\S+)/i);
        if (m) {
          const cName = m[1].trim();
          const cUrl = normalizeHdUrl(m[2].trim());
          if (cName && cUrl) {
            map.push({ colorName: cName, rawUrl: cUrl });
          }
        }
      });
      return map;
    };

    const parsedColorPhotos = parseColorPhotosCell(colLRaw, colL);
    if (parsedColorPhotos.length > 0) {
      const existingLower = new Set(colors.filter((c) => c !== 'Standard').map((c) => c.toLowerCase()));
      const mergedColors = colors.filter((c) => c !== 'Standard');
      parsedColorPhotos.forEach((cp) => {
        if (!existingLower.has(cp.colorName.toLowerCase())) {
          mergedColors.push(cp.colorName);
          existingLower.add(cp.colorName.toLowerCase());
        }
      });
      if (mergedColors.length > 0) {
        colors = mergedColors;
      }
      if (!imageUrl) {
        imageUrl = parsedColorPhotos[0].rawUrl;
      }
    }

    const brand = currentBrand || 'ELS';
    const sheetCategory = colD || (currentSection === 'chaussures' ? 'Chaussures' : 'Veste');
    const siteCategory = mapCategory(sheetCategory, currentSection, name);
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

    const getCanonicalImageKey = (rawUrl) => {
      const s = String(rawUrl || '').trim();
      if (!s) return '';
      const m = s.match(/(?:\/d\/|id=)([A-Za-z0-9_-]{20,})/);
      return m ? `gdrive:${m[1]}` : s;
    };

    const proxyImageUrl = imageUrl ? `/api/products?productImg=${encodeURIComponent(id)}` : '';
    const mainImageKey = getCanonicalImageKey(imageUrl);

    // Construire colorImages (public proxy URLs) & rawColorImages (pour le proxy serveur)
    const colorImages = {};
    const rawColorImages = {};
    const galleryImages = proxyImageUrl ? [proxyImageUrl] : [];
    const seenImageKeys = new Set(mainImageKey ? [mainImageKey] : []);

    parsedColorPhotos.forEach((cp) => {
      const cSlug = slugify(cp.colorName);
      if (!cSlug) return;
      const cpKey = getCanonicalImageKey(cp.rawUrl);
      const matchedColor = colors.find((c) => c.toLowerCase() === cp.colorName.toLowerCase()) || cp.colorName;

      // Si la photo du coloris est identique à la photo principale (ex: article à 1 seul coloris),
      // on réutilise proxyImageUrl pour éviter tout doublon dans la galerie !
      if (proxyImageUrl && cpKey && cpKey === mainImageKey) {
        colorImages[matchedColor] = proxyImageUrl;
        rawColorImages[cSlug] = cp.rawUrl;
        return;
      }

      const idMatch = cp.rawUrl.match(/(?:\/d\/|id=)([A-Za-z0-9_-]{20,})/);
      const vTag = idMatch ? idMatch[1].slice(-6) : 'c';
      const cProxyUrl = `/api/products?productImg=${encodeURIComponent(id)}&color=${encodeURIComponent(cSlug)}&v=${encodeURIComponent(vTag)}`;
      rawColorImages[cSlug] = cp.rawUrl;
      colorImages[matchedColor] = cProxyUrl;

      if (cpKey && seenImageKeys.has(cpKey)) return;
      if (cpKey) seenImageKeys.add(cpKey);
      if (!galleryImages.includes(cProxyUrl)) {
        galleryImages.push(cProxyUrl);
      }
    });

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
      colorImages: Object.keys(colorImages).length > 0 ? colorImages : undefined,
      rawColorImages: Object.keys(rawColorImages).length > 0 ? rawColorImages : undefined,
      sizes,
      stock,
      unlimitedStock: true,
      badge: sheetCategory.toUpperCase(),
      featured: hasPrice,
      image: proxyImageUrl,
      images: galleryImages,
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
 * Parse les entrées (sous-dossiers & fichiers) d'un dossier Google Drive public via embeddedfolderview
 */
async function fetchDriveFolderEntries(folderId) {
  const url = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}`;
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ELS-Shop-DriveSync/1.0)' }
    });
    if (!resp.ok) return { folders: [], files: [] };
    const html = await resp.text();
    const folders = [];
    const files = [];
    const entryRegex = /href="(https:\/\/drive\.google\.com\/([^"]+))"[^>]*>[\s\S]*?class="flip-entry-title">([^<]+)</gi;
    let m;
    while ((m = entryRegex.exec(html)) !== null) {
      const fullUrl = m[1];
      const title = decodeHtmlEntities(m[3]);
      const folderMatch = fullUrl.match(/\/folders\/([A-Za-z0-9_-]{15,})/);
      if (folderMatch) {
        folders.push({ id: folderMatch[1], name: title });
        continue;
      }
      const fileMatch = fullUrl.match(/\/file\/d\/([A-Za-z0-9_-]{15,})/);
      if (fileMatch) {
        files.push({ id: fileMatch[1], name: title });
      }
    }
    return { folders, files };
  } catch (err) {
    console.error('fetchDriveFolderEntries error:', folderId, err.message);
    return { folders: [], files: [] };
  }
}

/**
 * Indexe les photos HD nommées dans le Google Drive public (Habits/<Marque>, Chaussures/<Marque>)
 * Clé : "<brandSlug>::<fileSlug>" -> fileId (uniquement si le nom de fichier est unique & non générique)
 */
async function getDriveHdIndex(bypassCache = false) {
  const now = Date.now();
  if (!bypassCache && cachedDriveIndex && (now - lastDriveFetchTime < DRIVE_CACHE_TTL_MS)) {
    return cachedDriveIndex;
  }

  const rootFolderId = (process.env.GOOGLE_DRIVE_FOLDER_ID || DEFAULT_DRIVE_FOLDER_ID).trim();
  const index = new Map();
  if (!rootFolderId) return index;

  try {
    const root = await fetchDriveFolderEntries(rootFolderId);
    const sectionFolders = root.folders.length > 0 ? root.folders : [{ id: rootFolderId, name: '' }];

    const brandFolders = [];
    await Promise.all(sectionFolders.map(async (sec) => {
      const sub = await fetchDriveFolderEntries(sec.id);
      sub.folders.forEach((bf) => brandFolders.push(bf));
    }));

    await Promise.all(brandFolders.map(async (bf) => {
      const brandSlug = slugify(formatBrandName(bf.name));
      const content = await fetchDriveFolderEntries(bf.id);
      const nameCounts = new Map();
      const parsedFiles = content.files.map((f) => {
        const baseName = f.name.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
        const fileSlug = slugify(baseName);
        if (fileSlug) {
          nameCounts.set(fileSlug, (nameCounts.get(fileSlug) || 0) + 1);
        }
        return { id: f.id, baseName, fileSlug };
      });

      parsedFiles.forEach((pf) => {
        if (!pf.fileSlug) return;
        // Ignorer les noms génériques type "WhatsApp Image ..." ou les doublons ambigus
        if (/^(whatsapp-image|img-|photo-|image-|screenshot|capture)/i.test(pf.fileSlug)) return;
        if (nameCounts.get(pf.fileSlug) > 1) return;
        index.set(`${brandSlug}::${pf.fileSlug}`, pf.id);
      });
    }));

    cachedDriveIndex = index;
    lastDriveFetchTime = now;
    return index;
  } catch (err) {
    console.error('getDriveHdIndex error:', err.message);
    return cachedDriveIndex || index;
  }
}

/**
 * Récupère en direct tous les articles du Google Sheet (avec cache court de 30s)
 * et enrichit les photos en HD 1600px depuis le Google Drive public.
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
    const [resp, driveIndex] = await Promise.all([
      fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; ELS-Shop-Sync/1.0)'
        }
      }),
      getDriveHdIndex(bypassCache)
    ]);

    if (!resp.ok) {
      console.error(`Erreur Google Sheets fetch (${resp.status})`);
      return cachedSheetProducts || [];
    }

    const html = await resp.text();
    const parsed = parseGoogleSheetHtml(html).map((p) => {
      // Si l'image n'est pas déjà un lien HD explicite (col J), on résout depuis VERIFIED_DRIVE_VARIANTS ou l'index Drive
      const alreadyHd = /^https?:\/\/lh3\.googleusercontent\.com\/d\//i.test(p.rawImageUrl || '');
      const hasSheetColorImages = p.colorImages && Object.keys(p.colorImages).length > 0;
      const verified = VERIFIED_DRIVE_VARIANTS[p.id] || null;

      let hdFileId = '';
      if (!alreadyHd) {
        if (verified && verified.mainId) {
          hdFileId = verified.mainId;
        } else if (driveIndex && driveIndex.size > 0) {
          const key = `${slugify(p.brand)}::${slugify(p.name)}`;
          if (driveIndex.has(key)) {
            hdFileId = driveIndex.get(key);
          }
        }
      }

      // Enrichissement des coloris & photos par coloris depuis VERIFIED_DRIVE_VARIANTS (si non définis dans col L du Sheet)
      let nextColors = p.colors;
      let nextColor = p.color;
      let nextColorImages = p.colorImages ? { ...p.colorImages } : undefined;
      let nextRawColorImages = p.rawColorImages ? { ...p.rawColorImages } : undefined;
      let extraVariantImgs = [];

      if (verified && Array.isArray(verified.colors) && verified.colors.length > 0 && !hasSheetColorImages) {
        nextColors = verified.colors.map((c) => c.name);
        nextColor = nextColors[0] || p.color;
        nextColorImages = {};
        nextRawColorImages = {};
        verified.colors.forEach((c) => {
          const cSlug = slugify(c.name);
          const vTag = c.id.slice(-6);
          const cProxy = `/api/products?productImg=${encodeURIComponent(p.id)}&color=${encodeURIComponent(cSlug)}&v=${encodeURIComponent(vTag)}`;
          nextColorImages[c.name] = cProxy;
          nextRawColorImages[cSlug] = `https://lh3.googleusercontent.com/d/${c.id}=w1600`;
          extraVariantImgs.push(cProxy);
        });
      }

      if (hdFileId) {
        const hdRawUrl = `https://lh3.googleusercontent.com/d/${hdFileId}=w1600`;
        const versionTag = hdFileId.slice(-6);
        const hdProxyUrl = `/api/products?productImg=${encodeURIComponent(p.id)}&v=${encodeURIComponent(versionTag)}`;
        const existingExtras = (p.images || []).filter((u) => u && u !== p.image && u !== hdProxyUrl);
        const mergedGallery = [hdProxyUrl, ...existingExtras, ...extraVariantImgs.filter((u) => !existingExtras.includes(u))];
        return {
          ...p,
          color: nextColor,
          colors: nextColors,
          colorImages: nextColorImages,
          rawColorImages: nextRawColorImages,
          rawImageUrl: hdRawUrl,
          image: hdProxyUrl,
          images: mergedGallery,
          hdImage: true
        };
      }

      if (alreadyHd) {
        const m = (p.rawImageUrl || '').match(/\/d\/([A-Za-z0-9_-]+)/);
        const versionTag = m ? m[1].slice(-6) : 'hd';
        const hdProxyUrl = `/api/products?productImg=${encodeURIComponent(p.id)}&v=${encodeURIComponent(versionTag)}`;
        const existingExtras = (p.images || []).filter((u) => u && u !== p.image && u !== hdProxyUrl);
        const mergedGallery = [hdProxyUrl, ...existingExtras, ...extraVariantImgs.filter((u) => !existingExtras.includes(u))];
        return {
          ...p,
          color: nextColor,
          colors: nextColors,
          colorImages: nextColorImages,
          rawColorImages: nextRawColorImages,
          image: hdProxyUrl,
          images: mergedGallery,
          hdImage: true
        };
      }

      return p;
    });

    // Si les 4 Vestes Pays du Drive ne sont pas encore recréées dans le Sheet, les inclure automatiquement
    const existingIds = new Set(parsed.map((p) => p.id));
    Object.keys(VERIFIED_DRIVE_VARIANTS).forEach((vid) => {
      if (existingIds.has(vid)) return;
      const v = VERIFIED_DRIVE_VARIANTS[vid];
      const colors = v.colors.map((c) => c.name);
      const mainVersion = v.mainId.slice(-6);
      const mainProxy = `/api/products?productImg=${encodeURIComponent(vid)}&v=${encodeURIComponent(mainVersion)}`;
      const colorImages = {};
      const rawColorImages = {};
      const gallery = [mainProxy];
      v.colors.forEach((c) => {
        const cSlug = slugify(c.name);
        const cProxy = `/api/products?productImg=${encodeURIComponent(vid)}&color=${encodeURIComponent(cSlug)}&v=${encodeURIComponent(c.id.slice(-6))}`;
        colorImages[c.name] = cProxy;
        rawColorImages[cSlug] = `https://lh3.googleusercontent.com/d/${c.id}=w1600`;
        gallery.push(cProxy);
      });
      parsed.push({
        id: vid,
        name: v.name,
        brand: 'Veste Pays',
        category: 'vestes',
        sheetCategory: 'Veste',
        price: v.price,
        priceOnRequest: false,
        costPrice: v.costPrice,
        condition: 'Neuf avec étiquettes (1:1)',
        conditionGrade: '1:1 Miroir',
        color: colors[0] || 'Noir',
        colors,
        colorImages,
        rawColorImages,
        sizes: ['XS', 'S', 'M', 'L', 'XL'],
        stock: { XS: 99, S: 99, M: 99, L: 99, XL: 99 },
        unlimitedStock: true,
        badge: 'VESTE',
        featured: true,
        image: mainProxy,
        images: gallery,
        rawImageUrl: `https://lh3.googleusercontent.com/d/${v.mainId}=w1600`,
        hdImage: true,
        description: `Veste Pays — ${v.name} (Veste).\nColoris disponibles : ${colors.join(', ')}.\nQualité 1:1 Miroir certifiée, finitions fidèles et contrôle qualité avant expédition.`,
        source: 'google_drive',
        status: 'Available'
      });
    });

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
  DEFAULT_DRIVE_FOLDER_ID,
  parseGoogleSheetHtml,
  getSheetProducts
};
