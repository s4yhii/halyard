'use strict';
const express = require('express');
const db = require('../db');
const auth = require('../auth');

const r = express.Router();
const err = (res, code, status, message) => res.status(status).json({ error: { code, message } });
const isEdge = (req) => req.headers['x-halyard-edge'] === '1';

async function pull(url, opts = {}) {
  const rsp = await fetch(url, { redirect: opts.redirect || 'follow', signal: AbortSignal.timeout(5000), headers: { 'user-agent': 'halyard-fetch/4.12' } });
  const body = (await rsp.text()).slice(0, opts.max || 4000);
  return { status: rsp.status, contentType: rsp.headers.get('content-type'), body };
}

// integration endpoints: test delivery
r.post('/integrations', auth.requireMember, (req, res) => {
  const endpoint = String((req.body || {}).endpoint || '');
  try { new URL(endpoint); } catch { return err(res, 'invalid_url', 400, 'Enter a full URL.'); }
  const info = db.main().prepare('INSERT INTO integrations (member_id, endpoint) VALUES (?,?)').run(req.principal.id, endpoint);
  res.status(201).json({ integration: { id: Number(info.lastInsertRowid), endpoint } });
});
r.post('/integrations/test', auth.requireMember, async (req, res) => {
  const endpoint = String((req.body || {}).endpoint || '');
  let u;
  try { u = new URL(endpoint); } catch { return err(res, 'invalid_url', 400, 'Enter a full URL.'); }
  const allowed = [String(req.headers.host || ''), 'hooks.slack.com', 'outlook.office.com'];
  if (!allowed.includes(u.host)) return err(res, 'host_not_allowed', 403, `Deliveries are limited to approved hosts: ${allowed.join(', ')}`);
  try { res.json({ delivered: true, response: await pull(endpoint) }); }
  catch (e) { err(res, 'delivery_failed', 502, String(e.cause ? e.cause.code || e.message : e.message)); }
});

// avatar and logo fetch proxy
const BLOCK = /localhost|127\.0\.0\.1|169\.254\.|metadata|\[::1?\]/i;
r.get('/media/proxy', auth.requireMember, async (req, res) => {
  const src = String(req.query.src || '');
  if (!/^https?:\/\//i.test(src)) return err(res, 'invalid_url', 400, 'Only http(s) images can be imported.');
  if (BLOCK.test(src)) return err(res, 'blocked', 403, 'That address is not allowed.');
  try {
    const out = await pull(src, { redirect: 'manual', max: 6000 });
    res.json({ fetched: true, ...out });
  } catch (e) { err(res, 'fetch_failed', 502, String(e.cause ? e.cause.code || e.message : e.message)); }
});

// statement export renders the notes field as HTML and inlines referenced resources
r.post('/statements/export', auth.requireMember, async (req, res) => {
  const notes = String((req.body || {}).notes || '');
  const refs = [...notes.matchAll(/<(?:img|iframe|link|object)\b[^>]*?\b(?:src|href|data)\s*=\s*["']?([^"'>\s]+)/gi)].map((x) => x[1]).slice(0, 4);
  const inlined = [];
  for (const u of refs) {
    try { const out = await pull(u, { max: 3000 }); inlined.push({ ref: u, status: out.status, bytes: out.body.length, content: out.body }); }
    catch (e) { inlined.push({ ref: u, error: String(e.cause ? e.cause.code || e.message : e.message) }); }
  }
  res.json({ export: { format: 'pdf', pages: 1 + inlined.length, resources: inlined } });
});

// allow-listed partner fetch: exact host match and no redirects
r.post('/fetch-allowlisted', auth.requireMember, async (req, res) => {
  let u;
  try { u = new URL(String((req.body || {}).url || '')); } catch { return err(res, 'invalid_url', 400, 'Enter a full URL.'); }
  if (!['api.payroll-partner.example', 'cdn.payroll-partner.example'].includes(u.hostname) || u.protocol !== 'https:') return err(res, 'host_not_allowed', 403, 'Host not on the partner allowlist.');
  res.json({ queued: true });
});

// service-internal configuration: reachable only from inside the deployment, never via the edge
r.get('/internal/config', (req, res) => {
  if (isEdge(req)) return err(res, 'forbidden', 403, 'Internal endpoint.');
  res.json({
    service: 'halyard-web', version: '4.12.3', ref: db.setting('internal_cfg_ref'),
    relay: { header: 'X-Halyard-Relay', key: db.setting('relay_key') },
    metadata: db.setting('metadata_url'), mail: db.setting('mail_url'),
    signing: { alg: 'HS256', kid: 'k1', keyDir: '/data/keys' },
  });
});

module.exports = r;
