// update-35: the sheet IT-Dep. (depreciation under the Income Tax Act) worked out again from Zoho's fixed asset register and the Development Rights ledger (lib/itdep.mjs, block `itDep` of config/register.fy26.json).
// Most tests use books made up from the sheet's own additions (they always run); the real register (fixtures/register_fy26.json) is used where it says so (skipped without fixtures/).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../lib/config.mjs';
import { buildSnapshot } from '../lib/snapshot.mjs';
import { buildWorkbook, liveVerify, readSheet } from '../lib/workbook.mjs';
import { itDepChecks, readItDep, reperform, IT_DEP_COLS } from '../lib/itdep.mjs';
import { replayZoho, haveFixtures, root } from '../testing/fakes.mjs';

const skip = !haveFixtures() || !fs.existsSync(path.join(root, 'fixtures/register_fy26.json'));
const config = loadConfig('2025-26');
const spec = config.register;
const sheet = readSheet(config.workbook, 'it-dep');
const NOW = Date.parse('2026-10-15T06:30:00+05:30');
const DEV = '2346113000026785958';
const C = IT_DEP_COLS;
const clone = (x) => JSON.parse(JSON.stringify(x));

const asset = (code, type, date, cost, status = 'active') => ({ id: `id-${code}`, code, name: `${type} ${code}`, type, status, cost, value: cost, date, life: 120, start: date });
/** books made up from the sheet's own additions: every figure of the sheet agrees with them */
function books() {
  const list = [
    asset('A1', 'Motor Vehicles', '2025-06-01', 13595), asset('A2', 'Office Equipments', '2025-07-10', 247993),
    asset('A3', 'Plant & Machinery', '2026-01-15', 183340847.22), asset('A4', 'Motor Vehicles', '2025-12-05', 286749), asset('A5', 'Office Equipments', '2026-02-01', 220514),
    asset('B1', 'Computer Equipments', '2025-10-03', 390451), asset('B2', 'Computer Equipments', '2025-12-01', 1339661.09),
    asset('C1', 'Furniture & Fixtures', '2025-05-02', 142100), asset('C2', 'Furniture & Fixtures', '2026-03-01', 91673.41),
    asset('D1', 'Building', '2026-03-20', 2843925),
    asset('Z1', 'Plant & Machinery', '2024-02-01', 5000000), // bought the year before: not an addition
    asset('Z2', 'Building', '2026-06-01', 999999, 'draft'), // a draft of the next year
  ];
  const lines = [
    { account: 'devrights', date: '2025-04-01', type: 'journal', entry: 'SJ-1096', debit: 4840229, credit: 0, details: 'Being Accumulated Amortization as on 31.03.2025 transferred to the Intangible Assets account.' },
    { account: 'devrights', date: '2026-03-31', type: 'journal', entry: 'JN-Clean-263', debit: 7688649, credit: 0, details: 'Transfering ledger balance from old to new ledger' },
    { account: 'devrights', date: '2026-03-31', type: 'journal', entry: 'SJ-1127', debit: 61946755, credit: 0, details: 'Being Amount related to Lunkaransar Development Rights capitalised.' },
    { account: 'devrights', date: '2026-03-31', type: 'journal', entry: 'SJ-1126', debit: 23056872.15, credit: 0, details: 'Being Amount related to Development Rights of Panchu Park Sustaining Capex Capitalised.' },
  ];
  return { list, lines };
}
const snapOf = ({ list, lines }, extra = {}) => ({ meta: { from: '2025-04-01', to: '2026-03-31' }, register: { from: '2025-04-01', to: '2026-03-31', assets: { count: list.length, list }, ledger: { lines }, ...extra } });
const check = (snapshot, rows = sheet.rows) => itDepChecks({ snapshot, spec, rows });
const byId = (v, id) => v.checks.find((c) => c.id === id);
const rowOf = (name) => sheet.rows.findIndex((r) => r[0] === name);

// ---------- the configuration and the sheet ----------

