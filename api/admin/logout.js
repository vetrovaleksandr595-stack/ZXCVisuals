const { clear } = require('../_admin-auth');
module.exports = function adminLogout(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  clear(res);
  return res.status(200).json({ ok: true });
};
