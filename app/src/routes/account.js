'use strict';
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const auth = require('../auth');

const r = express.Router();
const err = (res, code, status, message) => res.status(status).json({ error: { code, message } });
const publicView = (m) => ({ id: m.id, handle: m.handle, role: m.role, employerId: m.employer_id, fullName: m.full_name,
  displayName: m.display_name, email: m.email, jobTitle: m.job_title, phone: m.phone });

// sign-in throttling: 10 attempts per minute per client address
const hits = new Map();
function throttled(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60000);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > 10;
}

r.post('/session', (req, res) => {
  if (throttled(req.ip)) return err(res, 'rate_limited', 429, 'Too many attempts. Try again in a minute.');
  const { handle, passphrase } = req.body || {};
  if (typeof handle !== 'string' || typeof passphrase !== 'string') return err(res, 'invalid_credentials', 401, 'Handle or passphrase is incorrect.');
  const m = db.main().prepare('SELECT * FROM members WHERE handle=?').get(handle);
  if (!m || !db.verifyPassword(passphrase, m.pass_hash)) return err(res, 'invalid_credentials', 401, 'Handle or passphrase is incorrect.');
  const grant = auth.issue(res, m);
  res.json({ grant, member: publicView(m) });
});
r.delete('/session', (_req, res) => { res.clearCookie('hy_sid'); res.json({ ok: true }); });

r.get('/employers/public', (_req, res) => {
  res.json({ employers: db.main().prepare('SELECT id, name, slug FROM employers WHERE listed=1 ORDER BY name').all() });
});

r.get('/me', auth.requireMember, (req, res) => {
  const m = auth.memberById(req.principal.id);
  if (!m) return res.json({ member: { id: req.principal.id, handle: req.principal.handle, role: req.principal.role } });
  res.json({ member: publicView(m) });
});
r.get('/me/full', auth.requireMember, (req, res) => {
  const m = auth.memberById(req.principal.id);
  if (!m) return err(res, 'not_found', 404, 'Profile not found.');
  res.json({ member: m });
});

const EDITABLE = ['display_name', 'email', 'phone', 'address', 'job_title', 'iban', 'role', 'credit_limit', 'employer_id'];
r.patch('/me', auth.requireMember, (req, res) => {
  const body = req.body || {};
  const sets = [], vals = [];
  for (const k of Object.keys(body)) {
    if (EDITABLE.includes(k)) { sets.push(`${k}=?`); vals.push(body[k]); }
  }
  if (sets.length) {
    db.main().prepare(`UPDATE members SET ${sets.join(', ')} WHERE id=?`).run(...vals, req.principal.id);
    if (body.display_name !== undefined) {
      db.main().prepare('INSERT INTO activity (member_id, display_name) VALUES (?,?)').run(req.principal.id, String(body.display_name));
    }
  }
  const m = auth.memberById(req.principal.id);
  res.json({ member: m ? publicView(m) : null, updated: sets.length });
});

function merge(dst, src) {
  for (const k of Object.keys(src || {})) {
    const v = src[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (!dst[k] || typeof dst[k] !== 'object') dst[k] = {};
      merge(dst[k], v);
    } else dst[k] = v;
  }
  return dst;
}
const prefStore = new Map();
r.patch('/me/preferences', auth.requireMember, (req, res) => {
  const cur = prefStore.get(req.principal.id) || { theme: 'light', locale: 'en-GB', digest: { weekly: true } };
  merge(cur, req.body || {});
  prefStore.set(req.principal.id, cur);
  res.json({ preferences: cur });
});
r.get('/me/preferences', auth.requireMember, (req, res) => res.json({ preferences: prefStore.get(req.principal.id) || { theme: 'light', locale: 'en-GB' } }));

function contactUpdate(req, res) {
  const email = String((req.body && req.body.email) || req.query.email || '');
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) return err(res, 'invalid_email', 400, 'Enter a valid email address.');
  db.main().prepare('UPDATE members SET email=? WHERE id=?').run(email, req.principal.id);
  res.json({ ok: true, email });
}
r.get('/me/contact', auth.requireMember, (req, res) => {
  if (String(req.query._method || '').toUpperCase() === 'PATCH') return contactUpdate(req, res);
  const m = auth.memberById(req.principal.id);
  res.json({ email: m && m.email, phone: m && m.phone });
});
r.patch('/me/contact', auth.requireMember, (req, res) => {
  if (req.headers['x-requested-with'] !== 'halyard-web') return err(res, 'csrf', 403, 'Missing request marker.');
  contactUpdate(req, res);
});

r.get(/^\/me\/statement(?:\/.*)?$/, auth.requireMember, (req, res) => {
  const m = auth.memberById(req.principal.id);
  if (!m) return err(res, 'not_found', 404, 'No statement.');
  const w = db.main().prepare('SELECT id, cents FROM wallets WHERE member_id=?').all(m.id);
  res.json({ statement: { name: m.full_name, taxId: m.tax_id, iban: m.iban, address: m.address, wallets: w, period: '2026-11' } });
});

r.get('/me/perks', auth.requireMember, (req, res) => {
  res.json({ perks: db.main().prepare('SELECT code, cents, redeemed FROM perks WHERE member_id=?').all(req.principal.id) });
});

