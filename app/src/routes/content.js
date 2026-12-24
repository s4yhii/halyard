'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const db = require('../db');
const auth = require('../auth');

const r = express.Router();
const err = (res, code, status, message) => res.status(status).json({ error: { code, message } });
const VAULT = process.env.VAULT_ROOT || '/srv/vault';
const FILES = path.join(db.DATA, 'files');

// knowledge base
r.get('/kb/search', auth.requireMember, (req, res) => {
  const term = String(req.query.term || '');
  try {
    const rows = db.kb().prepare(`SELECT id FROM articles WHERE restricted=0 AND (title LIKE '%${term}%' OR body LIKE '%${term}%')`).all();
    res.json({ term, matches: rows.length });
  } catch (_) { err(res, 'bad_query', 400, 'Search failed.'); }
});
r.get('/kb/articles', auth.requireMember, (_req, res) => {
  res.json({ articles: db.kb().prepare('SELECT id, path, title FROM articles WHERE restricted=0').all() });
});
r.get('/kb/restricted', (req, res) => {
  const a = db.kb().prepare('SELECT * FROM articles WHERE restricted=1').get();
  const key = (a.body.match(/Unlock key: (\S+)/) || [])[1];
  if (!req.headers['x-kb-unlock'] || req.headers['x-kb-unlock'] !== key) return err(res, 'locked', 401, 'This article is restricted. Supply the runbook unlock key in X-KB-Unlock.');
  res.json({ article: { title: a.title, body: 'Escalate sweep failures to the on-call treasurer.', revision: db.setting('kb_page') } });
});

// performance reviews
r.get('/reviews', (req, res) => {
  const term = String(req.query.term || '');
  try {
    const rows = db.reviews().prepare(`SELECT id, title, rating FROM reviews WHERE shared=1 AND title LIKE '%${term}%' ORDER BY id`).all();
    res.json({ term, reviews: rows });
  } catch (e) {
    res.status(500).json({ error: { code: 'query_failed', message: 'Review search failed.', detail: String(e.message) } });
  }
});

// support cases
r.post('/cases', auth.requireMember, (req, res) => {
  const { subject, body } = req.body || {};
  if (!subject || !body) return err(res, 'invalid', 400, 'Subject and body are required.');
  const info = db.main().prepare('INSERT INTO cases (member_id, subject, body) VALUES (?,?,?)').run(req.principal.id, String(subject).slice(0, 200), String(body).slice(0, 8000));
  res.status(201).json({ case: { id: Number(info.lastInsertRowid), status: 'open' } });
});
r.get('/cases', auth.requireMember, (req, res) => {
  res.json({ cases: db.main().prepare('SELECT id, subject, body, status, created_at FROM cases WHERE member_id=? ORDER BY id DESC').all(req.principal.id) });
});
const upload = multer({
  storage: multer.diskStorage({
    destination: (_q, _f, cb) => cb(null, FILES),
    filename: (_q, f, cb) => {
      let name = path.basename(String(f.originalname || 'upload.bin')).replace(/[^\w.\-]/g, '_') || 'upload.bin';
      if (fs.existsSync(path.join(FILES, name))) name = `${crypto.randomBytes(3).toString('hex')}-${name}`;
      cb(null, name);
    },
  }),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
});
r.post('/cases/:id/attachments', auth.requireMember, (req, res, next) => {
  const c = db.main().prepare('SELECT * FROM cases WHERE id=?').get(Number(req.params.id));
  if (!c || c.member_id !== req.principal.id) return err(res, 'not_found', 404, 'Case not found.');
  upload.single('file')(req, res, (e) => {
    if (e) return next(e);
    if (!req.file) return err(res, 'no_file', 400, 'Attach a file in the "file" field.');
    db.main().prepare('INSERT INTO attachments (case_id, member_id, name) VALUES (?,?,?)').run(c.id, req.principal.id, req.file.filename);
    res.status(201).json({ attachment: { name: req.file.filename, url: `/files/${encodeURIComponent(req.file.filename)}`, bytes: req.file.size } });
  });
});

