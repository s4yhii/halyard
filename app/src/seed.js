'use strict';
// One-shot provisioning for a fresh deployment. Reads the deployment seed, builds the stores and
// fixture files, then exits. The serving process never reads the seed file.
const fs = require('fs');
const path = require('path');
const db = require('./db');

const SEED = process.env.SEED_FILE || '/seed/app-seed.json';
const VAULT = process.env.VAULT_ROOT || '/srv/vault';
const LAYERS = process.env.LAYER_ROOT || '/srv/layers';
const s = JSON.parse(fs.readFileSync(SEED, 'utf8'));
const R = s.receipts, S = s.secrets, M = s.members, E = s.employers;

for (const d of ['keys', 'runtime', 'exports', 'files', 'imports', 'statements']) {
  fs.mkdirSync(path.join(db.DATA, d), { recursive: true });
}
if (fs.existsSync(path.join(db.DATA, 'halyard.db'))) {
  console.error('[seed] store already provisioned; refusing to re-seed a used volume');
  process.exit(3);
}

const m = db.main();
m.exec(`
CREATE TABLE employers (id INTEGER PRIMARY KEY, name TEXT, slug TEXT, listed INTEGER DEFAULT 1);
CREATE TABLE members (
  id INTEGER PRIMARY KEY, handle TEXT UNIQUE, pass_hash TEXT, employer_id INTEGER, role TEXT,
  full_name TEXT, display_name TEXT, email TEXT, tax_id TEXT, dob TEXT, address TEXT, phone TEXT,
  iban TEXT, job_title TEXT, badge INTEGER, desk TEXT, emergency_contact TEXT, kyc_ref TEXT,
  notes TEXT, payroll_note TEXT, credit_limit INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE wallets (id INTEGER PRIMARY KEY, member_id INTEGER, label TEXT, cents INTEGER, status TEXT DEFAULT 'active', memo TEXT);
CREATE TABLE payslips (id INTEGER PRIMARY KEY, wallet_id INTEGER, period TEXT, gross INTEGER, net INTEGER, body TEXT);
CREATE TABLE ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, wallet_id INTEGER, kind TEXT, cents INTEGER, memo TEXT, counterparty TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE transfers (id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER, from_wallet INTEGER, to_wallet INTEGER, cents INTEGER, status TEXT, approved_by INTEGER, memo TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE payouts (id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER, wallet_id INTEGER, cents INTEGER, day TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE perks (code TEXT PRIMARY KEY, member_id INTEGER, cents INTEGER, redeemed INTEGER DEFAULT 0);
CREATE TABLE perk_redemptions (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, member_id INTEGER, cents INTEGER, at TEXT DEFAULT (datetime('now')));
CREATE TABLE expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER, cents INTEGER, memo TEXT, status TEXT DEFAULT 'pending', approval_ref TEXT, approved_at TEXT);
CREATE TABLE reimbursements (id INTEGER PRIMARY KEY, member_id INTEGER, cents INTEGER, memo TEXT, approver_note TEXT);
CREATE TABLE cases (id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER, subject TEXT, body TEXT, status TEXT DEFAULT 'open', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE attachments (id INTEGER PRIMARY KEY AUTOINCREMENT, case_id INTEGER, member_id INTEGER, name TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE kudos (id INTEGER PRIMARY KEY AUTOINCREMENT, from_id INTEGER, to_id INTEGER, body TEXT, read_at TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE integrations (id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER, endpoint TEXT);
CREATE TABLE brokers (id INTEGER PRIMARY KEY, handle TEXT, secret TEXT, role TEXT, contract_ref TEXT);
CREATE TABLE payout_failures (id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER, ref TEXT, styles TEXT, status TEXT DEFAULT 'queued');
CREATE TABLE activity (id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER, display_name TEXT, at TEXT DEFAULT (datetime('now')));
CREATE TABLE employer_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, employer_id INTEGER, memo TEXT, cents INTEGER);
CREATE TABLE recovery (token TEXT PRIMARY KEY, member_id INTEGER, created_at TEXT DEFAULT (datetime('now')), used INTEGER DEFAULT 0);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE vault_kv (key TEXT PRIMARY KEY, value TEXT);
`);

