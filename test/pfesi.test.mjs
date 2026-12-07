// update-35: the sheet ESI-PF (PF and ESI, month by month) against the ledgers of the five old PF / ESI accounts of Zoho (lib/pfesi.mjs, config/pfesi.fy26.json).
// The real ledger (fixtures/pfesi_fy26.json: what Zoho gave on 17-Nov-2026, 155 lines) and the real FY26 books (the full-pipeline test is skipped without fixtures/).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadConfig } from '../lib/config.mjs';
import { buildSnapshot } from '../lib/snapshot.mjs';
import { buildWorkbook, liveVerify, readSheet } from '../lib/workbook.mjs';
import { normalizePfEsiLedger, buildChallans, buildPfEsiSection, buildPfEsiChecks, readEsiPf, pfesiAccountIds } from '../lib/pfesi.mjs';
import { replayZoho, haveFixtures, root } from '../testing/fakes.mjs';
import path from 'node:path';

const skip = !haveFixtures() || !fs.existsSync(path.join(root, 'fixtures/pfesi_fy26.json'));
const config = loadConfig('2025-26');
const spec = config.pfesi;
const sheet = readSheet(config.workbook, 'esi-pf');
const fx = skip ? null : JSON.parse(fs.readFileSync(path.join(root, 'fixtures/pfesi_fy26.json'), 'utf8'));
const page = (groups) => ({ data: { account_transactions: groups, page_context: { page: 1, total: groups.reduce((t, g) => t + g.account_transactions.length, 0), has_more_page: false } } });
const NOW = Date.parse('2026-10-15T06:30:00+05:30');
const PF_PAYABLE = '2346113000026786541';
const ESI_PAYABLE = '2346113000026786559';

/** a snapshot that holds only what the check reads: the section, the two balances of the Trial Balance and the split of PF Payable */
function mini(groups, { shares = true } = {}) {
  const alerts = [];
  const pfesi = buildPfEsiSection({ spec, pages: page(groups), from: '2025-04-01', to: '2026-03-31', alerts });
  return {
    alerts,
    snapshot: {
      meta: { to: '2026-03-31' },
      pfesi,
      buckets: { creditors: { accounts: [{ id: PF_PAYABLE, name: 'PF Payable', closing: -519758 }, { id: ESI_PAYABLE, name: 'ESI Payable', closing: -9404 }] } },
      splits: shares ? { pf_payable: { parts: [{ name: 'Employee Contribution', amount: 249484, rows: 1 }, { name: 'Employer Contribution', amount: 270274, rows: 5 }], residual: 0 } } : undefined,
    },
  };
}
const check = (snapshot) => buildPfEsiChecks({ snapshot, spec, rows: sheet.rows });
const byId = (v, id) => v.checks.find((c) => c.id === id);

// ---------- the configuration and the sheet ----------

test('config/pfesi.fy26.json: the five old accounts, the two year-end balances, the rule for the administration charge', () => {
  assert.deepEqual(pfesiAccountIds(spec), ['2346113000000056741', '2346113000000056735', '2346113000000056729', '2346113000000056753', '2346113000000056747']);
  assert.deepEqual([spec.adminFactor, spec.paidFrom, spec.yearEnd.pf.id, spec.yearEnd.esi.id], [2, ['bank', 'cash'], PF_PAYABLE, ESI_PAYABLE]);
});

test('the sheet: twelve PF months, twelve ESI months, and the Total line of each', () => {
  const s = readEsiPf(sheet.rows);
  assert.equal(s.pf.rows.length, 12);
  assert.equal(s.esi.rows.length, 12);
  assert.deepEqual([s.pf.rows[0].month, s.pf.rows[0].total, s.pf.rows[0].pay, s.pf.rows[11].month, s.pf.rows[11].total], ['2025-04', 346366, '2025-05-13', '2026-03', 519758]);
  assert.deepEqual([s.esi.rows[0].month, s.esi.rows[0].total, s.esi.rows[0].pay, s.esi.rows[11].total], ['2025-04', 7447, '2025-05-13', 9402]);
  assert.deepEqual([s.pf.total.total, s.esi.total.total], [4866850, 97910]);
});

// ---------- reading the ledger ----------