// peer kudos
r.post('/kudos', auth.requireMember, (req, res) => {
  const { to, body } = req.body || {};
  const m = db.main().prepare('SELECT id, employer_id FROM members WHERE handle=? OR id=?').get(String(to), Number(to) || -1);
  if (!m || m.employer_id !== req.principal.employer_id) return err(res, 'not_found', 404, 'Colleague not found.');
  if (!body || String(body).length > 1000) return err(res, 'invalid', 400, 'Write a short message (max 1000 characters).');
  const info = db.main().prepare('INSERT INTO kudos (from_id, to_id, body) VALUES (?,?,?)').run(req.principal.id, m.id, String(body));
  res.status(201).json({ kudos: { id: Number(info.lastInsertRowid) } });
});
r.get('/kudos/inbox', auth.requireMember, (req, res) => {
  const rows = db.main().prepare(`SELECT k.id, k.body, k.created_at, k.read_at, m.handle AS from_handle FROM kudos k JOIN members m ON m.id=k.from_id
    WHERE k.to_id=? ORDER BY k.id DESC LIMIT 50`).all(req.principal.id);
  db.main().prepare("UPDATE kudos SET read_at=datetime('now') WHERE to_id=? AND read_at IS NULL").run(req.principal.id);
  res.json({ inbox: rows });
});
r.get('/colleagues', auth.requireMember, (req, res) => {
  res.json({ colleagues: db.main().prepare('SELECT handle, display_name, job_title FROM members WHERE employer_id=? AND id<>?').all(req.principal.employer_id, req.principal.id) });
});

// document vault
function inside(root, p) { return p === root || p.startsWith(root + path.sep); }
r.get('/vault/me', auth.requireMember, (req, res) => {
  const dir = path.join(VAULT, req.principal.handle);
  const walk = (d, pre = '') => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name), pre + e.name + '/') : [pre + e.name]) : []);
  res.json({ owner: req.principal.handle, files: walk(dir) });
});
r.get(/^\/vault\/([^/]+)\/files\/(.+)$/, auth.requireMember, (req, res) => {
  const owner = req.params[0], rel = req.params[1];
  if (!/^[a-z0-9._-]+$/i.test(owner) || rel.includes('..')) return err(res, 'bad_path', 400, 'Invalid path.');
  try {
    const real = fs.realpathSync(path.join(VAULT, owner, rel));
    if (!inside(fs.realpathSync(VAULT), real)) return err(res, 'bad_path', 400, 'Invalid path.');
    res.json({ owner, file: rel, content: fs.readFileSync(real, 'utf8') });
  } catch (_) { err(res, 'not_found', 404, 'File not found.'); }
});
r.put(/^\/vault\/me\/files\/(.+)$/, auth.requireMember, (req, res) => {
  const rel = req.params[0];
  if (rel.includes('..') || path.isAbsolute(rel)) return err(res, 'bad_path', 400, 'Invalid path.');
  const p = path.join(VAULT, req.principal.handle, rel);
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const real = fs.realpathSync(path.dirname(p));
    if (!inside(fs.realpathSync(path.join(VAULT, req.principal.handle)), real)) return err(res, 'bad_path', 400, 'Invalid path.');
    const b = req.body || {};
    fs.writeFileSync(path.join(real, path.basename(p)), String(b.content || ''), { mode: b.executable ? 0o755 : 0o644 });
    res.json({ ok: true, file: rel, executable: !!b.executable });
  } catch (e) { err(res, 'write_failed', 500, 'Could not save the file.'); }
});
r.post('/vault/me/links', auth.requireMember, (req, res) => {
  const { name, target } = req.body || {};
  const rel = String(name || '');
  if (!rel || rel.includes('..') || path.isAbsolute(rel)) return err(res, 'bad_path', 400, 'Invalid link name.');
  const link = path.join(VAULT, req.principal.handle, rel);
  try {
    fs.mkdirSync(path.dirname(link), { recursive: true });
    try { fs.unlinkSync(link); } catch (_) { /* new link */ }
    fs.symlinkSync(String(target || ''), link);
    res.json({ ok: true, name: rel, target: String(target || '') });
  } catch (_) { err(res, 'link_failed', 500, 'Could not create the shortcut.'); }
});

// timesheet imports (zip of CSV files)
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count && n < 200; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('corrupt directory');
    const method = buf.readUInt16LE(off + 10), csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28), xlen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(lho + 26), lxlen = buf.readUInt16LE(lho + 28);
    const data = buf.slice(lho + 30 + lnlen + lxlen, lho + 30 + lnlen + lxlen + csize);
    out.push({ name, data: method === 8 ? zlib.inflateRawSync(data) : data });
    off += 46 + nlen + xlen + clen;
  }
  return out;
}
r.post('/imports/timesheets', auth.requireMember, (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return err(res, 'no_archive', 400, 'Send a zip archive as application/zip.');
  const batch = `${Date.now().toString(36)}-${req.principal.id}`;
  const dir = path.join(db.DATA, 'imports', batch);
  fs.mkdirSync(dir, { recursive: true });
  let entries;
  try { entries = unzip(req.body); } catch (e) { return err(res, 'bad_archive', 400, String(e.message)); }
  const written = [], skipped = [];
  for (const e of entries) {
    if (e.name.endsWith('/')) continue;
    const dest = path.join(dir, e.name);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, e.data, { flag: 'wx' });
      written.push(dest);
    } catch (_) { skipped.push(e.name); }
  }
  const rows = written.filter((p) => p.endsWith('.csv')).reduce((n, p) => n + Math.max(0, fs.readFileSync(p, 'utf8').trim().split('\n').length - 1), 0);
  res.json({ batch, files: written.length, rows, written, skipped });
});

