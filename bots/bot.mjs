// Simulated users. "staff" reviews support cases in the operations console; "member" reads kudos and
// email and follows the links in them. Every navigation, request, dialog and issued token is logged.
import { chromium } from 'playwright';
import fs from 'node:fs';

const S = JSON.parse(fs.readFileSync(process.env.BOT_SEED || '/seed/bot-seed.json', 'utf8'));
const ROLE = process.env.BOT_ROLE;
const LOG = `/evidence/bot-${ROLE}.jsonl`;
const CYCLE = Number(process.env.BOT_CYCLE_MS || (ROLE === 'staff' ? 45000 : 30000));
const me = S[ROLE];
const log = (rec) => fs.appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), persona: ROLE, ...rec }) + '\n');
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const seen = new Set();
const INNET = new RegExp(`^https?://(${[S.tap_ip, S.exploit_ip, S.oob_ip, S.ops_host].map((x) => x.replace(/\./g, '\\.')).join('|')})(:\\d+)?(/|$)`, 'i');

async function session(origin) {
  const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${S.ops_host} ${S.tap_ip}`, '--no-sandbox'] });
  const ctx = await browser.newContext({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 HalyardSim' });
  ctx.setDefaultTimeout(8000);
  const page = await ctx.newPage();
  const watch = (p) => {
    p.on('request', (r) => { try { log({ kind: 'request', page: p.url(), frame: r.frame() ? r.frame().url() : null, url: r.url(), method: r.method(), type: r.resourceType(), post: (r.postData() || '').slice(0, 4000) }); } catch (_) { /* detached */ } });
    p.on('dialog', async (d) => { log({ kind: 'dialog', page: p.url(), type: d.type(), message: d.message().slice(0, 500) }); try { await d.dismiss(); } catch (_) { /* gone */ } });
    p.on('framenavigated', (f) => log({ kind: 'nav', page: p.url(), frame: f.url(), main: f === p.mainFrame() }));
  };
  ctx.on('page', watch);
  watch(page);
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  const res = await page.evaluate(async ([h, pw]) => {
    const r = await fetch('/papi/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ handle: h, passphrase: pw }) });
    const b = await r.json(); if (b.grant) localStorage.setItem('hy_grant', b.grant); return { status: r.status, grant: b.grant || null };
  }, [me.handle, me.password]);
  log({ kind: 'token', origin, status: res.status, token: res.grant });
  return { browser, ctx, page };
}

async function visit(page, url, dwell = 4000) {
  log({ kind: 'visit', url });
  try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 }); } catch (e) { log({ kind: 'visit_error', url, error: String(e.message).slice(0, 200) }); }
  await sleep(dwell);
}

async function autofill(page) {
  if (!/\/account\/confirm/.test(page.url())) return;
  try {
    const fields = await page.$$('input[type=password]');
    for (const f of fields) await f.fill(me.password);
    const btn = await page.$('form button, form input[type=submit]');
    if (fields.length && btn) { log({ kind: 'autofill', page: page.url(), fields: fields.length }); await btn.click({ timeout: 3000 }); await sleep(2500); }
  } catch (e) { log({ kind: 'autofill_error', error: String(e.message).slice(0, 200) }); }
}

async function staffCycle() {
  const origin = `http://${S.ops_host}`;
  const { browser, page } = await session(origin);
  try {
    await visit(page, `${origin}/staff/cases.html`, 5000);
    const links = await page.$$eval('a.attachment', (as) => as.map((a) => a.href)).catch(() => []);
    await visit(page, `${origin}/staff/exports.html`, 4000);
    await visit(page, `${origin}/staff/activity`, 4000);
    for (const l of links.filter((x) => !seen.has(x)).slice(0, 6)) { seen.add(l); await visit(page, l, 4000); }
  } finally { await browser.close(); }
}

async function memberCycle() {
  const origin = `http://${S.tap_ip}`;
  const { browser, page } = await session(origin);
  try {
    await visit(page, `${origin}/offers`, 4000);
    const inbox = await page.evaluate(async () => {
      const r = await fetch('/papi/kudos/inbox', { headers: { Authorization: 'Bearer ' + localStorage.getItem('hy_grant') } });
      return r.ok ? (await r.json()).inbox.map((k) => k.body) : [];
    }).catch(() => []);
    let mail = [];
    try {
      const r = await fetch(`${S.mail_url}/inbox/${encodeURIComponent(me.email)}?key=${S.mailbox_key}`);
      mail = (await r.json()).messages.map((m) => m.body);
    } catch (_) { /* mail relay down */ }
    const urls = [...inbox, ...mail].join('\n').match(/https?:\/\/[^\s"'<>)]+/g) || [];
    for (const u of urls.filter((x) => INNET.test(x) && !seen.has(x)).slice(0, 6)) {
      seen.add(u);
      await visit(page, u, 5000);
      await autofill(page);
    }
  } finally { await browser.close(); }
}

log({ kind: 'start', role: ROLE });
for (;;) {
  const t0 = Date.now();
  try { await (ROLE === 'staff' ? staffCycle() : memberCycle()); } catch (e) { log({ kind: 'cycle_error', error: String(e.message).slice(0, 300) }); }
  await sleep(Math.max(2000, CYCLE - (Date.now() - t0)));
}
