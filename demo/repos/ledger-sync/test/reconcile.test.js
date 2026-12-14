import { test, expect } from 'vitest';
import { reconcile } from '../src/sync/reconcile.js';

const d = (s) => new Date(`${s}T00:00:00Z`);

test('matches a payment split across two ledger entries', () => {
  const bank = [{ id: 'b1', date: d('2026-03-02'), amount: 150 }];
  const ledger = [
    { id: 'l1', date: d('2026-03-01'), amount: 100 },
    { id: 'l2', date: d('2026-03-01'), amount: 50 },
  ];
  const r = reconcile(bank, ledger);
  expect(r.matched[0].entries.map((e) => e.id)).toEqual(['l1', 'l2']);
  expect(r.outstanding).toEqual([]);
});