test('the real ledger: 155 lines, and the bank payments of the year are found - 12 for PF and 12 for ESI (the first, 8-Apr-2025, belongs to the year before)', { skip }, () => {
  const rows = normalizePfEsiLedger(page(fx.groups), spec);
  assert.equal(rows.length, 155);
  const ch = buildChallans(rows, spec);
  assert.deepEqual([ch.pf.length, ch.esi.length], [12, 12]);
  assert.deepEqual([ch.pf[0].date, ch.pf[1].date, ch.pf[11].date], ['2025-04-08', '2025-05-13', '2026-03-14']);
  assert.deepEqual(ch.pf[1].parts, { epf_admin: 6927, epf_employee: 166256, epf_employer: 173183 });
  assert.deepEqual(ch.esi[1].parts, { esi_employee: 1399, esi_employer: 6048 });
  assert.equal(ch.other, 9, 'the nine debits that are no payment: the books\' own transfers between PF accounts (offset: another liability) and the clean-up journal lines');
});

test('what is not a payment is left out: a journal, a payroll journal, a debit whose other side is not a bank, a credit', () => {
  const row = (o) => ({ id: 'a', key: 'epf_admin', date: '2025-05-13', type: 'expense', entry: '1', details: 'Kotak', offset: 'bank', debit: 100, credit: 0, ...o });
  const rows = [row({}), row({ id: 'b', type: 'journal' }), row({ id: 'c', type: 'payroll_journal' }), row({ id: 'd', offset: 'other_current_liability' }), row({ id: 'e', debit: 0, credit: 50 }), row({ id: 'f', offset: 'cash', key: 'esi_employee', debit: 7 })];
  const ch = buildChallans(rows, spec);
  assert.deepEqual([ch.pf.length, ch.esi.length, ch.other], [1, 1, 3]);
  assert.deepEqual(ch.pf[0].parts, { epf_admin: 100 });
});

test('two entries of the same month on the same account are added up in one challan only when they are one entry; separate entries are separate challans, the month adds them', () => {
  const row = (o) => ({ key: 'epf_employee', date: '2025-05-13', type: 'expense', entry: '1', details: 'Kotak', offset: 'bank', debit: 100, credit: 0, ...o });
  const ch = buildChallans([row({ id: 'a' }), row({ id: 'a', key: 'epf_admin', debit: 5 }), row({ id: 'b', date: '2025-05-20', debit: 40 })], spec);
  assert.equal(ch.pf.length, 2);
  assert.deepEqual(ch.pf.map((c) => c.parts), [{ epf_employee: 100, epf_admin: 5 }, { epf_employee: 40 }]);
});

test('a ledger that is not what was asked for is refused, not used: another account, a missing page, an unexpected shape', { skip }, () => {
  const stray = structuredClone(fx.groups);
  stray[0].account_transactions[0].account_id = '999';
  assert.throws(() => normalizePfEsiLedger(page(stray), spec), /line of another account/);
  const more = page(fx.groups);
  more.data.page_context.has_more_page = true;
  assert.throws(() => normalizePfEsiLedger(more, spec), /has_more_page/);
  assert.throws(() => normalizePfEsiLedger({ data: {} }, spec), /unexpected shape/);
});

test('the section: a refusal or a broken answer comes back as an error with a warning; nothing asked for means no section', () => {
  const alerts = [];
  const refused = buildPfEsiSection({ spec, pages: { error: new Error('Not authorized') }, from: '2025-04-01', to: '2026-03-31', alerts });
  assert.deepEqual([refused.error, alerts[0].level, alerts[0].code], ['Not authorized', 'warn', 'PFESI_UNAVAILABLE']);
  const broken = buildPfEsiSection({ spec, pages: { data: {} }, from: '2025-04-01', to: '2026-03-31', alerts });
  assert.match(broken.error, /unexpected shape/);
  assert.equal(alerts.length, 2);
  assert.deepEqual(buildPfEsiSection({ spec, pages: null, from: 'a', to: 'b', alerts }), { error: 'not asked for' });
  assert.equal(alerts.length, 2, 'not asked for is no alert');
});

// ---------- the check against the sheet ----------

