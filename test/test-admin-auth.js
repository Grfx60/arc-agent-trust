const assert = require('assert');
const { isProtectedPath, checkAdmin, validateWebhookUrl } = require('../src/utils/admin-auth');

const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });
const none = { headers: {} };

// Korunan ve açık yollar
for (const p of ['/api/webhooks', '/api/webhooks/test', '/api/alerts', '/api/blacklist', '/api/watchlist', '/api/admin/check']) {
  assert.strictEqual(isProtectedPath(p), true, `${p} korunmalı`);
}
for (const p of ['/api/live-agent', '/api/history', '/api/leaderboard', '/api/stats', '/api/quick', '/health']) {
  assert.strictEqual(isProtectedPath(p), false, `${p} herkese açık olmalı`);
}

// ADMIN_TOKEN yoksa ya da kısaysa yönetim kapalı kalır
delete process.env.ADMIN_TOKEN;
assert.strictEqual(checkAdmin(bearer('anything-long-enough'), '10.0.0.1').status, 503);
process.env.ADMIN_TOKEN = 'short';
assert.strictEqual(checkAdmin(bearer('short'), '10.0.0.1').status, 503);

// Doğru ve yanlış anahtar
process.env.ADMIN_TOKEN = 'a-sufficiently-long-token';
assert.strictEqual(checkAdmin(bearer('a-sufficiently-long-token'), '10.0.0.2').ok, true);
assert.strictEqual(checkAdmin(bearer('wrong-wrong-wrong-x'), '10.0.0.3').status, 401);
assert.strictEqual(checkAdmin(none, '10.0.0.4').status, 401);

// Çok sayıda hatalı denemeden sonra aynı adres geçici olarak kilitlenir, diğer adresler etkilenmez
let last;
for (let i = 0; i < 12; i += 1) last = checkAdmin(bearer('bad-bad-bad-bad'), '10.0.0.9');
assert.strictEqual(last.status, 429);
assert.strictEqual(checkAdmin(bearer('a-sufficiently-long-token'), '10.0.0.9').status, 429);
assert.strictEqual(checkAdmin(bearer('a-sufficiently-long-token'), '10.0.0.10').ok, true);

// Webhook adresleri: dış https adresi tamam, iç ağ adresleri reddedilir
assert.strictEqual(validateWebhookUrl('https://hooks.slack.com/services/x'), null);
for (const bad of ['http://127.0.0.1:3100/x', 'http://localhost/x', 'http://192.168.1.5/x', 'http://10.0.0.1/x', 'http://169.254.169.254/x', 'ftp://example.com/x', 'not-a-url']) {
  assert.ok(validateWebhookUrl(bad), `${bad} reddedilmeli`);
}

console.log('Admin auth tests passed.');
