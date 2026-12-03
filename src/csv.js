'use strict';
// CSV import and export of lots. The reader keeps the physical line number of each record.
const { CseError } = require('./errors');
const { addLot, lots } = require('./store');

const COLUMNS = ['name', 'lot', 'expiry', 'qty', 'shelf', 'cold', 'unit'];
const YES = new Set(['yes', 'y', 'true', '1']);
const NO = new Set(['no', 'n', 'false', '0', '']);

// Return [{ line, cells }]. A blank line gives cells = []. Quoted fields can hold commas,
// doubled quotes, and line breaks. `line` is the last physical line of the record.
function parseCsv(text) {
  const physical = text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
  const records = [];
  let cells = [], field = '', atStart = true, quoted = false;
  physical.forEach((ln, i) => {
    let ended = false;
    for (let j = 0; j < ln.length && !ended; j++) {
      const c = ln[j];
      if (quoted) {
        if (c !== '"') field += c;
        else if (ln[j + 1] === '"') { field += '"'; j++; }
        else quoted = false;
      } else if (c === ',') {
        cells.push(field); field = ''; atStart = true;
      } else if (c === '\r' || c === '\n') {
        ended = true;
      } else if (c === '"' && atStart) {
        quoted = true; atStart = false;
      } else {
        field += c; atStart = false;
      }
    }
    if (quoted) return; // the record goes on in the next line
    const blank = cells.length === 0 && field === '' && atStart;
    records.push({ line: i + 1, cells: blank ? [] : [...cells, field] });
    cells = []; field = ''; atStart = true;
  });
  if (quoted) throw new CseError('CSE014', 'The file is not a readable CSV file.');
  return records;
}

function parseCold(value) {
  const v = (value ?? '').trim().toLowerCase();
  if (YES.has(v)) return true;
  if (NO.has(v)) return false;
  throw new CseError('CSE011', `The cold value '${value}' must be yes or no.`);
}

// Load good rows into state. Report bad rows with their line number. Other rows still load.
function importCsv(state, today, text, confirmFar = false) {
  const [head, ...rows] = parseCsv(text.replace(/^﻿/, ''));
  const header = (head?.cells ?? []).map((h) => h.trim().toLowerCase());
  const missing = COLUMNS.filter((c) => !header.includes(c));
  if (missing.length) {
    throw new CseError('CSE014', `The file has no column named: ${missing.join(', ')}. ` +
      `The columns are: ${COLUMNS.join(',')}.`);
  }
  const result = { loaded: 0, errors: [] };
  for (const { line, cells: raw } of rows) {
    if (raw.length === 0) continue;
    const row = {};
    header.forEach((h, k) => { row[h] = raw[k]; }); // a later duplicate column wins
    const c = Object.fromEntries(COLUMNS.map((k) => [k, (row[k] ?? '').trim()]));
    if (!Object.values(c).some(Boolean)) continue;
    try {
      const cold = parseCold(c.cold);
      addLot(state, today, { item: c.name, expiry: c.expiry, qty: c.qty, lot: c.lot,
        shelf: c.shelf, cold, unit: c.unit, confirmFar });
      result.loaded++;
    } catch (e) {
      if (!(e instanceof CseError)) throw e;
      result.errors.push({ line, code: e.code, message: e.message });
    }
  }
  return result;
}

const quote = (v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

// The same seven columns, one row per lot with stock, CRLF line ends.
function exportCsv(state) {
  const rows = lots(state).map((l) => [l.name, l.lotCode, l.expiry ?? 'none', String(l.qty),
    l.shelf, l.cold ? 'yes' : 'no', l.unit]);
  return [COLUMNS, ...rows].map((r) => r.map(quote).join(',') + '\r\n').join('');
}

module.exports = { COLUMNS, parseCsv, parseCold, importCsv, exportCsv };
