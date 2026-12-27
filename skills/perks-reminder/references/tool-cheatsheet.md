# Perks Reminder — Tool & Ledger Invariants

Live schemas and CLI flags come from MCP `tools/list` and `perks-reminder --help` (identical across Local and Web). Keep only cross-tool invariants below.

## Structured Error Codes

| Code | Meaning | Action |
|---|---|---|
| `AMBIGUOUS_CARD` | Multiple cards match query (`candidates[]`). | Ask one question listing `displayName`, `nickname`, `lastFourDigits`, `playerLabel`; re-call with `cardId`. |
| `AMBIGUOUS_BENEFIT` | Multiple benefits match `benefitQuery`. | Ask one question listing candidates; re-call with `benefitStatusId`. |
| `CONFLICT_REVISION` | A later edit conflicts with undo or a Web write raced another change. | Inspect recent edits before undoing. For a Web write, refresh `get_wallet_summary` and retry once. |
| `NOT_FOUND` | Unknown card, benefit, audit, or catalog ID. | Verify via `get_wallet_summary`, `list_catalog`, or `undo_audit_entry({ listRecentLimit })`. |
| `VALIDATION_ERROR` | Bad `YYYY-MM-DD` date, enum, or amount. | Fix arguments and re-call. |

## Non-Obvious Tool Semantics

- **`get_wallet_summary`**: Empty wallet returns guided onboarding hints; always surface `sunsetAfter` and `upcomingChanges`.
- **`recommend_best_card`**: Deterministic card recommender over the active wallet (`valuationMode: "points"` default conservative CPP, `"cashback"` cash floor). Handles EN/ZH queries, Costco Visa-only filtering, foreign `us_only` fallback + FTF deduction (including Robinhood Gold `2026-07-01` cutoff), unactivated rotating 5% warnings, Smartly tax exclusion, and `activePerkAlerts[]` for unused credits matching the spend.
- **`add_cards`**: Accepts `shorthand` (`"plat x2, csr, aspire"`) or structured `cards[]`; materializes active cycles immediately.
- **`delete_card`**: Saves full pre-delete snapshot in audit log for `undo_audit_entry`.
- **`batch_set_benefit_usage`**: Atomic multi-perk write under one `auditId`.
- **`set_tracking_mode`**: `AUTO_CLAIM` claims untouched open cycles (`claimSource: "AUTO"`); leaving `AUTO_CLAIM` reverts only `AUTO` rows and preserves `USER` progress.
- **`reconcile_statement_lines`**: Credits use positive USD `amount`; SHA-256 `lineFingerprint` dedupes re-runs idempotently.
- **`ingest_benefit_status`**: Single-`auditId` batch for cards + statuses + tracking modes + statement lines. Matches existing cards by `cardId`, `(catalogKey + lastFourDigits)`, exact `nickname`, or single copy without duplicating; isolates ambiguous items in `needsDisambiguation[]` without aborting valid updates. One `undo_audit_entry` reverts the entire batch.
- **`export_expiring_ics`**: RFC 5545 safe-by deadlines + 9 AM `VALARM`; 4d default buffer, 7d floor for slow-posting credits.
- **`undo_audit_entry`**: `listRecentLimit` inspects read-only; `auditId` restores `before` snapshot and appends a compensating row.
- **`search_opencard`**: `{ query, country?: 'us'|'ca' }` searches the public OpenCard DB (sends only the search text; 30 req/min limit). Results: `{ id, name, issuer, country, status, annualFee|null, alreadyInCatalog: cardCatalogKey|null, alreadyImported }`.
- **`import_card`**: `{ openCardId, addToWallet?, openedDate?, nickname?, playerLabel?, lastFourDigits?, allowDiscontinued?, idempotencyKey? }` imports the card into the ledger as `card:oc:<id>` and optionally adds it to the wallet in one undoable step (`auditId`). Returns `{ change: created|updated|unchanged, card, trackedBenefits[], skipped[], walletCard?, auditId }`. Errors: `ALREADY_IN_CATALOG` (curated card exists; message names its key), `NOT_FOUND`, `RATE_LIMITED`, `EXTERNAL_SERVICE_ERROR`, `VALIDATION_ERROR` (e.g. non-US/CA or non-active card).
- **`list_imported_cards`**: imported cards with `provenance` (CC BY 4.0 OpenCard DB), `trackedCount`, `skippedCount` (notes), `sourceUrl` (issuer page), `openCardUrl`, and `sources[]`.
- **`report_issue`**: Submits a user-reported `bug`, `missing_perk`, `wrong_benefit`, `feature_request`, or `other` issue (`title`, `description`, optional `cardSlug`, `benefitId`, `sourceContext`) and returns `{ url, repo, truncated }`, a prefilled GitHub new-issue link for the configured fork (`PERKS_ISSUE_REPO`, default `xeon22/perks-reminder`). It sends nothing itself and makes no network call; the user opens the link and submits. Rejects PII (emails, SSNs), 13-19 digit card numbers, and tokens/secrets; confirm the wording with the user first.

## Local CLI & `ledger.json` v2.0

Run `perks-reminder --help` for flags (`best`, `status`, `add`, `use`, `ingest`, `reconcile`, `undo`, `export`, `import`, `ics`, `mcp`, `catalog refresh`, `opencard search|import|list`, `report-issue`). Default ledger: `~/.perks-reminder/ledger.json` (`PERKS_REMINDER_LEDGER`).

`ledger.json` v2.0 (shared with Web `/api/ledger/{export,import}`) anchors cards on immutable `cardCatalogKey` (`card:...`) and standard statuses/tracking preferences on `(creditCardId, benefitCatalogKey)` (`benefit:...`) — never Postgres CUIDs — with a monotonic `revision` and a 500-entry local audit cap. Write to each local file from one process at a time.
