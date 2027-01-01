const crypto = require('crypto');

const PREFIX = Object.freeze({ '30': 'ZXC30', '90': 'ZXC90', forever: 'ZXCLT' });
const EXPECTED_PUBLIC_KEY = '04435cdc1364e87235a015e2100351fb1c96ac4fb31107fb26ad1921a3af10fb';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function encodeBase32(bytes) {
  let output = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(buffer << (5 - bits)) & 31];
  return output;
}

function getPrivateKey() {
  const secret = (process.env.SECRET_MASTER_KEY || '').trim();
  if (!/^[0-9a-f]{64}$/i.test(secret)) {
    throw new Error('SECRET_MASTER_KEY must be 64 hexadecimal characters');
  }

  const privateKey = crypto.createPrivateKey({
    key: Buffer.from(`302e020100300506032b657004220420${secret}`, 'hex'),
    format: 'der',
    type: 'pkcs8',
  });
  const publicDer = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const actualPublicKey = publicDer.subarray(-32).toString('hex');
  if (actualPublicKey !== EXPECTED_PUBLIC_KEY) {
    throw new Error('SECRET_MASTER_KEY does not match the public key embedded in the current launcher');
  }
  return privateKey;
}

function makeKey(plan, pcId = '') {
  const prefix = PREFIX[String(plan)];
  if (!prefix || !/^(?:[0-9a-f]{16})?$/i.test(pcId)) {
    throw new Error('Invalid tariff or PC id');
  }
  const payload = Buffer.concat([crypto.randomBytes(4), Buffer.from(pcId, 'hex')]);
  const signature = crypto.sign(null, Buffer.concat([Buffer.from(prefix, 'ascii'), payload]), getPrivateKey());
  return `${prefix}-${encodeBase32(Buffer.concat([payload, signature]))}`;
}

module.exports = function privateRoute(req, res) {
  res.statusCode = 404;
  res.end();
};
module.exports.makeKey = makeKey;
