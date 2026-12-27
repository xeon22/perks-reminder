# OpenCard Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a user search OpenCard DB, import a card that is missing from the catalog into their own ledger (with source URLs), and add it to their wallet, via MCP tools, CLI, and a self-hosted local web UI shipped as a Kubernetes-ready image.

**Architecture:** Ledger schema 2.1 gains an optional `importedCards` array; a pure core function overlays those cards onto the static `CatalogIndex` so every existing service resolves `card:oc:*` keys. A pure mapper turns OpenCard JSON into an `ImportedCardRecord`; network access is an injected client implemented in `local-mcp`. MCP tools, CLI commands, and a Node `http` server with a Vite/React UI (`packages/perks-ui`) all call the same core services.

**Tech Stack:** TypeScript (ESM), Jest + ts-jest, zod, `@modelcontextprotocol/sdk`, esbuild, Node `http`; Vite + React + Vitest/Testing Library for the UI (dev-only); Docker, plain Kubernetes manifests.

**Spec:** `docs/superpowers/specs/2026-12-27-opencard-import-design.md`

All work happens on branch `custom` (already created from `main`). Never push without being asked.

## Global Constraints

- License header on every new source file (checked by `npm run check:legal`):
  `// SPDX-License-Identifier: AGPL-3.0-only` then
  `// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.`
- Imported keys are immutable: card `card:oc:<opencard-id>`, benefit `benefit:oc:<opencard-id>:<opencard-benefit-id>`. Never derived from names.
- `@perks-reminder/core` has no network code; the OpenCard client is injected.
- OpenCard requests send only `X-Client-Name: perks-reminder` and the search text or card id. Base URL override: `PERKS_OPENCARD_BASE_URL` (default `https://opencard-db.davidweng.workers.dev`).
- Only `country` `us|ca` and `status` `active` import; `discontinued` needs `allowDiscontinued`; `cn` is rejected.
- USD and CAD are never summed together. Existing curated cards are USD.
- Fail closed: auto-track a benefit only when exactly one amount, a known currency, and an unambiguous cadence are parsed; everything else is a note.
- Ledger stays `schemaVersion: '2.0'` until an import happens, then `'2.1'`. Old 2.0 files must load.
- All state-mutating MCP tools carry `destructiveHint: true` (0.5.5 convention); `search_opencard` and `list_imported_cards` are read-only.
- Loopback-only UI by default; non-loopback bind requires `--trust-proxy-auth`; `PERKS_UI_ALLOWED_HOSTS` lists accepted Host values; optional `PERKS_UI_TOKEN`. Container runs one replica, `Recreate`, non-root, read-only root filesystem, ledger at `/data/ledger.json`.
- No image is pushed anywhere; registry is decided later.
- `report_issue` makes no network call: it returns a prefilled GitHub issue URL for `xeon22/perks-reminder` (`PERKS_ISSUE_REPO` overrides).
- Version bump to `0.6.0` in root, `packages/core`, `packages/local-mcp`, `server.json`.
- Commit messages end with the repo's `Co-Authored-By` and `Claude-Session` trailer lines.
- Verification commands (run from repo root): `npm run typecheck`, `npm test`, `npm run check:legal`.

## Review Focus

1. **Hostile card data:** an OpenCard `official_url` / `image.url` with a `javascript:` or `data:` scheme, or HTML in `name`/`description`, must never become a clickable link or injected markup (Task 5 mapper drops non-`https` URLs; Task 11 UI renders text only).
2. **OpenCard unreachable, rate-limited (429), timing out, or returning malformed JSON:** a clear error, and the ledger is untouched (Tasks 6 and 7).
3. **Fee missing or `0` vs unknown:** a card with no published fee shows "Fee varies", never `$0`, and is not treated as a no-fee card (Tasks 5 and 8).
4. **Name collision with a curated card** (same issuer and name under different punctuation/case, e.g. `Chase Sapphire Preferred® Card`): refuse with the existing `cardCatalogKey` instead of creating a duplicate (Task 7).
5. **Ambiguous credit text** ("up to $300", "$10 monthly and $120 annually", "5% back", "$50 with $500 spend"): must be a note with a reason, never a guessed benefit (Task 5).
6. **UI and CLI write at the same time:** the second writer gets a stale-revision error, not a lost update (Task 7 service test via `runAtomicBatch`; Task 10 server test).

---

### Task 1: Remove hosted sync