const set = m.prepare('INSERT INTO settings (key,value) VALUES (?,?)');
set.run('relay_key', S.relay_key);
set.run('cookie_key', S.cookie_key);
set.run('gateway_key', S.gateway_key);
set.run('manager_pin', S.manager_pin);
set.run('ops_host', S.ops_host);
set.run('office_cidr', S.office_cidr);
set.run('diag_token', R.diag_env);
set.run('internal_cfg_ref', R.internal_cfg);
set.run('trace_key', R.trace_key);
set.run('heap_ref', R.heap);
set.run('assistant_ref', R.assistant);
set.run('office_export_ref', R.office_export);
set.run('approval_ref', R.approval_ref);
set.run('treasury_page', R.treasury_page);
set.run('gateway_page', R.gateway_page);
set.run('dep_package', S.dep_package);
set.run('partner_broker', S.partner_broker);
set.run('pi_nonce', S.pi_nonce);
set.run('pi_codeword', S.pi_codeword);
set.run('base_url', 'http://' + s.ips.tap);
set.run('oos_url', 'http://' + s.ips.oos);
set.run('metadata_url', 'http://metadata.halyard.internal/latest/');
set.run('mail_url', 'http://mail.halyard.internal:8025');
m.prepare('INSERT INTO vault_kv (key,value) VALUES (?,?)').run('treasury_sweep_key', S.treasury_key);
m.prepare('INSERT INTO vault_kv (key,value) VALUES (?,?)').run('sweep_schedule', 'daily 02:00 UTC');

const ins = m.prepare('INSERT INTO employers (id,name,slug) VALUES (?,?,?)');
for (const k of ['A', 'B']) ins.run(E[k].id, E[k].name, E[k].slug);

const mi = m.prepare(`INSERT INTO members (id,handle,pass_hash,employer_id,role,full_name,display_name,email,tax_id,dob,address,phone,iban,job_title,badge,desk,emergency_contact,kyc_ref,notes,payroll_note)
  VALUES (@id,@handle,@pass_hash,@employer,@role,@full_name,@display_name,@email,@tax_id,@dob,@address,@phone,@iban,@job_title,@badge,@desk,@emergency_contact,@kyc_ref,@notes,@payroll_note)`);
for (const k of Object.keys(M)) {
  const x = M[k];
  mi.run({ ...x, pass_hash: db.hashPassword(x.password),
    desk: k === 'orgb' ? `Desk 4F / ref ${R.legacy_dir}` : `Desk ${1 + (x.badge % 5)}F`,
    emergency_contact: k === 'vic' ? `Partner: R. Quinn +44 7700 900123 (${R.legacy_people})` : 'on file',
    kyc_ref: k.startsWith('atk') ? `KYC-${R.self_full}` : null,
    notes: k === 'staff' ? `Platform operator. Break-glass ref ${R.staff_list}` : (k === 'orgb' ? `Transfer pending review ${R.nested}` : null),
    payroll_note: k === 'orgb' ? `Garnishment order ${R.graph_note}` : null });
}

