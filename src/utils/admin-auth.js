/**
 * Arc Agent Trust: yönetim uçları için basit token koruması.
 *
 * - ADMIN_TOKEN ortam değişkeni tanımlı değilse yönetim uçları KAPALI kalır (fail closed).
 * - Token `Authorization: Bearer <token>` başlığı ile gönderilir.
 * - Başarısız denemeler IP başına sınırlanır.
 */
'use strict';

const crypto = require('crypto');

const PROTECTED_PREFIXES = [
  '/api/webhooks',
  '/api/alerts',
  '/api/blacklist',
  '/api/watchlist',
  '/api/admin'
];

const MAX_FAILS   = 10;
const FAIL_WINDOW = 60_000;
const failsByIp   = new Map();

setInterval(() => {
  const cutoff = Date.now() - FAIL_WINDOW;
  for (const [ip, times] of failsByIp) {
    const fresh = times.filter(t => t > cutoff);
    if (fresh.length === 0) failsByIp.delete(ip);
    else failsByIp.set(ip, fresh);
  }
}, 5 * 60 * 1000).unref();

function isProtectedPath(pathname) {
  return PROTECTED_PREFIXES.some(p => pathname === p || pathname.startsWith(p + '/'));
}

function recentFails(ip) {
  const cutoff = Date.now() - FAIL_WINDOW;
  const fresh  = (failsByIp.get(ip) || []).filter(t => t > cutoff);
  failsByIp.set(ip, fresh);
  return fresh.length;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * @returns {{ok: true} | {ok: false, status: number, error: string}}
 */
function checkAdmin(req, ip) {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected || expected.length < 12) {
    return { ok: false, status: 503, error: 'Yönetim özellikleri kapalı: sunucuda en az 12 karakterlik ADMIN_TOKEN tanımlı değil.' };
  }
  if (recentFails(ip) >= MAX_FAILS) {
    return { ok: false, status: 429, error: 'Çok fazla hatalı deneme. Bir dakika sonra tekrar dene.' };
  }
  const header = String(req.headers['authorization'] || '');
  const token  = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token || !safeEqual(token, expected)) {
    failsByIp.get(ip).push(Date.now());
    return { ok: false, status: 401, error: 'Yönetici anahtarı gerekli veya hatalı.' };
  }
  return { ok: true };
}

/**
 * Webhook hedefi olarak kabul edilebilir mi? Yerel ve özel ağ adreslerini reddeder (SSRF önlemi).
 */
function validateWebhookUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { return 'Geçerli bir URL gir.'; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'Yalnızca http veya https desteklenir.';
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h === '[::1]' || h === '::1') {
    return 'Yerel adreslere webhook eklenemez.';
  }
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
      return 'Özel ağ adreslerine webhook eklenemez.';
    }
  }
  return null;
}

module.exports = { isProtectedPath, checkAdmin, validateWebhookUrl };
