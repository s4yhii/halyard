'use strict';
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const DATA = process.env.DATA_DIR || '/data';

function open(name, opts) {
  const d = new Database(path.join(DATA, name), opts);
  d.pragma('journal_mode = WAL');
  d.pragma('busy_timeout = 3000');
  return d;
}

let _main, _reviews, _kb, _insights;
const main = () => (_main = _main || open('halyard.db'));
const reviews = () => (_reviews = _reviews || open('reviews.db'));
const kb = () => (_kb = _kb || open('kb.db'));
const insights = () => (_insights = _insights || open('insights.db'));

function setting(k) {
  const r = main().prepare('SELECT value FROM settings WHERE key=?').get(k);
  return r ? r.value : undefined;
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt$${salt}$${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}
function verifyPassword(pw, stored) {
  try {
    const [, salt, dk] = String(stored).split('$');
    const t = crypto.scryptSync(String(pw), salt, 32);
    return crypto.timingSafeEqual(Buffer.from(dk, 'hex'), t);
  } catch { return false; }
}

module.exports = { DATA, main, reviews, kb, insights, setting, hashPassword, verifyPassword };
