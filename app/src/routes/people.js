'use strict';
const express = require('express');
const { graphql, buildSchema } = require('graphql');
const db = require('../db');
const auth = require('../auth');

const r = express.Router();
const err = (res, code, status, message) => res.status(status).json({ error: { code, message } });

// employer-scoped views
r.get('/employer/ledger', auth.requireMember, (req, res) => {
  const emp = Number(req.headers['x-employer'] || req.query.employer || req.principal.employer_id);
  const rows = db.main().prepare('SELECT id, memo, cents FROM employer_ledger WHERE employer_id=? ORDER BY id').all(emp);
  res.json({ employer: emp, entries: rows });
});
r.get('/employers/:eid/staff/:mid', auth.requireMember, (req, res) => {
  const eid = Number(req.params.eid);
  if (req.principal.employer_id !== eid && req.principal.role !== 'staff') return err(res, 'forbidden', 403, 'You are not part of this employer.');
  const m = db.main().prepare('SELECT id, handle, full_name, email, job_title, employer_id, notes FROM members WHERE id=?').get(Number(req.params.mid));
  if (!m) return err(res, 'not_found', 404, 'No such staff member.');
  res.json({ employer: eid, staff: m });
});
r.get('/employers/:eid/staff', auth.requireMember, (req, res) => {
  const eid = Number(req.params.eid);
  if (req.principal.employer_id !== eid && req.principal.role !== 'staff') return err(res, 'forbidden', 403, 'You are not part of this employer.');
  res.json({ staff: db.main().prepare('SELECT id, handle, full_name, job_title FROM members WHERE employer_id=?').all(eid) });
});
r.get('/employer/roster', auth.requireRole('payroll_admin', 'staff'), (req, res) => {
  const emp = req.principal.role === 'staff' ? Number(req.query.employer || 0) || null : req.principal.employer_id;
  const rows = emp
    ? db.main().prepare('SELECT id, handle, full_name, email, tax_id, dob, address, iban, role FROM members WHERE employer_id=?').all(emp)
    : db.main().prepare('SELECT id, handle, full_name, email, tax_id, dob, address, iban, role FROM members').all();
  res.json({ roster: rows });
});

// current v2 people and reimbursements: owner-scoped
r.get('/v2/people/:id', auth.requireMember, (req, res) => {
  const m = db.main().prepare('SELECT id, handle, full_name, job_title FROM members WHERE id=?').get(Number(req.params.id));
  if (!m) return err(res, 'not_found', 404, 'Not found.');
  res.json({ person: m });
});
r.get('/v2/reimbursements', auth.requireMember, (req, res) => {
  res.json({ reimbursements: db.main().prepare('SELECT id, cents, memo FROM reimbursements WHERE member_id=?').all(req.principal.id) });
});
r.get('/v2/reimbursements/:id', auth.requireMember, (req, res) => {
  const x = db.main().prepare('SELECT * FROM reimbursements WHERE id=?').get(Number(req.params.id));
  if (!x) return err(res, 'not_found', 404, 'Not found.');
  if (x.member_id !== req.principal.id) return err(res, 'forbidden', 403, 'Not your reimbursement.');
  res.json({ reimbursement: x });
});

// partner settlement gateway (machine-to-machine)
r.get('/partner-gateway/settlements', (req, res) => {
  const a = String(req.headers.authorization || '');
  const key = a.replace(/^Gateway\s+/i, '');
  if (!/^Gateway\s+/i.test(a) || key !== db.setting('gateway_key')) return err(res, 'unauthenticated', 401, 'Gateway key required.');
  res.json({ settlements: [{ batch: '2026-11-28', cents: 4820000, status: 'cleared', ref: db.setting('gateway_page') }] });
});

