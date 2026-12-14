#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { Command } from 'commander';
import { parseCsv } from './parsers/csv.js';
import { parseOfx } from './parsers/ofx.js';
import { reconcile } from './sync/reconcile.js';
import { uploadAll } from './sync/batch.js';
import { withRetry } from './sync/retry.js';
import { formatAmount, sumCents } from './money.js';
import { createClient } from './client.js';

const program = new Command('ledger-sync');

program
  .argument('<statement>', 'bank export (.csv or .ofx)')
  .option('--ledger <file>', 'ledger entries as JSON', 'ledger.json')
  .option('--tolerance <cents>', 'allowed difference per match', '0')
  .option('--dry-run', 'reconcile and report without uploading')
  .action(run);

export async function run(statement, opts) {
  const text = await readFile(statement, 'utf8');
  const bankLines = statement.endsWith('.ofx') ? parseOfx(text) : parseCsv(text);
  const ledger = JSON.parse(await readFile(opts.ledger, 'utf8')).map(reviveDates);
  const result = reconcile(bankLines, ledger, { tolerance: Number(opts.tolerance) });

  printSummary(result);
  if (opts.dryRun || result.matched.length === 0) return;

  const client = createClient(process.env.LEDGER_API_URL, process.env.LEDGER_API_TOKEN);
  const payload = result.matched.map(({ line, entries }) => ({ bankId: line.id, entryIds: entries.map((e) => e.id) }));
  const sent = await withRetry(() => uploadAll(client, payload));
  console.log(`Uploaded ${sent.sent} matches in ${sent.batches} batch(es).`);
}

function reviveDates(entry) {
  return { ...entry, date: new Date(entry.date) };
}

export function printSummary({ matched, unmatched, outstanding }) {
  console.log(`Matched:     ${matched.length}`);
  console.log(`Unmatched:   ${unmatched.length} (${formatAmount(sumCents(unmatched))})`);
  console.log(`Outstanding: ${outstanding.length} (${formatAmount(sumCents(outstanding))})`);
  if (unmatched.length > 0 && unmatched.length <= 20) {
    console.table(unmatched.map((l) => ({ date: l.date.toISOString().slice(0, 10), amount: l.amount, description: l.description })));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) program.parse();