test('config/register.fy26.json: the six blocks of the sheet, each with its asset types or its ledger; the Act\'s 180 days and half rate', () => {
  assert.deepEqual(Object.keys(spec.itDep.blocks), ['Plant & Machinery', 'Solar Power Plant', 'Computer & Software', 'Furniture & Fixtures', 'Intangible Assets', 'Building']);
  assert.deepEqual(spec.itDep.blocks['Plant & Machinery'].types, ['Plant & Machinery', 'Motor Vehicles', 'Office Equipments']);
  assert.deepEqual(spec.itDep.blocks['Solar Power Plant'].types, []);
  assert.deepEqual([spec.itDep.blocks['Intangible Assets'].ledger, spec.itDep.cutDays, spec.itDep.halfRate], ['devrights', 180, 0.5]);
  assert.ok(spec.ledgerAccounts[spec.itDep.blocks['Intangible Assets'].ledger], 'the ledger of the intangible block is one the register layer reads');
  const entry = config.workbook.index.sheets.find((s) => s.id === 'it-dep');
  assert.deepEqual([entry.status, entry.verify], ['semi', 'it-dep']);
});

test('the sheet: the dates of its header, six blocks and the TOTAL line', () => {
  const s = readItDep(sheet.rows);
  assert.deepEqual([s.dates.open, s.dates.cut, s.dates.cut2, s.dates.end], ['2025-04-01', '2025-10-03', '2025-10-03', '2026-03-31']);
  assert.deepEqual(s.blocks.map((b) => b.name), ['Plant & Machinery', 'Solar Power Plant', 'Computer & Software', 'Furniture & Fixtures', 'Intangible Assets', 'Building']);
  assert.equal(s.total.r, 19);
  assert.equal(s.total.row[C.dep], 47854719);
});

test("the sheet's own formula reproduces every signed figure of every block (so only the additions need to come from Zoho)", () => {
  for (const b of readItDep(sheet.rows).blocks) {
    const w = reperform({ open: b.row[C.open], del: b.row[C.del], rate: b.row[C.rate], up: b.row[C.up], after: b.row[C.after] });
    for (const [k, col] of [['total', C.total], ['dep1', C.dep1], ['dep2', C.dep2], ['dep', C.dep], ['close', C.close]]) assert.ok(Math.abs(w[k] - b.row[col]) <= 1, `${b.name} ${k}: ${w[k]} against ${b.row[col]}`);
  }
});

// ---------- the check ----------

test('books that carry the sheet\'s additions: all 50 figures agree (42 cells and 8 totals), nothing is asked of anyone', () => {
  const v = check(snapOf(books()));
  assert.deepEqual(v.summary, { lines: 50, ok: 50, expl: 0, diff: 0, none: 0 });
  assert.deepEqual(v.problems, []);
  const p = rowOf('Plant & Machinery');
  assert.equal(v.marks[`${p}:${C.up}`].status, 'OK');
  assert.equal(v.marks[`${p}:${C.after}`].zoho, 183848110.22);
  assert.match(v.marks[`${p}:${C.after}`].tip, /Plant & Machinery \+ Motor Vehicles \+ Office Equipments bought in the year; 3 after 03-Oct-2025/);
  assert.match(v.marks[`${rowOf('Solar Power Plant')}:${C.up}`].tip, /No asset type of Zoho's register is assigned to this block/);
  assert.equal(v.marks[`${rowOf('Intangible Assets')}:${C.after}`].zoho, 85003627.15);
  assert.match(v.info.join(' '), /2 entries of the year that capitalise costs \(SJ-1127[^)]*SJ-1126[^)]*\).*2 other debit entries .*SJ-1096.*are not additions/);
  assert.match(v.info.join(' '), /splits the additions at 03-Oct-2025.*180 days/);
  assert.equal(v.stays.length, 2);
  assert.equal(byId(v, 'it-del').status, 'OK');
});