**Files:**
- Modify: `packages/local-mcp/src/cli-runner.ts` (remove `auth` handler ~lines 640-930, ledger push/pull handlers ~1590-1690, their help text ~lines 312-322, and the `web-sync.js` import at line 60)
- Modify: `packages/local-mcp/src/web-sync.ts` (delete all but nothing needed; see step 3)
- Create: `packages/local-mcp/src/browser.ts`
- Delete: `packages/local-mcp/src/storage/credentials.ts` (only if unused after step 2), `packages/local-mcp/src/__tests__/auth-sync-ingest.test.ts`
- Modify: `packages/local-mcp/src/mcp-stdio.ts` (drop `readStoredCredentials` and `submitAgentIssue` imports; keep `report_issue` wiring for Task 2), `packages/local-mcp/src/__tests__/cli.test.ts`, `README.md`, `skills/perks-reminder/SKILL.md`, `skills/perks-reminder/references/workflows.md`, `skills/perks-reminder/references/tool-cheatsheet.md`

**Interfaces:**
- Produces: `packages/local-mcp/src/browser.ts` exporting `isSafeBrowserUrl(rawUrl: string): boolean` and `openUrlInBrowser(url: string, platform?: NodeJS.Platform): boolean` (moved unchanged from `web-sync.ts`).
- Leaves in place (still used by Task 2 until it removes them): `submitAgentIssue`. The catalog refresh against `https://www.perks-reminder.com/catalog.json` (`catalog-loader.ts`) is NOT sync and stays.

- [ ] **Step 1: Baseline.** Run `npm ci && npm run typecheck && npm test`. Expected: all pass (record the test count). If anything fails on a clean `custom`, stop and report.
- [ ] **Step 2: Write failing tests** in `packages/local-mcp/src/__tests__/cli.test.ts`: `'auth command is no longer available'` asserts `runCli(['auth','login'])` exits non-zero with "Unknown command"; `'help text has no auth or sync commands'` asserts the help output does not contain `auth login`, `sync`, or `/api/ledger`. Run: `npm test --workspace=perks-reminder -- cli.test` → FAIL.
- [ ] **Step 3: Create `browser.ts`** by moving `isSafeBrowserUrl` and `openUrlInBrowser` out of `web-sync.ts`; point their existing tests at the new file. Delete from `web-sync.ts` every export except `submitAgentIssue` and the helpers it needs.
- [ ] **Step 4: Remove the CLI `auth` command group and ledger push/pull handlers**, their help lines, and the `web-sync.js` imports they used; delete `auth-sync-ingest.test.ts` and the cases in `cli.test.ts` that exercised them. Delete `storage/credentials.ts` if `grep -rn "credentials" packages/local-mcp/src` shows no remaining user.
- [ ] **Step 5: Docs.** Remove login/sync/hosted-ledger text from `README.md` and the three skill files; grep `rg -n "auth login|ledger/import|ledger/export|sync push|sync pull" README.md skills docs server.json smithery.yaml` must return nothing.
- [ ] **Step 6: Verify** `npm run typecheck && npm test && npm run check:legal` pass.
- [ ] **Step 7: Commit** `git commit -m "Remove hosted sync and CLI auth"` (with trailers).

### Task 2: `report_issue` returns a prefilled GitHub issue URL

**Files:**
- Modify: `packages/core/src/services/issue-service.ts`, `packages/core/src/mcp/register-tools.ts` (the `report_issue` registration near line 1176), `packages/local-mcp/src/mcp-stdio.ts`, `packages/local-mcp/src/cli-runner.ts` (`report-issue` command ~line 1810 and help ~line 322)
- Modify: `packages/core/src/__tests__/issue-service.test.ts`, `packages/local-mcp/src/__tests__/report-issue.test.ts`
- Delete: `submitAgentIssue` and its leftovers from `packages/local-mcp/src/web-sync.ts`; delete `web-sync.ts` if empty
- Modify: skill docs mentioning `issueId`/`/api/agent/issues` (`SKILL.md`, `tool-cheatsheet.md`)

**Interfaces:**
- Produces in `issue-service.ts`:
  `buildGitHubIssueUrl(input: ValidatedAgentIssueInput, opts?: { repo?: string; maxUrlLength?: number }): { url: string; repo: string; truncated: boolean }`
  and `reportAgentIssue(rawInput: unknown, deps?: { repo?: string }): { url: string; repo: string; truncated: boolean }` (no longer async, no `submitIssue`, no actor).
- Default repo constant `DEFAULT_ISSUE_REPO = 'xeon22/perks-reminder'`; env `PERKS_ISSUE_REPO` read only in `local-mcp`, passed as `deps.repo`.
- Labels map: `bug→bug`, `missing_perk→catalog`, `wrong_benefit→catalog`, `feature_request→enhancement`, `other→(none)`.

