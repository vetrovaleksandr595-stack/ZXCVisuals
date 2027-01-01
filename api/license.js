const { HttpError, rpc, handler, jsonBody, limit } = require('./_lib');

const ERRORS = {
  not_found: 'Ключ не найден',
  revoked: 'Ключ заблокирован',
  expired: 'Срок подписки истёк',
  other_pc: 'Ключ привязан к другому ПК. Сбросьте привязку в личном кабинете.',
};

// Онлайн-проверка для лаунчера: { key, hwid }, где hwid — SHA-256 из Api._hwid().
module.exports = handler('POST', async (req, res) => {
  const body = jsonBody(req);
  const key = String(body.key || '').replace(/\s/g, '').toUpperCase();
  const hwid = String(body.hwid || '').toLowerCase();
  if (!/^ZXC(30|90|LT)-[A-Z2-7]{109,122}$/.test(key) || !/^[0-9a-f]{64}$/.test(hwid)) {
    throw new HttpError(400, 'Неверный ключ или HWID');
  }
  await limit(req, 'license', 120, 3600);
  const { result, tariff, expires_at } = await rpc('activate_license', { p_key: key, p_hwid: hwid });
  if (result !== 'ok') return res.status(403).json({ ok: false, code: result, error: ERRORS[result] });
  return res.status(200).json({ ok: true, tariff, expires_at, now: new Date().toISOString() });
});
