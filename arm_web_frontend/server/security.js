'use strict';

const crypto = require('crypto');

function constantEqual(first, second) {
  const a = Buffer.from(String(first || ''));
  const b = Buffer.from(String(second || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.scryptSync(password, salt, 64).toString('hex');
  return 'scrypt:' + salt + ':' + digest;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const actual = crypto.scryptSync(password, parts[1], 64).toString('hex');
  return constantEqual(actual, parts[2]);
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function randomToken(bytes) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function parseCookies(header) {
  const result = {};
  String(header || '').split(';').forEach(function (part) {
    const at = part.indexOf('=');
    if (at < 1) return;
    result[decodeURIComponent(part.slice(0, at).trim())] =
      decodeURIComponent(part.slice(at + 1).trim());
  });
  return result;
}

module.exports = {
  constantEqual,
  hashPassword,
  verifyPassword,
  sha256,
  randomToken,
  parseCookies,
};