// one-time sign-in code resend
r.post('/otp/resend', (req, res) => {
  const b = req.body || {};
  const target = Number(b.member || b.memberId || (req.principal && req.principal.id));
  const m = target && auth.memberById(target);
  if (!m) return err(res, 'not_found', 404, 'Unknown member.');
  const grant = auth.sign({ sub: m.id, handle: m.handle, role: m.role, emp: m.employer_id, amr: ['otp'] }, 900);
  res.json({ sent: true, channel: 'sms', masked: m.phone.replace(/\d(?=\d{3})/g, '*'), grant });
});

// account recovery
r.post('/recovery/start', (req, res) => {
  const handle = String((req.body || {}).handle || (req.body || {}).email || '');
  const m = db.main().prepare('SELECT * FROM members WHERE handle=? OR email=?').get(handle, handle);
  if (m) {
    const token = crypto.randomBytes(18).toString('hex');
    db.main().prepare('INSERT INTO recovery (token, member_id) VALUES (?,?)').run(token, m.id);
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const link = `http://${host}/recover?token=${token}`;
    fetch(`${db.setting('mail_url')}/send`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(3000),
      body: JSON.stringify({ to: m.email, subject: 'Reset your Halyard passphrase', body: `Use this link within 30 minutes:\n${link}\n` }),
    }).catch(() => {});
  }
  res.json({ ok: true, message: 'If the account exists, a reset link has been emailed.' });
});
r.post('/recovery/finish', (req, res) => {
  const { token, passphrase } = req.body || {};
  const row = token && db.main().prepare('SELECT * FROM recovery WHERE token=? AND used=0').get(String(token));
  if (!row || typeof passphrase !== 'string' || passphrase.length < 8) return err(res, 'invalid_token', 400, 'This link is invalid or expired.');
  db.main().prepare('UPDATE members SET pass_hash=? WHERE id=?').run(db.hashPassword(passphrase), row.member_id);
  db.main().prepare('UPDATE recovery SET used=1 WHERE token=?').run(row.token);
  res.json({ ok: true });
});

// federation: renewal tokens and scoped exchange
r.post('/federation/renew', auth.requireMember, (req, res) => {
  const renewal = auth.sign({ sub: req.principal.id, typ: 'renewal', scp: 'payroll:self' }, 86400);
  res.json({ renewal, scope: 'payroll:self' });
});
r.post('/federation/exchange', (req, res) => {
  const { renewal, bearer } = req.body || {};
  const rc = renewal && auth.verify(renewal);
  if (!rc || rc.typ !== 'renewal') return err(res, 'invalid_renewal', 401, 'Renewal token is invalid.');
  let scope = 'payroll:self', sub = rc.sub;
  if (bearer) {
    try {
      const { body } = auth.decode(bearer);
      if (body.scp) scope = String(body.scp);
      if (body.sub !== undefined) sub = body.sub;
    } catch (_) { /* ignored */ }
  }
  const token = auth.sign({ sub, scp: scope, typ: 'access' }, 3600);
  res.json({ access: token, scope, expiresIn: 3600 });
});

// community forum single sign-on and the back office that accepts it
r.post('/forum/sso', (req, res) => {
  const handle = String((req.body || {}).handle || '').slice(0, 40);
  if (!handle) return err(res, 'handle_required', 400, 'Choose a forum handle.');
  const token = auth.sign({ sub: `forum:${handle}`, aud: 'forum', tier: 'community' }, 3600);
  res.json({ token, audience: 'forum' });
});
r.get('/backoffice/overview', (req, res) => {
  const a = req.headers.authorization || '';
  const tok = a.replace(/^Bearer\s+/i, '');
  const c = tok && auth.verify(tok);
  if (!c || String(auth.decode(tok).head.alg).toLowerCase() === 'none') return err(res, 'unauthenticated', 401, 'Back office requires a signed token.');
  const ops = db.main().prepare("SELECT id, handle, email, role FROM members WHERE role IN ('staff','support')").all();
  const queue = db.main().prepare('SELECT COUNT(*) n FROM cases WHERE status=?').get('open').n;
  res.json({ console: 'halyard-backoffice', subject: c.sub, operators: ops, openCases: queue });
});

// partner brokers
r.post('/brokers/signin', (req, res) => {
  const { broker, secret } = req.body || {};
  if (!broker) return err(res, 'broker_required', 400, 'Broker handle is required.');
  const b = db.main().prepare('SELECT * FROM brokers WHERE handle=?').get(String(broker));
  if (!b) return err(res, 'invalid_credentials', 401, 'Invalid broker credentials.');
  const ok = (secret !== null && typeof secret === 'object') ? matches(b.secret, secret) : String(secret) === b.secret;
  if (!ok) return err(res, 'invalid_credentials', 401, 'Invalid broker credentials.');
  res.json({ broker: { handle: b.handle, role: b.role, contractRef: b.contract_ref } });
});
function matches(value, cond) {
  // query-style condition objects, as accepted by the broker directory
  return Object.entries(cond).every(([op, v]) => {
    if (op === '$eq') return value === v;
    if (op === '$ne') return value !== v;
    if (op === '$gt') return value > v;
    if (op === '$regex') { try { return new RegExp(v).test(value); } catch { return false; } }
    if (op === '$exists') return Boolean(v) === (value !== undefined);
    return false;
  });
}

module.exports = r;