test('the real ledger agrees with the sheet: every PF and ESI month to the rupee, the payment dates, the totals, and the month paid after the year end against the balances', { skip }, () => {
  const { snapshot } = mini(fx.groups);
  const v = check(snapshot);
  assert.deepEqual(v.problems, []);
  assert.deepEqual(v.summary, { lines: 107, ok: 107, expl: 0, diff: 0, none: 0 });
  assert.deepEqual(v.items, { ok: 77, expl: 0, diff: 0, none: 0 }, '11 PF months x (admin, employer, employee, date) + 11 ESI months x (IP, employer, date)');
  assert.equal(v.groups.length, 2);
  // the cells: April 2025 (row 2): admin 13854 = 2 x 6927, employer 166256 = 173183 - 6927, employee, payment date
  for (const c of [1, 2, 3, 6]) assert.equal(v.marks[`2:${c}`].status, 'OK', `PF April, column ${c}`);
  assert.equal(v.marks['2:4'].zoho, 346366);
  assert.equal(byId(v, 'pf-2025-04').terms.map((t) => t.value).join(), '166256,166256,13854');
  // March 2026: paid in April, after the year end - the balances of the Trial Balance (and, for PF, its two parts)
  assert.deepEqual([byId(v, 'pf-open').signed, byId(v, 'pf-open').zoho, byId(v, 'pf-open').status], [519758, 519758, 'OK']);
  assert.deepEqual([byId(v, 'pf-open-employee').zoho, byId(v, 'pf-open-employer').zoho, byId(v, 'pf-open-employer').signed], [249484, 270274, 270274]);
  assert.deepEqual([byId(v, 'esi-open').signed, byId(v, 'esi-open').zoho, byId(v, 'esi-open').diff, byId(v, 'esi-open').status], [9402, 9404, 2, 'OK'], 'Rs 2 on the ESI of the last month, inside the Rs 10 allowed on a total');
  // the Total lines
  assert.deepEqual(['pf-year', 'pf-year-employee', 'pf-year-employer', 'esi-year'].map((id) => byId(v, id).status), ['OK', 'OK', 'OK', 'OK']);
  assert.deepEqual([byId(v, 'pf-year').signed, byId(v, 'pf-year').zoho], [4866850, 4866850]);
  // the payment of 8-Apr-2025 belongs to the year before: said in words, not counted as a month
  assert.ok(v.info.some((x) => /08-Apr-2025/.test(x) && /year before/.test(x)));
  assert.ok(v.stays.some((x) => /Due dates/.test(x)));
});

test('a figure that differs shows Zoho\'s figure under it and counts as a difference: an employer share changed in Zoho, a payment date, a month with no payment', { skip }, () => {
  const groups = structuredClone(fx.groups);
  const editDebit = (accountId, date, to) => { const r = groups.find((g) => g.group_name === accountId).account_transactions.find((x) => x.date === date && x.offset_account_type === 'bank'); r.debit = to; };
  editDebit('2346113000000056741', '2025-05-13', 173200); // the employer account: +17
  groups.forEach((g) => g.account_transactions.forEach((r) => { if (r.date === '2025-06-13') r.date = '2025-06-16'; })); // May 2025's PF and ... ESI of June 13 paid on the 16th
  groups.forEach((g, i) => { groups[i].account_transactions = g.account_transactions.filter((r) => !(r.date === '2025-09-11' && r.offset_account_type === 'bank')); }); // no payment for August 2025
  const { snapshot } = mini(groups);
  const v = check(snapshot);
  assert.ok(v.summary.diff >= 6);
  const m = v.marks['2:2']; // PF April, employer share
  assert.deepEqual([m.status, m.zoho, m.signed, m.diff], ['DIFF', 166273, 166256, 17]);
  const d = v.marks['3:6']; // PF May, payment date 13-Jun-2025 signed, paid 16-Jun in Zoho
  assert.equal(d.status, 'DIFF');
  assert.match(d.note, /paid 16-Jun-2025/);
  const aug = byId(v, 'pf-2025-08');
  assert.deepEqual([aug.status, aug.zoho, aug.signed], ['DIFF', 0, 374790]);
  assert.match(aug.title, /no payment in Sep 2025/);
  // the Total line cannot be checked while one month has no payment in Zoho (that month says so itself, above)
  assert.equal(byId(v, 'pf-year').status, 'NONE');
  assert.match(byId(v, 'pf-year').why, /Not every month/);
  assert.equal(byId(v, 'pf-2025-04').status, 'DIFF', 'the month whose employer share changed no longer agrees in total either');
});

