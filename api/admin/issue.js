const { makeKey } = require('../_keygen');
const { valid } = require('../_admin-auth');

const PLANS = Object.freeze({ '30': 30, '90': 90, forever: null });

async function request(path, options = {}) {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!base || !key) throw new Error('Supabase admin access is not configured');
  const response = await fetch(`${base.replace(/\/$/, '')}${path}`, {
    ...options,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) throw new Error(`Supabase request failed (${response.status})`);
  return data;
}

module.exports = async function issueAccount(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!valid(req)) return res.status(401).json({ error: 'Войдите в VIP-кабинет' });
  const email = String(req.body?.email || '').trim().toLowerCase();
  const tariff = String(req.body?.tariff || '');
  if (!Object.prototype.hasOwnProperty.call(PLANS, tariff)) return res.status(400).json({ error: 'Выберите тариф' });
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Укажите корректный Email' });

  try {
    const password = require('crypto').randomBytes(24).toString('base64url');
    const user = await request('/auth/v1/admin/users', {
      method: 'POST',
      body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { zxcvisuals: true } }),
    });
    const licenseKey = makeKey(tariff);
    const days = PLANS[tariff];
    const expiresAt = days ? new Date(Date.now() + days * 86400000).toISOString() : null;
    await request('/rest/v1/users?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ id: user.id, email, role: 'user', license_key: licenseKey, tariff, expires_at: expiresAt }),
    });
    const link = await request('/auth/v1/admin/generate_link', {
      method: 'POST',
      body: JSON.stringify({ type: 'recovery', email, options: { redirect_to: `${process.env.SITE_URL || 'https://zxcvisuals-three.vercel.app'}/account.html` } }),
    });

    let emailed = false;
    if (process.env.RESEND_API_KEY) {
      const mail = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: process.env.RESEND_FROM || 'ZXCVisuals <onboarding@resend.dev>',
          to: [email],
          subject: 'Доступ к ZXCVisuals',
          html: `<p>Ваш тариф: ${tariff === 'forever' ? 'Навсегда' : `${tariff} дней`}.</p><p>Лицензионный ключ: <strong>${licenseKey}</strong></p><p><a href="${link.action_link}">Задать пароль и открыть кабинет</a></p>`,
        }),
      });
      if (!mail.ok) throw new Error('Resend could not deliver email');
      emailed = true;
    }
    return res.status(200).json({ ok: true, email, key: licenseKey, recovery_link: link.action_link, emailed });
  } catch (error) {
    console.error('admin issue:', error.message);
    return res.status(500).json({ error: 'Не удалось создать аккаунт. Проверьте настройки Supabase Auth и таблицу users.' });
  }
};
