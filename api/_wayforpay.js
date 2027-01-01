const crypto = require('crypto');

// Подпись WayForPay: HMAC-MD5 от полей, соединённых через «;», ключ — SecretKey магазина.
function sign(fields) {
  return crypto.createHmac('md5', process.env.WAYFORPAY_SECRET_KEY)
    .update(fields.map(value => (value == null ? '' : String(value))).join(';'), 'utf8')
    .digest('hex');
}

const configured = () => Boolean(process.env.WAYFORPAY_MERCHANT && process.env.WAYFORPAY_SECRET_KEY);

module.exports = { sign, configured };
