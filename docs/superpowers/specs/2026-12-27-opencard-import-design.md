# OpenCard import: add cards that are not in the catalog

Status: DRAFT, awaiting approval. Size: project.

## Intent and why

Perks Reminder only tracks cards that exist in the static catalog
(`packages/core/src/catalog/static-catalog.ts`). `add_cards` rejects any
unknown `cardCatalogKey`, and adding a card needs a catalog PR. The old Next.js
web UI was removed in `8495205`, so there is no UI path either.

Goal: a user (or agent) can look up any US/CA card in
[OpenCard DB](https://github.com/thedavidweng/opencard-db), import it into
their own ledger, and start tracking it immediately. Each imported card keeps a
URL to the issuer's page so an agent can later backfill specifics and propose a
proper catalog entry.

## Goals

1. Core service that searches OpenCard DB and imports one card into the ledger
   (definition + provenance + source URLs), optionally adding it to the wallet
   in the same atomic write.
2. MCP tools: `search_opencard`, `import_card`, `list_imported_cards`.
3. CLI: `perks-reminder opencard search|import|list` and `perks-reminder ui`.
4. A small self-hosted local web UI (Vite + React, built to static assets,
   served by a loopback-only Node server) with search, preview, and an
   "Add card" button, plus a read-only list of imported cards.
5. Imported cards work with existing tools (`add_cards`, `get_wallet_summary`,
   `update_card`, `manage_custom_benefit`, reconcile, ICS) by their key.
6. Every imported card stores `sourceUrl` (issuer `official_url`),
   `openCardUrl`, and OpenCard's own `sources[]`.

## Non-goals

- Editing or deleting the static catalog at runtime; no catalog PR generation.
- Parsing every free-text OpenCard benefit. Only cleanly parseable recurring
  credits become tracked benefits (see Mapping); the rest are notes.
- China (`cn`) cards, currency conversion, or cross-currency totals.
- A full wallet-management UI. The UI covers search/import/list only.
- Bundling or mirroring OpenCard data or issuer card art. Image URLs are
  stored and hot-linked by the UI only, never copied.
- Anything in the hosted dashboard, and `../cc-tracker`.
- Keeping or extending hosted sync (removed; see Design 10). Reviving the old
  Next.js stack (Next, Prisma, NextAuth, Postgres) or its code beyond visual
  reference.

## Anti-goals (a failure even if it technically works)

- Silently wrong money: guessing a credit amount or cadence, or summing USD and
  CAD into one total.
- Sending the user's wallet, ledger, or identity to OpenCard. Only the search
  text or card id leaves the machine.
- A UI reachable from other machines or from a hostile web page.
- Breaking existing ledgers or undo.

## Constraints

- Local-first: ledger stays a JSON file written through `runAtomicBatch`;
  every write is audited and undoable.
- `@perks-reminder/core` stays runtime-agnostic: network access is injected
  (`fetch`-like dependency), not imported. HTTP lives in `local-mcp`.
- Catalog keys are immutable. Imported keys: `card:oc:<opencard-id>` and
  `benefit:oc:<opencard-id>:<opencard-benefit-id>`. Never derive from names.
- OpenCard official instance: requires `X-Client-Name` (or User-Agent), 30
  req/min and 500/day per IP, best effort. Use a generic client name
  (`perks-reminder`), no user details. Base URL configurable
  (`PERKS_OPENCARD_BASE_URL`) for self-hosted instances.
- Data license CC BY 4.0: store attribution and a modification notice with
  every imported card; show it in the UI.
- AGPL-3.0 license headers (`scripts/check-license-headers.ts`); tests required.
- UI toolchain is dev-only: no new runtime dependencies in `local-mcp` for the
  server (Node `http`); Vite/React only at build time.

## Approaches considered

Storage:

- **A. Ledger-local imported cards (chosen by you).** Definitions live in the
  ledger; catalog stays curated. Works offline after import, no PR needed, undo
  works. Cost: ledger schema bump and a catalog overlay.
- B. Runtime catalog overlay file outside the ledger. Rejected: splits state
  across two files and breaks undo/export.
- C. Generate catalog PRs. Rejected as the primary path (not usable instantly);
  the stored URLs support it as a later agent workflow.

UI:

- 1. Dependency-free Node server + plain JS page. Smallest.
- **2. Vite/React built into `local-mcp` (chosen by you).** Room to grow,
  build step and dev dependencies accepted.
- 3. UI served from the stdio MCP process. Rejected: forces HTTP transport onto
  a stdio-only server.

## Design

### 1. Ledger schema 2.1

Add optional `importedCards: ImportedCardRecord[]` to `LedgerDocumentV2`
(`ledger-schema.ts`); `schemaVersion` becomes `'2.0' | '2.1'`, with 2.0 files
loading as `importedCards: []`. The field is written only once a card is
imported, so users who never import stay on 2.0.

```ts
ImportedCardRecord = {
  cardCatalogKey: string          // 'card:oc:us-chase-sapphire-preferred'
  name, issuer: string
  country: 'us' | 'ca'
  currency: 'USD' | 'CAD'
  annualFee: number | null        // null = fee not published
  network?: string, type?: string, segment?: string
  imageUrl?: string               // hot-linked, never copied
  rewardsSummary?: string         // short, derived from rewards{}
  benefits: ImportedBenefitDef[]  // trackable credits (see Mapping)
  notes: { id, title, category, description }[]  // everything not tracked
  sourceUrl: string | null        // issuer official_url (backfill target)
  openCardUrl: string             // {base}/v1/cards/{id}
  sources: string[]               // OpenCard sources[]
  provenance: {
    provider: 'opencard-db', openCardId: string, lastVerified: string,
    schemaVersion: string, retrievedAt: string, license: 'CC-BY-4.0',
    attribution: string, modifications: string
  }
  importedAt: string
}
```

Ledger `CardRecord` is unchanged: it keeps `cardCatalogKey` pointing at
`card:oc:...`. `annualFeeAmount` is set from the imported fee; currency comes
from the definition.

### 2. Catalog overlay

Add a function in core that returns a `CatalogIndex` built from the static
catalog plus `importedCards` from the current ledger, so `add_cards`,
`get_wallet_summary`, `list_catalog` (flag `source: 'imported'`),
`recommend_best_card`, ICS, and reconcile all resolve imported keys. The
static catalog remains the single authority for curated keys; an import is
rejected if its key or its (issuer, name) matches a curated card (see
Duplicates). Exact wiring into `getCatalog()` / `catalog-index.ts` is for the
builder; the invariant is that static projection code is not forked.

### 3. OpenCard client (`local-mcp`)

`opencard-client.ts`: `search(q, {country?})` → `GET /v1/search`,
`getCard(id)` → `GET /v1/cards/{id}`. Sends `X-Client-Name: perks-reminder`.
Timeout, one retry on 5xx, honors `Retry-After` on 429 and surfaces a clear
error. In-memory cache (5 min, matching `Cache-Control`). Response validated
with zod against the subset of fields we use; unknown fields ignored. The
client is injected into core services as `{ search, getCard }`, so tests use
fakes and core has no network code.

### 4. Mapping (OpenCard card → ImportedCardRecord)

- Only `country` `us|ca` and `status` `active` import by default;
  `discontinued` cards import only with an explicit `allowDiscontinued`
  because grandfathered cardholders exist (OpenCard keeps them in scope).
  `cn` is rejected with a clear message.
- Currency from country (US→USD, CA→CAD; OpenCard already enforces this).
- Fee: `annual_fee.amount`; missing → `null` and "Fee varies" in the UI.
- Benefits: only entries with `category: 'credit'` whose text yields exactly
  one amount, an explicit currency or card currency, and an unambiguous
  cadence (monthly, quarterly, semi-annual, annual) become tracked benefits
  (`maxAmount`, `frequency`, `cycleAlignment` defaulting to `CARD_ANNIVERSARY`
  unless the text states a calendar window). Spend conditions, percentages,
  or anything ambiguous stays a note. The import result lists
  `trackedBenefits[]` and `skipped[{id, reason}]` so the user/agent knows what
  to add by hand with `manage_custom_benefit`.
- Never guess; fail closed.

### 5. Duplicates and identity

- If the OpenCard card matches a curated card (normalized issuer+name or an
  alias list in core), `import_card` returns `ALREADY_IN_CATALOG` with the
  existing `cardCatalogKey` and does not import.
- Re-importing the same OpenCard id is idempotent: refresh the definition only
  if `last_verified` is newer, keep the key, preserve user data and benefit
  ids; report `unchanged | updated`.
- Updates must never delete benefit definitions that already have statuses.

### 6. MCP tools (register in `register-tools.ts`, add to contract list)

- `search_opencard({ query, country? })` read-only, `openWorldHint: true`.
  Returns id, name, issuer, country, fee, status, `alreadyInCatalog`,
  `alreadyImported`.
- `import_card({ openCardId, addToWallet?, openedDate?, nickname?, playerLabel?,
  lastFourDigits?, allowDiscontinued? })` writes; `destructiveHint: true`
  (consistent with 0.5.5, tools that mutate state). When `addToWallet` is true
  it also adds the card in the same atomic batch. Returns the stored record,
  tracked/skipped benefits, and the source URLs.
- `list_imported_cards()` read-only. Returns each card with `sourceUrl`,
  `openCardUrl`, `lastVerified`, tracked and skipped counts, so an agent can
  iterate and backfill.
- Update `skills/perks-reminder` (SKILL.md and tool cheatsheet): when
  `add_cards` fails with `Unknown cardCatalogKey`, search OpenCard, confirm
  with the user, then import. Instruct agents to use `sourceUrl` to verify
  details before proposing catalog changes, and to cite it.
- Existing `add_cards` with a `card:oc:` key works once imported; its error
  message for unknown keys now mentions `search_opencard`.

### 7. CLI

`perks-reminder opencard search <query>`, `opencard import <id>
[--add --opened YYYY-MM-DD ...]`, `opencard list`, and `perks-reminder ui
[--port N] [--no-open]`, in `cli-runner.ts` using the existing JSON/exit-code
conventions.

### 8. Local UI (`packages/perks-ui`, built into `local-mcp`)

- New workspace package with Vite + React + TypeScript, no CSS framework
  beyond small CSS. `npm run build` emits static files into
  `packages/local-mcp/dist/ui/`, shipped in the npm package.
- `perks-reminder ui` starts a Node `http` server on `127.0.0.1` (random free
  port unless `--port`), prints and opens `http://127.0.0.1:<port>/?t=<token>`
  with a random per-run token stored in memory and sent as a header after
  first load. Rejects requests whose `Host` is not the loopback host:port
  (DNS rebinding), whose `Origin` differs, or lacking the token. Strict CSP;
  images allowed from `https:` only. No CORS headers.
- Thin JSON API (`/api/opencard/search`, `/api/opencard/import`,
  `/api/imported`, `/api/wallet`) calling the same core services and
  repository as MCP/CLI, so behavior cannot drift. One writer at a time via
  the existing atomic write path; the UI reports stale-revision conflicts.
- Visual design draws on the original web UI (`b0b1bcd`, `src/app/globals.css`,
  `AddNewCardClient.tsx`, `CardImageWell.tsx`): warm neutral grays
  (`#f7f6f3` to `#191919`), `#0075de` brand accent with green used for success
  states, hairline borders (`rgba(55,53,47,.09)`), 10px radius, Inter /
  system sans with tabular numerals, light and dark themes via
  `prefers-color-scheme`, outline icons (Heroicons), a card grid where each
  card has an image well (issuer-colored fallback surface when no image), a
  fee line, an expandable "benefits" section, and a collapsible "details"
  section for nickname / last digits / opened month and year. The search box
  shows matched-field chips (Name, Issuer, Benefit) as the old one did. We
  recreate the look with plain CSS variables (the old Tailwind v4 setup is
  not carried over), so the build stays small.
- Screens: Search (query, country filter, result cards showing fee, status,
  "in catalog"/"imported" badges), Preview (mapped card, tracked benefits,
  skipped benefits with reasons, source links), Add dialog (opened date,
  nickname, "add to wallet" checkbox), Imported list (with source URLs and
  attribution). CC BY 4.0 attribution in the footer.
- Accessibility basics: keyboard operable, labelled inputs, focus states.

### 9. Currency

`currency` is stored on imported cards and carried through
`get_wallet_summary` totals. Totals are grouped per currency and never added
across currencies. Existing curated cards remain USD. Fixing any totals code
that assumes a single currency is in scope.

### 10. Remove hosted sync (Phase 0, separate commit before the feature)

Decided: the hosted-sync integration is removed instead of being made
imported-card-aware. This is a breaking change, so it lands first as its own
commit and gets its own changelog entry.

- Remove from `packages/local-mcp`: the CLI `auth login|status|logout` and
  ledger push/pull commands (`cli-runner.ts` around the auth and sync handlers),
  the matching functions in `web-sync.ts` (`startCliAuth`, `pollCliAuthOnce`,
  `fetchCliAuthMe`, `revokeCliAuthToken`, `pullRemoteLedgerV2`,
  `pushLocalLedgerV2`), `storage/credentials.ts` if nothing else uses it, and
  their tests (`auth-sync-ingest.test.ts` and CLI test cases).
- Keep `isSafeBrowserUrl` / `openUrlInBrowser` (the UI command reuses them);
  move them out of `web-sync.ts`.
- Update README, skill docs (`workflows.md`, `tool-cheatsheet.md`), and
  `server.json`/package metadata that mention login, sync, or the hosted
  `/api/ledger/*` endpoints.
- `report_issue` (decided): stop posting to the hosted service. The tool keeps
  its name, input schema, and PII/secret validation, but now builds a prefilled
  GitHub "new issue" URL (title, body, labels from `category`) for the fork
  `xeon22/perks-reminder` (`PERKS_ISSUE_REPO` overrides) and returns it. It makes
  no network call and files nothing itself; the user opens the link and
  submits. CLI `report-issue` prints the URL and opens it with
  `openUrlInBrowser` unless `--no-open`. Body is truncated to stay under URL
  length limits. No more `issueId` receipt. Update tests, skill text, and the
  tool description accordingly.
- Because there is no sync, the ledger 2.1 bump has no hosted-compatibility
  concern.

### 11. Container image and Kubernetes

The target is a Kubernetes cluster, so the repo must produce an image.

- Replace the stdio-only `Dockerfile` with a multi-stage build: build stage runs
  `npm ci` and builds core, local-mcp, and `perks-ui`; runtime stage is
  `node:22-slim`, non-root, with only production files. Default entrypoint
  `perks-reminder ui --host 0.0.0.0 --port 8080 --ledger /data/ledger.json
  --no-open`. The stdio MCP stays reachable via
  `docker run ... perks-reminder mcp` (same image, different command).
- The loopback-only default stays for local use. Container mode is opt-in via
  `--host` (decided: users reach the UI through an authenticating ingress).
  Authentication is therefore the ingress's job and the app adds no login
  screen. A non-loopback bind requires the explicit `--trust-proxy-auth` flag
  (set in the image's default command) so it is never exposed unauthenticated
  by accident. `PERKS_UI_ALLOWED_HOSTS` lists the Host values to accept
  (replaces the loopback Host check). The optional shared token
  (`PERKS_UI_TOKEN`) is kept as defense in depth when set. Pods must be
  reachable only through the ingress (document a NetworkPolicy example).
- `GET /healthz` (unauthenticated, no data) for liveness and readiness.
- The ledger is a single JSON file, so: one replica, `strategy: Recreate`, a
  PersistentVolumeClaim mounted at `/data`, `readOnlyRootFilesystem`, non-root
  user, resources and probes set.
- Provide example manifests in `deploy/kubernetes/` (Deployment, Service,
  PVC, Secret example, optional Ingress). Applying them to a cluster, and any
  GitOps wiring (for example Flux), is out of scope for this repo.
- CI: a workflow builds the image (and runs the container smoke test) on
  `custom`. Publishing is deferred: the registry and image name are decided
  later, so the workflow only builds and does not push until then.
- Outbound: the pod needs egress to the OpenCard API (or your self-hosted
  instance via `PERKS_OPENCARD_BASE_URL`).

## Testing

- Unit: mapper (amount/cadence parsing, fail-closed cases), schema 2.0→2.1
  load/save round trip, duplicate detection, idempotent reimport.
- Service tests with an injected fake OpenCard client; no network in CI.
- MCP contract test updated for the 3 new tools and annotations; stdio e2e for
  search → import → add → wallet summary → undo.
- CLI tests for the new commands.
- Image: `docker build` succeeds, container starts as non-root with a
  read-only root filesystem, `/healthz` returns 200, requests without the token
  and with a wrong Host are rejected, and the ledger survives a restart on a
  mounted volume. Manifests pass `kubectl apply --dry-run=client`.
- UI: component tests for search/preview/add, plus a server test for
  token/Host/Origin rejection and a smoke test that the built bundle is served.
- One opt-in live test against the real API (skipped in CI).
- Existing 1000+ test suite, `check-license-headers`, lint, strict tsc pass.

## Rollout

Version 0.6.0 (new tools, ledger 2.1). Changelog entry, README and skill
updates, ATTRIBUTION.md entry for OpenCard DB (CC BY 4.0 data, MIT code). No
network calls are made unless one of the new commands/tools is used.

## Left to the builder

Exact catalog-overlay wiring; the reward-summary text; mapper regexes and
fixtures built from a survey of real `credit` benefits in OpenCard; UI layout
and styling; port-selection and browser-open details; cache size.

## Calls I made (flag any you disagree with)

- Three URLs stored (`sourceUrl`, `openCardUrl`, `sources[]`). I read "a url to
  the new card" as the issuer page.
- Discontinued cards need an explicit flag; CN is excluded.
- Strict credit-only auto-tracking; everything else is a note.
- Importing refuses cards already in the curated catalog.
- Schema bump to 2.1 only when an import happens.
- UI package is named `perks-ui` (placeholder; trivial to rename).
- "Remove the hosted sync" is read as: delete CLI auth/login and ledger
  push/pull plus their code and docs, in a separate first commit.
- Version 0.6.0.
- UI limited to search/import/list; it does not manage wallet cards.

## Decisions from review

- Cluster scope (confirmed): the cluster runs the UI and JSON API only, for now.
  Agents use the stdio MCP on their own machines. An HTTP MCP transport is a
  possible later project and not part of this design.
- Access via an authenticating ingress; image registry decided later.
- Hosted sync removed; `report_issue` becomes a prefilled GitHub issue link for
  the `xeon22/perks-reminder` fork.
- All commits go to the `custom` branch.

No open questions remain.
