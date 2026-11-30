/**
 * ELS.SHOP - Module d'Authentification Administrateur
 * Gère les comptes Eliott et Ilies avec droits identiques
 */

const crypto = require('crypto');

const JWT_SECRET = process.env.JWT_SECRET || 'ELS_SHOP_JWT_SUPER_SECRET_KEY_2026_X99';
const SALT = 'ELS_SHOP_ADMIN_SECURITY_SALT_2026';

function hashPassword(password) {
  return crypto.createHash('sha256').update(password + SALT).digest('hex');
}

// Les 2 comptes administrateurs avec droits équivalents
const ADMIN_ACCOUNTS = {
  eliott: {
    username: 'eliott',
    displayName: 'Eliott',
    role: 'Super Admin',
    // Hash pour 'Eliott2026'
    passwordHash: hashPassword('Eliott2026')
  },
  ilies: {
    username: 'ilies',
    displayName: 'Ilies',
    role: 'Super Admin',
    // Hash pour 'Ilies2026'
    passwordHash: hashPassword('Ilies2026')
  }
};

const DEFAULT_SUPPLIER_PASSWORD = process.env.SUPPLIER_PORTAL_PASSWORD || 'ELS-SUP-2026-K9X4';

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyAdminCredentials(username, password) {
  if (!username || !password) return null;
  const userKey = username.trim().toLowerCase();
  const account = ADMIN_ACCOUNTS[userKey];
  if (!account) return null;

  const inputHash = hashPassword(password.trim());
  if (safeEqual(inputHash, account.passwordHash)) {
    return {
      username: account.username,
      displayName: account.displayName,
      role: account.role
    };
  }
  return null;
}

function verifySupplierPassword(password, customPassword = '') {
  if (!password || typeof password !== 'string') return false;
  const expected = String(customPassword || DEFAULT_SUPPLIER_PASSWORD).trim();
  if (!expected) return false;
  return safeEqual(hashPassword(password.trim()), hashPassword(expected));
}

function generateToken(user, expiresInDays = 14) {
  const payload = {
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    exp: Math.floor(Date.now() / 1000) + (expiresInDays * 24 * 3600)
  };
  const str = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', JWT_SECRET).update(str).digest('base64url');
  return `${str}.${signature}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [payloadB64, signature] = parts;
  const expectedSignature = crypto.createHmac('sha256', JWT_SECRET).update(payloadB64).digest('base64url');

  if (!safeEqual(signature, expectedSignature)) return null;

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
      return null; // Expiré
    }
    return payload;
  } catch (e) {
    return null;
  }
}

function extractBearerToken(req, headerKey, cookieKey) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.substring(7).trim();
  }
  if (headerKey && req.headers[headerKey]) {
    return String(req.headers[headerKey]).trim();
  }
  if (cookieKey && req.headers.cookie) {
    const regex = new RegExp(`${cookieKey}=([^;]+)`);
    const match = req.headers.cookie.match(regex);
    if (match) return match[1].trim();
  }
  return null;
}

function requireAdmin(req) {
  const token = extractBearerToken(req, 'x-admin-token', 'els_admin_token');
  const user = verifyToken(token);
  if (!user || user.role !== 'Super Admin') return null;
  return user;
}

function requireSupplier(req) {
  const token = extractBearerToken(req, 'x-supplier-token', 'els_supplier_token');
  const user = verifyToken(token);
  if (!user || user.role !== 'Supplier') return null;
  return user;
}

module.exports = {
  ADMIN_ACCOUNTS,
  DEFAULT_SUPPLIER_PASSWORD,
  hashPassword,
  verifyAdminCredentials,
  verifySupplierPassword,
  generateToken,
  verifyToken,
  requireAdmin,
  requireSupplier
};
