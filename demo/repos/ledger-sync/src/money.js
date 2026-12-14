// Money is kept in integer cents everywhere past the parsers: floats drifted
// by a cent on large month-end files and broke exact matching.
export function toCents(amount) {
  const sign = amount < 0 ? -1 : 1;
  return sign * Math.round(Math.abs(amount) * 100);
}

export function fromCents(cents) {
  return (cents / 100).toFixed(2);
}

export function sameDay(a, b) {
  return a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() === b.getUTCDate();
}

export function formatAmount(cents, currency = 'EUR', locale = 'de-DE') {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(cents / 100);
}

export function sumCents(lines) {
  let total = 0;
  for (const line of lines) total += toCents(line.amount);
  return total;
}