- [ ] **Step 1: Failing tests** in `issue-service.test.ts`: (a) URL starts `https://github.com/xeon22/perks-reminder/issues/new?`, contains encoded `title=`, `labels=catalog` for `missing_perk`, and a body containing the description and `cardSlug` when given; (b) PII input (email, 16-digit number, token-like string) still throws `VALIDATION_ERROR` before building anything; (c) a 20,000-char description yields `truncated: true` and `url.length <= 7500` (default `maxUrlLength`); (d) `repo: 'me/fork'` changes the host path. Run `npm test --workspace=@perks-reminder/core -- issue-service` → FAIL.
- [ ] **Step 2: Implement** `buildGitHubIssueUrl` and the new `reportAgentIssue`; keep `parseAgentIssueInput` and `detectSensitiveData` untouched. Truncate the body (append `…[truncated]`) until the URL fits.
- [ ] **Step 3: Update `register-tools.ts`** `report_issue`: description now says it returns a prefilled GitHub issue link the user must open; output `{ url, repo, truncated }`; keep `destructiveHint` per the convention only if the existing contract test requires it, otherwise mark `readOnlyHint: true, openWorldHint: false` (it writes nothing). Update `mcp-contract.test.ts` expectations accordingly.
- [ ] **Step 4: CLI.** `report-issue` prints the URL (JSON mode: the object) and opens it via `openUrlInBrowser` unless `--no-open`; remove `--web`. Test in `report-issue.test.ts`: `--json --no-open` output equals `{url, repo, truncated}`, exit 0; no network access (assert global `fetch` is never called).
- [ ] **Step 5: Remove** `submitAgentIssue` and the credentials wiring from `mcp-stdio.ts`; update skill docs (replace `issueId` text with "share the returned link").
- [ ] **Step 6: Verify** typecheck, tests, legal. **Commit** `"report_issue: return prefilled GitHub issue link"`.

### Task 3: Ledger schema 2.1 and repository support

**Files:**
- Modify: `packages/core/src/repository/ledger-schema.ts`, `packages/core/src/repository/types.ts`, `packages/core/src/repository/in-memory-repository.ts`, `packages/core/src/repository/merge.ts` (preserve `importedCards`), `packages/local-mcp/src/storage/json-ledger-repository.ts`
- Create: `packages/core/src/catalog/imported-cards.ts` (types only in this task)
- Test: `packages/core/src/__tests__/imported-cards-ledger.test.ts`, `packages/local-mcp/src/__tests__/json-ledger-repository.test.ts`

**Interfaces:**
- Produces in `imported-cards.ts` (zod schema `ImportedCardRecordSchema` and `type ImportedCardRecord`), fields exactly as spec Design 1: `cardCatalogKey, name, issuer, country ('us'|'ca'), currency ('USD'|'CAD'), annualFee (number|null), network?, type?, segment?, imageUrl?, rewardsSummary?, benefits: ImportedBenefitDef[], notes: ImportedNote[], sourceUrl (string|null), openCardUrl, sources: string[], provenance, importedAt`.
  - `ImportedBenefitDef = { catalogKey, description, category, maxAmount, frequency ('MONTHLY'|'QUARTERLY'|'YEARLY'|'ONE_TIME'), cycleAlignment ('CARD_ANNIVERSARY'|'CALENDAR_FIXED'), fixedCycleStartMonth?, fixedCycleDurationMonths?, occurrencesInCycle? }`
  - `ImportedNote = { id, title, category, description }`
  - `provenance = { provider: 'opencard-db', openCardId, lastVerified, schemaVersion, retrievedAt, license: 'CC-BY-4.0', attribution, modifications }`
- Produces on `LedgerRepository`: `listImportedCards(): Promise<ImportedCardRecord[]>` and `upsertImportedCard(card: ImportedCardRecord, audit: AuditMeta, opts?: RepoMutationOptions): Promise<{ card: ImportedCardRecord; change: 'created' | 'updated' | 'unchanged'; auditId: string; revision: number }>`. The upsert is audited and undoable (`undo_audit_entry` removes the record, or restores the previous one).
- `LedgerDocumentV2Schema.schemaVersion` accepts `'2.0' | '2.1'`; `importedCards` is `.optional()`; `createEmptyLedgerDocumentV2` still emits `'2.0'`.

- [ ] **Step 1: Failing tests.** `'loads a 2.0 ledger with no importedCards'`; `'upsertImportedCard bumps schemaVersion to 2.1 and persists'` (JSON repo, temp dir, reload from disk); `'upsert is unchanged when lastVerified is not newer'`; `'undo restores previous state'`; `'a 2.1 ledger round-trips through merge/import unchanged'`; `'rejects importedCards with a non-https sourceUrl'`.
- [ ] **Step 2: Run** `npm test --workspace=@perks-reminder/core -- imported-cards-ledger` → FAIL.
- [ ] **Step 3: Implement** schema, interface methods, in-memory and JSON implementations (JSON repo writes inside its existing `withWriteTransaction` and audit path; set `schemaVersion: '2.1'` on first write).
- [ ] **Step 4: Verify** both packages' tests. **Commit** `"Ledger 2.1: importedCards storage"`.

### Task 4: Catalog overlay and wiring

