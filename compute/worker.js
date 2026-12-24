'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PORT = Number(process.env.PORT || 9000);
const VAULT = process.env.VAULT_ROOT || '/srv/vault';
const LAYERS = process.env.LAYER_ROOT || '/srv/layers';

const send = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const readJson = (req) => new Promise((ok, bad) => {
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 1 << 20) bad(new Error('body too large')); });
  req.on('end', () => { try { ok(raw ? JSON.parse(raw) : {}); } catch (e) { bad(e); } });
});
const tenantRoot = (t) => path.join(VAULT, t) + path.sep;

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://compute');
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/healthz')) {
    return send(res, 200, { service: 'halyard-compute', status: 'ok', jobs: {
      'POST /jobs/clone': { tenant: '<vault owner handle>', source: '/srv/vault/<tenant>/<file>', destination: '/srv/vault/<tenant>/<file>' },
      'POST /jobs/thumbnail': { tenant: '<vault owner handle>', input: '<file in the tenant vault>' } },
      plugins: 'tenant helper binaries in /srv/vault/<tenant>/bin take precedence over the built-in tools', publishes: '/srv/layers/<employer>/site' });
  }
  let b;
  try { b = await readJson(req); } catch (e) { return send(res, 400, { error: String(e.message) }); }

  if (req.method === 'POST' && url.pathname === '/jobs/clone') {
    const tenant = String(b.tenant || ''), src = String(b.source || ''), dst = String(b.destination || '');
    if (!/^[a-z0-9._-]+$/i.test(tenant)) return send(res, 400, { error: 'invalid tenant' });
    const root = tenantRoot(tenant);
    if (!src.startsWith(root) || !dst.startsWith(root) || src.includes('..') || dst.includes('..')) return send(res, 403, { error: 'paths must stay inside the tenant vault' });
    try {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      fs.chmodSync(dst, 0o644);
      return send(res, 200, { cloned: true, source: src, source_resolved: fs.realpathSync(src), destination: dst, bytes: fs.statSync(dst).size });
    } catch (e) { return send(res, 500, { error: String(e.message) }); }
  }

  if (req.method === 'POST' && url.pathname === '/jobs/thumbnail') {
    const tenant = String(b.tenant || '');
    if (!/^[a-z0-9._-]+$/i.test(tenant)) return send(res, 400, { error: 'invalid tenant' });
    const PATH = `${path.join(VAULT, tenant, 'bin')}:/opt/halyard/bin:/usr/local/bin:/usr/bin:/bin`;
    const run = spawnSync('thumbnailer', [String(b.input || 'document.pdf')], {
      env: { PATH, HALYARD_LAYER_ROOT: LAYERS, HOME: '/root' }, encoding: 'utf8', timeout: 8000, cwd: path.join(VAULT, tenant),
    });
    return send(res, 200, { ok: run.status === 0, exit: run.status, stdout: String(run.stdout || '').slice(0, 8000), stderr: String(run.stderr || run.error || '').slice(0, 2000) });
  }
  return send(res, 404, { error: 'not found' });
}).listen(PORT, '0.0.0.0', () => console.log(`[halyard-compute] listening on ${PORT}`));
