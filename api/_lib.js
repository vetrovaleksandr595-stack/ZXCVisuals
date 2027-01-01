const crypto = require('crypto');

const SITE_URL = (process.env.SITE_URL || 'https://zxcvisuals-three.vercel.app').replace(/\/$/, '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SESSION_DAYS = 30;

// amount — копейки UAH (списывает WayForPay), rub — цена в рублях для витрины.
const PLANS = Object.freeze({
  '30': { name: 'ZXCVisuals 30 дней', title: '30 дней', amount: 9900, rub: 25000, days: 30 },
  '90': { name: 'ZXCVisuals 90 дней', title: '90 дней', amount: 16900, rub: 42000, days: 90 },
  forever: { name: 'ZXCVisuals Навсегда', title: 'Навсегда', amount: 39900, rub: 99000, days: null },
});

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Коды PostgREST/Postgres «нет таблицы, колонки или функции».
const SCHEMA_CODES = new Set(['42703', '42P01', '42883', 'PGRST202', 'PGRST204', 'PGRST205']);

async function supabase(path, { method = 'GET', body, headers = {}, apikey, bearer } = {}) {
  const base = process.env.SUPABASE_URL;
  const key = apikey || process.env.SUPABASE_SERVICE_KEY;
  if (!base || !key) {
    console.error('SUPABASE_URL or SUPABASE_SERVICE_KEY is not set');
    throw new HttpError(503, 'База данных ещё не подключена');
  }
  const response = await fetch(`${base.trim().replace(/\/$/, '')}${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${bearer || key}`,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* не JSON */ }
  if (!response.ok) {
    const error = new Error(`Supabase ${method} ${path.split('?')[0]} -> ${response.status}: ${text.slice(0, 300)}`);
    error.supabaseStatus = response.status;
    error.code = String(data?.error_code || data?.code || '');
    error.schema = SCHEMA_CODES.has(error.code);
    throw error;
  }
  return data;
}

const rest = (path, options) => supabase(`/rest/v1/${path}`, options);
const rpc = (name, args = {}) => supabase(`/rest/v1/rpc/${name}`, { method: 'POST', body: args });
const auth = (path, options) => supabase(`/auth/v1/${path}`, options);

// Общая обёртка: метод, запрет кеша и единый формат ошибок.
function handler(method, fn) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, private');
    if (req.method !== method) {
      res.setHeader('Allow', method);
      return res.status(405).json({ error: 'Метод не поддерживается' });
    }
    try {
      return await fn(req, res);
    } catch (error) {
      if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
      console.error(`${req.url.split('?')[0]}:`, error.message);
      if (error.schema) {
        return res.status(503).json({ error: 'База данных не обновлена: выполните supabase/schema.sql в Supabase' });
      }
      return res.status(500).json({ error: 'Сервис временно недоступен. Попробуйте позже.' });
    }
  };
}

function jsonBody(req) {
  let body;
  try { body = req.body; } catch { throw new HttpError(400, 'Некорректный запрос'); }
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { throw new HttpError(400, 'Некорректный запрос'); }
  }
  return body && typeof body === 'object' ? body : {};
}

function parseEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) ? email : null;
}

function safeEqual(a, b) {
  const digest = value => crypto.createHash('sha256').update(String(value)).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}

async function limit(req, name, max, windowSeconds, subject) {
  const who = subject || req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || 'local';
  const key = crypto.createHash('sha256').update(`${name}:${who}`).digest('hex');
  let allowed = true;
  try {
    allowed = await rpc('rate_hit', { p_key: key, p_limit: max, p_window_seconds: windowSeconds });
  } catch (error) {
    // Счётчик не должен отключать сайт, если сама база недоступна или не обновлена.
    console.error('rate limit:', error.message);
  }
  if (allowed === false) throw new HttpError(429, 'Слишком много попыток. Подождите немного.');
}

/* ---------- Подписанные cookie ---------- */
function sign(scope, value) {
  const secret = `${process.env.SUPABASE_SERVICE_KEY || ''}|${process.env.ADMIN_PASSWORD || ''}`;
  if (secret === '|') throw new HttpError(503, 'Вход ещё не настроен');
  return crypto.createHmac('sha256', secret).update(`${scope}|${value}`).digest('base64url');
}

function setCookie(res, name, value, maxAge, path) {
  res.setHeader('Set-Cookie', `${name}=${value}; Path=${path}; HttpOnly; Secure; SameSite=${name === 'zxc_admin' ? 'Strict' : 'Lax'}; Max-Age=${maxAge}`);
}

function readSigned(req, name) {
  const item = String(req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(`${name}=`));
  if (!item) return null;
  const raw = item.slice(name.length + 1);
  const dot = raw.lastIndexOf('.');
  const value = raw.slice(0, dot);
  if (dot < 1 || !safeEqual(raw.slice(dot + 1), sign(name, value))) return null;
  const parts = value.split('.');
  return Number(parts[parts.length - 1]) > Date.now() ? parts : null;
}

function startSession(res, user) {
  const value = `${user.id}.${user.session_version}.${Date.now() + SESSION_DAYS * 86400000}`;
  setCookie(res, 'zxc_session', `${value}.${sign('zxc_session', value)}`, SESSION_DAYS * 86400, '/');
}
const endSession = res => setCookie(res, 'zxc_session', '', 0, '/');

async function currentUser(req) {
  const parts = readSigned(req, 'zxc_session');
  if (!parts || !UUID.test(parts[0])) return null;
  const rows = await rest(`users?id=eq.${parts[0]}&select=id,email,created_at,email_verified,session_version&limit=1`);
  return rows[0] && String(rows[0].session_version) === parts[1] ? rows[0] : null;
}

function startAdmin(res) {
  const value = String(Date.now() + 8 * 3600000);
  setCookie(res, 'zxc_admin', `${value}.${sign('zxc_admin', value)}`, 8 * 3600, '/api/admin');
}
const endAdmin = res => setCookie(res, 'zxc_admin', '', 0, '/api/admin');
const isAdmin = req => Boolean(process.env.ADMIN_PASSWORD && readSigned(req, 'zxc_admin'));

/* ---------- Почта ---------- */
const escapeHtml = value => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// Возвращает true, если письмо принято. Ошибка почты не отменяет выдачу ключа.
async function sendMail(to, subject, lines) {
  if (!process.env.RESEND_API_KEY) return false;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.RESEND_FROM || 'ZXCVisuals <onboarding@resend.dev>',
        to: [to],
        subject,
        html: lines.map(line => `<p>${line}</p>`).join(''),
      }),
    });
    if (!response.ok) console.error('resend:', response.status, (await response.text()).slice(0, 200));
    return response.ok;
  } catch (error) {
    console.error('resend:', error.message);
    return false;
  }
}

module.exports = {
  SITE_URL, UUID, PLANS, HttpError, rest, rpc, auth, handler, jsonBody, parseEmail, safeEqual, limit,
  startSession, endSession, currentUser, startAdmin, endAdmin, isAdmin, sendMail, escapeHtml,
};