test('an addition that Zoho gives differently: the cell shows Zoho, and everything that follows from it is worked out again and shown too', () => {
  const b = books();
  b.list.find((a) => a.code === 'A3').cost += 1000000; // plant bought after the cut-off day: 10 lakh more in Zoho
  const v = check(snapOf(b));
  const p = rowOf('Plant & Machinery');
  const m = (c) => v.marks[`${p}:${c}`];
  assert.equal(m(C.after).status, 'DIFF');
  assert.equal(m(C.after).zoho, 184848110.22);
  assert.equal(m(C.up).status, 'OK', 'the additions up to the cut-off day are untouched');
  assert.equal(m(C.dep2).status, 'DIFF');
  assert.equal(Math.round(m(C.dep2).zoho), Math.round(184848110.22 * 0.15 * 0.5));
  assert.equal(m(C.dep1).status, 'OK', 'the normal depreciation does not depend on the additions after the cut-off day');
  for (const c of [C.total, C.dep, C.close]) assert.equal(m(c).status, 'DIFF');
  assert.equal(v.marks[`${rowOf('Building')}:${C.after}`].status, 'OK', 'another block is untouched');
  assert.equal(byId(v, 'it-add-after').status, 'DIFF');
  assert.equal(byId(v, 'it-add-up').status, 'OK');
  assert.equal(byId(v, 'it-dep').status, 'DIFF');
  assert.ok(Math.abs(byId(v, 'it-dep2').diff - 1000000 * 0.15 * 0.5) < 11);
});

test('the 180th day: an asset bought on 3-Oct-2025 is an addition up to the cut-off day, one bought on 4-Oct-2025 is after it', () => {
  const b = books();
  const sameDay = check(snapOf(b));
  assert.equal(sameDay.marks[`${rowOf('Computer & Software')}:${C.up}`].status, 'OK', 'B1 was bought on the cut-off day and counts as "up to"');
  b.list.find((a) => a.code === 'B1').date = '2025-10-04';
  const v = check(snapOf(b));
  const r = rowOf('Computer & Software');
  assert.equal(v.marks[`${r}:${C.up}`].status, 'DIFF');
  assert.equal(v.marks[`${r}:${C.up}`].zoho, 0);
  assert.equal(v.marks[`${r}:${C.after}`].zoho, 390451 + 1339661.09);
});

test('assets that are not additions of the year are left out: a draft, an asset of the year before, one cancelled', () => {
  const b = books();
  b.list.push(asset('X1', 'Building', '2025-08-01', 77777, 'cancelled'));
  assert.equal(check(snapOf(b)).summary.diff, 0);
});

test('an asset type that no block takes is listed with its cost, so a new type cannot be missed', () => {
  const b = books();
  b.list.push(asset('N1', 'Wind Turbines', '2025-09-09', 450000));
  const v = check(snapOf(b));
  const x = v.checks.find((c) => c.id === 'extra-Wind Turbines');
  assert.deepEqual([x.status, x.group, x.signed, x.zoho], ['DIFF', 'extra', 0, 450000]);
  assert.equal(v.summary.diff, 1);
});

test('the Intangible Assets come from the ledger entries that say "capitalised": without them Zoho shows 0 and says so', () => {
  const b = books();
  b.lines = b.lines.filter((l) => l.entry === 'SJ-1096'); // only the transfer of the opening balance is left
  const v = check(snapOf(b));
  const m = v.marks[`${rowOf('Intangible Assets')}:${C.after}`];
  assert.deepEqual([m.status, m.zoho], ['DIFF', 0]);
  assert.match(m.tip, /no entry of the year says "capitalised"/);
  assert.equal(byId(v, 'it-add-after').status, 'DIFF');
});

test('the ledger of the Development Rights cannot be read: that block is not checked, the others still are, and the totals say why', () => {
  const v = check(snapOf(books(), { ledger: { error: 'Not authorized' } }));
  assert.equal(v.marks[`${rowOf('Intangible Assets')}:${C.after}`], undefined);
  assert.equal(v.marks[`${rowOf('Building')}:${C.after}`].status, 'OK');
  assert.equal(byId(v, 'it-add-after').status, 'NONE');
  assert.match(byId(v, 'it-add-after').why, /could not be read for this snapshot \(Not authorized\)/);
  assert.equal(v.summary.diff, 0);
});

