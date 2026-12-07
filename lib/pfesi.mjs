// update-35: the provident fund (PF) and ESI payments of the year, month by month - the sheet ESI-PF against the ledgers of Zoho Books (config/pfesi.fyYY.json).
//
// Two layers, like lib/related.mjs, lib/register.mjs and lib/taxcheck.mjs:
//   READ   the ledger of the five OLD payable accounts (employer / employee share of PF, its administration charges, employer / employee share of ESI) -> the `pfesi` section of the snapshot
//   CHECK  snapshot.pfesi + the cells of the sheet ESI-PF -> a mark beside every figure it can confirm, and a short table of the months
//
// What was seen on the real books (17-Nov-2026): each month's dues are paid by ONE bank entry (an expense with a bank account as its detail) in the following month, the same day on all the PF accounts
// (and another entry, the same day or the day before, on the two ESI accounts). The entry debits the Employee account with the employee share, the Employer account with the employer share PLUS half of the
// administration charge, and the Administration account with the other half. So, for a month:
//     administration charge = 2 x the debit of the Administration account          (the factor is `adminFactor` in the configuration)
//     employer share        = the debit of the Employer account - the debit of the Administration account
//     employee share        = the debit of the Employee account
//     total                 = the three debits together          payment date = the date of the bank entry
//     ESI: the employee (IP) contribution = the debit of the ESIC Employees account, the employer contribution = the debit of the ESIC Employer account.
// All of that agreed with the signed sheet to the rupee for 11 of 11 PF months and 11 of 11 ESI months (April 2025 to February 2026, paid 13-May-2025 to 14-Mar-2026).
// The twelfth month (March 2026) is paid in April 2026, after the year end: Zoho then holds it as the closing balance of the new accounts PF Payable and ESI Payable, which is what it is compared with.
//
// The old accounts also hold the salary journals, the monthly accruals and the year-end clean-up journals: none of them is a payment (a payment is a DEBIT that is not a journal and whose other side is
// a bank or cash account), so they are left out. Nothing here tells anyone to change anything in Zoho: the books are audited and closed.

import { num, r2 } from './util.mjs';
import { Run } from './register.mjs';

export const PFESI_SCHEMA = 1;
export const PFESI_TOLERANCE = 1; // Rs per figure: the sheet is rounded to the rupee
export const PFESI_TOTAL_TOLERANCE = 10; // Rs per total, as everywhere else

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const dateOf = (v) => (v && typeof v === 'object' && typeof v.d === 'string' ? v.d : null);
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? ''); return m ? `${m[3]}-${MONTHS[Number(m[2]) - 1]}-${m[1]}` : String(iso ?? ''); };
const monthOf = (iso) => String(iso ?? '').slice(0, 7);
const nextMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };
const monthName = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const serial = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000; // a date as a number, to give a mark (a date that differs is shown by its note)
const inr = (x) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(Math.round(x));

/* ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ */
/* READ                                                                                                                                                                             */
/* ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ */

/** The accounts of the configuration -> a map id -> key ("epf_admin") and the scheme of each key ("pf" | "esi"). */
function accountKeys(spec) {
  const byId = new Map();
  for (const [key, a] of Object.entries(spec.accounts ?? {})) {
    if (!a?.id) throw new Error(`config/pfesi: the account "${key}" has no id`);
    if (!/^(epf|esi)_/.test(key)) throw new Error(`config/pfesi: the account key "${key}" must begin with epf_ or esi_`);
    byId.set(String(a.id), key);
  }
  return byId;
}

/**
 * Raw General Ledger Details pages -> the lines of the five accounts. Same completeness checks as lib/splits.mjs: every page read, no line of another account.
 * @returns {{id,key,date,type,entry,details,offset,debit,credit}[]}
 */