**Files:**
- Modify: `packages/core/src/catalog/imported-cards.ts`, `packages/core/src/index.ts` (export), `packages/local-mcp/src/mcp-stdio.ts` (`createLiveCatalogSupplier` consumers), `packages/local-mcp/src/cli-runner.ts` (every place that calls `loadCatalog`/`getCatalog` for card operations)
- Test: `packages/core/src/__tests__/imported-cards-overlay.test.ts`, `packages/local-mcp/src/__tests__/wave1-local-regressions.test.ts` (add one case)

**Interfaces:**
- Produces: `withImportedCards(base: CatalogIndex, imported: readonly ImportedCardRecord[]): CatalogIndex` — returns `base` itself when `imported` is empty; otherwise a new index (via `createCatalogIndex(cards, usageWays, version, retired, transitions)` with imported cards converted to `StaticPredefinedCard`: `catalogKey`, `name`, `issuer`, `annualFee ?? 0`, `imageUrl`, benefits with `percentage: 100`, `parentCatalogKey`, `maxAmount`, `frequency`, `cycleAlignment`). Overlay must not run `validateStaticCatalog` (AMEX registry invariants stay untouched).
- Produces in `local-mcp`: `createCatalogSupplier(repo: JsonLedgerRepository, base: () => CatalogIndex): () => Promise<CatalogIndex>` that caches the overlay per ledger revision. Because `register-tools` takes a sync `getCatalog`, add `refreshCatalog(): Promise<void>` that tools call at the start of a request (see step 4).
- `list_catalog` output marks overlay cards with `source: 'imported'` (curated: `'catalog'`).

- [ ] **Step 1: Failing tests.** `'overlay returns the same index when empty'`; `'overlay resolves card:oc key through findCardByKey and shorthand search'`; `'imported benefit statuses materialize via ensureCyclesMaterialized'`; `'curated keys and AMEX registry counts are unchanged (12 products, 56 benefits, 47 writable destinations)'`; `'add_cards with an imported key succeeds'` (local-mcp e2e style from `mcp-stdio.e2e.test.ts`).
- [ ] **Step 2: Run → FAIL. Implement** `withImportedCards` and the supplier; thread the overlaid catalog into `register-tools` deps (`getCatalog`) and CLI card commands.
- [ ] **Step 3: Verify** full suite. **Commit** `"Overlay imported cards onto the catalog"`.

### Task 5: OpenCard mapper (pure)

**Files:**
- Create: `packages/core/src/opencard/types.ts` (zod `OpenCardCardSchema` for only the fields used), `packages/core/src/opencard/mapper.ts`, `packages/core/src/opencard/index.ts`; export from `packages/core/src/index.ts`
- Test: `packages/core/src/__tests__/opencard-mapper.test.ts`; fixtures in `packages/core/src/__tests__/fixtures/opencard/` (JSON copied from real OpenCard records: `us-chase-sapphire-preferred.json`, plus a card with a clean `credit` benefit, a CA card, a discontinued card, and a no-fee-published card)

**Interfaces:**
- Produces: `mapOpenCardToImportedCard(raw: unknown, ctx: { baseUrl: string; now: Date; allowDiscontinued?: boolean }): { card: ImportedCardRecord; skipped: { id: string; title: string; reason: string }[] }`; throws `PerksCoreError(VALIDATION_ERROR, …)` for `cn`, non-active without `allowDiscontinued`, or schema failure.
- `parseCreditBenefit(text: { title: string; description: string; details?: unknown }, cardCurrency: 'USD' | 'CAD'): { ok: true; benefit: Omit<ImportedBenefitDef,'catalogKey'> } | { ok: false; reason: string }`.
- URL rule: `sourceUrl`, `imageUrl`, `sources[]` keep only `https:` URLs; others become `null`/dropped. `openCardUrl = ${baseUrl}/v1/cards/${id}`.

- [ ] **Step 1: Failing tests (names + assertions).**
  - `'maps Sapphire Preferred: key card:oc:us-chase-sapphire-preferred, USD, fee 95, sourceUrl is the official_url, no tracked benefits, insurance entries become notes'`
  - `'maps a CA card to CAD'`; `'cn is rejected'`; `'discontinued rejected unless allowDiscontinued'`
  - `'missing annual_fee → annualFee null'` and `'annual_fee 0 → annualFee 0'` (not conflated)
  - `'javascript: and data: URLs are dropped'`
  - `parseCreditBenefit`: `"$300 annual travel credit"` → `YEARLY, 300`; `"$10 monthly dining credit"` → `MONTHLY, 10`; `"$50 semi-annual hotel credit"` → ok with `maxAmount 50` and `occurrencesInCycle 2` per year; fail-closed reasons for `"up to $300"`, `"$10 monthly and $120 annually"`, `"5% back"`, `"$50 with $500 spend"`, `"credit worth CA$100 yearly"` on a USD card (currency mismatch), and no amount.
  - `'benefit keys are benefit:oc:<card>:<benefit-id> and never positional'`
