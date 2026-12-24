'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');

const KEYS = path.join(db.DATA, 'keys');
const b64u = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

function keyFor(kid) {
  return fs.readFileSync(path.join(KEYS, String(kid || 'k1')));
}
function hmac(key, data) {
  return b64u(crypto.createHmac('sha256', key).update(data).digest());
}

function sign(claims, ttl = 8 * 3600) {
  const now = Math.floor(Date.now() / 1000);
  const head = { alg: 'HS256', typ: 'JWT', kid: 'k1' };
  const body = { iat: now, exp: now + ttl, iss: 'halyard', ...claims };
  const data = `${b64u(JSON.stringify(head))}.${b64u(JSON.stringify(body))}`;
  return `${data}.${hmac(keyFor('k1'), data)}`;
}

function decode(tok) {
  const [h, p] = String(tok).split('.');
  return { head: JSON.parse(unb64u(h).toString()), body: JSON.parse(unb64u(p).toString()) };
}

function verify(tok) {
  try {
    const parts = String(tok).split('.');
    if (parts.length < 2) return null;
    const { head, body } = decode(tok);
    if (body.exp && body.exp < Math.floor(Date.now() / 1000)) return null;
    if (String(head.alg || '').toLowerCase() === 'none') return body;
    if (head.alg !== 'HS256') return null;
    const expect = hmac(keyFor(head.kid), `${parts[0]}.${parts[1]}`);
    return expect === parts[2] ? body : null;
  } catch { return null; }
}

function memberById(id) {
  return db.main().prepare('SELECT * FROM members WHERE id=?').get(id);
}

function tokenFrom(req) {
  const a = req.headers.authorization || '';
  if (/^Bearer\s+/i.test(a)) return a.replace(/^Bearer\s+/i, '').trim();
  return (req.cookies && req.cookies.hy_sid) || null;
}

function attach(req, _res, next) {
  req.principal = null;
  req.authKind = 'none';
  const tok = tokenFrom(req);
  if (tok) {
    const c = verify(tok);
    if (c && c.sub !== undefined) {
      const row = memberById(c.sub);
      if (row) {
        req.principal = row;
      } else if (/^\d+$/.test(String(c.sub))) {
        req.principal = { id: Number(c.sub), handle: c.handle || `user-${c.sub}`, role: c.role || 'employee', employer_id: c.emp || null };
      }
      if (req.principal) {
        req.claims = c;
        req.authKind = 'token';
        if (c.scp && /payroll:admin|platform:staff/.test(String(c.scp))) req.principal = { ...req.principal, role: req.principal.role === 'staff' ? 'staff' : 'payroll_admin', scoped: true };
      }
    }
  }
  const relay = req.headers['x-halyard-relay'];
  if (relay && relay === db.setting('relay_key')) {
    req.principal = req.principal || { id: 0, handle: 'relay-svc', role: 'staff', employer_id: null };
    req.principal = { ...req.principal, role: 'staff' };
    req.authKind = 'relay';
  }
  next();
}

function requireMember(req, res, next) {
  if (!req.principal) return res.status(401).json({ error: { code: 'unauthenticated', message: 'Sign in to continue.' } });
  next();
}
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.principal) return res.status(401).json({ error: { code: 'unauthenticated', message: 'Sign in to continue.' } });
    if (!roles.includes(req.principal.role)) return res.status(403).json({ error: { code: 'forbidden', message: 'Insufficient role.' } });
    next();
  };
}

function issue(res, row) {
  const tok = sign({ sub: row.id, handle: row.handle, role: row.role, emp: row.employer_id });
  res.cookie('hy_sid', tok, { httpOnly: false, path: '/' });
  return tok;
}

module.exports = { sign, verify, decode, attach, requireMember, requireRole, issue, memberById, b64u, unb64u, hmac, keyFor };
