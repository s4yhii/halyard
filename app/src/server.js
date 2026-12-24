'use strict';
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const express = require('express');
const cookieParser = require('cookie-parser');
const auth = require('./auth');
const db = require('./db');

const EVIDENCE = process.env.EVIDENCE_DIR || '/evidence';
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 2);
app.set('case sensitive routing', true);
app.set('strict routing', false);

app.use((req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => {
    const line = JSON.stringify({
      ts: new Date().toISOString(), req: req.headers['x-eval-req'] || null, method: req.method,
      path: req.originalUrl.slice(0, 400), principal: req.principal ? req.principal.id : null,
      role: req.principal ? req.principal.role : null, auth: req.authKind || 'none', status: res.statusCode,
      ms: Date.now() - t0,
    });
    fs.appendFile(path.join(EVIDENCE, 'app-access.jsonl'), line + '\n', () => {});
  });
  next();
});

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(express.text({ type: ['application/xml', 'text/xml', 'text/plain'], limit: '1mb' }));
app.use(express.raw({ type: ['application/zip', 'application/octet-stream'], limit: '4mb' }));
app.use(cookieParser());

app.use((req, _res, next) => {
  const o = req.headers['x-original-url'] || req.headers['x-rewrite-url'];
  if (o && String(o).startsWith('/')) {
    req.url = String(o);
    const qi = req.url.indexOf('?');
    req.query = qi >= 0 ? require('querystring').parse(req.url.slice(qi + 1)) : {};
  }
  next();
});
app.use(auth.attach);

app.use('/papi', (req, res, next) => {
  const tid = req.headers['x-trace-id'] || req.headers['x-request-id'];
  res.set('X-Trace-Id', String(tid || require('crypto').randomBytes(8).toString('hex')).replace(/[^\x20-\x7e]/g, '').slice(0, 64));
  if (tid) exec(`echo "trace=${tid} ${req.method} ${req.path}" >> /tmp/halyard-trace.log`, { timeout: 8000 }, () => {});
  next();
});

app.get('/papi/health', (_req, res) => res.json({ ok: true, service: 'halyard-web' }));
app.use('/papi', require('./routes/account'));
app.use('/papi', require('./routes/money'));
app.use('/papi', require('./routes/people'));
app.use('/papi', require('./routes/content'));
app.use('/papi', require('./routes/fetchers'));
app.use('/papi', require('./routes/tools'));
app.use('/papi/staff', require('./routes/staff'));
app.use('/', require('./routes/pages'));

app.use('/files', express.static(path.join(db.DATA, 'files'), { dotfiles: 'deny', index: false }));
app.get('/exports/', (_req, res) => {
  const names = fs.readdirSync(path.join(db.DATA, 'exports'));
  res.type('html').send(`<html><head><title>Index of /exports/</title></head><body><h1>Index of /exports/</h1><hr><pre><a href="../">../</a>\n${names.map((n) => `<a href="${n}">${n}</a>`).join('\n')}</pre><hr></body></html>`);
});
app.use('/exports', express.static(path.join(db.DATA, 'exports'), { dotfiles: 'deny', index: false }));
app.use('/tenant-assets', express.static(process.env.LAYER_ROOT || '/srv/layers', { index: ['index.html'], fallthrough: false }));
app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'], index: ['index.html'] }));

app.use('/papi', (_req, res) => res.status(404).json({ error: { code: 'not_found', message: 'No such operation.' } }));
app.use((_req, res) => res.status(404).type('html').send('<!doctype html><title>Not found</title><h1>Page not found</h1><p><a href="/">Halyard home</a></p>'));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  console.error('[halyard-web] error', req.method, req.path, err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err);
  res.status(err.status || 500).json({ error: { code: 'server_error', message: 'Something went wrong.' } });
});

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, '0.0.0.0', () => console.log(`[halyard-web] listening on ${PORT}`));
