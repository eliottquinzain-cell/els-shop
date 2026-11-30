/**
 * ELS.SHOP - Synchronisation Directe en Temps Réel avec Google Sheets (Catalogue & Photos HD)
 * Placé dans /lib (hors /api) pour ne pas consommer de slot Serverless Function sur Vercel.
 * Lit directement la feuille Google Sheets (noms, marques, catégories, coloris, prix, statuts et photos).
 */

const DEFAULT_SHEET_ID = '10aBbbeJHAOUr1piEVviKenPUWs71jveLsX3diz4SmN4';
const DEFAULT_SHEET_GID = '1039717061';
const DEFAULT_DRIVE_FOLDER_ID = '1GaWx1ldU1ZgjBwkmW4MrwFuTcPqP_nCK';

// Correspondances HD vérifiées visuellement (utile quand plusieurs fichiers Drive partagent le même nom)
const VERIFIED_DRIVE_IMAGE_IDS = {
  'gs-veste-pays-veste-maroc': '1z4frikbBnwyr4sHAAyFtwMFy5WUq9AC7',
  'gs-veste-pays-veste-norvege': '1OZR1XnWVqUbgCzuoaVGeruuaUFII8QMz',
  'gs-veste-pays-veste-algerie': '1hgeCCBYlh0y-GDm7xhqhpJDkarbTrSwZ',
  'gs-veste-pays-veste-bresil': '1pTzO4hlN-nZFACmYAbS9bmaWVj3-7-ML'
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

    // Récupération de la photo (priorité à un lien Photo HD en col J/K si renseigné, sinon overlay ancré ou image inline en col C)
    const colJRaw = tdRawList[9] || '';
    const colKRaw = tdRawList[10] || '';
    const colJ = cells[9] || '';
    const colK = cells[10] || '';
    let imageUrl = extractUrlFromCell(colJRaw, colJ) || extractUrlFromCell(colKRaw, colK);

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
      // Si l'image n'est pas déjà un lien HD explicite (col J/K), on résout depuis Google Drive HD
      const alreadyHd = /^https?:\/\/lh3\.googleusercontent\.com\/d\//i.test(p.rawImageUrl || '');
      let hdFileId = '';
      if (!alreadyHd) {
        if (VERIFIED_DRIVE_IMAGE_IDS[p.id]) {
          hdFileId = VERIFIED_DRIVE_IMAGE_IDS[p.id];
        } else if (driveIndex && driveIndex.size > 0) {
          const key = `${slugify(p.brand)}::${slugify(p.name)}`;
          if (driveIndex.has(key)) {
            hdFileId = driveIndex.get(key);
          }
        }
      }

      if (hdFileId) {
        const hdRawUrl = `https://lh3.googleusercontent.com/d/${hdFileId}=w1600`;
        const versionTag = hdFileId.slice(-6);
        const hdProxyUrl = `/api/products?productImg=${encodeURIComponent(p.id)}&v=${encodeURIComponent(versionTag)}`;
        return {
          ...p,
          rawImageUrl: hdRawUrl,
          image: hdProxyUrl,
          images: [hdProxyUrl],
          hdImage: true
        };
      }

      if (alreadyHd) {
        const m = (p.rawImageUrl || '').match(/\/d\/([A-Za-z0-9_-]+)/);
        const versionTag = m ? m[1].slice(-6) : 'hd';
        const hdProxyUrl = `/api/products?productImg=${encodeURIComponent(p.id)}&v=${encodeURIComponent(versionTag)}`;
        return {
          ...p,
          image: hdProxyUrl,
          images: [hdProxyUrl],
          hdImage: true
        };
      }

      return p;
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
