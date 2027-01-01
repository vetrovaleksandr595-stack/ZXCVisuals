const { rest, handler } = require('./_lib');
const { makeKey } = require('./_keygen');
const { configured } = require('./_wayforpay');

// Живой статус для виджета на главной. Показывает готовность сервисов, но не причины и не значения настроек.
module.exports = handler('GET', async (req, res) => {
  let database = false;
  try {
    await rest('keys?select=id,status,user_id&limit=1');
    await rest('users?select=id,email_verified&limit=1');
    database = true;
  } catch (error) { console.error('status:', error.message); }
  let keys = false;
  try { makeKey('30'); keys = true; } catch (error) { console.error('status:', error.message); }
  const payments = configured() && keys && database;
  res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60');
  return res.status(200).json({ site: true, accounts: database, payments, version: '2.0', minecraft: '1.21.1 Fabric' });
});
