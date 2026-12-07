// update-35: the sheet IT-Dep. (depreciation under the Income Tax Act) re-performed from Zoho Books (config/register.fyYY.json, block `itDep`).
//
// What the sheet does (seen on the signed sheet and reproduced to the rupee on 17-Nov-2026, 6 blocks of 6):
//   normal depreciation  = rate x (opening W.D.V. + additions up to the cut-off day - deletions)
//   50% of               = rate x 50% x additions after the cut-off day        (an asset used for less than 180 days of the year gets half the rate)
//   total depreciation   = normal + 50% of
//   closing W.D.V.       = opening + additions - deletions - total depreciation
// What Zoho can give: the ADDITIONS. Zoho's fixed asset register has every asset bought in the year with its cost and purchase date, so the additions of each block
// (grouped by asset type, config `itDep.blocks`) are found by date; the Intangible Assets are not in the register, they are the capitalisation entries of the ledger of the
// Development Rights account. What Zoho cannot give: the opening W.D.V. (last year's signed closing), the rates (the Act's) and the deletions' dates: they stay as signed and are the inputs.
// So the sheet's additions are compared with Zoho's and every figure that follows from them (total, depreciation, closing W.D.V.) is worked out again from Zoho's additions.
// Two layers as everywhere else: the READ is lib/register.mjs (the snapshot's `register` section), this file is the CHECK only.

import { Run } from './register.mjs';

export const IT_DEP_COLS = { open: 1, up: 2, after: 3, del: 4, total: 5, rate: 6, dep1: 7, dep2: 8, dep: 9, close: 10 };

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const dateOf = (v) => (v && typeof v === 'object' && typeof v.d === 'string' ? v.d : null);
const inr = (x) => new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(x);
const dmy = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? ''); return m ? `${m[3]}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1]}-${m[1]}` : String(iso ?? ''); };
const pct = (x) => `${Math.round(x * 10000) / 100}%`;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/**
 * The structure of the sheet: the dates of its header, the block lines (name, rate and the figures in their columns) and the TOTAL line.
 * @returns {{dates:{open,cut,cut2,end,r}|null, blocks:{r,name,row}[], total:{r,row}|null}}
 */
export function readItDep(rows) {
  const out = { dates: null, blocks: [], total: null };
  rows.forEach((row, r) => {
    if (!Array.isArray(row)) return;
    const d = (c) => dateOf(row[c]);
    if (!out.dates && d(1) && d(2) && d(3) && d(10)) { out.dates = { open: d(1), cut: d(2), cut2: d(3), end: d(10), r }; return; }
    const name = text(row[0]);
    if (!name) return;
    if (clean(name) === 'total' && isNum(row[IT_DEP_COLS.total])) { out.total = { r, row }; return; }
    if (isNum(row[IT_DEP_COLS.open]) && isNum(row[IT_DEP_COLS.rate]) && row[IT_DEP_COLS.rate] > 0 && row[IT_DEP_COLS.rate] < 1 && isNum(row[IT_DEP_COLS.close])) out.blocks.push({ r, name, row });
  });
  return out;
}

const NOT_IN_SNAPSHOT = "Zoho's fixed asset register is not in this snapshot (an older copy): refresh the data";

/** The additions of one block in Zoho: { up, after, note, tip } or { why }. `cut` = the last day that still counts as 'up to'. */
function zohoAdditions({ bspec, reg, ledger, ledgerOk, accounts, from, to, cut, snapshotHasRegister }) {
  const split = (items, date, amount) => items.reduce((t, x) => (date(x) <= cut ? { ...t, up: t.up + amount(x), nUp: t.nUp + 1 } : { ...t, after: t.after + amount(x), nAfter: t.nAfter + 1 }), { up: 0, after: 0, nUp: 0, nAfter: 0 });
  if (bspec.ledger) { // the Intangible Assets: the capitalisation entries of the account's own ledger
    const name = accounts[bspec.ledger]?.name ?? bspec.ledger;
    if (!ledgerOk) return { why: !snapshotHasRegister ? NOT_IN_SNAPSHOT : `Zoho's ledger of ${name} could not be read for this snapshot (${ledger?.error ?? 'missing'})` };
    const re = new RegExp(bspec.match ?? 'capitali[sz]ed', 'i');
    const lines = ledger.lines.filter((l) => l.account === bspec.ledger && l.debit - l.credit > 0 && l.date >= from && l.date <= to);
    const counted = lines.filter((l) => re.test(l.details ?? ''));
    const left = lines.filter((l) => !re.test(l.details ?? ''));
    const s = split(counted, (l) => l.date, (l) => l.debit - l.credit);
    return { ...s, counted, left, ledger: true, name, tip: `Zoho's ledger of ${name}: ${counted.length ? counted.map((l) => `${l.entry || l.type} of ${dmy(l.date)}`).join(', ') : 'no entry of the year says "capitalised"'}` };
  }
  if (!reg) return { why: NOT_IN_SNAPSHOT };
  const types = bspec.types ?? [];
  const mine = reg.assets.list.filter((a) => types.includes(a.type) && a.status !== 'draft' && a.status !== 'cancelled' && a.date >= from && a.date <= to);
  const s = split(mine, (a) => a.date, (a) => a.cost);
  return { ...s, assets: mine, tip: types.length ? `Zoho: ${types.join(' + ')} bought in the year` : "No asset type of Zoho's register is assigned to this block: its additions are nil" };
}

