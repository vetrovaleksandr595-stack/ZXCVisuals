const crypto = require('crypto');

const SITE_URL = 'https://zxcvisuals-three.vercel.app';
const PLANS = Object.freeze({
  '30': { name: 'ZXCVisuals — 30 дней', amount: 9900 },
  '90': { name: 'ZXCVisuals — 90 дней', amount: 16900 },
  forever: { name: 'ZXCVisuals — Lifetime', amount: 39900 },
});

function send(res, status, body) { return res.status(status).json(body); }

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  return {};
}

function signature(secret, value) {
  return crypto.createHmac('md5', secret).update(value, 'utf8').digest('hex');
}

async function supabase(path, options = {}) {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!base || !key) throw new Error('Supabase environment is not configured');
  const response = await fetch(`${base.replace(/\/$/, '')}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Supabase request failed (${response.status}): ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

module.exports = async function createPayment(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });

  try {
    const body = readBody(req);
    const tariff = String(body.tariff || '');
    const currency = String(body.currency || 'UAH').toUpperCase();
    const email = String(body.email || '').trim().toLowerCase();
    const plan = PLANS[tariff];
    const merchant = process.env.WAYFORPAY_MERCHANT;
    const secret = process.env.WAYFORPAY_SECRET_KEY;

    if (!plan) return send(res, 400, { error: 'Unknown tariff' });
    if (currency !== 'UAH') return send(res, 400, { error: 'Checkout is priced and settled in UAH' });
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return send(res, 400, { error: 'Enter a valid email address' });
    }
    if (!merchant || !secret) return send(res, 503, { error: 'Payment provider is not configured' });

    const orderId = crypto.randomUUID();
    const orderDate = Math.floor(Date.now() / 1000);
    const amount = (plan.amount / 100).toFixed(2);
    const productName = [plan.name];
    const productCount = [1];
    const productPrice = [amount];
    const merchantDomainName = new URL(SITE_URL).hostname;
    const signString = [merchant, merchantDomainName, orderId, orderDate, amount, currency,
      ...productName, ...productCount, ...productPrice].join(';');

    await supabase('orders', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        id: orderId,
        tariff,
        amount: plan.amount,
        currency,
        email,
        status: 'pending',
        payment_provider: 'wayforpay',
        provider_invoice_id: orderId,
      }),
    });

    const response = await fetch('https://api.wayforpay.com/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transactionType: 'CREATE_INVOICE',
        merchantAccount: merchant,
        merchantAuthType: 'SimpleSignature',
        merchantDomainName,
        merchantSignature: signature(secret, signString),
        apiVersion: 1,
        language: 'UA',
        serviceUrl: `${SITE_URL}/api/webhook`,
        returnUrl: `${SITE_URL}/?order_id=${encodeURIComponent(orderId)}`,
        orderReference: orderId,
        orderDate,
        amount,
        currency,
        orderTimeout: 3600,
        productName,
        productCount,
        productPrice,
        paymentSystems: 'card;googlePay;applePay',
        clientEmail: email,
      }),
    });
    const invoice = await response.json().catch(() => ({}));
    if (!response.ok || !/^https:\/\/secure\.wayforpay\.com\//.test(invoice.invoiceUrl || '')) {
      await supabase(`orders?id=eq.${orderId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'failed' }),
      }).catch(() => {});
      console.error('WayForPay invoice rejected:', String(invoice.reason || invoice.reasonCode || response.status));
      return send(res, 502, { error: 'Payment provider could not create an invoice' });
    }

    await supabase(`orders?id=eq.${orderId}`, {
      method: 'PATCH',
      body: JSON.stringify({ payment_url: invoice.invoiceUrl }),
    });
    return send(res, 200, { order_id: orderId, payment_url: invoice.invoiceUrl });
  } catch (error) {
    console.error('create-payment:', error.message);
    return send(res, 500, { error: 'Could not create payment. Try again later.' });
  }
};
