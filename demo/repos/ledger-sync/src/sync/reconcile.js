// Matches bank transactions against ledger entries. A bank line can settle
// several ledger entries (split payments), but never the other way round.
import { toCents, sameDay } from '../money.js';

const DATE_WINDOW_DAYS = 3;

export function reconcile(bankLines, ledgerEntries, { tolerance = 0 } = {}) {
  const open = [...ledgerEntries].sort((a, b) => a.date - b.date);
  const matched = [];
  const unmatched = [];

  for (const line of bankLines) {
    const hit = findMatch(line, open, tolerance);
    if (hit) {
      matched.push({ line, entries: hit });
      for (const entry of hit) open.splice(open.indexOf(entry), 1);
    } else {
      unmatched.push(line);
    }
  }
  return { matched, unmatched, outstanding: open };
}

function findMatch(line, open, tolerance) {
  const target = toCents(line.amount);
  const nearby = open.filter((entry) => withinWindow(entry.date, line.date));
  const exact = nearby.find((entry) => Math.abs(toCents(entry.amount) - target) <= tolerance);
  if (exact) return [exact];
  return findSplit(nearby, target, tolerance);
}

export function withinWindow(a, b) {
  const days = Math.abs(a - b) / 86400000;
  return days <= DATE_WINDOW_DAYS || sameDay(a, b);
}

// Two-entry splits only: larger searches were slow on month-end files
// and produced surprising matches that accountants had to undo by hand.
function findSplit(entries, target, tolerance) {
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const sum = toCents(entries[i].amount) + toCents(entries[j].amount);
      if (Math.abs(sum - target) <= tolerance) return [entries[i], entries[j]];
    }
  }
  return null;
}