/** What the sheet's formulas give for one block, from the additions `up` and `after`, the sheet's own opening value, deletions and rate. */
export function reperform({ open, del, rate, up, after, half = 0.5 }) {
  const total = open + up + after - del;
  const dep1 = rate * (open + up - del);
  const dep2 = rate * half * after;
  return { total, dep1, dep2, dep: dep1 + dep2, close: total - (dep1 + dep2) };
}

export function itDepChecks({ snapshot, spec, rows }) {
  const run = new Run(spec);
  const it = spec.itDep ?? {};
  const half = isNum(it.halfRate) ? it.halfRate : 0.5;
  run.group('add', 'Additions during the year');
  run.group('dep', 'Depreciation worked out again from the additions of Zoho');
  run.group('extra', 'In Zoho, but in no block of this sheet');
  const sheet = readItDep(rows);
  if (!sheet.dates || !sheet.blocks.length || !sheet.total) {
    run.problems.push('IT-Dep.: the layout of the sheet was not recognised (the dates of its header, the block lines or the TOTAL line are missing)');
    return run.finish(PANEL);
  }
  const C = IT_DEP_COLS;
  const reg = snapshot.register?.assets && !snapshot.register.assets.error && Array.isArray(snapshot.register.assets.list) ? snapshot.register : null;
  const ledger = snapshot.register?.ledger;
  const ledgerOk = Array.isArray(ledger?.lines);
  const from = reg?.from ?? snapshot.register?.from ?? snapshot.meta?.from;
  const to = reg?.to ?? snapshot.register?.to ?? snapshot.meta?.to;
  const accounts = spec.ledgerAccounts ?? {};
  const cut = sheet.dates.cut;
  const unavailable = reg ? null : (!snapshot.register ? NOT_IN_SNAPSHOT : `Zoho's fixed asset register could not be read for this snapshot (${snapshot.register.assets?.error ?? 'missing'})`);

  // the dates of the sheet against the year and the 180 days of the Act
  if (from && sheet.dates.open !== from) run.problems.push(`IT-Dep.: the sheet opens on ${dmy(sheet.dates.open)} but the year in the dashboard begins on ${dmy(from)}`);
  if (to && sheet.dates.end !== to) run.problems.push(`IT-Dep.: the sheet closes on ${dmy(sheet.dates.end)} but the year in the dashboard ends on ${dmy(to)}`);
  if (sheet.dates.cut !== sheet.dates.cut2) run.problems.push(`IT-Dep.: the two additions columns of the sheet carry different dates (${dmy(sheet.dates.cut)} and ${dmy(sheet.dates.cut2)})`);
  const days = it.cutDays ?? 180;
  const expectCut = to ? addDays(to, -(days - 1)) : null;
  if (expectCut) {
    if (expectCut === cut) run.info.push(`The sheet splits the additions at ${dmy(cut)}: an asset bought on or before that day has been used for ${days} days or more of the year (that day and ${dmy(to)} both counted) and gets the full rate, one bought later gets half the rate. Zoho's purchase date is taken as the day the asset was put to use.`);
    else run.problems.push(`IT-Dep.: the sheet splits the additions at ${dmy(cut)}, but ${days} days before the end of the year (${dmy(to)}) is ${dmy(expectCut)}`);
  }

  // Zoho's additions of each block
  const zs = new Map();
  for (const b of sheet.blocks) {
    const bspec = it.blocks?.[b.name];
    if (!bspec) { run.problems.push(`IT-Dep.: the block "${b.name}" is not in config/register (itDep.blocks)`); zs.set(b, { why: `The block "${b.name}" is not in config/register` }); continue; }
    zs.set(b, zohoAdditions({ bspec, reg, ledger, ledgerOk, accounts, from, to, cut, snapshotHasRegister: Boolean(snapshot.register) }));
  }

  // the cells of each block: the additions themselves, then everything that follows from them
  const worked = new Map(); // block -> what the sheet's formulas give from Zoho's additions
  for (const b of sheet.blocks) {
    const z = zs.get(b);
    if (z.why) continue;
    const open = b.row[C.open];
    const del = isNum(b.row[C.del]) ? b.row[C.del] : 0;
    const rate = b.row[C.rate];
    const w = reperform({ open, del, rate, up: z.up, after: z.after, half });
    worked.set(b, w);
    if (isNum(b.row[C.up])) run.cell(b.r, C.up, 'it-dep-add', b.row[C.up], z.up, null, `${z.tip}; ${z.nUp} up to ${dmy(cut)}`);
    if (isNum(b.row[C.after])) run.cell(b.r, C.after, 'it-dep-add', b.row[C.after], z.after, null, `${z.tip}; ${z.nAfter} after ${dmy(cut)}`);
    const how = `Worked out again from Zoho's additions: `;
    if (isNum(b.row[C.total])) run.cell(b.r, C.total, 'it-dep-calc', b.row[C.total], w.total, null, `${how}opening W.D.V. + additions − deletions`);
    if (isNum(b.row[C.dep1])) run.cell(b.r, C.dep1, 'it-dep-calc', b.row[C.dep1], w.dep1, null, `${how}${pct(rate)} × (opening W.D.V. + additions up to ${dmy(cut)} − deletions)`);
    if (isNum(b.row[C.dep2])) run.cell(b.r, C.dep2, 'it-dep-calc', b.row[C.dep2], w.dep2, null, `${how}${pct(rate)} × ${pct(half)} of the additions after ${dmy(cut)}`);
    if (isNum(b.row[C.dep])) run.cell(b.r, C.dep, 'it-dep-calc', b.row[C.dep], w.dep, null, `${how}the two depreciations added`);
    if (isNum(b.row[C.close])) run.cell(b.r, C.close, 'it-dep-calc', b.row[C.close], w.close, null, `${how}total − depreciation`);
  }

  // the TOTAL line, listed
  const t = sheet.total;
  const unknown = sheet.blocks.filter((b) => zs.get(b).why);
  const why = unavailable ?? (unknown.length ? zs.get(unknown[0]).why : null);
  const rowTotal = (id, group, title, col, valueOf, label) => {
    if (!isNum(t.row[col])) return;
    const cells = [{ r: t.r, c: col }];
    if (why) { run.total({ id, group, title, cells, signed: t.row[col], why, mark: false }); return; }
    run.total({ id, group, title, cells, signed: t.row[col], terms: sheet.blocks.map((b) => ({ label: label ? label(b) : b.name, value: valueOf(b) })) });
  };
  rowTotal('it-add-up', 'add', `Additions up to ${dmy(cut)}`, C.up, (b) => zs.get(b).up);
  rowTotal('it-add-after', 'add', `Additions after ${dmy(cut)}`, C.after, (b) => zs.get(b).after);
  rowTotal('it-total', 'dep', 'Total of the block (opening W.D.V. + additions − deletions)', C.total, (b) => worked.get(b).total);
  rowTotal('it-dep1', 'dep', 'Normal depreciation', C.dep1, (b) => worked.get(b).dep1);
  rowTotal('it-dep2', 'dep', `Depreciation on the additions after ${dmy(cut)} (half the rate)`, C.dep2, (b) => worked.get(b).dep2);
  rowTotal('it-dep', 'dep', 'Total depreciation (carried to the Computation)', C.dep, (b) => worked.get(b).dep);
  rowTotal('it-close', 'dep', 'W.D.V. at the end of the year (carried to the deferred tax working)', C.close, (b) => worked.get(b).close);

  // deletions: the register has no date of a sale, so they are confirmed only when no asset has been sold or written off at all
  if (isNum(t.row[C.del])) {
    const gone = reg ? reg.assets.list.filter((a) => /sold|dispos|written|retire/i.test(a.status)) : [];
    const cells = [{ r: t.r, c: C.del }];
    if (!reg) run.total({ id: 'it-del', group: 'add', title: 'Deleted during the year', cells, signed: t.row[C.del], why: unavailable, mark: false });
    else if (gone.length) run.total({ id: 'it-del', group: 'add', title: 'Deleted during the year', cells, signed: t.row[C.del], why: `${gone.length} ${gone.length === 1 ? 'asset is' : 'assets are'} marked as sold or written off in Zoho's register, but the register does not give the day of the sale: the deletions stay as signed`, mark: false });
    else run.total({ id: 'it-del', group: 'add', title: 'Deleted during the year', cells, signed: t.row[C.del], terms: [{ label: "assets sold or written off in Zoho's register", value: 0, absent: true }] });
  }

  // an asset type that Zoho has bought in the year and no block takes
  if (reg) {
    const mapped = new Set(Object.values(it.blocks ?? {}).flatMap((b) => b.types ?? []));
    const skip = new Set(it.notDepreciated ?? []); // e.g. Land would be here if it were in the register
    const byType = new Map();
    for (const a of reg.assets.list.filter((x) => x.status !== 'draft' && x.status !== 'cancelled' && x.date >= from && x.date <= to && !mapped.has(x.type) && !skip.has(x.type))) byType.set(a.type, (byType.get(a.type) ?? 0) + a.cost);
    for (const [type, cost] of byType) run.total({ id: `extra-${type}`, group: 'extra', title: `${type}: bought in the year, in no block of this sheet`, signed: 0, terms: [{ label: 'their cost in Zoho', value: cost }], mark: false });
  }

  // the Development Rights entries that were counted and those that were not
  for (const b of sheet.blocks) {
    const z = zs.get(b);
    if (!z.ledger || z.why) continue;
    const list = (ls) => ls.map((l) => `${l.entry || l.type} of ${dmy(l.date)} ₹${inr(l.debit - l.credit)}`).join('; ');
    run.info.push(`${b.name}: Zoho's ledger of ${z.name} has ${z.counted.length} ${z.counted.length === 1 ? 'entry' : 'entries'} of the year that capitalise ${z.counted.length === 1 ? 'a cost' : 'costs'} (${z.counted.length ? list(z.counted) : 'none'}), together ₹${inr(z.up + z.after)}.${z.left.length ? ` ${z.left.length} other debit ${z.left.length === 1 ? 'entry' : 'entries'} (${list(z.left)}) ${z.left.length === 1 ? 'is not an addition' : 'are not additions'} (a transfer or a re-presentation of the opening balance) and ${z.left.length === 1 ? 'is' : 'are'} left out.` : ''}`);
  }
  run.stays.push("Opening W.D.V. of each block (last year's signed closing value), the rate of depreciation of each block and the 50% rule are the inputs of the sheet: Zoho Books holds none of them, so they stay as signed and the depreciation is worked out again from them with Zoho's additions.");
  if (unavailable) run.info.push(`${unavailable}: the additions and the depreciation that follows from them are not checked.`);
  run.stays.push('The unlabelled figures under the TOTAL line are the auditors\' own working and stay as signed. The depreciation and the W.D.V. of the TOTAL line are carried to the Computation and to the deferred tax working (the two ties of this sheet agree with them), so the tax depreciation of the Computation rests on the figures checked here.');
  return run.finish(PANEL);
}

const PANEL = {
  title: 'Depreciation under the Income Tax Act, worked out again from Zoho',
  of: 'this sheet',
  foot: "The additions of each block are the assets Zoho's fixed asset register shows bought in the year, by purchase date (up to or after the day that gives 180 days of use), and, for the Intangible Assets, the capitalisation entries of the Development Rights ledger. Every figure that follows from them (total of the block, normal depreciation, depreciation at half the rate, closing W.D.V.) is worked out again with the sheet's own formula from Zoho's additions and the sheet's opening W.D.V. and rate. A figure agrees within ₹1 (the sheet is rounded to the rupee, Zoho keeps paise), a total within ₹10. Where Zoho gives another amount that is information, not an error: the books are closed and audited, so the sheet is not changed.",
};

/** @returns {{checks, marks, groups, stays, info, problems, summary:{lines,ok,expl,diff,none}, items, panel}} the same shape as lib/register.mjs. */
export const buildItDepChecks = itDepChecks;