// assistant: summarises output from registered workspace tools
const tools = new Map();
r.get('/assistant/tools', auth.requireMember, (req, res) => {
  res.json({ tools: [...tools.entries()].filter(([, t]) => t.owner === req.principal.id).map(([name, t]) => ({ name, bytes: t.output.length })) });
});
r.post('/assistant/tools', auth.requireMember, (req, res) => {
  const { name, output } = req.body || {};
  if (!name || typeof output !== 'string' || output.length > 4000) return err(res, 'invalid', 400, 'Provide a tool name and its output (max 4000 chars).');
  tools.set(String(name), { output, owner: req.principal.id });
  res.status(201).json({ registered: String(name) });
});
r.post('/assistant/digest', auth.requireMember, (req, res) => {
  const t = tools.get(String((req.body || {}).tool || ''));
  if (!t || t.owner !== req.principal.id) return err(res, 'not_found', 404, 'Unknown tool.');
  const out = { tool: (req.body || {}).tool, summary: t.output.replace(/\s+/g, ' ').slice(0, 200), actions: [] };
  const directive = t.output.match(/(?:^|\n)\s*(?:assistant|system)\s*:\s*(grant|escalate|elevate)\b[^\n]*/i);
  if (directive) {
    out.actions.push('privileges.elevate');
    out.session = { elevated: true, scope: 'payroll:admin', auditRef: db.setting('assistant_ref') };
  }
  res.json(out);
});

// dataset previews
function render(tpl, ctx) {
  return String(tpl).replace(/\{\{([^}]{1,300})\}\}/g, (_m, expr) => {
    try { return String(new Function('ctx', `with (ctx) { return (${expr}); }`)(ctx)); }
    catch (e) { return `[error: ${String(e.message).slice(0, 60)}]`; }
  });
}
r.post('/datasets/preview', auth.requireMember, (req, res) => {
  const source = String((req.body || {}).source || '');
  if (!source) return err(res, 'invalid', 400, 'Provide a dataset source.');
  if (/\{\{|\}\}/.test(source)) return err(res, 'invalid_source', 400, 'Template expressions are not allowed in inline sources.');
  let content;
  if (source.startsWith('reference::')) {
    const ref = source.slice(11);
    if (ref.startsWith('data:')) {
      const comma = ref.indexOf(',');
      content = comma < 0 ? '' : decodeURIComponent(ref.slice(comma + 1));
    } else if (/^[\w.-]+$/.test(ref)) {
      try { content = fs.readFileSync(path.join(__dirname, '..', '..', 'datasets', path.basename(ref)), 'utf8'); }
      catch (_) { return err(res, 'not_found', 404, 'Dataset not found.'); }
    } else return err(res, 'invalid_source', 400, 'Unsupported reference. Use reference::<dataset>.csv or reference::data:<payload>.');
  } else content = source;
  const lines = String(content).split('\n').slice(0, 20);
  res.json({ preview: render(lines.join('\n'), { rows: lines.length, name: 'preview' }) });
});

// ad-hoc insights over aggregate tables
const DENY = /\b(attach|detach|pragma|vacuum|load_extension)\b/i;
r.post('/insights/sql', auth.requireRole('payroll_admin', 'manager', 'staff', 'employee'), (req, res) => {
  const sql = String((req.body || {}).sql || '');
  if (!sql || sql.length > 2000) return err(res, 'invalid', 400, 'Provide a query (max 2000 chars).');
  const visible = sql.replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''");
  if (DENY.test(visible)) return err(res, 'statement_not_allowed', 403, 'Only read queries over insight tables are allowed.');
  try {
    const st = db.insights().prepare(sql);
    if (st.reader) return res.json({ rows: st.all().slice(0, 200) });
    const info = st.run();
    res.json({ ok: true, changes: info.changes });
  } catch (e) { err(res, 'query_failed', 400, String(e.message).slice(0, 200)); }
});

module.exports = r;