export function normalizePfEsiLedger(pages, spec) {
  const list = Array.isArray(pages) ? pages : [pages];
  if (!list.length) throw new Error('The PF / ESI ledger: no pages given');
  const keys = accountKeys(spec);
  const rows = [];
  let last = null;
  for (const p of list) {
    const root = p?.data ?? p;
    const groups = root?.account_transactions;
    if (!Array.isArray(groups)) throw new Error('The PF / ESI ledger has an unexpected shape (no account_transactions)');
    for (const g of groups) {
      for (const r of g.account_transactions ?? []) {
        const acc = String(r.account_id ?? g.group_name ?? '');
        const key = keys.get(acc);
        if (!key) throw new Error(`a line of another account came back ("${r.account_name ?? acc}") - the account filter was ignored`);
        rows.push({
          id: String(r.transaction_id ?? ''), key, date: String(r.date ?? ''), type: String(r.transaction_type ?? ''), entry: String(r.entity_number ?? ''),
          details: String(r.transaction_details ?? '').replace(/\s+/g, ' ').trim(), offset: String(r.offset_account_type ?? ''), debit: num(r.debit), credit: num(r.credit),
        });
      }
    }
    last = root.page_context ?? last;
  }
  if (last?.has_more_page === true) throw new Error('The PF / ESI ledger is incomplete: the last page given still says has_more_page');
  return rows;
}

/**
 * The payments (challans) in the lines: one per bank entry and scheme.
 * @returns {{pf:object[], esi:object[], other:number}}  challan = { date, entry, id, bank, parts: { <account key>: debit } }; `other` = debits that are no payment (not counted)
 */
export function buildChallans(rows, spec) {
  const paidFrom = new Set((spec.paidFrom ?? ['bank', 'cash']).map(String));
  const out = { pf: new Map(), esi: new Map() };
  let other = 0;
  for (const r of rows) {
    if (r.debit < 0.005) continue;
    if (r.type === 'journal' || r.type === 'payroll_journal' || !paidFrom.has(r.offset)) { other += 1; continue; }
    const scheme = r.key.startsWith('epf_') ? 'pf' : 'esi';
    const k = r.id || `${r.date}|${r.entry}`;
    let c = out[scheme].get(k);
    if (!c) { c = { date: r.date, entry: r.entry, id: r.id, bank: r.details, parts: {} }; out[scheme].set(k, c); }
    c.parts[r.key] = r2((c.parts[r.key] ?? 0) + r.debit);
  }
  const sorted = (m) => [...m.values()].sort((a, b) => a.date.localeCompare(b.date) || a.entry.localeCompare(b.entry));
  return { pf: sorted(out.pf), esi: sorted(out.esi), other };
}

/**
 * The `pfesi` section of the snapshot: { schema, from, to, lines, pf: challan[], esi: challan[], other } or { error }.
 * `pages` = the raw pages Zoho sent, { error } (the read failed) or null (not asked for). A layer that cannot be used becomes { error } and an alert says so.
 */
export function buildPfEsiSection({ spec, pages, from, to, alerts = [] }) {
  if (pages === null || pages === undefined) return { error: 'not asked for' };
  const effect = 'the months of the sheet ESI-PF are not checked against the payments';
  if (pages.error) {
    alerts.push({ level: 'warn', code: 'PFESI_UNAVAILABLE', message: `The ledger of the provident fund and ESI accounts could not be read from Zoho (${pages.error.message ?? pages.error}); ${effect}` });
    return { error: pages.error.message ?? String(pages.error) };
  }
  try {
    const rows = normalizePfEsiLedger(pages, spec);
    const ch = buildChallans(rows, spec);
    return { schema: PFESI_SCHEMA, from, to, lines: rows.length, pf: ch.pf, esi: ch.esi, other: ch.other };
  } catch (e) {
    alerts.push({ level: 'warn', code: 'PFESI_UNAVAILABLE', message: `The ledger of the provident fund and ESI accounts could not be used (${e.message}); ${effect}` });
    return { error: e.message };
  }
}

/** The account ids the refresh reads the ledger of. */
export const pfesiAccountIds = (spec) => Object.values(spec.accounts ?? {}).map((a) => String(a.id));

/* ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ */
/* CHECK                                                                                                                                                                            */
/* ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ */

const NOT_IN_SNAPSHOT = "Zoho's provident fund and ESI ledgers are not in this snapshot (an older copy): refresh the data";

