/**
 * ELS.SHOP - API des Produits 1:1 avec Stockage Persistant GitHub
 * Synchronisation instantanée entre la Vitrine et le Back-Office Admin
 */

const { getProducts, saveProducts, getSettings } = require('./lib/storage');
const { requireAdmin } = require('./lib/auth');
const { getActiveOffers } = require('../lib/promos');

// Catalogue de démonstration 1:1 de secours
const DEMO_PRODUCTS = [
  {
    id: "els-001",
    name: "Alcatraz Pullover Hoodie",
    brand: "Corteiz",
    category: "sweats",
    price: 110,
    costPrice: 38,
    condition: "Neuf (1:1)",
    conditionGrade: "1:1 Miroir",
    color: "Triple Black",
    colors: ["Triple Black", "Gris Chiné", "Baby Blue"],
    sizes: ["XS", "S", "M", "L", "XL", "XXL"],
    stock: { "XS": 2, "S": 4, "M": 8, "L": 6, "XL": 3, "XXL": 2 },
    badge: "TOP 1:1",
    featured: true,
    image: "https://images.unsplash.com/photo-1556905055-8f358a7a47b2?auto=format&fit=crop&w=800&q=80",
    description: "Qualité 1:1 haute fidélité. Coton lourd 450 GSM avec broderie relief Alcatraz identique. Étiquettes intérieures, wash tags et sachet zippé officiel fournis."
  },
  {
    id: "els-002",
    name: "Wyndham Parka Black Label",
    brand: "Canada Goose",
    category: "vestes",
    price: 320,
    costPrice: 110,
    condition: "Neuf avec étiquettes (1:1)",
    conditionGrade: "1:1 Miroir",
    color: "Noir Mat",
    colors: ["Noir Mat", "Gris Graphite", "Bleu Marine"],
    sizes: ["XS", "S", "M", "L", "XL", "XXL"],
    stock: { "XS": 2, "S": 3, "M": 6, "L": 5, "XL": 3, "XXL": 2 },
    badge: "1:1 BEST-SELLER",
    featured: true,
    optionsTitle: "Garnissage & Matière",
    options: [
      { name: "Plume de canard (Duvet naturel 1:1)", price: 320, costPrice: 110 },
      { name: "Coton (Rembourrage thermique standard)", price: 210, costPrice: 70 }
    ],
    image: "https://images.unsplash.com/photo-1544923246-77307dd654cb?auto=format&fit=crop&w=800&q=80",
    description: "Version 1:1 Miroir de la parka Wyndham. Tissu Arctic Tech® déperlant et coupe-vent, garnissage au choix (Plume de canard haute isolation thermique ou Coton thermique standard). Écusson Black Label brodé au millimètre sur le bras gauche, zips métalliques YKK® étanches double sens, fourrure de capuche amovible et hologramme d'authenticité intérieur 1:1."
  },
  {
    id: "els-003",
    name: "Beta LT Jacket GORE-TEX",
    brand: "Arc'teryx",
    category: "vestes",
    price: 195,
    costPrice: 65,
    condition: "Neuf avec étiquettes (1:1)",
    conditionGrade: "1:1 Miroir",
    color: "Black Sapphire",
    colors: ["Black Sapphire", "Gris Forêt", "Bleu Cobalt"],
    sizes: ["S", "M", "L", "XL"],
    stock: { "S": 3, "M": 6, "L": 4, "XL": 2 },
    badge: "TECHWEAR 1:1",
    featured: true,
    image: "https://images.unsplash.com/photo-1544441893-675973e31985?auto=format&fit=crop&w=800&q=80",
    description: "Version 1:1 imperméable avec membrane technique déperlante et zips thermocollés étanches. Logo oiseau brodé haute définition."
  },
  {
    id: "els-004",
    name: "Air Jordan 1 Low x Travis Scott 'Reverse Mocha'",
    brand: "Jordan",
    category: "chaussures",
    price: 180,
    costPrice: 60,
    condition: "Neuf boîte complète (1:1)",
    conditionGrade: "1:1 Miroir",
    color: "Sail / Ridgerock",
    colors: ["Sail / Ridgerock", "Black Phantom"],
    sizes: ["40", "41", "42", "42.5", "43", "44", "45"],
    stock: { "40": 2, "41": 3, "42": 6, "42.5": 4, "43": 5, "44": 3, "45": 2 },
    badge: "1:1 SNEAKER",
    featured: true,
    image: "https://images.unsplash.com/photo-1595950653106-6c9ebd614d3a?auto=format&fit=crop&w=800&q=80",
    description: "Batch 1:1 premium. Cuir suédé véritable, nubuck réactif, swoosh inversé aux finitions nettes. Livrée avec boîte spéciale et 4 paires de lacets Cactus Jack."
  },
  {
    id: "els-005",
    name: "8-Ball Mohair Knit Sweater",
    brand: "Stüssy",
    category: "sweats",
    price: 125,
    costPrice: 42,
    condition: "Neuf (1:1)",
    conditionGrade: "1:1 Miroir",
    color: "Black / Natural",
    colors: ["Black / Natural", "White / Navy"],
    sizes: ["S", "M", "L", "XL"],
    stock: { "S": 3, "M": 5, "L": 5, "XL": 2 },
    badge: "BEST-SELLER",
    featured: true,
    image: "https://images.unsplash.com/photo-1620799140408-edc6dcb6d633?auto=format&fit=crop&w=800&q=80",
    description: "Tricot en mohair brossé haute fidélité 1:1. Motif 8-Ball centré au dos, toucher ultra doux sans bouloche. Étiquettes de col et de lavage conformes."
  }
];

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Token');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const { searchParams } = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  const category = searchParams.get('category');
  const brand = searchParams.get('brand');
  const id = searchParams.get('id');
  const action = searchParams.get('action');
  const proxyImg = searchParams.get('proxyImg');
  const productImg = searchParams.get('productImg');
  const yupooImg = searchParams.get('yupooImg');

  // ==========================================
  // GET: Proxy direct d'image Yupoo (Anti-Hotlink bypass Referer)
  // ==========================================
  if (req.method === 'GET' && yupooImg) {
    try {
      if (!/^https?:\/\/[a-z0-9.-]*yupoo\.com\//i.test(yupooImg)) {
        return res.status(400).send('URL non autorisée');
      }
      const imgRes = await fetch(yupooImg, {
        headers: {
          'Referer': 'https://guoxiaofeng123.x.yupoo.com/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        }
      });
      if (!imgRes.ok) {
        return res.status(imgRes.status).send('Erreur Yupoo');
      }
      const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
      const arrayBuf = await imgRes.arrayBuffer();
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=2592000, s-maxage=2592000, immutable');
      return res.status(200).send(Buffer.from(arrayBuf));
    } catch (err) {
      return res.status(500).send(err.message);
    }
  }

  // ==========================================
  // GET / HEAD: Image directe d'un article (Proxy same-origin + CDN cache 24h pour Boutique, Stripe & WhatsApp)
  // ==========================================
  if ((req.method === 'GET' || req.method === 'HEAD') && productImg) {
    try {
      const allProducts = await getProducts();
      const prod = allProducts.find(p => p.id === productImg);
      const colorParam = (searchParams.get('color') || '').trim().toLowerCase();
      const colorRawImg = (colorParam && prod && prod.rawColorImages && prod.rawColorImages[colorParam])
        ? prod.rawColorImages[colorParam]
        : '';
      const rawImg = colorRawImg || ((prod && prod.rawImageUrl)
        ? prod.rawImageUrl
        : ((prod && Array.isArray(prod.images) && prod.images[0]) ? prod.images[0] : (prod ? prod.image : '')));
      if (rawImg && rawImg.startsWith('data:image/')) {
        const match = rawImg.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (match) {
          const mimeType = match[1];
          const imgBuffer = Buffer.from(match[2], 'base64');
          res.setHeader('Content-Type', mimeType);
          res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
          res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400');
          return req.method === 'HEAD' ? res.status(200).end() : res.status(200).send(imgBuffer);
        }
      }
      // Détection des images Yupoo pour streamer le buffer avec le header Referer
      let directYupoo = null;
      if (rawImg) {
        if (rawImg.includes('yupooImg=')) {
          const m = rawImg.match(/yupooImg=([^&]+)/);
          if (m) directYupoo = decodeURIComponent(m[1]);
        } else if (rawImg.includes('photo.yupoo.com')) {
          directYupoo = rawImg;
        }
      }
      if (directYupoo) {
        const yupooRes = await fetch(directYupoo, {
          headers: {
            'Referer': 'https://guoxiaofeng123.x.yupoo.com/',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        });
        if (yupooRes.ok) {
          const contentType = yupooRes.headers.get('content-type') || 'image/jpeg';
          const buf = Buffer.from(await yupooRes.arrayBuffer());
          res.setHeader('Content-Type', contentType);
          res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
          res.setHeader('Cache-Control', 'public, max-age=2592000, s-maxage=2592000, immutable');
          return req.method === 'HEAD' ? res.status(200).end() : res.status(200).send(buf);
        }
      }
      if (rawImg && /^https?:\/\/(docs\.google\.com\/sheets-images-rt\/|lh3\.googleusercontent\.com\/|drive\.google\.com\/)/i.test(rawImg)) {
        const gsRes = await fetch(rawImg, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ELS-Shop-ImageProxy/1.0)' }
        });
        if (gsRes.ok) {
          const contentType = gsRes.headers.get('content-type') || 'image/jpeg';
          const buf = Buffer.from(await gsRes.arrayBuffer());
          res.setHeader('Content-Type', contentType);
          res.setHeader('Content-Length', String(buf.length));
          res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
          res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
          return req.method === 'HEAD' ? res.status(200).end() : res.status(200).send(buf);
        }
      }
      if (rawImg && /^https?:\/\//i.test(rawImg)) {
        res.writeHead(302, { Location: rawImg });
        return res.end();
      }
      res.writeHead(302, { Location: 'https://images.unsplash.com/photo-1556905055-8f358a7a47b2?auto=format&fit=crop&w=800&q=80' });
      return res.end();
    } catch (err) {
      return res.status(500).end();
    }
  }

  // ==========================================
  // GET: Proxy image externe (pour le recadrage 1:1 sans blocage CORS)
  // ==========================================
  if (req.method === 'GET' && proxyImg) {
    try {
      if (!/^https?:\/\//i.test(proxyImg)) {
        return res.status(400).json({ success: false, error: 'URL invalide' });
      }
      const fetchHeaders = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
      if (proxyImg.includes('yupoo.com')) {
        fetchHeaders['Referer'] = 'https://guoxiaofeng123.x.yupoo.com/';
      }
      const imgRes = await fetch(proxyImg, {
        headers: fetchHeaders
      });
      if (!imgRes.ok) {
        return res.status(400).json({ success: false, error: 'Impossible de récupérer l\'image' });
      }
      const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
      const arrayBuf = await imgRes.arrayBuffer();
      const b64 = Buffer.from(arrayBuf).toString('base64');
      return res.status(200).json({
        success: true,
        dataUrl: `data:${contentType};base64,${b64}`
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  }

  // ==========================================
  // GET: Consultation du catalogue (100% Google Sheets en direct)
  // Public : uniquement les articles avec un Prix Revente > 0
  // Admin HQ : tous les articles du Sheet (pour suivre ceux restant à pricer)
  // ==========================================
  if (req.method === 'GET') {
    const forceRefresh = searchParams.get('refresh') === '1' || searchParams.get('refresh') === 'true';
    const wantUnpriced = searchParams.get('includeUnpriced') === '1' || searchParams.get('includeUnpriced') === 'true';
    const isAdminRequest = Boolean(requireAdmin(req));
    const includeUnpriced = Boolean(wantUnpriced && isAdminRequest);
    const [fetchedProducts, settings] = await Promise.all([
      getProducts({ bypassCache: forceRefresh }),
      getSettings()
    ]);
    const imageCrops = (settings && settings.imageCrops) || {};
    let allProducts = fetchedProducts.map(p => ({
      ...p,
      imageCrop: imageCrops[p.id] || null
    }));

    if (!includeUnpriced) {
      allProducts = allProducts.filter(p => Number(p.price) > 0);
    }

    const sanitizeForPublic = (p) => {
      const copy = { ...p };
      delete copy.rawImageUrl;
      delete copy.rawColorImages;
      if (!includeUnpriced) {
        delete copy.costPrice;
      }
      return copy;
    };

    if (id) {
      const product = allProducts.find(p => p.id === id);
      if (!product) {
        return res.status(404).json({ success: false, error: 'Article introuvable' });
      }
      return res.status(200).json({ success: true, product: sanitizeForPublic(product) });
    }

    let filtered = [...allProducts];

    if (category && category !== 'all') {
      const catLower = category.toLowerCase();
      filtered = filtered.filter(p => {
        const pCat = (p.category || '').toLowerCase();
        if (catLower === 'chaussures' || catLower === 'sneakers') {
          return pCat === 'chaussures' || pCat === 'sneakers';
        }
        if (catLower === 'doudoune' || catLower === 'doudounes') {
          return pCat === 'doudounes' || pCat === 'doudoune';
        }
        return pCat === catLower;
      });
    }

    if (brand && brand !== 'all') {
      filtered = filtered.filter(p => (p.brand || '').toLowerCase() === brand.toLowerCase());
    }

    const uniqueBrands = [...new Set(allProducts.map(p => p.brand).filter(Boolean))].sort();

    const { RAFFLE_CONFIG } = require('../lib/stripe');
    const raffleEntries = Array.isArray(settings && settings.raffleEntries) ? settings.raffleEntries : [];
    const nowMs = Date.now();
    const startMs = Date.parse(RAFFLE_CONFIG.startsAt);
    const drawMs = Date.parse(RAFFLE_CONFIG.drawAt);
    const uniqueParticipants = new Set(
      raffleEntries.map((e) => String((e && (e.email || e.phone || e.id)) || '').toLowerCase()).filter(Boolean)
    ).size;
    const totalTickets = raffleEntries.reduce((s, e) => s + (Number(e && e.ticketsCount) || 1), 0);

    return res.status(200).json({
      success: true,
      source: 'google_sheets',
      pricedOnly: !includeUnpriced,
      count: filtered.length,
      brands: uniqueBrands,
      offers: getActiveOffers(settings),
      raffle: {
        ...RAFFLE_CONFIG,
        started: nowMs >= startMs,
        ended: nowMs >= drawMs,
        participantsCount: uniqueParticipants,
        totalTickets
      },
      products: filtered.map(sanitizeForPublic)
    });
  }

  // ==========================================
  // MUTATIONS (POST, PUT, DELETE) -> Requiert AUTH ADMIN
  // ==========================================
  const admin = requireAdmin(req);
  if (!admin) {
    return res.status(401).json({
      success: false,
      error: 'Accès refusé. Veuillez vous connecter avec le compte Eliott ou Ilies.'
    });
  }

  // Action: Réinitialiser vers les produits de démo
  if (req.method === 'POST' && action === 'reset_demo') {
    try {
      await saveProducts(DEMO_PRODUCTS, admin.displayName);
      return res.status(200).json({
        success: true,
        message: 'Catalogue réinitialisé avec les pièces démo 1:1.',
        products: DEMO_PRODUCTS
      });
    } catch (e) {
      return res.status(500).json({ success: false, error: e.message });
    }
  }

  // POST: Créer et publier un nouveau produit
  if (req.method === 'POST') {
    try {
      let body = req.body;
      if (typeof body === 'string') body = JSON.parse(body || '{}');

      const { name, brand, category, price, costPrice, image, images, description, sizes, stock, conditionGrade, badge, color, colors, options, optionsTitle, unlimitedStock } = body;

      if (!name || !price) {
        return res.status(400).json({ success: false, error: 'Nom et prix de vente obligatoires' });
      }

      let allProducts = await getProducts();
      const newId = 'els-' + Date.now().toString().slice(-5);

      const defaultImg = 'https://images.unsplash.com/photo-1556905055-8f358a7a47b2?auto=format&fit=crop&w=800&q=80';
      const imagesArr = Array.isArray(images) && images.filter(Boolean).length > 0
        ? images.filter(Boolean)
        : [image || defaultImg];
      const primaryImage = imagesArr[0] || defaultImg;

      const isUnlimited = unlimitedStock === true;
      const sizeArr = Array.isArray(sizes) && sizes.length > 0 ? sizes : ["S", "M", "L", "XL"];
      const stockObj = stock || {};
      sizeArr.forEach(s => {
        if (stockObj[s] === undefined) stockObj[s] = isUnlimited ? 999 : 3;
      });

      const colorsArr = Array.isArray(colors) && colors.length > 0 
        ? colors 
        : (color ? [color] : ['Noir']);
      const defaultColor = color || colorsArr[0] || 'Noir';

      const optionsArr = Array.isArray(options) ? options.map(opt => {
        const optSizes = Array.isArray(opt.sizes) ? opt.sizes : sizeArr;
        const optStock = opt.stock && typeof opt.stock === 'object' ? opt.stock : {};
        optSizes.forEach(s => {
          if (optStock[s] === undefined) {
            optStock[s] = isUnlimited ? 999 : ((stockObj && stockObj[s] !== undefined) ? stockObj[s] : 3);
          } else {
            optStock[s] = Number(optStock[s]) || 0;
          }
        });
        return {
          name: String(opt.name || '').trim(),
          price: Number(opt.price || price),
          costPrice: Number(opt.costPrice !== undefined ? opt.costPrice : (costPrice || Math.round(Number(opt.price || price) * 0.35))),
          stock: optStock
        };
      }).filter(opt => opt.name) : [];

      // Si l'article possède des options, synchroniser le stock global avec la somme des options
      if (optionsArr.length > 0 && !isUnlimited) {
        sizeArr.forEach(s => {
          stockObj[s] = optionsArr.reduce((sum, o) => sum + (o.stock[s] || 0), 0);
        });
      }

      const newProduct = {
        id: newId,
        name,
        brand: (brand || 'Marque Streetwear').trim(),
        category: category || 'sweats',
        price: Number(price),
        costPrice: Number(costPrice || Math.round(Number(price) * 0.35)),
        condition: 'Neuf (1:1)',
        conditionGrade: conditionGrade || '1:1 Miroir',
        color: defaultColor,
        colors: colorsArr,
        sizes: sizeArr,
        stock: stockObj,
        unlimitedStock: isUnlimited,
        options: optionsArr,
        optionsTitle: (optionsTitle || 'Garnissage & Matière').trim(),
        badge: badge || 'NOUVEAU 1:1',
        featured: body.featured === true,
        image: primaryImage,
        images: imagesArr,
        description: description || 'Qualité 1:1 supérieure avec finitions et étiquettes identiques.',
        createdAt: new Date().toISOString(),
        createdBy: admin.displayName
      };

      allProducts.unshift(newProduct);
      await saveProducts(allProducts, admin.displayName);

      return res.status(201).json({
        success: true,
        message: `Produit "${name}" publié par ${admin.displayName} !`,
        product: newProduct
      });
    } catch (e) {
      return res.status(500).json({ success: false, error: e.message });
    }
  }

  // PUT: Mettre à jour un produit ou ses stocks
  if (req.method === 'PUT') {
    try {
      let body = req.body;
      if (typeof body === 'string') body = JSON.parse(body || '{}');

      const prodId = body.id || id;
      if (!prodId) {
        return res.status(400).json({ success: false, error: 'ID produit manquant' });
      }

      let allProducts = await getProducts();
      const idx = allProducts.findIndex(p => p.id === prodId);
      if (idx === -1) {
        return res.status(404).json({ success: false, error: 'Article introuvable' });
      }

      if (Array.isArray(body.options)) {
        const sizeArr = Array.isArray(body.sizes) ? body.sizes : (allProducts[idx].sizes || ["S", "M", "L", "XL"]);
        const basePrice = Number(body.price !== undefined ? body.price : allProducts[idx].price);
        const baseCost = Number(body.costPrice !== undefined ? body.costPrice : (allProducts[idx].costPrice || Math.round(basePrice * 0.35)));

        const optionsArr = body.options.map(opt => {
          const optSizes = Array.isArray(opt.sizes) ? opt.sizes : sizeArr;
          const optStock = opt.stock && typeof opt.stock === 'object' ? opt.stock : {};
          optSizes.forEach(s => {
            if (optStock[s] === undefined) {
              optStock[s] = (body.stock && body.stock[s] !== undefined) ? body.stock[s] : 3;
            } else {
              optStock[s] = Number(optStock[s]) || 0;
            }
          });
          return {
            name: String(opt.name || '').trim(),
            price: Number(opt.price !== undefined ? opt.price : basePrice),
            costPrice: Number(opt.costPrice !== undefined ? opt.costPrice : (baseCost || Math.round(Number(opt.price || basePrice) * 0.35))),
            stock: optStock
          };
        }).filter(opt => opt.name);

        body.options = optionsArr;
        if (optionsArr.length > 0) {
          const newStock = {};
          sizeArr.forEach(s => {
            newStock[s] = optionsArr.reduce((sum, o) => sum + (o.stock[s] || 0), 0);
          });
          body.stock = newStock;
        }
      }

      if (Array.isArray(body.images) && body.images.filter(Boolean).length > 0) {
        body.images = body.images.filter(Boolean);
        body.image = body.images[0];
      } else if (body.image) {
        body.images = Array.isArray(allProducts[idx].images) && allProducts[idx].images.length > 1
          ? [body.image, ...allProducts[idx].images.slice(1)]
          : [body.image];
      }

      allProducts[idx] = {
        ...allProducts[idx],
        ...body,
        id: prodId,
        updatedAt: new Date().toISOString(),
        updatedBy: admin.displayName
      };

      await saveProducts(allProducts, admin.displayName);

      return res.status(200).json({
        success: true,
        message: 'Produit mis à jour avec succès !',
        product: allProducts[idx]
      });
    } catch (e) {
      return res.status(500).json({ success: false, error: e.message });
    }
  }

  // DELETE: Supprimer un produit
  if (req.method === 'DELETE') {
    const prodId = id || (req.body && req.body.id);
    if (!prodId) {
      return res.status(400).json({ success: false, error: 'ID produit requis pour la suppression' });
    }

    try {
      let allProducts = await getProducts();
      const initialCount = allProducts.length;
      allProducts = allProducts.filter(p => p.id !== prodId);

      if (allProducts.length === initialCount) {
        return res.status(404).json({ success: false, error: 'Article introuvable' });
      }

      await saveProducts(allProducts, admin.displayName);

      return res.status(200).json({
        success: true,
        message: `Article supprimé avec succès par ${admin.displayName} !`,
        count: allProducts.length
      });
    } catch (e) {
      return res.status(500).json({ success: false, error: e.message });
    }
  }

  return res.status(405).json({ success: false, error: 'Méthode non autorisée' });
};
