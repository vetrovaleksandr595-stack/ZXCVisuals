const {
  SITE_URL, UUID, HttpError, rest, rpc, auth, handler, jsonBody, parseEmail, limit,
  startSession, endSession, currentUser, sendMail, escapeHtml,
} = require('../_lib');

const RESET_MS = 7 * 86400000;

function parsePassword(value) {
  const password = String(value || '');
  if (password.length < 8 || Buffer.byteLength(password) > 72) {
    throw new HttpError(400, 'Пароль должен быть от 8 до 72 символов');
  }
  return password;
}

async function requireUser(req) {
  const user = await currentUser(req);
  if (!user) throw new HttpError(401, 'Войдите в личный кабинет');
  return user;
}

async function ensureProfile(id, email) {
  await rest('users?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: { id, email },
  });
  const [user] = await rest(`users?id=eq.${id}&select=id,email,session_version&limit=1`);
  return user;
}

const actions = {
  register: handler('POST', async (req, res) => {
    const body = jsonBody(req);
    const email = parseEmail(body.email);
    if (!email) throw new HttpError(400, 'Укажите корректный Email');
    const password = parsePassword(body.password);
    await limit(req, 'register', 10, 3600);
    let created;
    try {
      // Почта подтверждается только через письмо восстановления, см. users.email_verified.
      created = await auth('admin/users', { method: 'POST', body: { email, password, email_confirm: true } });
    } catch (error) {
      if (error.supabaseStatus === 422 && /exist/.test(error.code + error.message)) {
        throw new HttpError(409, 'Аккаунт с таким Email уже есть. Войдите или восстановите пароль.');
      }
      if (error.supabaseStatus === 422) throw new HttpError(400, 'Пароль слишком простой. Придумайте другой.');
      throw error;
    }
    startSession(res, await ensureProfile(created.id, email));
    return res.status(200).json({ ok: true });
  }),

  login: handler('POST', async (req, res) => {
    const body = jsonBody(req);
    const email = parseEmail(body.email);
    const password = String(body.password || '');
    if (!email || !password) throw new HttpError(400, 'Введите Email и пароль');
    await limit(req, 'login', 30, 900);
    await limit(req, 'login-email', 10, 900, email);
    let session;
    try {
      session = await auth('token?grant_type=password', {
        method: 'POST', apikey: process.env.SUPABASE_ANON_KEY, body: { email, password },
      });
    } catch (error) {
      if (error.supabaseStatus === 400) throw new HttpError(401, 'Неверный Email или пароль');
      throw error;
    }
    startSession(res, await ensureProfile(session.user.id, email));
    return res.status(200).json({ ok: true });
  }),

  logout: handler('POST', async (req, res) => {
    endSession(res);
    return res.status(200).json({ ok: true });
  }),

  me: handler('GET', async (req, res) => {
    const user = await requireUser(req);
    const rows = await rest(`keys?user_id=eq.${user.id}&select=id,tariff,key_value,status,created_at,expires_at,hwid,hwid_reset_at&order=created_at.desc`);
    const now = Date.now();
    const keys = rows.map(row => ({
      id: row.id,
      tariff: row.tariff,
      key: row.key_value,
      status: row.status === 'revoked' ? 'revoked' : row.expires_at && Date.parse(row.expires_at) <= now ? 'expired' : 'active',
      created_at: row.created_at,
      expires_at: row.expires_at,
      hwid_bound: Boolean(row.hwid),
      next_reset_at: row.hwid_reset_at && Date.parse(row.hwid_reset_at) + RESET_MS > now
        ? new Date(Date.parse(row.hwid_reset_at) + RESET_MS).toISOString() : null,
    }));
    // Текущий тариф — действующий ключ с самым поздним окончанием; «Навсегда» важнее любого срока.
    const ends = key => (key.expires_at ? Date.parse(key.expires_at) : Infinity);
    const plan = keys.filter(key => key.status === 'active').sort((a, b) => (ends(a) < ends(b) ? 1 : -1))[0];
    return res.status(200).json({
      email: user.email,
      created_at: user.created_at,
      plan: plan ? { tariff: plan.tariff, expires_at: plan.expires_at } : null,
      keys,
    });
  }),

  claim: handler('POST', async (req, res) => {
    const user = await requireUser(req);
    const body = jsonBody(req);
    const key = String(body.key || '').replace(/\s/g, '').toUpperCase() || null;
    const orderId = UUID.test(String(body.order_id || '')) ? body.order_id : null;
    if (!key && !orderId) throw new HttpError(400, 'Вставьте лицензионный ключ');
    await limit(req, 'claim', 30, 3600);
    const result = await rpc('claim_key', { p_user_id: user.id, p_key: key, p_order_id: orderId });
    if (result === 'not_found') throw new HttpError(404, 'Ключ не найден');
    if (result === 'taken') throw new HttpError(409, 'Ключ уже привязан к другому аккаунту');
    return res.status(200).json({ ok: true });
  }),

  'hwid-reset': handler('POST', async (req, res) => {
    const user = await requireUser(req);
    const keyId = Number(jsonBody(req).key_id);
    if (!Number.isSafeInteger(keyId)) throw new HttpError(400, 'Ключ не выбран');
    const { result, next_reset_at } = await rpc('reset_key_hwid', { p_key_id: keyId, p_user_id: user.id });
    if (result === 'ok') return res.status(200).json({ ok: true });
    if (result === 'too_early') {
      return res.status(429).json({ error: 'Сбрасывать привязку можно раз в 7 дней', next_reset_at });
    }
    if (result === 'not_bound') throw new HttpError(409, 'Ключ ещё не привязан к ПК, сбрасывать нечего');
    if (result === 'revoked') throw new HttpError(403, 'Ключ заблокирован');
    throw new HttpError(404, 'Ключ не найден');
  }),

  forgot: handler('POST', async (req, res) => {
    const email = parseEmail(jsonBody(req).email);
    if (!email) throw new HttpError(400, 'Укажите корректный Email');
    await limit(req, 'forgot', 10, 3600);
    await limit(req, 'forgot-email', 3, 3600, email);
    const redirect = `${SITE_URL}/account.html`;
    try {
      if (process.env.RESEND_API_KEY) {
        const link = await auth(`admin/generate_link?redirect_to=${encodeURIComponent(redirect)}`, {
          method: 'POST', body: { type: 'recovery', email },
        });
        await sendMail(email, 'Восстановление пароля ZXCVisuals', [
          `<a href="${escapeHtml(link.action_link)}">Задать новый пароль</a>`,
          'Если вы не запрашивали восстановление, просто удалите это письмо.',
        ]);
      } else {
        await auth(`recover?redirect_to=${encodeURIComponent(redirect)}`, {
          method: 'POST', apikey: process.env.SUPABASE_ANON_KEY, body: { email },
        });
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      console.error('forgot:', error.message);
    }
    // Ответ одинаковый, чтобы по нему нельзя было узнать, есть ли такой аккаунт.
    return res.status(200).json({ ok: true });
  }),

  'set-password': handler('POST', async (req, res) => {
    const body = jsonBody(req);
    const token = String(body.access_token || '');
    const password = parsePassword(body.password);
    await limit(req, 'set-password', 10, 3600);
    let claims;
    try { claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')); } catch { claims = null; }
    // Токен должен быть получен по ссылке из письма, а не обычным входом по паролю.
    if (!claims || (claims.amr || []).some(item => item.method === 'password')) {
      throw new HttpError(400, 'Ссылка недействительна. Запросите новую.');
    }
    let updated;
    try {
      updated = await auth('user', { method: 'PUT', apikey: process.env.SUPABASE_ANON_KEY, bearer: token, body: { password } });
    } catch (error) {
      if (error.supabaseStatus === 422) throw new HttpError(400, 'Придумайте другой пароль: этот слишком простой или уже использовался.');
      if (error.supabaseStatus < 500) throw new HttpError(400, 'Ссылка истекла. Запросите новую.');
      throw error;
    }
    const user = await ensureProfile(updated.id, String(updated.email).toLowerCase());
    // Новая версия сессии завершает все прежние входы в аккаунт.
    const sessionVersion = user.session_version + 1;
    await rest(`users?id=eq.${user.id}`, { method: 'PATCH', body: { email_verified: true, session_version: sessionVersion } });
    await rpc('attach_by_email', { p_user_id: user.id });
    startSession(res, { id: user.id, session_version: sessionVersion });
    return res.status(200).json({ ok: true });
  }),
};

module.exports = (req, res) => {
  const action = String(req.query.action || '');
  if (!Object.hasOwn(actions, action)) return res.status(404).json({ error: 'Not found' });
  return actions[action](req, res);
};