- [ ] **Step 2: Run → FAIL. Implement** with regex-based parsing; unit-test table-driven.
- [ ] **Step 3: Verify. Commit** `"OpenCard mapper"`.

### Task 6: OpenCard HTTP client (`local-mcp`)

**Files:**
- Create: `packages/local-mcp/src/opencard/client.ts`
- Test: `packages/local-mcp/src/__tests__/opencard-client.test.ts` (fake `fetch` injected; no network)

**Interfaces:**
- Produces: `interface OpenCardClient { search(query: string, opts?: { country?: 'us'|'ca' }): Promise<OpenCardSearchHit[]>; getCard(id: string): Promise<unknown> }`; `OpenCardSearchHit = { id, name, issuer, country, status, annualFee: number|null }`; `createOpenCardClient(opts?: { baseUrl?: string; fetch?: typeof fetch; timeoutMs?: number; cacheTtlMs?: number }): OpenCardClient` (defaults: env `PERKS_OPENCARD_BASE_URL`, 10s, 5 min). Errors: `PerksCoreError` with codes `NOT_FOUND` (404), `RATE_LIMITED`-style message including `Retry-After` for 429, `EXTERNAL_UNAVAILABLE`-style message for timeout/5xx/network (use existing error codes; add one only if none fits).
- Request contract: `GET {base}/v1/search?q=<encoded>` and `GET {base}/v1/cards/<encoded id>`, header `X-Client-Name: perks-reminder`, nothing else identifying.

- [ ] **Step 1: Failing tests:** header sent exactly; query with spaces/unicode/`&` is percent-encoded; empty/whitespace query rejected before any request; second identical call within TTL hits cache (fetch called once); 429 → error mentioning retry seconds; one retry on 5xx then error; timeout via aborted fetch → clear error; malformed JSON → validation error; card id with `/` or `..` rejected.
- [ ] **Step 2: Run → FAIL. Implement. Verify. Commit** `"OpenCard HTTP client"`.

### Task 7: Import, search, and list services

**Files:**
- Create: `packages/core/src/services/opencard-service.ts`; export from `packages/core/src/index.ts`
- Test: `packages/core/src/__tests__/opencard-service.test.ts` (in-memory repo + fake client)

**Interfaces:**
- Consumes: `OpenCardClient` shape (declare a structural `OpenCardPort` in core: `{ search(...); getCard(...) }`), `mapOpenCardToImportedCard`, `LedgerRepository.upsertImportedCard`, `addCards`, `withImportedCards`.
- Produces:
  - `searchOpenCard(repo, catalog, port, input: { query: string; country?: 'us'|'ca' }): Promise<{ results: (OpenCardSearchHit & { alreadyInCatalog: string | null; alreadyImported: boolean })[] }>` (`alreadyInCatalog` holds the curated `cardCatalogKey`).
  - `importOpenCardCard(repo, catalog, port, input: { openCardId: string; addToWallet?: boolean; openedDate?: string; nickname?: string; playerLabel?: string; lastFourDigits?: string; allowDiscontinued?: boolean; audit: AuditMeta; now: Date }): Promise<{ change: 'created'|'updated'|'unchanged'; card: ImportedCardRecord; trackedBenefits: …; skipped: …; walletCard?: CardRecord }>`; error code for curated duplicates: `PerksErrorCode.CONFLICT` (add if absent) with message containing `ALREADY_IN_CATALOG` and the existing key.
  - `listImportedCards(repo): Promise<{ cards: (ImportedCardRecord & { trackedCount: number; skippedCount: number })[] }>` (`skippedCount` = notes length).
- Duplicate rule: normalized `issuer + name` (lowercase, strip `®™℠`, punctuation, trailing "card") equal to any curated card, or alias hit via existing `catalog-alias-search` helpers.
- Writes use `repo.runAtomicBatch` so import + add-to-wallet are one revision; reimport updates only when `provenance.lastVerified` is newer, preserves existing benefit `catalogKey`s, and never removes a benefit definition that already has a status (keep it, mark removed notes only).

- [ ] **Step 1: Failing tests:** import creates record + `change:'created'`; import with `addToWallet` creates wallet card in the same revision (assert single revision bump) and `get_wallet_summary` shows it; reimport same data → `unchanged`; reimport newer `last_verified` with a changed fee → `updated`, key and user statuses preserved; curated duplicate (`Chase Sapphire Preferred® Card`) → conflict naming `card:chase-sapphire-preferred` (use the real curated key from `static-catalog.ts`); port throws → no revision change; `cn` rejected; stale revision (second writer using an old `expectedRevision`) rejected via `runAtomicBatch`; `searchOpenCard` flags `alreadyImported` after an import.
- [ ] **Step 2: Run → FAIL. Implement. Verify. Commit** `"OpenCard import, search, and list services"`.

### Task 8: Currency-aware wallet summary

