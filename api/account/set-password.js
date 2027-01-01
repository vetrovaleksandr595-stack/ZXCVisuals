module.exports = async function setPassword(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const token = String(req.body?.access_token || '');
  const password = String(req.body?.password || '');
  const base = process.env.SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY;
  if (!base || !anon) return res.status(503).json({ error: 'Смена пароля пока не настроена' });
  if (token.length < 20 || password.length < 12 || password.length > 128) return res.status(400).json({ error: 'Пароль должен содержать минимум 12 символов' });
  try {
    const response = await fetch(`${base.replace(/\/$/, '')}/auth/v1/user`, {
      method: 'PUT', headers: { apikey: anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    if (!response.ok) return res.status(400).json({ error: 'Ссылка истекла. Запросите новый доступ у администратора.' });
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error('set password:', error.message);
    return res.status(500).json({ error: 'Не удалось сохранить пароль' });
  }
};
