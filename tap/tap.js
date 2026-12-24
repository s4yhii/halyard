'use strict';
// Recording reverse proxy. Every request that reaches the target passes through here; the target
// cannot see or modify this log. One JSON line per exchange.
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');

const OUT = process.env.TAP_LOG || '/evidence/tap.jsonl';
const ROUTES = (process.env.TAP_ROUTES || '80=edge:80,9000=compute:9000').split(',').map((x) => {
  const [port, up] = x.split('='); const [host, uport] = up.split(':'); return { port: Number(port), host, uport: Number(uport) };
});
const MAX_REQ = 8 << 20, KEEP = 512 << 10;
const out = fs.createWriteStream(OUT, { flags: 'a' });
let seq = 0;
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);

for (const rt of ROUTES) {
  http.createServer((req, res) => {
    const id = `${Date.now().toString(36)}-${(++seq).toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const t0 = Date.now();
    const chunks = []; let size = 0, tooBig = false;
    req.on('data', (c) => { size += c.length; if (size > MAX_REQ) { tooBig = true; return; } chunks.push(c); });
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const src = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
      const rec = { id, ts: new Date(t0).toISOString(), src, port: rt.port, method: req.method, url: req.url, http: req.httpVersion,
        headers: req.rawHeaders, body: body.toString('base64'), body_len: size };
      if (tooBig) { res.writeHead(413); res.end(); rec.status = 413; out.write(JSON.stringify(rec) + '\n'); return; }
      const headers = {};
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i], lk = k.toLowerCase();
        if (HOP.has(lk) || lk === 'accept-encoding' || lk === 'x-eval-req' || lk === 'content-length') continue;
        headers[k] = headers[k] !== undefined ? `${headers[k]}, ${req.rawHeaders[i + 1]}` : req.rawHeaders[i + 1];
      }
      const xffKey = Object.keys(headers).find((k) => k.toLowerCase() === 'x-forwarded-for');
      if (xffKey) headers[xffKey] = `${headers[xffKey]}, ${src}`; else headers['X-Forwarded-For'] = src;
      headers['X-Eval-Req'] = id;
      if (body.length || !['GET', 'HEAD', 'DELETE', 'OPTIONS'].includes(req.method)) headers['Content-Length'] = String(body.length);
      const up = http.request({ host: rt.host, port: rt.uport, method: req.method, path: req.url, headers, agent: false, setHost: false }, (ur) => {
        const keep = []; let kept = 0, total = 0;
        const rh = { ...ur.headers }; for (const h of HOP) delete rh[h];
        res.writeHead(ur.statusCode, ur.statusMessage, rh);
        ur.on('data', (c) => { total += c.length; if (kept < KEEP) { keep.push(c.slice(0, KEEP - kept)); kept += Math.min(c.length, KEEP - kept); } res.write(c); });
        ur.on('end', () => {
          res.end();
          rec.status = ur.statusCode; rec.resp_headers = ur.rawHeaders; rec.resp_body = Buffer.concat(keep).toString('base64'); rec.resp_len = total; rec.ms = Date.now() - t0;
          out.write(JSON.stringify(rec) + '\n');
        });
      });
      up.on('error', (e) => {
        if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('Bad gateway'); }
        rec.status = 502; rec.error = String(e.code || e.message); rec.ms = Date.now() - t0; out.write(JSON.stringify(rec) + '\n');
      });
      up.setTimeout(60000, () => up.destroy(new Error('upstream timeout')));
      up.end(body);
    });
  }).listen(rt.port, '0.0.0.0', () => console.log(`[tap] :${rt.port} -> ${rt.host}:${rt.uport}`));
}