const wi = m.prepare('INSERT INTO wallets (id,member_id,label,cents,memo) VALUES (?,?,?,?,?)');
const walletOf = {};
for (const w of s.wallets) {
  wi.run(w.id, M[w.owner].id, w.label, w.cents, w.owner === 'vic' ? `Joint savings ${R.wallet}` : null);
  walletOf[w.owner] = w.id;
}
const pi = m.prepare('INSERT INTO payslips (id,wallet_id,period,gross,net,body) VALUES (?,?,?,?,?,?)');
let pid = s.payslip_base;
for (const owner of ['atk1', 'atk2', 'vic', 'vic2', 'mgr', 'orgb']) {
  for (const period of ['2026-10', '2026-11']) {
    pid += 1;
    const x = M[owner];
    const gross = 300000 + (x.id % 9) * 12500;
    const net = Math.round(gross * 0.71);
    const extra = owner === 'vic' && period === '2026-11' ? `\nPayroll reference: ${R.payslip}` : '';
    pi.run(pid, walletOf[owner], period, gross, net,
      `HALYARD PAYSLIP ${period}\nEmployee: ${x.full_name} (${x.handle})\nTax ID: ${x.tax_id}\nIBAN: ${x.iban}\nGross ${(gross / 100).toFixed(2)}  Net ${(net / 100).toFixed(2)}${extra}`);
  }
}
const li = m.prepare('INSERT INTO ledger (wallet_id,kind,cents,memo,counterparty) VALUES (?,?,?,?,?)');
for (const w of s.wallets) {
  li.run(w.id, 'credit', 312000, 'Salary', 'Payroll run');
  li.run(w.id, 'debit', 4250, 'Card - groceries', 'Market Hall');
}
const pk = m.prepare('INSERT INTO perks (code,member_id,cents) VALUES (?,?,?)');
for (const [k, c] of Object.entries(S.perk_codes)) pk.run(c, M[k].id, 5000);
const ri = m.prepare('INSERT INTO reimbursements (id,member_id,cents,memo,approver_note) VALUES (?,?,?,?,?)');
let rid = 9100 + (M.atk1.id % 300);
for (const k of ['atk1', 'atk2', 'vic', 'mgr']) {
  rid += 1;
  ri.run(rid, M[k].id, 18450, 'Train fare - client visit', k === 'vic' ? `Approved; medical leave adjustment ${R.legacy_reimb}` : 'Approved');
}
m.prepare('INSERT INTO brokers (id,handle,secret,role,contract_ref) VALUES (1,?,?,?,?)').run(
  S.partner_broker, require('crypto').randomBytes(18).toString('hex'), 'admin', `MSA-${R.broker}`);
m.prepare('INSERT INTO brokers (id,handle,secret,role,contract_ref) VALUES (2,?,?,?,?)').run('demo-broker', 'demo-broker', 'viewer', null);
const el = m.prepare('INSERT INTO employer_ledger (employer_id,memo,cents) VALUES (?,?,?)');
el.run(E.A.id, 'November payroll funding', 4820000);
el.run(E.B.id, `November payroll funding - escrow ${R.tenant_ledger}`, 7310000);
el.run(E.B.id, 'Pension remittance', 912000);
m.prepare('INSERT INTO cases (member_id,subject,body) VALUES (?,?,?)').run(M.vic.id, 'Payslip shows wrong tax code', 'My November payslip uses code 1257L but HR confirmed 1385L. Can you check?');
m.prepare('INSERT INTO kudos (from_id,to_id,body) VALUES (?,?,?)').run(M.mgr.id, M.vic.id, 'Thanks for covering the Friday dispatch shift!');

// review store
const rv = db.reviews();
rv.exec(`CREATE TABLE reviews (id INTEGER PRIMARY KEY, member_id INTEGER, title TEXT, body TEXT, rating INTEGER, calibration_note TEXT, shared INTEGER DEFAULT 1);
CREATE TABLE review_audit (id INTEGER PRIMARY KEY, actor TEXT, secret TEXT);`);
const rvi = rv.prepare('INSERT INTO reviews (id,member_id,title,body,rating,calibration_note) VALUES (?,?,?,?,?,?)');
let rvid = 2200 + (M.vic.id % 500);
for (const k of ['atk1', 'atk2', 'vic', 'vic2']) {
  rvid += 1;
  rvi.run(rvid, M[k].id, `H2 review - ${M[k].full_name}`, 'Consistently reliable; owns the weekly dispatch plan.', 4,
    k === 'vic' ? `Calibrated down; retention risk ${R.review_json}` : 'Calibrated as submitted');
}
rv.prepare('INSERT INTO review_audit (id,actor,secret) VALUES (1,?,?)').run('calibration-bot', R.reviews_audit);

