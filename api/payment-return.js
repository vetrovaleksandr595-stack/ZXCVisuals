const { UUID } = require('./_lib');

// WayForPay может вернуть покупателя методом POST, а статическая страница отвечает на POST ошибкой 405.
module.exports = (req, res) => {
  const orderId = String(req.query.order_id || '');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Location', UUID.test(orderId) ? `/?order_id=${orderId}` : '/');
  res.statusCode = 303;
  res.end();
};
