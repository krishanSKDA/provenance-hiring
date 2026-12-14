# ledger-sync

Reconcile a bank export (CSV or OFX) against your ledger, then upload the matches.

```
npx ledger-sync statement.csv --ledger ledger.json --tolerance 1 --dry-run
```

- Matches within a 3-day window, including payments split across two ledger entries.
- Handles semicolon CSVs and decimal commas from German bank exports.
- Retries rate-limited uploads with jittered backoff.