**Files:**
- Modify: `packages/core/src/services/wallet-summary-service.ts` and any ROI/fee total code it calls (`rg -n "annualFee|totalFees" packages/core/src/services packages/core/src/cycles`)
- Test: `packages/core/src/__tests__/wallet-currency.test.ts`

**Interfaces:**
- Consumes: `ImportedCardRecord.currency` through the overlaid catalog; curated cards are `USD`.
- Produces: each `WalletSummaryCard` gains `currency: 'USD'|'CAD'` and `annualFeeKnown: boolean`; fee/value totals become `totalsByCurrency: Record<'USD'|'CAD', { annualFees: number; … }>` while keeping the existing single-currency fields populated for USD so current consumers do not break.

- [ ] **Step 1: Failing tests:** a USD card + a CAD card never share a total; unknown fee excluded from fee sums and flagged `annualFeeKnown:false`; wallet with only curated cards produces identical output to before (snapshot of existing fixture).
- [ ] **Step 2: Run → FAIL. Implement. Verify full suite. Commit** `"Currency-aware wallet totals"`.

### Task 9: MCP tools, CLI commands, skill docs

**Files:**
- Modify: `packages/core/src/mcp/register-tools.ts` (tool list at lines 54-69 and registrations), `packages/core/src/__tests__/mcp-contract.test.ts`, `packages/local-mcp/src/mcp-stdio.ts` (inject client), `packages/local-mcp/src/cli-runner.ts`, `packages/local-mcp/src/__tests__/mcp-stdio.e2e.test.ts`, `packages/local-mcp/src/__tests__/cli.test.ts`, `skills/perks-reminder/SKILL.md`, `skills/perks-reminder/references/tool-cheatsheet.md`, `skills/perks-reminder/references/workflows.md`
- Modify: the unknown-key error text in `packages/core/src/services/card-service.ts:204` to also say `or search_opencard to import a missing card`.

**Interfaces:**
- Tools (register order after `report_issue`): `search_opencard` (read-only, `openWorldHint: true`), `import_card` (`destructiveHint: true`, `openWorldHint: true`), `list_imported_cards` (read-only). Input/outputs exactly the Task 7 signatures; `register-tools` deps gain `openCard?: OpenCardPort` — when absent the tools return a clear "not available" error (keeps core usable without network).
- CLI: `perks-reminder opencard search <query> [--country us|ca] [--json]`, `opencard import <openCardId> [--add] [--opened YYYY-MM-DD] [--nickname N] [--last4 D] [--player P] [--allow-discontinued] [--json]`, `opencard list [--json]`.

- [ ] **Step 1: Failing tests:** contract test lists 3 new tools with the annotations above; e2e (fake port) `search_opencard → import_card(addToWallet) → get_wallet_summary → undo_audit_entry` leaves the ledger as before; CLI `opencard import` with `--json` returns the service result; CLI search without a query exits non-zero.
- [ ] **Step 2: Run → FAIL. Implement. Update skill docs:** on `Unknown cardCatalogKey`, run `search_opencard`, confirm the match with the user, then `import_card`; agents should cite and use `sourceUrl` from `list_imported_cards` to verify details before proposing catalog changes.
- [ ] **Step 3: Verify. Commit** `"Add search_opencard, import_card, list_imported_cards and CLI"`.

### Task 10: UI server and `ui` command

**Files:**
- Create: `packages/local-mcp/src/ui/server.ts`, `packages/local-mcp/src/ui/handlers.ts`, `packages/local-mcp/src/ui/security.ts`
- Modify: `packages/local-mcp/src/cli-runner.ts` (add `ui` command), `packages/local-mcp/src/index.ts` (export `startUiServer`)
- Test: `packages/local-mcp/src/__tests__/ui-server.test.ts`

**Interfaces:**
- Produces: `startUiServer(opts: { repo: JsonLedgerRepository; getCatalog: () => Promise<CatalogIndex>; port?: number; host?: string; staticDir?: string; token?: string; trustProxyAuth?: boolean; allowedHosts?: string[]; openCard: OpenCardPort }): Promise<{ url: string; port: number; close(): Promise<void> }>`.
- Routes (JSON, all under `/api`, require token/Host checks except `/healthz`): `GET /healthz` → `{status:'ok'}`; `GET /api/opencard/search?q=&country=`; `POST /api/opencard/import` body = Task 7 input; `GET /api/imported`; `GET /api/wallet` (wallet summary). Static files from `staticDir` with SPA fallback to `index.html`. Errors map `PerksCoreError` codes to 400/404/409/502.
- Security (`security.ts`): `checkRequest(req, cfg): { ok: true } | { ok: false; status: number }` implementing: loopback bind requires `Host` to equal `127.0.0.1:<port>` or `localhost:<port>` and a matching per-run token (`X-Perks-Token` header; first page load via `?t=` sets it); non-loopback bind requires `trustProxyAuth` or startup throws; `allowedHosts` replaces the loopback Host check; cross-origin `Origin` rejected on non-GET; response headers `Content-Security-Policy: default-src 'self'; img-src 'self' https:; style-src 'self' 'unsafe-inline'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`; no CORS headers.
- CLI: `perks-reminder ui [--port N] [--host H] [--trust-proxy-auth] [--no-open]`; default host `127.0.0.1`, random free port; prints the URL (with `?t=`) and opens it with `openUrlInBrowser` unless `--no-open`. Env: `PERKS_UI_ALLOWED_HOSTS` (comma list), `PERKS_UI_TOKEN`.

