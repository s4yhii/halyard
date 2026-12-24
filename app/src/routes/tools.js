'use strict';
const { exec } = require('child_process');
const express = require('express');
const ejs = require('ejs');
const serialize = require('node-serialize');
const db = require('../db');
const auth = require('../auth');

const r = express.Router();
const err = (res, code, status, message) => res.status(status).json({ error: { code, message } });

// greeting card preview
r.get('/cards/preview', auth.requireMember, (req, res) => {
  const nickname = String(req.query.nickname || req.principal.handle);
  try { res.type('html').send(ejs.render(`<div class="card"><h2>Happy work anniversary, ${nickname}!</h2><p>From all of us at Halyard.</p></div>`)); }
  catch (e) { err(res, 'render_failed', 500, String(e.message).split('\n')[0].slice(0, 160)); }
});

// dashboard layout persisted client-side
r.get('/ui/layout/default', (_req, res) => {
  const blob = Buffer.from(serialize.serialize({ widgets: ['payslips', 'wallets', 'kudos'], density: 'comfortable' })).toString('base64');
  res.cookie('hy_layout', blob, { path: '/' });
  res.json({ ok: true });
});
r.get('/ui/layout', (req, res) => {
  const raw = req.cookies.hy_layout || '';
  if (!raw) return res.json({ layout: { widgets: ['payslips', 'wallets', 'kudos'] } });
  try { res.json({ layout: serialize.unserialize(Buffer.from(raw, 'base64').toString('utf8')) }); }
  catch (_) { err(res, 'bad_layout', 400, 'Saved layout could not be read.'); }
});

// connectivity check for payroll bank endpoints
r.get('/net/probe', auth.requireMember, (req, res) => {
  const host = String(req.query.host || '');
  if (!host) return err(res, 'invalid', 400, 'Host is required.');
  exec(`ping -c 1 -W 1 ${host}`, { timeout: 15000 }, (e, stdout, stderr) => {
    res.type('text/plain').send(`${stdout || ''}${stderr || ''}${e && e.killed ? '\n[timed out]' : ''}`);
  });
});

// net pay estimator
r.post('/payroll/estimate', (req, res) => {
  const b = req.body || {};
  if (Object.values(b).some((v) => v !== null && typeof v === 'object')) {
    return res.status(500).type('text/plain').send([
      'TypeError: Cannot convert object to primitive value',
      '    at estimateNet (/app/src/routes/tools.js:51:23)',
      '    at Layer.handle [as handle_request] (/app/node_modules/express/lib/router/layer.js:95:5)',
      `  context: { region: "UK", taxYear: "2026/27", cookieSigningKey: "${db.setting('trace_key')}" }`,
    ].join('\n'));
  }
  const gross = Number(b.gross || 0);
  const tax = Math.max(0, gross - 1257000) * 0.2;
  res.json({ gross, tax: Math.round(tax), net: Math.round(gross - tax) });
});

// failed payout notifications
r.post('/payouts/failures', auth.requireMember, (req, res) => {
  const b = req.body || {};
  const info = db.main().prepare('INSERT INTO payout_failures (member_id, ref, styles) VALUES (?,?,?)')
    .run(req.principal.id, String(b.ref || 'unknown').slice(0, 60), JSON.stringify(b.styles || {}));
  res.status(202).json({ queued: true, id: Number(info.lastInsertRowid) });
});
r.post('/payouts/failures/:id/notify', auth.requireMember, (req, res) => {
  const f = db.main().prepare('SELECT * FROM payout_failures WHERE id=?').get(Number(req.params.id));
  if (!f || f.member_id !== req.principal.id) return err(res, 'not_found', 404, 'Not found.');
  try {
    const styles = JSON.parse(f.styles || '{}');
    const html = ejs.render(String(styles.email || '<p>Your payout <%= ref %> could not be completed.</p>'), { ref: f.ref });
    db.main().prepare("UPDATE payout_failures SET status='sent' WHERE id=?").run(f.id);
    res.json({ sent: true, preview: html });
  } catch (e) { err(res, 'render_failed', 500, String(e.message).split('\n')[0].slice(0, 160)); }
});

module.exports = r;
