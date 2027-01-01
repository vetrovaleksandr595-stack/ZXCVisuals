const crypto = require('crypto');
const { SITE_URL, PLANS, HttpError, rest, handler, jsonBody, parseEmail, limit, currentUser } = require('./_lib');
const { makeKey } = require('./_keygen');
const { sign, configured } = require('./_wayforpay');

module.exports = handler('POST', async (req, res) => {
  const body = jsonBody(req);
  const tariff = String(body.tariff || '');
  const displayCurrency = String(body.currency || 'UAH').toUpperCase();
  const contact = String(body.contact || body.email || '').trim();
  const email = parseEmail(contact);

  if (!Object.hasOwn(PLANS, tariff)) throw new HttpError(400, 'Выберите тариф');
  if (!['UAH', 'RUB'].includes(displayCurrency)) throw new HttpError(400, 'Доступны цены в UAH и RUB');
  if (!email && !/^@?[a-z0-9_]{5,32}$/i.test(contact)) {
    throw new HttpError(400, 'Укажите Email или ник в Telegram');
  }
  if (!configured()) throw new HttpError(503, 'Онлайн-оплата ещё не подключена. Попробуйте позже.');
  // Не принимаем деньги, если после оплаты сервер не сможет подписать ключ.
  try { makeKey(tariff); } catch (error) {
    console.error('keygen preflight:', error.message);
    throw new HttpError(503, 'Выдача ключей ещё не настроена. Попробуйте позже.');
  }
  await limit(req, 'pay', 20, 3600);

  const plan = PLANS[tariff];
  const user = await currentUser(req);
  const orderId = crypto.randomUUID();
  const orderDate = Math.floor(Date.now() / 1000);
  // WayForPay принимает заказы в UAH; покупатель с ценой в RUB платит фиксированный эквивалент тарифа.
  const amount = (plan.amount / 100).toFixed(2);
  const merchant = process.env.WAYFORPAY_MERCHANT;
  const domain = new URL(SITE_URL).hostname;

  await rest('orders', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: {
      id: orderId,
      tariff,
      amount: plan.amount,
      currency: 'UAH',
      display_currency: displayCurrency,
      display_amount: displayCurrency === 'RUB' ? plan.rub : plan.amount,
      email,
      contact: email || `@${contact.replace(/^@/, '')}`,
      user_id: user ? user.id : null,
      status: 'pending',
      payment_provider: 'wayforpay',
      provider_invoice_id: orderId,
    },
  });

  // Браузер отправляет эти поля формой POST на страницу оплаты.
  return res.status(200).json({
    order_id: orderId,
    action: 'https://secure.wayforpay.com/pay',
    fields: {
      merchantAccount: merchant,
      merchantAuthType: 'SimpleSignature',
      merchantDomainName: domain,
      merchantTransactionSecureType: 'AUTO',
      merchantSignature: sign([merchant, domain, orderId, orderDate, amount, 'UAH', plan.name, 1, amount]),
      orderReference: orderId,
      orderDate,
      amount,
      currency: 'UAH',
      'productName[]': plan.name,
      'productCount[]': 1,
      'productPrice[]': amount,
      ...(email ? { clientEmail: email } : {}),
      language: 'RU',
      returnUrl: `${SITE_URL}/api/payment-return?order_id=${orderId}`,
      serviceUrl: `${SITE_URL}/api/webhook`,
    },
  });
});