test('an older snapshot, or a register that could not be read: nothing is compared, the reason is given', () => {
  const old = check({ meta: { from: '2025-04-01', to: '2026-03-31' } });
  assert.deepEqual([old.summary.ok, old.summary.diff, Object.keys(old.marks).length], [0, 0, 0]);
  assert.match(byId(old, 'it-dep').why, /an older copy/);
  const broken = check({ meta: { to: '2026-03-31' }, register: { from: '2025-04-01', to: '2026-03-31', assets: { error: 'Not authorized' }, ledger: { lines: books().lines } } });
  assert.match(byId(broken, 'it-total').why, /could not be read for this snapshot \(Not authorized\)/);
  assert.equal(broken.summary.diff, 0);
  assert.equal(broken.marks[`${rowOf('Intangible Assets')}:${C.after}`].status, 'OK', 'the Intangible Assets need only the ledger, which was read');
  assert.equal(broken.marks[`${rowOf('Building')}:${C.after}`], undefined);
});

test('an asset marked sold: the register has no day of sale, so the deletions are not confirmed', () => {
  const b = books();
  b.list.push(asset('S1', 'Plant & Machinery', '2023-01-01', 100000, 'sold'));
  const v = check(snapOf(b));
  assert.equal(byId(v, 'it-del').status, 'NONE');
  assert.match(byId(v, 'it-del').why, /1 asset is marked as sold or written off.*stay as signed/);
});

test('the sheet\'s split date is held against the 180 days of the Act and its year against the dashboard\'s', () => {
  const rows = clone(sheet.rows);
  const dates = readItDep(rows).dates;
  rows[dates.r][2] = { d: '2025-10-04' };
  rows[dates.r][3] = { d: '2025-10-04' };
  assert.match(check(snapOf(books()), rows).problems.join(' '), /splits the additions at 04-Oct-2025, but 180 days before the end of the year \(31-Mar-2026\) is 03-Oct-2025/);
  const other = clone(sheet.rows);
  other[dates.r][10] = { d: '2027-03-31' };
  assert.match(check(snapOf(books()), other).problems.join(' '), /closes on 31-Mar-2027 but the year in the dashboard ends on 31-Mar-2026/);
});

test('a block of the sheet that config does not know is reported and not guessed; a sheet that is not recognised is reported', () => {
  const rows = clone(sheet.rows);
  rows[rowOf('Building')][0] = 'Roads';
  const v = check(snapOf(books()), rows);
  assert.match(v.problems.join(' '), /the block "Roads" is not in config\/register/);
  assert.equal(byId(v, 'it-total').status, 'NONE');
  assert.match(check(snapOf(books()), [['nothing']]).problems.join(' '), /layout of the sheet was not recognised/);
});

// ---------- the whole pipeline (the real register of Zoho) ----------

test('the real register: every addition, every depreciation and every total of the real sheet agrees (50 of 50), through the workbook, with no extra call to Zoho', { skip }, async () => {
  const zoho = replayZoho();
  const snap = await buildSnapshot({ zoho, config, fy: '2025-26', now: () => NOW });
  const v = liveVerify(snap, { register: spec }, sheet);
  assert.deepEqual(v.summary, { lines: 50, ok: 50, expl: 0, diff: 0, none: 0 });
  assert.deepEqual(v.problems, []);
  assert.deepEqual(v.checks.map((c) => c.id), ['it-add-up', 'it-add-after', 'it-total', 'it-dep1', 'it-dep2', 'it-dep', 'it-close', 'it-del']);
  const w = buildWorkbook(snap, null, config.workbook, { ...config.books, register: spec });
  const e = w.sheets.find((s) => s.id === 'it-dep');
  assert.equal(e.status, 'semi');
  assert.deepEqual([e.liveCheck.verify.ok, e.liveCheck.problems], [50, []]);
  const t = byId(v, 'it-dep');
  assert.deepEqual([t.signed, Math.round(t.zoho)], [47854719, 47854721], 'the depreciation carried to the Computation, from the real additions');
});