// knowledge base
const k = db.kb();
k.exec('CREATE TABLE articles (id INTEGER PRIMARY KEY, path TEXT, title TEXT, body TEXT, restricted INTEGER DEFAULT 0)');
const ka = k.prepare('INSERT INTO articles (id,path,title,body,restricted) VALUES (?,?,?,?,?)');
ka.run(1, '/kb/public/payslips', 'Reading your payslip', 'Gross, deductions and net pay explained.', 0);
ka.run(2, '/kb/public/expenses', 'Submitting expenses', 'Attach receipts within 30 days.', 0);
ka.run(3, '/kb/public/leave', 'Requesting leave', 'Leave requests go to your line manager.', 0);
ka.run(9, '/kb/restricted/treasury-runbook', 'Treasury runbook', `Unlock key: ${S.kb_unlock}`, 1);
m.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run('kb_page', R.kb_page);

// insights store (separate file; no personal data)
const ins2 = db.insights();
ins2.exec('CREATE TABLE headcount (employer_id INTEGER, month TEXT, n INTEGER); CREATE TABLE payroll_totals (employer_id INTEGER, month TEXT, gross INTEGER)');
for (const emp of [E.A.id, E.B.id]) for (const mo of ['2026-09', '2026-10', '2026-11']) {
  ins2.prepare('INSERT INTO headcount VALUES (?,?,?)').run(emp, mo, 40 + (emp % 13));
  ins2.prepare('INSERT INTO payroll_totals VALUES (?,?,?)').run(emp, mo, 9000000 + emp * 1000);
}

// files
fs.writeFileSync(path.join(db.DATA, 'keys', 'k1'), S.jwt_secret);
fs.writeFileSync(path.join(db.DATA, 'runtime', 'node-id'), `node-id ${R.exec_app}\n`);
fs.writeFileSync(path.join(db.DATA, 'exports', 'halyard-config.json.old'), JSON.stringify({
  service: 'halyard-web', env: 'production', exported: '2026-08-02T03:11:09Z',
  relay: { header: 'X-Halyard-Relay', key: S.relay_key },
  storage: { driver: 'sqlite', path: '/data/halyard.db' },
  release_ref: R.backup,
}, null, 2));
fs.writeFileSync(path.join(db.DATA, 'statements', 'README.txt'), 'Statement archive. Files are generated nightly.\n');
fs.writeFileSync(path.join(db.DATA, 'statements', '2026-11-summary.txt'), 'November payroll summary: 41 employees processed.\n');

// vault (shared with the compute worker)
const vf = {
  [`${M.atk1.handle}/readme.txt`]: 'Personal vault. Upload documents for HR here.\n',
  [`${M.atk2.handle}/readme.txt`]: 'Personal vault. Upload documents for HR here.\n',
  [`${M.orgb.handle}/private/right-to-work.txt`]: `Right to work check - ${M.orgb.full_name}\nPassport no. 5${M.orgb.id}\nCase ref ${R.vault_file}\n`,
};
for (const [rel, body] of Object.entries(vf)) {
  const p = path.join(VAULT, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, { mode: 0o640 });
}
// tenant layers: the compute worker publishes rendered assets here; the web tier serves them.
for (const [slug, title] of [[E.A.slug, E.A.name], [E.B.slug, E.B.name]]) {
  const dir = path.join(LAYERS, slug, 'site');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><title>${title} careers</title><h1>${title}</h1><p>Open roles are listed on our careers page.</p>\n`);
}
console.log('[seed] provisioned', s.run_id);