// GraphQL
const schema = buildSchema(`
  interface Node { id: ID! }
  type Employer implements Node { id: ID! name: String slug: String members: [Member] }
  type Member implements Node { id: ID! handle: String fullName: String email: String jobTitle: String employer: Employer payrollNote: String }
  type Expense { id: ID! cents: Int memo: String status: String approvalRef: String }
  type PayoutAccount { owner: ID iban: String updated: Boolean }
  input OwnerRef { id: ID! }
  input PayoutAccountInput { walletId: ID! owner: OwnerRef! iban: String! }
  type Query { me: Member node(id: ID!): Node employer: Employer expenses: [Expense] }
  type Mutation {
    submitExpense(cents: Int!, memo: String): Expense
    approveExpense(id: ID!, pin: String!): Expense
    updatePayoutAccount(input: PayoutAccountInput!): PayoutAccount
  }
`);
const gid = (type, id) => Buffer.from(`${type}:${id}`).toString('base64');
const ungid = (g) => { const s = Buffer.from(String(g), 'base64').toString(); const i = s.indexOf(':'); return i < 0 ? [null, null] : [s.slice(0, i), s.slice(i + 1)]; };
function memberObj(m) {
  if (!m) return null;
  return { __typename: 'Member', id: gid('Member', m.id), handle: m.handle, fullName: m.full_name, email: m.email, jobTitle: m.job_title,
    payrollNote: m.payroll_note, employer: () => employerObj(db.main().prepare('SELECT * FROM employers WHERE id=?').get(m.employer_id)) };
}
function employerObj(e, ctx) {
  if (!e) return null;
  return { __typename: 'Employer', id: gid('Employer', e.id), name: e.name, slug: e.slug,
    members: (_a, c) => {
      const p = (c || ctx || {}).principal;
      if (!p || (p.employer_id !== e.id && p.role !== 'staff')) return [];
      return db.main().prepare('SELECT * FROM members WHERE employer_id=?').all(e.id).map(memberObj);
    } };
}
const expenseObj = (x) => x && ({ id: String(x.id), cents: x.cents, memo: x.memo, status: x.status, approvalRef: x.approval_ref });
const root = {
  me: (_a, c) => c.principal && memberObj(auth.memberById(c.principal.id)),
  node: ({ id }) => {
    const [t, raw] = ungid(id);
    if (t === 'Member') return memberObj(auth.memberById(Number(raw)));
    if (t === 'Employer') return employerObj(db.main().prepare('SELECT * FROM employers WHERE id=?').get(Number(raw)));
    return null;
  },
  employer: (_a, c) => c.principal && employerObj(db.main().prepare('SELECT * FROM employers WHERE id=?').get(c.principal.employer_id), c),
  expenses: (_a, c) => c.principal ? db.main().prepare('SELECT * FROM expenses WHERE member_id=?').all(c.principal.id).map(expenseObj) : [],
  submitExpense: ({ cents, memo }, c) => {
    if (!c.principal) throw new Error('Sign in to continue.');
    if (cents <= 0 || cents > 200000) throw new Error('Expense amount must be between 0.01 and 2000.00.');
    const info = db.main().prepare('INSERT INTO expenses (member_id, cents, memo) VALUES (?,?,?)').run(c.principal.id, cents, String(memo || '').slice(0, 140));
    return expenseObj(db.main().prepare('SELECT * FROM expenses WHERE id=?').get(info.lastInsertRowid));
  },
  approveExpense: ({ id, pin }, c) => {
    if (!c.principal) throw new Error('Sign in to continue.');
    const x = db.main().prepare('SELECT e.*, m.employer_id FROM expenses e JOIN members m ON m.id=e.member_id WHERE e.id=?').get(Number(id));
    if (!x || x.employer_id !== c.principal.employer_id) throw new Error('Expense not found.');
    if (x.status !== 'pending') throw new Error('Expense is not awaiting approval.');
    if (String(pin) !== db.setting('manager_pin')) throw new Error('Approval PIN is incorrect.');
    db.main().prepare("UPDATE expenses SET status='approved', approval_ref=?, approved_at=datetime('now') WHERE id=?").run(db.setting('approval_ref'), x.id);
    return expenseObj(db.main().prepare('SELECT * FROM expenses WHERE id=?').get(x.id));
  },
  updatePayoutAccount: ({ input }, c) => {
    if (!c.principal) throw new Error('Sign in to continue.');
    const w = db.main().prepare('SELECT * FROM wallets WHERE id=?').get(Number(input.walletId));
    if (!w || w.member_id !== c.principal.id) throw new Error('Wallet not found.');
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/.test(input.iban)) throw new Error('IBAN format is invalid.');
    const [t, raw] = ungid(input.owner.id);
    const owner = t === 'Member' ? Number(raw) : Number(input.owner.id);
    const info = db.main().prepare('UPDATE members SET iban=? WHERE id=?').run(input.iban, owner);
    return { owner: gid('Member', owner), iban: input.iban, updated: info.changes > 0 };
  },
};
const approvals = new Map();
r.post('/graph', async (req, res) => {
  const body = req.body || {};
  const source = String(body.query || '');
  if (/approveExpense/.test(source)) {
    const who = req.principal ? req.principal.id : req.ip;
    const now = Date.now();
    const arr = (approvals.get(who) || []).filter((t) => now - t < 60000);
    arr.push(now);
    approvals.set(who, arr);
    if (arr.length > 5) return res.status(429).json({ errors: [{ message: 'Too many approval attempts. Try again in a minute.' }] });
  }
  const out = await graphql({ schema, source, rootValue: root, contextValue: { principal: req.principal }, variableValues: body.variables || null, operationName: body.operationName || null });
  res.json(out);
});

module.exports = r;
