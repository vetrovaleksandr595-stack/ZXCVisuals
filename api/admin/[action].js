const crypto = require('crypto');
const {
  SITE_URL, PLANS, HttpError, rest, rpc, auth, handler, jsonBody, parseEmail, safeEqual, limit,
  startAdmin, endAdmin, isAdmin, sendMail, escapeHtml,
} = require('../_lib');
const { makeKey } = require('../_keygen');

const admin = (method, fn) => handler(method, async (req, res) => {
  if (!isAdmin(req)) throw new HttpError(401, 'Войдите в VIP-кабинет');
  return fn(req, res);
});

// Находит аккаунт по Email или создаёт новый. Пароль возвращается только для нового.
async function findOrCreateUser(email) {
  const [existing] = await rest(`users?email=eq.${encodeURIComponent(email)}&select=id&limit=1`);
  if (existing) return { id: existing.id, password: null };
  const password = crypto.randomBytes(12).toString('base64url');
  let id;
  try {
    const created = await auth('admin/users', { method: 'POST', body: { email, password, email_confirm: true } });
    id = created.id;
  } catch (error) {
    if (error.supabaseStatus !== 422) throw error;
    // В Auth запись есть, а профиля нет: прошлое создание оборвалось на середине.
    const link = await auth('admin/generate_link', { method: 'POST', body: { type: 'recovery', email } });
    id = link.id || link.user?.id;
    if (!id) throw error;
    await auth(`admin/users/${id}`, { method: 'PUT', body: { password } });
  }
  await rest('users', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: { id, email, email_verified: true } });
  return { id, password };
}

const actions = {
  login: handler('POST', async (req, res) => {
    const expectedEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    const expectedPassword = process.env.ADMIN_PASSWORD || '';
    if (!expectedEmail || !expectedPassword) {
      throw new HttpError(503, 'Задайте ADMIN_EMAIL и ADMIN_PASSWORD в настройках Vercel');
    }
    await limit(req, 'admin', 10, 900);
    const body = jsonBody(req);
    const emailOk = safeEqual(String(body.email || '').trim().toLowerCase(), expectedEmail);
    const passwordOk = safeEqual(String(body.password || ''), expectedPassword);
    if (!emailOk || !passwordOk) throw new HttpError(401, 'Неверный Email или пароль');
    startAdmin(res);
    return res.status(200).json({ ok: true });
  }),

  logout: handler('POST', async (req, res) => {
    endAdmin(res);
    return res.status(200).json({ ok: true });
  }),

  stats: admin('GET', async (req, res) => res.status(200).json(await rpc('admin_stats'))),

  search: admin('GET', async (req, res) => {
    const query = String(req.query.q || '').trim().slice(0, 200);
    if (query.length < 3) throw new HttpError(400, 'Введите минимум 3 символа');
    return res.status(200).json({ keys: await rpc('admin_search', { p_query: query }) });
  }),

  issue: admin('POST', async (req, res) => {
    const body = jsonBody(req);
    const email = parseEmail(body.email);
    const tariff = String(body.tariff || '');
    if (!email) throw new HttpError(400, 'Укажите корректный Email');
    if (!Object.hasOwn(PLANS, tariff)) throw new HttpError(400, 'Выберите тариф');
    const plan = PLANS[tariff];
    let key;
    try { key = makeKey(tariff); } catch (error) {
      console.error('keygen:', error.message);
      throw new HttpError(503, 'Проверьте SECRET_MASTER_KEY в Vercel: ключ не задан или не подходит к лаунчеру');
    }
    const user = await findOrCreateUser(email);
    const expiresAt = plan.days ? new Date(Date.now() + plan.days * 86400000).toISOString() : null;
    await rest('keys', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: { tariff, email, key_value: key, user_id: user.id, source: 'admin', expires_at: expiresAt },
    });
    const emailed = await sendMail(email, 'Доступ к ZXCVisuals', [
      `Тариф: ${plan.title}.`,
      `Лицензионный ключ: <strong>${escapeHtml(key)}</strong>`,
      ...(user.password ? [`Вход в кабинет: ${escapeHtml(email)}<br>Пароль: <strong>${escapeHtml(user.password)}</strong>`] : []),
      `<a href="${SITE_URL}/account.html">Открыть личный кабинет</a>`,
    ]);
    return res.status(200).json({
      email, password: user.password, key, tariff, expires_at: expiresAt, emailed,
      mail_configured: Boolean(process.env.RESEND_API_KEY),
    });
  }),

  key: admin('POST', async (req, res) => {
    const body = jsonBody(req);
    const keyId = Number(body.key_id);
    const days = Number(body.days || 0);
    if (!Number.isSafeInteger(keyId)) throw new HttpError(400, 'Ключ не выбран');
    if (body.action === 'extend' && !(Number.isInteger(days) && days >= 1 && days <= 3650)) {
      throw new HttpError(400, 'Укажите срок от 1 до 3650 дней');
    }
    const result = await rpc('admin_update_key', { p_key_id: keyId, p_action: String(body.action || ''), p_days: days });
    if (result === 'not_found') throw new HttpError(404, 'Ключ не найден');
    if (result === 'lifetime') throw new HttpError(409, 'Этот ключ и так бессрочный');
    if (result !== 'ok') throw new HttpError(400, 'Неизвестное действие');
    return res.status(200).json({ ok: true });
  }),
};

module.exports = (req, res) => {
  const action = String(req.query.action || '');
  if (!Object.hasOwn(actions, action)) return res.status(404).json({ error: 'Not found' });
  return actions[action](req, res);
};
