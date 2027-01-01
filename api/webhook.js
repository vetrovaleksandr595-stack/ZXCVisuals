const crypto = require('crypto');
const { makeKey } = require('./_keygen');

function signature(secret, value) {
  return crypto.createHmac('md5', secret).update(value, 'utf8').digest('hex');
}

function signaturesMatch(actual, expected) {
  if (typeof actual !== 'string' || !/^[0-9a-f]{32}$/i.test(actual)) return false;
  const left = Buffer.from(actual.toLowerCase(), 'hex');
  const right = Buffer.from(expected, 'hex');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  return {};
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

module.exports = async function paymentWebhook(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const merchant = process.env.WAYFORPAY_MERCHANT;
  const secret = process.env.WAYFORPAY_SECRET_KEY;
  if (!merchant || !secret) return res.status(503).json({ error: 'Payment provider is not configured' });

  try {
    const event = readBody(req);
    const signedFields = [
      event.merchantAccount,
      event.orderReference,
      event.amount,
      event.currency,
      event.authCode,
      event.cardPan,
      event.transactionStatus,
      event.reasonCode,
    ].map(value => value == null ? '' : String(value)).join(';');
    if (event.merchantAccount !== merchant || !signaturesMatch(event.merchantSignature, signature(secret, signedFields))) {
      return res.status(401).json({ error: 'Invalid signature' });
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(event.orderReference || ''))) {
      return res.status(400).json({ error: 'Invalid order reference' });
    }

    const orderId = String(event.orderReference);
    const orders = await supabase(
      `orders?id=eq.${encodeURIComponent(orderId)}&provider_invoice_id=eq.${encodeURIComponent(orderId)}&select=id,tariff,amount,currency,status,generated_key&limit=1`,
    );
    if (!orders.length) return res.status(404).json({ error: 'Order not found' });
    const order = orders[0];

    if (event.transactionStatus === 'Approved') {
      const paidMinorUnits = Math.round(Number(event.amount) * 100);
      if (paidMinorUnits !== Number(order.amount) || event.currency !== order.currency || order.currency !== 'UAH') {
        return res.status(400).json({ error: 'Payment amount or currency mismatch' });
      }
      const generatedKey = order.generated_key || makeKey(order.tariff);
      const completion = await supabase('rpc/complete_paid_order', {
        method: 'POST',
        body: JSON.stringify({
          p_order_id: order.id,
          p_invoice_id: orderId,
          p_generated_key: generatedKey,
        }),
      });
      if (!Array.isArray(completion) || completion.length !== 1 || completion[0].status !== 'paid') {
        throw new Error('Could not atomically mark the order as paid');
      }
    } else if (['Declined', 'Expired', 'Refunded', 'Voided'].includes(event.transactionStatus) && order.status === 'pending') {
      const status = event.transactionStatus === 'Expired' ? 'expired'
        : event.transactionStatus === 'Refunded' ? 'reversed' : 'failure';
      await supabase(`orders?id=eq.${encodeURIComponent(order.id)}&status=eq.pending`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
    }

    const ackTime = Math.floor(Date.now() / 1000);
    return res.status(200).json({
      orderReference: orderId,
      status: 'accept',
      time: ackTime,
      signature: signature(secret, `${orderId};accept;${ackTime}`),
    });
  } catch (error) {
    console.error('webhook:', error.message);
    return res.status(500).json({ error: 'Webhook processing failed' });
  }
};
