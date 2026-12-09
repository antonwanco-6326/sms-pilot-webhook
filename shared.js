
const crypto = require('node:crypto');

function normalizeUsPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');

  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits.startsWith('1')) {
    return '+' + digits;
  }

  return null;
}

function isStopWord(value) {
  const word = String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[.!]/g, '');

  return [
    'STOP',
    'STOPALL',
    'UNSUBSCRIBE',
    'CANCEL',
    'END',
    'QUIT'
  ].includes(word);
}

function mapStatus(value) {
  const status = String(value || '').toLowerCase();

  if (['delivered', 'success'].includes(status)) return 'delivered';
  if (['failed', 'undelivered', 'rejected'].includes(status)) return 'failed';
  if (['sent', 'sending'].includes(status)) return 'sent';
  if (['queued', 'accepted', 'pending'].includes(status)) return 'queued';

  return status || 'unknown';
}

function validatePlivoSignature(url, nonce, signature, token) {
  if (!url || !nonce || !signature || !token) return false;

  const expected = crypto
    .createHmac('sha256', token)
    .update(url + nonce)
    .digest('base64');

  const a = Buffer.from(expected);
  const b = Buffer.from(signature);

  return a.length === b.length &&
    crypto.timingSafeEqual(a, b);
}

module.exports = {
  normalizeUsPhone,
  isStopWord,
  mapStatus,
  validatePlivoSignature
};