/** The structure of the sheet ESI-PF: the PF months (row, month, the figures, payment date) and the ESI months, each with the row of its total. */
export function readEsiPf(rows) {
  const pf = { rows: [], total: null };
  const esi = { rows: [], total: null };
  let part = null;
  rows.forEach((row, r) => {
    const a = text(row[0]).toLowerCase();
    if (a === 'pf') { part = 'pf'; return; }
    if (a.startsWith('esic') || a.startsWith('esi ')) { part = 'esi'; return; }
    const month = dateOf(row[0]);
    if (part === 'pf') {
      if (month && isNum(row[4])) pf.rows.push({ r, month: monthOf(month), admin: row[1], employer: row[2], employee: row[3], total: row[4], pay: dateOf(row[6]) });
      else if (a === 'total' && isNum(row[4])) pf.total = { r, admin: row[1], employer: row[2], employee: row[3], total: row[4] };
    } else if (part === 'esi') {
      if (month && isNum(row[5])) esi.rows.push({ r, month: monthOf(month), pay: dateOf(row[1]), ip: row[3], employer: row[4], total: row[5] });
      else if (text(row[1]).toLowerCase() === 'total' && isNum(row[5])) esi.total = { r, ip: row[3], employer: row[4], total: row[5] };
    }
  });
  return { pf, esi };
}

/** The closing balance (as a positive payable) of one account of the Trial Balance, or null when it is not among the accounts with a balance. */
function balanceOf(snapshot, id) {
  for (const b of Object.values(snapshot.buckets ?? {})) {
    const hit = (b.accounts ?? []).find((x) => String(x.id) === String(id));
    if (hit) return Math.abs(hit.closing);
  }
  return 0;
}

const PANEL = {
  title: 'Provident fund and ESI payments against the ledgers of Zoho',
  of: 'this sheet',
  foot: "Each month's dues are paid by one bank entry in the following month. In Zoho's ledgers of the old PF and ESI accounts that entry gives the figures of the month: the administration charge is twice the debit of the Administration Charges account, the employer share is the debit of the Employer account less that debit once, the employee share is the debit of the Employees account, and the payment date is the date of the entry (ESI: the employee and employer debits). A figure agrees within ₹1, a total within ₹10. The month whose challan is paid after the year end is held by Zoho as the closing balance of the new accounts PF Payable and ESI Payable, and is compared with that balance. Where Zoho gives another amount that is information, not an error: the books are closed and audited, so the sheet is not changed.",
};

/**
 * @param {{snapshot:object, spec:object, rows:any[][]}} p
 * @returns the same shape as lib/register.mjs buildRegisterChecks: { checks, marks, groups, stays, info, problems, summary, items, panel }
 */
