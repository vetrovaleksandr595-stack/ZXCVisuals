const { UUID, HttpError, rest, handler } = require('./_lib');

module.exports = handler('GET', async (req, res) => {
  const orderId = String(req.query.order_id || '');
  if (!UUID.test(orderId)) throw new HttpError(400, 'Укажите корректный order_id');
  const [order] = await rest(`orders?id=eq.${orderId}&select=id,tariff,status,generated_key,user_id&limit=1`);
  if (!order) throw new HttpError(404, 'Заказ не найден');
  return res.status(200).json({
    order_id: order.id,
    tariff: order.tariff,
    status: order.status,
    linked: Boolean(order.user_id),
    ...(order.status === 'paid' ? { key: order.generated_key } : {}),
  });
});
