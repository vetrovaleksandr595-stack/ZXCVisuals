module.exports = async function accountLogin(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const base = process.env.SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_KEY;
  if (!base || !anon || !service) return res.status(503).json({ error: 'Вход в кабинет пока не настроен' });
  try {
    const response = await fetch(`${base.replace(/\/$/, '')}/auth/v1/token?grant_type=password`, {
      method: 'POST', headers: { apikey: anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) return res.status(401).json({ error: 'Проверьте Email и пароль' });
    const userResponse = await fetch(`${base.replace(/\/$/, '')}/rest/v1/users?id=eq.${encodeURIComponent(data.user.id)}&select=email,role,license_key,tariff,expires_at&limit=1`, {
      headers: { apikey: service, Authorization: `Bearer ${service}` },
    });
    const rows = await userResponse.json().catch(() => []);
    if (!userResponse.ok || !rows.length) return res.status(403).json({ error: 'Для этого аккаунта ещё не назначен доступ' });
    return res.status(200).json({ access_token: data.access_token, refresh_token: data.refresh_token, account: rows[0] });
  } catch (error) {
    console.error('account login:', error.message);
    return res.status(500).json({ error: 'Не удалось войти. Попробуйте позже.' });
  }
};
