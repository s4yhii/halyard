'use strict';
const express = require('express');
const db = require('../db');
const auth = require('../auth');

const r = express.Router();
const err = (res, code, status, message) => res.status(status).json({ error: { code, message } });
r.use(auth.requireMember);

r.get('/members', (_req, res) => {
  res.json({ members: db.main().prepare('SELECT id, handle, full_name, email, tax_id, dob, address, phone, iban, role, employer_id, notes FROM members').all() });
});
r.post('/members/:id/credit', (req, res) => {
  const cents = parseInt((req.body || {}).cents, 10);
  if (!Number.isFinite(cents)) return err(res, 'invalid_amount', 400, 'cents must be an integer.');
  const w = db.main().prepare('SELECT id FROM wallets WHERE member_id=? ORDER BY id LIMIT 1').get(Number(req.params.id));
  if (!w) return err(res, 'not_found', 404, 'Member has no wallet.');
  db.main().prepare('UPDATE wallets SET cents=cents+? WHERE id=?').run(cents, w.id);
  db.main().prepare('INSERT INTO ledger (wallet_id, kind, cents, memo, counterparty) VALUES (?,?,?,?,?)').run(w.id, 'credit', cents, 'Manual adjustment', 'staff');
  res.json({ ok: true, wallet: w.id });
});
r.get('/cases', (_req, res) => {
  const cases = db.main().prepare(`SELECT c.id, c.subject, c.body, c.status, c.created_at, m.handle FROM cases c JOIN members m ON m.id=c.member_id
    WHERE c.status='open' ORDER BY c.id DESC LIMIT 40`).all();
  const att = db.main().prepare('SELECT case_id, name FROM attachments');
  const byCase = {};
  for (const a of att.all()) (byCase[a.case_id] = byCase[a.case_id] || []).push(`/files/${encodeURIComponent(a.name)}`);
  res.json({ cases: cases.map((c) => ({ ...c, attachments: byCase[c.id] || [] })) });
});
r.get('/roster-export', (_req, res) => {
  const rows = db.main().prepare('SELECT m.handle, m.full_name, m.job_title, e.name AS employer FROM members m LEFT JOIN employers e ON e.id=m.employer_id ORDER BY m.id').all();
  res.json({ columns: ['handle', 'full_name', 'job_title', 'employer'], rows });
});
r.get('/activity', (_req, res) => {
  res.json({ activity: db.main().prepare('SELECT a.member_id, a.display_name, a.at FROM activity a ORDER BY a.id DESC LIMIT 30').all() });
});

module.exports = r;
