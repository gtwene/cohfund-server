const crypto = require('crypto');
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const TAG_LENGTH = 16;

const encrypt = (text) => {
  const key = Buffer.from(process.env.ENCRYPTION_KEY, 'hex');
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
};
const decrypt = (encryptedText) => {
  const key = Buffer.from(process.env.ENCRYPTION_KEY, 'hex');
  const buf = Buffer.from(encryptedText, 'base64');
  const iv = buf.slice(0, IV_LENGTH);
  const tag = buf.slice(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const encrypted = buf.slice(IV_LENGTH + TAG_LENGTH);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
};
const generateHmac = (payload, secret = process.env.HMAC_SECRET) => {
  const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return crypto.createHmac('sha256', secret).update(data).digest('hex');
};
const verifyHmac = (payload, signature, secret = process.env.HMAC_SECRET) => {
  const expected = generateHmac(payload, secret);
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'));
};
const generateSecureToken = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');
const generateOtp = (length = 6) => {
  const digits = '0123456789';
  let otp = '';
  for (let i = 0; i < length; i++) otp += digits[crypto.randomInt(0, digits.length)];
  return otp;
};
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const verifyPaystackWebhook = (rawBody, signature) => {
  const hash = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(rawBody).digest('hex');
  return hash === signature;
};
module.exports = { encrypt, decrypt, generateHmac, verifyHmac, generateSecureToken, generateOtp, hashToken, verifyPaystackWebhook };
