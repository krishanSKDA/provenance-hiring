// Parses bank CSV exports. Banks disagree on everything: delimiter, decimal
// separator, and whether debits are negative or live in their own column.
export function parseCsv(text, { delimiter = detectDelimiter(text) } = {}) {
  const rows = text.trim().split(/\r?\n/).map((line) => splitRow(line, delimiter));
  const header = rows.shift().map((h) => h.trim().toLowerCase());
  return rows.filter((row) => row.length === header.length).map((row) => toLine(header, row));
}

export function detectDelimiter(text) {
  const first = text.slice(0, text.indexOf('\n'));
  const semis = first.split(';').length;
  const commas = first.split(',').length;
  return semis > commas ? ';' : ',';
}

function splitRow(line, delimiter) {
  const out = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i + 1] === '"' && quoted) {
      cell += '"';
      i++;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === delimiter && !quoted) {
      out.push(cell);
      cell = '';
    } else {
      cell += ch;
    }
  }
  out.push(cell);
  return out;
}

function toLine(header, row) {
  const get = (name) => row[header.indexOf(name)] ?? '';
  const debit = parseAmount(get('debit'));
  const credit = parseAmount(get('credit'));
  const amount = get('amount') !== '' ? parseAmount(get('amount')) : credit - debit;
  return { id: get('reference') || null, date: new Date(get('date')), description: get('description').trim(), amount };
}

// "1.234,56" (German exports) and "1,234.56" both mean 1234.56: whichever
// separator comes last is the decimal one.
export function parseAmount(raw) {
  if (!raw) return 0;
  const cleaned = raw.replace(/[^\d,.-]/g, '');
  const decimalComma = cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.');
  const normalized = decimalComma ? cleaned.replace(/\./g, '').replace(',', '.') : cleaned.replace(/,/g, '');
  return Number(normalized);
}
