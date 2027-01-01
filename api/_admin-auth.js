const crypto = require('crypto');

function sign(value) {
  return crypto.createHmac('sha256', process.env.ADMIN_PASSWORD || '').update(value).digest('base64url');
}

function cookieValue(req) {
  const header = req.headers.cookie || '';
  const item = header.split(';').map(part => part.trim()).find(part => part.startsWith('zxc_admin='));
  return item ? decodeURIComponent(item.slice('zxc_admin='.length)) : '';
}

function valid(req) {
  const [expires, mac, extra] = cookieValue(req).split('.');
  if (!expires || !mac || extra || !/^\d+$/.test(expires) || Number(expires) < Date.now()) return false;
  const expected = Buffer.from(sign(expires));
  const actual = Buffer.from(mac);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function issue(res) {
  const expires = String(Date.now() + 8 * 60 * 60 * 1000);
  const value = `${expires}.${sign(expires)}`;
  res.setHeader('Set-Cookie', `zxc_admin=${encodeURIComponent(value)}; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=28800`);
}

function clear(res) {
  res.setHeader('Set-Cookie', 'zxc_admin=; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
}

module.exports = { valid, issue, clear };
