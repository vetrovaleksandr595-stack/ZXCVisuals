const crypto = require('crypto');

// Подпись WayForPay: HMAC-MD5 от полей, соединённых через «;», ключ — SecretKey магазина.
function sign(fields) {
  return crypto.createHmac('md5', process.env.WAYFORPAY_SECRET_KEY)
    .update(fields.map(value => (value == null ? '' : String(value))).join(';'), 'utf8')
    .digest('hex');
}

// Секрет демо-магазинов WayForPay (test_merch_n1 и подобных) опубликован в их документации:
// с ним любой может подделать вебхук и получить ключ. Такой магазин считаем не настроенным.
function configured() {
  const merchant = (process.env.WAYFORPAY_MERCHANT || '').trim();
  if (!merchant || !process.env.WAYFORPAY_SECRET_KEY) return false;
  if (/^test_merch/i.test(merchant)) {
    console.error('WAYFORPAY_MERCHANT is a public demo merchant: payments are disabled');
    return false;
  }
  return true;
}

module.exports = { sign, configured };