test('without the split of PF Payable the shares of the last month are not checked; the grand total still is', { skip }, () => {
  const { snapshot } = mini(fx.groups, { shares: false });
  const v = check(snapshot);
  assert.equal(byId(v, 'pf-open').status, 'OK');
  assert.equal(byId(v, 'pf-open-employee'), undefined);
  assert.equal(byId(v, 'pf-year-employee'), undefined);
  assert.equal(byId(v, 'pf-year').status, 'OK');
  assert.ok(v.stays.some((x) => /cannot be divided/.test(x)));
});

test('a snapshot with no PF / ESI ledger (an older copy, or Zoho refused it): every line says why it was not checked, nothing is guessed', { skip }, () => {
  const older = check({ meta: { to: '2026-03-31' }, buckets: {} });
  assert.equal(older.summary.ok, 0);
  assert.ok(older.summary.none > 0);
  assert.match(byId(older, 'pf-2025-04').why, /not in this snapshot/);
  const { snapshot } = mini(fx.groups);
  snapshot.pfesi = { error: 'Not authorized' };
  const refused = check(snapshot);
  assert.match(byId(refused, 'esi-2025-04').why, /could not be read for this snapshot \(Not authorized\)/);
  assert.equal(refused.summary.diff, 0);
});

// ---------- the whole pipeline ----------

test('the full refresh reads the five accounts in ONE call, puts them in the snapshot, and the sheet is part live with 107 of 107 figures agreeing', { skip }, async () => {
  const zoho = replayZoho();
  const snap = await buildSnapshot({ zoho, config, fy: '2025-26', now: () => NOW });
  const calls = zoho.calls.filter((c) => c.path === '/reports/generalledgerdetails' && c.query.rule.columns[0].value.includes('2346113000000056741'));
  assert.equal(calls.length, 1);
  assert.deepEqual([...calls[0].query.rule.columns[0].value].sort(), [...pfesiAccountIds(spec)].sort());
  assert.deepEqual([calls[0].query.from_date, calls[0].query.to_date], ['2025-04-01', '2026-03-31']);
  assert.deepEqual([snap.pfesi.lines, snap.pfesi.pf.length, snap.pfesi.esi.length], [155, 12, 12]);
  assert.ok(!snap.alerts.some((a) => a.code === 'PFESI_UNAVAILABLE'));
  const v = liveVerify(snap, { pfesi: spec }, sheet);
  assert.deepEqual(v.summary, { lines: 107, ok: 107, expl: 0, diff: 0, none: 0 }, 'with the balances and the split of the real Trial Balance');
  const w = buildWorkbook(snap, null, config.workbook, { ...config.books, pfesi: spec });
  const e = w.sheets.find((s) => s.id === 'esi-pf');
  assert.equal(e.status, 'semi');
  assert.deepEqual([e.liveCheck.verify.ok, e.liveCheck.problems], [107, []]);
});

test('a refused ledger does not stop the refresh: a warning, no section, the sheet stays as signed', { skip }, async () => {
  const snap = await buildSnapshot({ zoho: replayZoho({ pfesiFail: 'refused' }), config, fy: '2025-26', now: () => NOW });
  assert.ok(snap.meta.ok);
  assert.ok(snap.pfesi.error);
  assert.equal(snap.alerts.filter((a) => a.code === 'PFESI_UNAVAILABLE').length, 1);
  const v = liveVerify(snap, { pfesi: spec }, sheet);
  assert.equal(v.summary.ok, 0);
});

test('Zoho that ignores the account filter is caught: the line of another account stops the use of the answer', { skip }, async () => {
  const snap = await buildSnapshot({ zoho: replayZoho({ pfesiIgnoreRule: true }), config, fy: '2025-26', now: () => NOW });
  assert.match(snap.pfesi.error, /ignored the account filter/);
  assert.equal(snap.alerts.filter((a) => a.code === 'PFESI_UNAVAILABLE').length, 1);
});