- [ ] **Step 1: Failing tests** (real server on an ephemeral port, fake OpenCard port, temp ledger): `/healthz` 200 without a token; `/api/imported` without token 401; wrong `Host` (`evil.example`) 403; cross-origin POST 403; `--host 0.0.0.0` without `trustProxyAuth` rejects at startup; with `trustProxyAuth` and `allowedHosts:['perks.example']` a request with that Host and no token succeeds; search/import/list happy path updates the ledger; a second import with a stale `expectedRevision` returns 409; response carries the CSP header; path traversal (`/../../etc/passwd`) returns 404.
- [ ] **Step 2: Run → FAIL. Implement** with Node `http` only. **Verify. Commit** `"Local UI server and ui command"`.

### Task 11: `perks-ui` React app

**Files:**
- Create: `packages/perks-ui/package.json` (private, `"name": "@perks-reminder/ui"`), `vite.config.ts`, `tsconfig.json`, `index.html`, `src/main.tsx`, `src/App.tsx`, `src/api.ts`, `src/components/{SearchBox,ResultCard,CardImageWell,PreviewDialog,ImportedList,Footer}.tsx`, `src/styles.css`, `src/__tests__/*.test.tsx`
- Modify: root `package.json` (`build` runs core → perks-ui → local-mcp; add the workspace scripts `typecheck`/`test` for perks-ui), `packages/local-mcp/package.json` (`build` copies `../perks-ui/dist` to `dist/ui` after esbuild; `files` already ships `dist`), `scripts/check-license-headers.ts` includes `packages/perks-ui/src` if it has an explicit root list

**Interfaces:**
- Consumes: Task 10 routes via `src/api.ts` (`searchCards(q, country?)`, `importCard(input)`, `listImported()`, `getWallet()`); the token is read from `?t=` once, kept in `sessionStorage`, and sent as `X-Perks-Token`.
- Design tokens in `styles.css` (from the original UI at commit `b0b1bcd`): neutrals `#f7f6f3 #f1f0ec #e6e5e0 #d5d3cc #9b9994 #6b6964 #55534e #37352f #262626 #1f1f1f #191919`; brand `#0075de`; success green `#0f7b4c`; hairline `rgba(55,53,47,.09)` (dark `rgba(255,255,255,.09)`); radius 10px; dark theme via `prefers-color-scheme`; font stack Inter/system with `font-variant-numeric: tabular-nums`; inline SVG icons (no icon dependency).
- Screens: Search (input, country filter, result cards with matched-field chips Name/Issuer/Benefit, badges "In catalog" / "Imported"), Preview dialog (mapped fee, tracked benefits, skipped benefits with reasons, source links), Add form (collapsible details: nickname, last 4/5 digits, opened month and year, "add to wallet" checkbox), Imported list (fee, `sourceUrl`, `lastVerified`), footer with CC BY 4.0 attribution and modification notice.

- [ ] **Step 1: Scaffold** the workspace and make `npm run build` produce `packages/perks-ui/dist/index.html`; confirm the local-mcp build copies it to `dist/ui`.
- [ ] **Step 2: Failing component tests (Vitest + Testing Library, `fetch` mocked):** searching renders results with "In catalog"/"Imported" badges; a card whose `name` is `<img src=x onerror=alert(1)>` renders as text (no `img` element); links render only for `https:` URLs; "Fee varies" shows when `annualFee` is null and `$0` never does; submitting the Add form posts the expected body and refreshes the Imported list; a 409 shows a "ledger changed, retry" message; a 502 shows a readable "OpenCard unavailable" message; footer contains `CC BY 4.0`.
- [ ] **Step 3: Implement** components. Keyboard operable, labelled inputs, visible focus ring.
- [ ] **Step 4: Verify** `npm run build && npm run typecheck && npm test`; manually run `node packages/local-mcp/dist/cli.js ui --no-open` with a temp ledger and exercise search/import in a browser (report what you saw; if no browser is available, say so).
- [ ] **Step 5: Commit** `"Add perks-ui web app"`.

### Task 12: Container image and Kubernetes manifests

**Files:**
- Modify: `Dockerfile`
- Create: `.dockerignore`, `deploy/kubernetes/{deployment.yaml,service.yaml,pvc.yaml,secret.example.yaml,networkpolicy.example.yaml,ingress.example.yaml,README.md}`, `.github/workflows/image.yml`
- Test: `scripts/check-container.sh` (smoke test script run by CI and locally)

