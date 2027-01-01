const { SITE_URL, UUID, PLANS, HttpError, rest, rpc, handler, safeEqual, sendMail, escapeHtml } = require('./_lib');
const { makeKey } = require('./_keygen');
const { sign, configured } = require('./_wayforpay');

// WayForPay шлёт JSON, но заголовок Content-Type бывает form-urlencoded, поэтому читаем сырое тело.
async function readRaw(req) {
  const chunks = [];
  try {
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
  } catch { /* поток уже прочитан средой выполнения */ }
  if (chunks.length) return Buffer.concat(chunks).toString('utf8');
  let body;
  try { body = req.body; } catch { return ''; }
  if (typeof body === 'string') return body;
  if (!body || typeof body !== 'object') return '';
  const entries = Object.entries(body);
  if (entries.length && entries[0][0].trim().startsWith('{')) {
    return entries.map(([key, value]) => (value === '' ? key : `${key}=${value}`)).join('&');
  }
  return JSON.stringify(body);
}

function parseEvent(raw) {
  const text = raw.trim();
  for (const candidate of [() => text, () => decodeURIComponent(text.replace(/\+/g, ' ')).replace(/=$/, '')]) {
    try {
      const value = JSON.parse(candidate());
      if (value && typeof value === 'object') return value;
    } catch { /* пробуем следующий вариант */ }
  }
  throw new HttpError(400, 'Invalid body');
}

module.exports = handler('POST', async (req, res) => {
  if (!configured()) throw new HttpError(503, 'Payment provider is not configured');
  const raw = await readRaw(req);
  const event = parseEvent(raw);

  // JSON.parse превращает 99.00 в 99, а подпись считается по исходной записи числа.
  const amounts = [event.amount, /"amount"\s*:\s*"?([\d.]+)/.exec(raw)?.[1]];
  const validSignature = amounts.some(amount => amount != null && safeEqual(
    String(event.merchantSignature || '').toLowerCase(),
    sign([event.merchantAccount, event.orderReference, amount, event.currency, event.authCode,
      event.cardPan, event.transactionStatus, event.reasonCode]),
  ));
  if (event.merchantAccount !== process.env.WAYFORPAY_MERCHANT || !validSignature) {
    throw new HttpError(401, 'Invalid signature');
  }

  const orderId = String(event.orderReference || '');
  if (!UUID.test(orderId)) throw new HttpError(400, 'Invalid order reference');
  const [order] = await rest(`orders?id=eq.${orderId}&select=id,tariff,amount,currency,status,email&limit=1`);
  if (!order) throw new HttpError(404, 'Order not found');

  const status = String(event.transactionStatus);
  if (status === 'Approved') {
    if (Math.round(Number(event.amount) * 100) !== order.amount || event.currency !== order.currency) {
      throw new HttpError(400, 'Payment amount or currency mismatch');
    }
    const done = await rpc('complete_paid_order', {
      p_order_id: orderId, p_invoice_id: orderId, p_generated_key: makeKey(order.tariff),
    });
    if (!['paid', 'reversed'].includes(done?.status)) throw new Error(`Order ${orderId} was not completed`);
    if (done.newly_paid && order.email) {
      await sendMail(order.email, 'Ваш ключ ZXCVisuals', [
        `Оплата получена. Тариф: ${PLANS[order.tariff].title}.`,
        `Лицензионный ключ: <strong>${escapeHtml(done.key)}</strong>`,
        `<a href="${SITE_URL}/?order_id=${orderId}">Открыть страницу заказа</a>`,
      ]);
    }
  } else if (status === 'Refunded' || status === 'Voided') {
    await rpc('reverse_order', { p_order_id: orderId });
  } else if (status === 'Declined' || status === 'Expired') {
    await rest(`orders?id=eq.${orderId}&status=eq.pending`, {
      method: 'PATCH', body: { status: status === 'Expired' ? 'expired' : 'failure' },
    });
  }

  const time = Math.floor(Date.now() / 1000);
  return res.status(200).json({
    orderReference: orderId, status: 'accept', time, signature: sign([orderId, 'accept', time]),
  });
});
