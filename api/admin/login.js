const crypto = require('crypto');
const { issue } = require('../_admin-auth');

module.exports = function adminLogin(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const expectedEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const expectedPassword = process.env.ADMIN_PASSWORD || '';
  const matches = (a, b) => {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
  };
  if (!expectedEmail || !expectedPassword || !matches(email, expectedEmail) || !matches(password, expectedPassword)) {
    return res.status(401).json({ error: 'Неверный Email или пароль' });
  }
  issue(res);
  return res.status(200).json({ ok: true });
};