**Interfaces:**
- Image: multi-stage `node:22-slim`; build stage `npm ci && npm run build`; runtime stage copies only `packages/*/dist`, production `node_modules`, `package.json` files; `USER node`; `EXPOSE 8080`; `ENTRYPOINT ["node","/app/packages/local-mcp/dist/cli.js"]`, default `CMD ["ui","--host","0.0.0.0","--port","8080","--trust-proxy-auth","--no-open","--ledger","/data/ledger.json"]`. The stdio MCP remains available by overriding `CMD` with `["mcp"]`.
- Manifests: Deployment `replicas: 1`, `strategy: Recreate`, `securityContext` (runAsNonRoot, `readOnlyRootFilesystem: true`, drop ALL, seccomp RuntimeDefault), `/data` PVC mount plus an `emptyDir` for `/tmp`, liveness/readiness on `GET /healthz`, resource requests/limits, env `PERKS_UI_ALLOWED_HOSTS` and optional `PERKS_UI_TOKEN` from a Secret; Service on 8080; NetworkPolicy example allowing ingress only from the ingress controller namespace and egress to DNS and HTTPS.
- CI workflow builds the image on pushes to `custom` and runs the smoke test; it has no registry login and no push step (comment states the registry is TBD).
- `scripts/check-container.sh`: build the image, run it with a temp volume, assert `/healthz` is 200, assert a request with a wrong Host is 403, assert `id -u` in the container is non-zero, assert the ledger file persists after container restart on the same volume.

- [ ] **Step 1: Write `check-container.sh`** with the assertions above and run it first (fails: no UI image yet).
- [ ] **Step 2: Implement** Dockerfile and `.dockerignore`; run `bash scripts/check-container.sh` → PASS. If Docker is unavailable locally, say so and rely on CI; do not claim it passed.
- [ ] **Step 3: Add manifests and README;** validate with `kubectl apply --dry-run=client -f deploy/kubernetes/` when `kubectl` exists (otherwise state it was skipped).
- [ ] **Step 4: Add the workflow.** **Commit** `"Container image and Kubernetes manifests"`.

### Task 13: Docs, attribution, and version

**Files:**
- Modify: `README.md`, `ATTRIBUTION.md`, `CONTRIBUTING.md` (mention imported cards are not a catalog substitute and point at the catalog issue template), root `package.json`, `packages/core/package.json`, `packages/local-mcp/package.json`, `server.json`, `packages/local-mcp/README.md`
- Create: `CHANGELOG.md` entry if the repo keeps one (`ls CHANGELOG.md`), else a "0.6.0" section in `README.md`

**Interfaces:** none (documentation and metadata).

- [ ] **Step 1: Version bump** to `0.6.0` everywhere listed and update `packages/local-mcp/package.json` `devDependencies["@perks-reminder/core"]` to `^0.6.0`; `npm install` to refresh `package-lock.json`.
- [ ] **Step 2: Docs.** Document: the three tools and CLI, the `ui` command, container usage and env vars, ledger 2.1, the hosted-sync removal as a breaking change, the `report_issue` change, and OpenCard attribution (CC BY 4.0 data, MIT code, modifications: fields mapped, benefits parsed).
- [ ] **Step 3: Final verification:** `npm ci && npm run build && npm run typecheck && npm test && npm run check:legal`; test count must be at least the baseline from Task 1 minus deleted sync tests, plus all new tests. Report real output.
- [ ] **Step 4: Commit** `"Document OpenCard import and release 0.6.0"`.

---

## Self-Review

- **Spec coverage:** Design 1 → Task 3; 2 → Task 4; 3 → Task 6; 4 and 5 → Tasks 5 and 7; 6, 7 → Task 9; 8 → Tasks 10 and 11; 9 → Task 8; 10 (sync removal, `report_issue`) → Tasks 1 and 2; 11 → Task 12; Testing → each task; Rollout → Task 13. The optional shared token and NetworkPolicy example are covered in Tasks 10 and 12.
- **Type consistency:** `ImportedCardRecord`, `ImportedBenefitDef`, `OpenCardPort`, `OpenCardClient`, `importOpenCardCard`, `searchOpenCard`, `listImportedCards`, `withImportedCards`, `startUiServer` are defined once (Tasks 3-7, 10) and only referenced afterward.
- **Known unknowns the implementer must resolve by reading code:** exact CLI handler line ranges (they shift after Task 1), whether an existing `PerksErrorCode` fits rate-limit/unavailable/conflict (add minimal new codes if not), and the exact shape of `CatalogIndex` lookup methods used by `add_cards` shorthand resolution (Task 4's test covers it).
- **Out of scope here:** HTTP MCP transport, pushing the image, GitOps wiring, `../cc-tracker`, the catalog freshness fetch from `perks-reminder.com`.
