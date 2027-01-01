function send(res, status, body) {
  return res.status(status).json(body);
}

module.exports = async function checkOrder(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'no-store, private');
  const orderId = String(req.query.order_id || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId)) {
    return send(res, 400, { error: 'Invalid order id' });
  }

  try {
    const base = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_KEY;
    if (!base || !key) throw new Error('Supabase environment is not configured');
    const query = new URLSearchParams({
      id: `eq.${orderId}`,
      select: 'id,tariff,status,generated_key,created_at',
      limit: '1',
    });
    const response = await fetch(`${base.replace(/\/$/, '')}/rest/v1/orders?${query}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    if (!response.ok) throw new Error(`Supabase request failed (${response.status})`);
    const rows = await response.json();
    if (!rows.length) return send(res, 404, { error: 'Order not found' });
    const order = rows[0];
    return send(res, 200, {
      order_id: order.id,
      tariff: order.tariff,
      status: order.status,
      ...(order.status === 'paid' ? { key: order.generated_key } : {}),
    });
  } catch (error) {
    console.error('check-order:', error.message);
    return send(res, 500, { error: 'Could not check order status' });
  }
};