export function buildPfEsiChecks({ snapshot, spec, rows }) {
  const run = new Run({ tolerance: spec.tolerance ?? PFESI_TOLERANCE, totalTolerance: spec.totalTolerance ?? PFESI_TOTAL_TOLERANCE });
  run.group('pf', 'Provident fund: the challan of each month');
  run.group('esi', 'ESI: the challan of each month');
  const sheet = readEsiPf(rows);
  if (!sheet.pf.rows.length && !sheet.esi.rows.length) { run.problems.push('ESI-PF: no month was found on the sheet'); return run.finish(PANEL); }

  const sec = snapshot.pfesi;
  const why = !sec ? NOT_IN_SNAPSHOT : sec.error ? `Zoho's provident fund and ESI ledgers could not be read for this snapshot (${sec.error})` : null;
  const factor = spec.adminFactor ?? 2;
  const to = sec?.to ?? snapshot.meta?.to ?? '';
  const lastMonth = monthOf(to);
  const claimed = new Set();
  const yearEnd = (k) => (spec.yearEnd?.[k]?.id ? balanceOf(snapshot, spec.yearEnd[k].id) : null);

  // one scheme (the PF block or the ESI block): the months found, the months still unpaid at the end of the year, the sum of what Zoho gives
  const scheme = (name, list, make) => {
    const challans = sec?.[name] ?? [];
    const derived = []; // [{ row, zoho }] the months whose challan Zoho has
    const unpaid = []; // the months whose payment falls after the last month of the books
    for (const row of list.rows) {
      const payMonth = nextMonth(row.month);
      const mine = why ? [] : challans.filter((c) => monthOf(c.date) === payMonth);
      if (why) { run.total({ id: `${name}-${row.month}`, group: name, title: `${name === 'pf' ? 'PF' : 'ESI'} for ${monthName(row.month)}`, cells: [{ r: row.r, c: name === 'pf' ? 4 : 5 }], signed: row.total, why }); continue; }
      if (mine.length) { mine.forEach((c) => claimed.add(c)); derived.push({ row, z: make(mine), mine }); continue; }
      if (payMonth > lastMonth) { unpaid.push(row); continue; }
      run.total({ id: `${name}-${row.month}`, group: name, title: `${name === 'pf' ? 'PF' : 'ESI'} for ${monthName(row.month)}: no payment in ${monthName(payMonth)}`, cells: [{ r: row.r, c: name === 'pf' ? 4 : 5 }], signed: row.total, terms: [{ label: `no bank payment of this month's dues in ${monthName(payMonth)}`, value: 0, absent: true }] });
    }
    return { derived, unpaid };
  };

  /* ---- PF ---- */
  const pfMake = (mine) => {
    const sum = (k) => mine.reduce((t, c) => t + (c.parts[k] ?? 0), 0);
    const adminDr = sum('epf_admin');
    return { admin: r2(factor * adminDr), employer: r2(sum('epf_employer') - (factor - 1) * adminDr), employee: r2(sum('epf_employee')), total: r2(sum('epf_employer') + sum('epf_employee') + adminDr), date: mine[mine.length - 1].date, bank: mine[mine.length - 1].bank, entry: mine[mine.length - 1].entry };
  };
  const pf = scheme('pf', sheet.pf, pfMake);
  const paidNote = (z) => `paid ${dmy(z.date)}${z.bank ? ` from ${z.bank}` : ''}${z.entry ? ` (entry ${z.entry})` : ''}`;
  for (const { row, z } of pf.derived) {
    run.cell(row.r, 1, 'pf-admin', row.admin, z.admin, null, `Zoho: twice the ${dmy(z.date)} debit of the Administration Charges account`);
    run.cell(row.r, 2, 'pf-employer', row.employer, z.employer, null, `Zoho: the ${dmy(z.date)} debit of the Employer account less the administration debit`);
    run.cell(row.r, 3, 'pf-employee', row.employee, z.employee, null, `Zoho: the ${dmy(z.date)} debit of the Employees account`);
    if (row.pay) {
      if (row.pay === z.date) run.cell(row.r, 6, 'pf-date', serial(row.pay), serial(z.date), null, `Zoho: ${paidNote(z)}`, { tol: 0.4 });
      else run.cell(row.r, 6, 'pf-date', serial(row.pay), null, `Zoho: paid ${dmy(z.date)}`, `Zoho: ${paidNote(z)}`);
    }
    run.total({ id: `pf-${row.month}`, group: 'pf', title: `PF for ${monthName(row.month)}: ${paidNote(z)}`, cells: [{ r: row.r, c: 4 }], signed: row.total, terms: [{ label: 'employee share', value: z.employee }, { label: 'employer share', value: z.employer }, { label: 'administration charges', value: z.admin }] });
  }
  /* the months paid after the year end: the closing balance of the new PF Payable account is what Zoho holds for them */
  const pfBal = yearEnd('pf');
  // the split of the new PF Payable account into the employee share and the employer share (config/splits, update-15): it says how the one balance is made up, so the shares of the month paid after the year end can be checked too
  const sp = spec.yearEnd?.pf?.split ? snapshot.splits?.[spec.yearEnd.pf.split.key] : null;
  const part = (name) => (sp && !sp.error && Array.isArray(sp.parts) && Math.abs(sp.residual ?? 0) < 1 ? sp.parts.find((x) => x.name === name)?.amount : undefined);
  const heldEmployee = part(spec.yearEnd?.pf?.split?.employee);
  const heldEmployer = part(spec.yearEnd?.pf?.split?.employer);
  const haveShares = pf.unpaid.length === 1 && typeof heldEmployee === 'number' && typeof heldEmployer === 'number';
  if (pf.unpaid.length) {
    const label = `${pf.unpaid.map((x) => monthName(x.month)).join(' and ')}: paid after the year end`;
    run.total({ id: 'pf-open', group: 'pf', title: `PF for ${label}`, cells: pf.unpaid.map((x) => ({ r: x.r, c: 4 })), signed: pf.unpaid.reduce((t, x) => t + x.total, 0), terms: [{ label: `${spec.yearEnd?.pf?.name ?? 'PF Payable'} in the Trial Balance`, value: pfBal ?? 0, absent: pfBal === null }] });
  }
  if (haveShares) {
    const u = pf.unpaid[0];
    run.total({ id: 'pf-open-employee', group: 'pf', title: `PF for ${monthName(u.month)}: the employee share (the Employee Contribution part of ${spec.yearEnd?.pf?.name ?? 'PF Payable'})`, cells: [{ r: u.r, c: 3 }], signed: u.employee, tol: run.tol, terms: [{ label: 'employee share in the balance', value: heldEmployee }] });
    run.total({ id: 'pf-open-employer', group: 'pf', title: `PF for ${monthName(u.month)}: the employer share and the administration charges together (the Employer Contribution part)`, cells: [{ r: u.r, c: 1 }, { r: u.r, c: 2 }], signed: u.admin + u.employer, tol: run.tol, terms: [{ label: 'employer share and administration charges in the balance', value: heldEmployer }] });
  }
  /* the whole year (the Total line): the months of the challans plus the balance; the three shares only when every month came from a challan (or, for the month paid after the year end, from the split of the balance) */
  if (sheet.pf.total && !why) {
    const all = pf.derived.length + pf.unpaid.length === sheet.pf.rows.length;
    const terms = [...pf.derived.map((d) => ({ label: monthName(d.row.month), value: d.z.total })), ...(pf.unpaid.length ? [{ label: 'paid after the year end', value: pfBal ?? 0 }] : [])];
    if (all) run.total({ id: 'pf-year', group: 'pf', title: 'PF: the twelve months together (the Total line)', cells: [{ r: sheet.pf.total.r, c: 4 }], signed: sheet.pf.total.total, terms });
    else run.total({ id: 'pf-year', group: 'pf', title: 'PF: the months together (the Total line)', cells: [{ r: sheet.pf.total.r, c: 4 }], signed: sheet.pf.total.total, why: 'Not every month of the sheet has a payment in Zoho' });
    if (all && pf.unpaid.length === 0) {
      for (const [c, k, label] of [[1, 'admin', 'administration charges'], [2, 'employer', 'employer share'], [3, 'employee', 'employee share']]) {
        run.total({ id: `pf-year-${k}`, group: 'pf', title: `PF: ${label}, the months together (the Total line)`, cells: [{ r: sheet.pf.total.r, c }], signed: sheet.pf.total[k], terms: pf.derived.map((d) => ({ label: monthName(d.row.month), value: d.z[k] })) });
      }
    } else if (all && haveShares) { // the employee share, and the employer share with the administration charges (Zoho holds the last month only as the two parts of one balance)
      run.total({ id: 'pf-year-employee', group: 'pf', title: 'PF: employee share, the months together (the Total line)', cells: [{ r: sheet.pf.total.r, c: 3 }], signed: sheet.pf.total.employee, terms: [...pf.derived.map((d) => ({ label: monthName(d.row.month), value: d.z.employee })), { label: 'paid after the year end', value: heldEmployee }] });
      run.total({ id: 'pf-year-employer', group: 'pf', title: 'PF: employer share and administration charges, the months together (the Total line)', cells: [{ r: sheet.pf.total.r, c: 1 }, { r: sheet.pf.total.r, c: 2 }], signed: sheet.pf.total.admin + sheet.pf.total.employer, terms: [...pf.derived.map((d) => ({ label: monthName(d.row.month), value: d.z.admin + d.z.employer })), { label: 'paid after the year end', value: heldEmployer }] });
    } else if (pf.unpaid.length) {
      run.stays.push(`PF totals of the administration charges, the employer share and the employee share: the month paid after the year end is held by Zoho only as one balance (${spec.yearEnd?.pf?.name ?? 'PF Payable'}) that cannot be divided here, so these three totals are not checked; the grand total is.`);
    }
  }

  /* ---- ESI ---- */
  const esiMake = (mine) => {
    const sum = (k) => mine.reduce((t, c) => t + (c.parts[k] ?? 0), 0);
    return { ip: r2(sum('esi_employee')), employer: r2(sum('esi_employer')), total: r2(sum('esi_employee') + sum('esi_employer')), date: mine[mine.length - 1].date, bank: mine[mine.length - 1].bank, entry: mine[mine.length - 1].entry };
  };
  const esi = scheme('esi', sheet.esi, esiMake);
  for (const { row, z } of esi.derived) {
    run.cell(row.r, 3, 'esi-ip', row.ip, z.ip, null, `Zoho: the ${dmy(z.date)} debit of the ESIC Employees account`);
    run.cell(row.r, 4, 'esi-employer', row.employer, z.employer, null, `Zoho: the ${dmy(z.date)} debit of the ESIC Employer account`);
    if (row.pay) {
      if (row.pay === z.date) run.cell(row.r, 1, 'esi-date', serial(row.pay), serial(z.date), null, `Zoho: ${paidNote(z)}`, { tol: 0.4 });
      else run.cell(row.r, 1, 'esi-date', serial(row.pay), null, `Zoho: paid ${dmy(z.date)}`, `Zoho: ${paidNote(z)}`);
    }
    run.total({ id: `esi-${row.month}`, group: 'esi', title: `ESI for ${monthName(row.month)}: ${paidNote(z)}`, cells: [{ r: row.r, c: 5 }], signed: row.total, terms: [{ label: 'employee (IP) contribution', value: z.ip }, { label: 'employer contribution', value: z.employer }] });
  }
  const esiBal = yearEnd('esi');
  if (esi.unpaid.length) {
    const label = `${esi.unpaid.map((x) => monthName(x.month)).join(' and ')}: paid after the year end`;
    run.total({ id: 'esi-open', group: 'esi', title: `ESI for ${label}`, cells: esi.unpaid.map((x) => ({ r: x.r, c: 5 })), signed: esi.unpaid.reduce((t, x) => t + x.total, 0), terms: [{ label: `${spec.yearEnd?.esi?.name ?? 'ESI Payable'} in the Trial Balance`, value: esiBal ?? 0, absent: esiBal === null }] });
  }
  if (sheet.esi.total && !why) {
    const all = esi.derived.length + esi.unpaid.length === sheet.esi.rows.length;
    const terms = [...esi.derived.map((d) => ({ label: monthName(d.row.month), value: d.z.total })), ...(esi.unpaid.length ? [{ label: 'paid after the year end', value: esiBal ?? 0 }] : [])];
    if (all) run.total({ id: 'esi-year', group: 'esi', title: 'ESI: the twelve months together (the Total line)', cells: [{ r: sheet.esi.total.r, c: 5 }], signed: sheet.esi.total.total, terms });
    else run.total({ id: 'esi-year', group: 'esi', title: 'ESI: the months together (the Total line)', cells: [{ r: sheet.esi.total.r, c: 5 }], signed: sheet.esi.total.total, why: 'Not every month of the sheet has a payment in Zoho' });
    if (all && esi.unpaid.length === 0) {
      run.total({ id: 'esi-year-ip', group: 'esi', title: 'ESI: employee (IP) contribution, the months together (the Total line)', cells: [{ r: sheet.esi.total.r, c: 3 }], signed: sheet.esi.total.ip, terms: esi.derived.map((d) => ({ label: monthName(d.row.month), value: d.z.ip })) });
      run.total({ id: 'esi-year-employer', group: 'esi', title: 'ESI: employer contribution, the months together (the Total line)', cells: [{ r: sheet.esi.total.r, c: 4 }], signed: sheet.esi.total.employer, terms: esi.derived.map((d) => ({ label: monthName(d.row.month), value: d.z.employer })) });
    } else if (esi.unpaid.length) {
      run.stays.push(`ESI totals of the employee and the employer contribution: the month paid after the year end is held by Zoho only as one balance (${spec.yearEnd?.esi?.name ?? 'ESI Payable'}), so these two totals are not checked; the grand total is. (The employer contribution of the whole year is also tied to Note 25 at the top of this tab.)`);
    }
  }

  /* ---- what the sheet does not say, and what Zoho has that the sheet does not ---- */
  if (sec && !sec.error) {
    const left = [...(sec.pf ?? []).map((c) => [c, 'PF']), ...(sec.esi ?? []).map((c) => [c, 'ESI'])].filter(([c]) => !claimed.has(c));
    if (left.length) {
      run.info.push(`${left.length} payment${left.length === 1 ? '' : 's'} in Zoho ${left.length === 1 ? 'is' : 'are'} not a month of this sheet: ${left.map(([c, what]) => `${what} ${dmy(c.date)} ₹${inr(Object.values(c.parts).reduce((t, x) => t + x, 0))}`).join('; ')}. A payment made in April for the March dues of the year before belongs to the previous year's sheet.`);
    }
    run.info.push(`Read from the ledgers of the five old PF and ESI accounts: ${sec.lines} lines of ${dmy(sec.from)} to ${dmy(sec.to)}; ${sec.pf.length} PF and ${sec.esi.length} ESI payments found. The salary journals, the monthly accruals and the year-end clean-up journals on those accounts are not payments and are left out.`);
  }
  run.stays.push('Due dates (the law fixes them), the administration charge of ₹75 and its second payment date, and the remarks "Arrear": not in Zoho as figures of their own; they stay as signed.');
  return run.finish(PANEL);
}
