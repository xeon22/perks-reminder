// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addCards,
  createImportedCardOverlay,
  updateCard,
  exportExpiringIcs,
  exportLedgerV2,
  importLedgerV2,
  ingestBenefitStatus,
  IngestBenefitStatusInputSchema,
  isPerksCoreError,
  parseAgentIssueInput,
  reportAgentIssue,
  PERKS_REMINDER_ATTRIBUTION,
  PERKS_REMINDER_VERSION,
  PerksCoreError,
  PerksErrorCode,
  reconcileStatementLines,
  recommendBestCard,
  setBenefitUsage,
  SPEND_CATEGORIES,
  undoOrListAuditEntries,
  getWalletSummary,
  importOpenCardCard,
  listImportedCards,
  searchOpenCard,
  type CatalogIndex,
  type OpenCardPort,
  type ImportLedgerMode,
  type IngestBenefitStatusResult,
  type SpendCategory,
  type StatementSourceFormat,
  type WalletStatusFilter,
} from '@perks-reminder/core';
import { loadCatalog, refreshCatalog } from './catalog/catalog-loader.js';
import { extractTextFromPdfBuffer } from './pdf-text.js';
import { atomicWriteFileSync } from './storage/atomic-write.js';
import {
  clearConfiguredLedgerPath,
  expandUserPath,
  getDefaultLedgerPath,
  resolveLedgerPath,
  setConfiguredLedgerPath,
} from './storage/config.js';
import { JsonLedgerRepository } from './storage/json-ledger-repository.js';
import { openUrlInBrowser } from './browser.js';
import { createOpenCardClient } from './opencard/client.js';
import { startUiServer, type StartedUiServer } from './ui/server.js';
import { maybePrintUpdateNotice, PACKAGE_NAME, runUpdate, type CommandRunner } from './update.js';

export interface CliRuntimeOptions {
  env?: Record<string, string | undefined>;
  homeDir?: string;
  configPath?: string;
  cacheDir?: string;
  packageRoot?: string;
  cwd?: string;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  runCommand?: CommandRunner;
  isTTY?: boolean;
  stderrIsTTY?: boolean;
  openBrowser?: (url: string) => boolean | void;
  /** Injected OpenCard client (tests); defaults to the live OpenCard DB API. */
  openCard?: OpenCardPort;
  /** Directory holding the built web UI; defaults to <packageRoot>/dist/web. */
  uiDir?: string;
  /** Resolves when `perks-reminder ui` should stop; defaults to waiting for SIGINT/SIGTERM. */
  waitForUiShutdown?: (server: StartedUiServer) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  readStdinBuffer?: () => Promise<Buffer>;
  writeStdout?: (text: string) => void;
  writeStderr?: (text: string) => void;
}

const VALUE_FLAGS = new Set([
  '--ledger',
  '--expiring-days',
  '--expiring',
  '--player',
  '--card',
  '--status',
  '--opened',
  '--bilt-anniversary',
  '--bilt-election',
  '--last4',
  '--last5',
  '--nickname',
  '--amount',
  '--occurrence',
  '--idempotency-key',
  '--out',
  '--mode',
  '--days',
  '--horizon',
  '--url',
  '--timeout',
  '--category',
  '--limit',
  '--title',
  '--description',
  '--card-slug',
  '--benefit-id',
  '--context',
  '--country',
  '--port',
  '--host',
]);

const BOOLEAN_FLAGS = new Set([
  '--json',
  '--help',
  '-h',
  '--version',
  '-v',
  '--complete',
  '--unused',
  '--not-usable',
  '--preview',
  '--apply',
  '--no-open',
  '--dry-run',
  '--no-create-missing',
  '--check',
  '--foreign',
  '--cashback',
  '--points',
  '--catalog-gaps',
  '--add',
  '--allow-discontinued',
  '--trust-proxy-auth',
]);

interface ParsedArgs {
  positionals: string[];
  values: Map<string, string>;
  booleans: Set<string>;
  listLimitSpecified: boolean;
  listLimit?: string;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const values = new Map<string, string>();
  const booleans = new Set<string>();
  let listLimitSpecified = false;
  let listLimit: string | undefined;

  let stopFlags = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (stopFlags) {
      positionals.push(token);
      continue;
    }
    if (token === '--') {
      stopFlags = true;
      continue;
    }
    if (token === '-' || !token.startsWith('-')) {
      positionals.push(token);
      continue;
    }

    const eqIndex = token.indexOf('=');
    const flag = eqIndex >= 0 ? token.slice(0, eqIndex) : token;
    const inlineValue = eqIndex >= 0 ? token.slice(eqIndex + 1) : undefined;

    if (flag === '--list') {
      listLimitSpecified = true;
      if (inlineValue !== undefined) {
        listLimit = inlineValue;
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('-') && /^\d+$/.test(next)) {
          listLimit = next;
          i += 1;
        }
      }
      continue;
    }

    if (BOOLEAN_FLAGS.has(flag)) {
      if (inlineValue !== undefined) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          `Flag ${flag} does not accept a value.`
        );
      }
      booleans.add(flag);
      continue;
    }

    if (VALUE_FLAGS.has(flag)) {
      const value = inlineValue !== undefined ? inlineValue : argv[i + 1];
      if (
        value === undefined ||
        (inlineValue === undefined &&
          (value.startsWith('--') || BOOLEAN_FLAGS.has(value) || VALUE_FLAGS.has(value)))
      ) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          `Missing required value for ${flag}.`
        );
      }
      if (inlineValue === undefined) {
        i += 1;
      }
      values.set(flag, value);
      continue;
    }

    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      `Unknown option: ${flag}. Run "perks-reminder --help" for usage.`
    );
  }

  return {
    positionals,
    values,
    booleans,
    listLimitSpecified,
    listLimit,
  };
}

function parseNonNegativeInt(raw: string, flagName: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      `Invalid ${flagName} "${raw}"; expected a non-negative integer.`
    );
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      `Invalid ${flagName} "${raw}"; expected a non-negative integer.`
    );
  }
  return value;
}

function parsePositiveInt(raw: string, flagName: string): number {
  const value = parseNonNegativeInt(raw, flagName);
  if (value < 1) {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      `Invalid ${flagName} "${raw}"; expected an integer >= 1.`
    );
  }
  return value;
}

function parseNonNegativeUsd(raw: string, flagName: string): number {
  const cleaned = raw.trim().replace(/^\$/, '');
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value < 0) {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      `Invalid ${flagName} "${raw}"; expected a non-negative USD amount.`
    );
  }
  return value;
}

async function readProcessStdinBuffer(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function formatUsd(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  return `${sign}$${Number.isInteger(abs) ? abs : abs.toFixed(2)}`;
}

function formatCadTotals(cad: { claimed: number; remaining: number; annualFees: number; netRoi: number }): string {
  if (cad.claimed === 0 && cad.remaining === 0 && cad.annualFees === 0) return '';
  const fmt = (n: number) => `${formatUsd(n)}`.replace('$', 'CA$');
  return ` | CAD: Claimed ${fmt(cad.claimed)}, Remaining ${fmt(cad.remaining)}, Annual Fees ${fmt(cad.annualFees)}, Net ROI ${fmt(cad.netRoi)}`;
}

function formatHelpText(): string {
  return [
    `Perks Reminder Local CLI & stdio MCP server (v${PERKS_REMINDER_VERSION})`,
    PERKS_REMINDER_ATTRIBUTION,
    '',
    'Usage:',
    '  perks-reminder <command> [options]',
    '',
    'Commands:',
    '  mcp [--ledger <path>]                                  Start stdio MCP server (19 tools)',
    '  best <query...> [--foreign] [--cashback] [--player P]  Recommend best wallet card + active perk alerts',
    '       [--category <cat>] [--limit N] [--catalog-gaps] [--json]',
    '  status [--expiring-days N|--expiring N] [--player P]   Show open perks, ROI, and expiring queue',
    '         [--card <id>] [--status open|completed|ignored|all] [--json]',
    '  bilt <card-id> [--opened YYYY-MM-DD] [--bilt-anniversary YYYY-MM-DD] [--bilt-election legacy|automatic|unconfirmed]',
    '  add <shorthand...> [--player P] [--opened YYYY-MM-DD]  Add cards via shorthand (e.g. "plat x2, vx, csr")',
    '      [--last4 1234|12345] [--nickname N] [--json]',
    '  use <card> <benefit> [--amount N | --complete |        Record benefit cycle usage',
    '      --unused | --not-usable] [--card <id>] [--player P] [--last4 1234|12345] [--occurrence N] [--idempotency-key K] [--json]',
    '  use <benefitStatusId> [--amount N | --complete |       Update a specific benefit status by ID',
    '      --unused | --not-usable] [--idempotency-key K] [--json]',
    '  ingest <file.json|-> [--dry-run] [--no-create-missing] One-shot structured card/benefit/statement ingest',
    '         [--idempotency-key K] [--json]',
    '  reconcile <file.csv|file.pdf|-> [--preview|--apply]    Match & record statement credits',
    '            [--player P] [--card <id>] [--idempotency-key K] [--json]',
    '  undo [<auditId> | --list [N]] [--json]                 Inspect recent mutations or revert an auditId',
    '  export [--out <file>]                                  Export lossless ledger.json v2.0',
    '  import <file|-> [--mode merge|replace] [--json]        Import ledger.json v2.0 (default: merge)',
    '  ics [--days N|--horizon N] [--player P] [--out <file>] Generate expiring credits RFC 5545 .ics',
    '  catalog refresh [--url <url>] [--json]                 Refresh cached catalog via ETag',
    '  opencard search <query...> [--country us|ca] [--json]   Find a card in OpenCard DB that is not in the catalog',
    '  opencard import <openCardId> [--add] [--opened YYYY-MM-DD] [--nickname N] [--last4 D] [--player P]',
    '                  [--allow-discontinued] [--json]         Import it (and optionally add it to your wallet)',
    '  opencard list [--json]                                  List imported cards with their source URLs',
    '  ui [--port N] [--host H] [--trust-proxy-auth]          Run the local web UI (loopback by default; search and import cards)',
    '     [--no-open]                                          Non-loopback: needs --trust-proxy-auth and PERKS_UI_ALLOWED_HOSTS',
    '  report-issue --category <cat> --title <t>              Prepare a prefilled GitHub issue link (nothing is sent)',
    '               --description <d> [--card-slug S] [--benefit-id B] [--context C] [--no-open] [--json]',
    '  config [show | set-ledger <path> | clear-ledger]       Show or update persistent ledger path config',
    '  update [--check] [--json]                              Check for or install the latest CLI release',
    '',
    'Global Options:',
    '  --ledger <path>   Override ledger file path (precedence: --ledger > PERKS_LEDGER_PATH >',
    '                    PERKS_REMINDER_LEDGER > ~/.perks-reminder/config.json > ~/.perks-reminder/ledger.json)',
    '  --json            Emit machine-readable JSON output',
    '  -v, --version     Show version and attribution',
    '  -h, --help        Show this help message',
    '',
  ].join('\n');
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatIngestBenefitAfter(item: IngestBenefitStatusResult['benefitsUpdated'][number]): string {
  const isNonMonetary = item.maxAmount === null || item.maxAmount === 0;
  if (isNonMonetary) {
    if (item.after.isNotUsable) return 'not usable (non-monetary)';
    if (item.after.isCompleted) return 'completed (non-monetary)';
    return 'open (non-monetary)';
  }
  if (item.after.isNotUsable) {
    return `not usable (${formatUsd(item.after.usedAmount)}/${formatUsd(item.maxAmount!)})`;
  }
  if (item.after.isCompleted) {
    return `completed (${formatUsd(item.after.usedAmount)}/${formatUsd(item.maxAmount!)})`;
  }
  return `${formatUsd(item.after.usedAmount)}/${formatUsd(item.maxAmount!)} used`;
}

function formatIngestSummary(result: IngestBenefitStatusResult, dryRun: boolean): string {
  const modeLabel = result.replayed
    ? 'replayed'
    : dryRun
      ? 'dry-run'
      : result.applied
        ? 'applied'
        : 'no-op';
  const auditNote = result.auditId ? ` (audit: ${result.auditId})` : '';
  const lines: string[] = [
    `Ingest (${modeLabel}) — rev ${result.revision}${auditNote}`,
  ];

  if (result.cardsCreated.length > 0) {
    lines.push(`Cards created (${result.cardsCreated.length}):`);
    for (const card of result.cardsCreated) {
      const extras = [
        card.playerLabel && !card.displayName.includes(card.playerLabel)
          ? `[${card.playerLabel}]`
          : '',
        card.lastFourDigits && !card.displayName.includes(card.lastFourDigits)
          ? `••${card.lastFourDigits}`
          : '',
      ]
        .filter(Boolean)
        .join(' ');
      lines.push(
        `  + ${card.displayName}${extras ? ` ${extras}` : ''} (${card.cyclesMaterialized} active cycles)`
      );
    }
  }

  if (result.cardsMatched.length > 0) {
    lines.push(
      `Cards matched (${result.cardsMatched.length}): ${result.cardsMatched.map((c) => c.displayName).join(', ')}`
    );
  }

  if (result.benefitsUpdated.length > 0) {
    lines.push(`Benefits updated (${result.benefitsUpdated.length}):`);
    for (const b of result.benefitsUpdated) {
      lines.push(
        `  - ${b.cardDisplayName ?? 'Card'} · ${b.benefitDescription}: ${formatIngestBenefitAfter(b)}`
      );
    }
  }

  if (result.trackingModesUpdated.length > 0) {
    lines.push(`Tracking modes updated (${result.trackingModesUpdated.length}):`);
    for (const t of result.trackingModesUpdated) {
      lines.push(`  - ${t.cardDisplayName ?? 'Card'} · ${t.benefitDescription} -> ${t.mode}`);
    }
  }

  if (result.statementReconciliation) {
    const rec = result.statementReconciliation;
    lines.push(
      `Statement credits: ${rec.appliedCount} applied (${formatUsd(rec.totalRecordedAmount)}), ${rec.alreadyClaimedCount} already claimed, ${rec.ambiguousCredits.length} ambiguous, ${rec.unmatchedCount} unmatched`
    );
  }

  if (result.needsDisambiguation.length > 0) {
    lines.push(`Needs disambiguation (${result.needsDisambiguation.length}):`);
    for (const item of result.needsDisambiguation) {
      if (item.kind === 'card') {
        const cands = item.candidates
          .map((c) => `${c.displayName} (${c.id})`)
          .join(' | ');
        lines.push(`  ? Card "${item.query}": ${item.reason} -> ${cands}`);
      } else {
        const cands = item.candidates
          .map((c) => `${c.description} (${c.benefitStatusId ?? c.benefitCatalogKey ?? ''})`)
          .join(' | ');
        lines.push(
          `  ? Benefit "${item.query}" on ${item.cardDisplayName ?? 'Card'}: ${item.reason} -> ${cands}`
        );
      }
    }
  }

  if (result.unresolved.length > 0) {
    lines.push(`Unresolved (${result.unresolved.length}):`);
    for (const item of result.unresolved) {
      const sugg =
        item.suggestions.length > 0
          ? ` (suggestions: ${item.suggestions.map((s) => s.label).join(', ')})`
          : '';
      lines.push(`  ! ${item.kind} "${item.query}": ${item.reason}${sugg}`);
    }
  }

  const t = result.walletTotals;
  lines.push(
    `Wallet totals (${t.cardCount} cards) — Claimed: ${formatUsd(t.claimedUsd)} | Remaining: ${formatUsd(t.remainingUsd)} | Annual Fees: ${formatUsd(t.annualFeesUsd)} | Net ROI: ${formatUsd(t.netRoiUsd)} | Expiring <=30d: ${t.expiringWithin30DaysCount}`
  );
  if (result.auditId) {
    lines.push(`Undo with: perks-reminder undo ${result.auditId}`);
  }
  return `${lines.join('\n')}\n`;
}

function formatVersionText(): string {
  return `perks-reminder ${PERKS_REMINDER_VERSION}\n${PERKS_REMINDER_ATTRIBUTION}\n`;
}

export async function runCli(
  argv: string[],
  runtime: CliRuntimeOptions = {}
): Promise<number> {
  const writeStdout = runtime.writeStdout ?? ((text: string) => process.stdout.write(text));
  const writeStderr = runtime.writeStderr ?? ((text: string) => process.stderr.write(text));
  const readStdin = runtime.readStdinBuffer ?? readProcessStdinBuffer;
  const env = runtime.env ?? process.env;
  const homeDir = runtime.homeDir;
  const configPath = runtime.configPath;
  const cacheDir = runtime.cacheDir;
  const cwd = runtime.cwd ?? process.cwd();
  const getNow = runtime.now ?? (() => new Date());
  const openBrowser = runtime.openBrowser ?? openUrlInBrowser;
  const sleep = runtime.sleep ?? defaultSleep;

  let jsonMode = argv.includes('--json');

  try {
    const parsed = parseArgv(argv);
    jsonMode = parsed.booleans.has('--json');

    if (parsed.booleans.has('--version') || parsed.booleans.has('-v')) {
      if (jsonMode) {
        writeStdout(
          `${JSON.stringify(
            {
              name: 'perks-reminder',
              version: PERKS_REMINDER_VERSION,
              attribution: PERKS_REMINDER_ATTRIBUTION,
            },
            null,
            2
          )}\n`
        );
      } else {
        writeStdout(formatVersionText());
      }
      return 0;
    }

    const command = parsed.positionals[0];
    if (!command || parsed.booleans.has('--help') || parsed.booleans.has('-h')) {
      writeStdout(formatHelpText());
      return 0;
    }

    const cliLedgerPath = parsed.values.get('--ledger');

    if (command === 'mcp') {
      const { runStdioMcpServer } = await import('./mcp-stdio.js');
      await runStdioMcpServer({
        ledgerPath: cliLedgerPath,
        cacheDir,
        homeDir,
        configPath,
        env,
        now: getNow,
      });
      return 0;
    }

    if (command === 'update') {
      const result = await runUpdate({
        checkOnly: parsed.booleans.has('--check'),
        packageRoot: runtime.packageRoot,
        env,
        fetchImpl: runtime.fetchImpl,
        runCommand: runtime.runCommand,
      });

      if (jsonMode) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
        return result.ok ? 0 : 1;
      }

      if (result.mode === 'check') {
        if (!result.ok) {
          writeStderr(`Update check failed: ${result.error}\n`);
          return 1;
        }
        if (result.update_available) {
          writeStdout(
            [
              `Update available: ${PACKAGE_NAME} v${result.current_version} -> v${result.latest_version}`,
              `Install kind: ${result.install_kind}`,
              `Upgrade: ${result.upgrade_command}`,
              '',
            ].join('\n')
          );
        } else {
          writeStdout(
            `${PACKAGE_NAME} v${result.current_version} is up to date (latest: v${result.latest_version}).\n`
          );
        }
        return 0;
      }

      if (!result.ok) {
        writeStderr(`Update failed: ${result.error}\n`);
        for (const step of result.steps) {
          writeStderr(`  • ${step.step}: ${step.ok ? 'OK' : 'FAILED'}\n`);
        }
        return 1;
      }

      if (result.action_required) {
        writeStdout(`${result.message}\n`);
        return 0;
      }

      const versionSuffix = result.new_version ? ` (v${result.new_version})` : '';
      writeStdout(`${PACKAGE_NAME} updated${versionSuffix}.\n`);
      for (const step of result.steps) {
        writeStdout(`  • ${step.step}: ${step.ok ? 'OK' : 'FAILED'}\n`);
      }
      return 0;
    }

    if (!jsonMode && (runtime.stderrIsTTY ?? process.stderr.isTTY)) {
      await maybePrintUpdateNotice({ env, homeDir, fetchImpl: runtime.fetchImpl, writeStderr });
    }

    if (command === 'config') {
      const sub = parsed.positionals[1] ?? 'show';
      if (sub === 'show') {
        const resolved = resolveLedgerPath({
          cliLedgerPath,
          env,
          homeDir,
          configPath,
          cwd,
        });
        const payload = {
          ...resolved,
          defaultLedgerPath: getDefaultLedgerPath(homeDir),
        };
        if (jsonMode) {
          writeStdout(`${JSON.stringify(payload, null, 2)}\n`);
        } else {
          writeStdout(
            [
              `Active ledger:     ${payload.ledgerPath} (source: ${payload.source})`,
              `Config file:       ${payload.configPath}`,
              `Configured path:   ${payload.configuredLedgerPath ?? '(unset)'}`,
              `Default path:      ${payload.defaultLedgerPath}`,
              '',
            ].join('\n')
          );
        }
        return 0;
      }

      if (sub === 'set-ledger') {
        const target = parsed.positionals[2];
        if (!target) {
          throw new PerksCoreError(
            PerksErrorCode.VALIDATION_ERROR,
            'Usage: perks-reminder config set-ledger <path>'
          );
        }
        const saved = setConfiguredLedgerPath(target, { homeDir, configPath, cwd });
        if (jsonMode) {
          writeStdout(`${JSON.stringify(saved, null, 2)}\n`);
        } else {
          writeStdout(`Saved ledgerPath to ${saved.configPath}: ${saved.ledgerPath}\n`);
        }
        return 0;
      }

      if (sub === 'clear-ledger') {
        const cleared = clearConfiguredLedgerPath({ homeDir, configPath });
        const active = resolveLedgerPath({
          cliLedgerPath,
          env,
          homeDir,
          configPath,
          cwd,
        });
        const payload = {
          ...cleared,
          activeLedgerPath: active.ledgerPath,
          activeSource: active.source,
        };
        if (jsonMode) {
          writeStdout(`${JSON.stringify(payload, null, 2)}\n`);
        } else {
          writeStdout(
            `Cleared configured ledgerPath in ${cleared.configPath}. Active ledger: ${active.ledgerPath} (${active.source})\n`
          );
        }
        return 0;
      }

      throw new PerksCoreError(
        PerksErrorCode.VALIDATION_ERROR,
        `Unknown config subcommand "${sub}". Expected: show, set-ledger <path>, or clear-ledger.`
      );
    }

    if (command === 'catalog') {
      const sub = parsed.positionals[1];
      if (sub !== 'refresh') {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          'Usage: perks-reminder catalog refresh [--url <url>] [--json]'
        );
      }
      const refreshResult = await refreshCatalog({
        url: parsed.values.get('--url'),
        cacheDir,
        homeDir,
        env,
        fetchImpl: runtime.fetchImpl,
        now: getNow,
      });
      const payload = {
        status: refreshResult.status,
        catalogVersion: refreshResult.catalogVersion,
        source: refreshResult.source,
        url: refreshResult.url,
        cachePath: refreshResult.cachePath,
        etag: refreshResult.etag,
        counts: refreshResult.counts,
        ...(refreshResult.warning ? { warning: refreshResult.warning } : {}),
      };
      if (jsonMode) {
        writeStdout(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        const statusLabel =
          refreshResult.status === 'updated'
            ? 'Catalog updated'
            : refreshResult.status === 'not_modified'
              ? 'Catalog already up to date (304 Not Modified)'
              : 'Catalog refresh fell back to offline catalog';
        const lines = [
          `${statusLabel}: v${refreshResult.catalogVersion} (${refreshResult.counts.cards} cards, ${refreshResult.counts.benefits} benefits, ${refreshResult.counts.usageWays} guides)`,
          `Source: ${refreshResult.source} | Cache: ${refreshResult.cachePath}`,
        ];
        if (refreshResult.warning) {
          lines.push(`Warning: ${refreshResult.warning}`);
        }
        writeStdout(`${lines.join('\n')}\n`);
      }
      return 0;
    }

    const loadedCatalog = loadCatalog({ cacheDir, homeDir });
    const baseCatalog = loadedCatalog.catalog;
    const resolvedLedger = resolveLedgerPath({
      cliLedgerPath,
      env,
      homeDir,
      configPath,
      cwd,
    });
    let currentCatalog: () => CatalogIndex = () => baseCatalog;
    const repo = new JsonLedgerRepository({
      ledgerPath: resolvedLedger.ledgerPath,
      catalog: baseCatalog,
      getCatalog: () => currentCatalog(),
      now: getNow,
    });
    currentCatalog = createImportedCardOverlay(() => baseCatalog, () => repo.listImportedCardsSync());
    const catalog = currentCatalog();

    if (command === 'status') {
      const expiringRaw =
        parsed.values.get('--expiring-days') ?? parsed.values.get('--expiring');
      const expiringWithinDays =
        expiringRaw !== undefined ? parseNonNegativeInt(expiringRaw, '--expiring-days') : undefined;
      const statusRaw = parsed.values.get('--status');
      if (
        statusRaw !== undefined &&
        statusRaw !== 'open' &&
        statusRaw !== 'completed' &&
        statusRaw !== 'ignored' &&
        statusRaw !== 'all'
      ) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          `Invalid --status "${statusRaw}"; expected open, completed, ignored, or all.`
        );
      }

      const summary = await getWalletSummary(repo, catalog, {
        playerLabel: parsed.values.get('--player'),
        cardId: parsed.values.get('--card'),
        status: (statusRaw as WalletStatusFilter | undefined) ?? 'open',
        expiringWithinDays,
        now: getNow(),
      });

      if (jsonMode) {
        writeStdout(`${JSON.stringify(summary, null, 2)}\n`);
      } else if (summary.isEmpty) {
        const examples = summary.onboarding?.shorthandExamples ?? ['plat, gold, csr'];
        writeStdout(
          [
            summary.onboarding?.message ?? 'Your Perks Reminder wallet is empty.',
            `Quick start: perks-reminder add "${examples[0]}"`,
            '',
          ].join('\n')
        );
      } else {
        const lines: string[] = [
          `Perks Reminder Wallet (rev ${summary.revision}) — Claimed: ${formatUsd(summary.totals.claimedUsd)} | Remaining: ${formatUsd(summary.totals.remainingUsd)} | Annual Fees: ${formatUsd(summary.totals.annualFeesUsd)} | Net ROI: ${formatUsd(summary.totals.netRoiUsd)}${formatCadTotals(summary.totalsByCurrency.CAD)}`,
          `Cards (${summary.cards.length}): ${summary.cards
            .map((c) => {
              const showDigits =
                c.lastFourDigits && !c.displayName.includes(c.lastFourDigits);
              const tags = [
                c.playerLabel && !c.displayName.includes(c.playerLabel) ? `[${c.playerLabel}]` : '',
                c.bilt?.missing.length ? 'Bilt unconfirmed (' + c.bilt.missing.join(', ') + ')' : '',
                showDigits ? `••${c.lastFourDigits}` : '',
              ]
                .filter(Boolean)
                .join(' ');
              return tags ? `${c.displayName} ${tags}` : c.displayName;
            })
            .join(', ')}`,
        ];

        if (summary.benefitStatuses.length === 0) {
          lines.push('No matching benefit cycles.');
        } else {
          const occurrenceTotals = new Map<string, number>();
          for (const item of summary.benefitStatuses) {
            const occKey = `${item.creditCardId ?? 'standalone'}|${item.benefitCatalogKey ?? item.customBenefitId ?? item.description}|${item.cycleStartDate.slice(0, 10)}`;
            occurrenceTotals.set(occKey, (occurrenceTotals.get(occKey) ?? 0) + 1);
          }

          lines.push('');
          for (const item of summary.benefitStatuses) {
            const cardTag = item.cardDisplayName ?? 'Custom';
            const playerTag = item.playerLabel ? `[${item.playerLabel}] ` : '';
            const occKey = `${item.creditCardId ?? 'standalone'}|${item.benefitCatalogKey ?? item.customBenefitId ?? item.description}|${item.cycleStartDate.slice(0, 10)}`;
            const occTotal = occurrenceTotals.get(occKey) ?? 1;
            const occTag =
              occTotal > 1 || item.occurrenceIndex > 0
                ? ` (${item.occurrenceIndex + 1}/${Math.max(occTotal, item.occurrenceIndex + 1)})`
                : '';
            const slowTag = item.slowPosting ? ' [slow-posting 7d]' : '';
            const sunsetTag = item.sunsetAfter ? ` [last chance: ${item.sunsetAfter}]` : '';
            const isNonMonetary = item.maxAmount === null || item.maxAmount === 0;
            const progressText = isNonMonetary
              ? item.isNotUsable
                ? 'not usable (non-monetary)'
                : item.isCompleted
                  ? 'completed (non-monetary)'
                  : 'open (non-monetary)'
              : item.isNotUsable
                ? `not usable (used ${formatUsd(item.usedAmount)}/${formatUsd(item.maxAmount)})`
                : item.isCompleted
                  ? `completed (${formatUsd(item.usedAmount)}/${formatUsd(item.maxAmount)})`
                  : `${formatUsd(item.remainingAmount)} left (used ${formatUsd(item.usedAmount)}/${formatUsd(item.maxAmount)})`;
            lines.push(
              `- ${playerTag}${cardTag} · ${item.description}${occTag}: ${progressText} — safe by ${item.safeByDate} (${item.daysUntilCycleEnd}d left)${slowTag}${sunsetTag}`
            );
          }
        }
        writeStdout(`${lines.join('\n')}\n`);
      }
      return 0;
    }

    if (command === 'bilt') {
      const cardId = parsed.positionals[1];
      const election = parsed.values.get('--bilt-election');
      const anniversary = parsed.values.get('--bilt-anniversary');
      const openedDate = parsed.values.get('--opened');
      if (!cardId || (!election && !anniversary && !openedDate) ||
          (election && !['legacy', 'automatic', 'unconfirmed'].includes(election))) {
        throw new PerksCoreError(PerksErrorCode.VALIDATION_ERROR,
          'Use bilt <card-id> with --opened, --bilt-anniversary or --bilt-election legacy|automatic|unconfirmed.');
      }
      const result = await updateCard(repo, catalog, {
        cardId, openedDate, biltFirstAnniversary: anniversary,
        biltLegacyElection: election === undefined ? undefined : election === 'unconfirmed' ? null : election === 'legacy',
        audit: { actor: 'human', toolName: 'update_card' }, now: getNow(),
      });
      writeStdout(jsonMode ? JSON.stringify(result, null, 2) + '\n' : 'Updated ' + result.card.name + '\n');
      return 0;
    }

    if (command === 'add') {
      const shorthand = parsed.positionals.slice(1).join(' ').trim();
      if (!shorthand) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          'Usage: perks-reminder add <shorthand...> [--player P] [--opened YYYY-MM-DD] [--last4 1234] [--nickname N]'
        );
      }

      const playerLabel = parsed.values.get('--player');
      const openedDate = parsed.values.get('--opened');
      const lastFourDigits = parsed.values.get('--last4') ?? parsed.values.get('--last5');
      const nickname = parsed.values.get('--nickname');
      const audit = { actor: 'human' as const, toolName: 'add_cards' };

      const result = await addCards(repo, catalog, {
        shorthand,
        nickname,
        playerLabel,
        openedDate,
        lastFourDigits,
        audit,
        now: getNow(),
      });

      if (jsonMode) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        const cardNames = result.cards
          .map((c) => {
            const extras = [
              c.nickname ? `"${c.nickname}"` : '',
              c.playerLabel ? `[${c.playerLabel}]` : '',
              c.lastFourDigits ? `••${c.lastFourDigits}` : '',
            ]
              .filter(Boolean)
              .join(' ');
            return extras ? `${c.name} (${extras})` : c.name;
          })
          .join(', ');
        writeStdout(
          `Added ${result.cards.length} card${result.cards.length === 1 ? '' : 's'}: ${cardNames}. Materialized ${result.materializedCycleCount} active benefit cycle(s). (audit: ${result.auditId})\n`
        );
      }
      return 0;
    }

    if (command === 'use') {
      const rest = parsed.positionals.slice(1);
      const explicitCardId = parsed.values.get('--card');
      const explicitDigits = parsed.values.get('--last4') ?? parsed.values.get('--last5');
      let benefitStatusId: string | undefined;
      let cardQuery: string | undefined;
      let benefitQuery: string | undefined;

      if (explicitCardId && rest.length >= 1) {
        benefitQuery = rest.join(' ');
      } else if (rest.length === 1 && !explicitDigits) {
        benefitStatusId = rest[0];
      } else if (rest.length === 1 && explicitDigits) {
        benefitQuery = rest[0];
      } else if (rest.length >= 2) {
        cardQuery = rest[0];
        benefitQuery = rest.slice(1).join(' ');
      } else {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          'Usage: perks-reminder use <card> <benefit> [--amount N | --complete | --unused | --not-usable] [--card <id>] [--player P] [--last4 1234|12345]'
        );
      }

      const amountRaw = parsed.values.get('--amount');
      const usedAmount =
        amountRaw !== undefined ? parseNonNegativeUsd(amountRaw, '--amount') : undefined;
      const occRaw = parsed.values.get('--occurrence');
      const occurrenceIndex =
        occRaw !== undefined ? parseNonNegativeInt(occRaw, '--occurrence') : undefined;
      if (occurrenceIndex !== undefined && occurrenceIndex > 11) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          `Invalid --occurrence "${occRaw}"; expected an integer from 0 to 11.`
        );
      }
      const markComplete = parsed.booleans.has('--complete') || undefined;
      const markUnused = parsed.booleans.has('--unused') || undefined;
      const markNotUsable = parsed.booleans.has('--not-usable') || undefined;
      const idempotencyKey = parsed.values.get('--idempotency-key');

      const result = await setBenefitUsage(repo, catalog, {
        benefitStatusId,
        cardId: explicitCardId,
        cardQuery,
        benefitQuery,
        playerLabel: parsed.values.get('--player'),
        lastFourDigits: explicitDigits,
        occurrenceIndex,
        usedAmount,
        markComplete,
        markUnused,
        markNotUsable,
        idempotencyKey,
        audit: {
          actor: 'human',
          toolName: 'set_benefit_usage',
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
        now: getNow(),
      });

      if (jsonMode) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        const statusWord = result.benefitStatus.isNotUsable
          ? 'not usable'
          : result.benefitStatus.isCompleted
            ? `complete (${formatUsd(result.benefitStatus.usedAmount)})`
            : `${formatUsd(result.benefitStatus.usedAmount)} used`;
        const replayNote = result.replayed ? ' [replayed]' : '';
        writeStdout(
          `Updated ${benefitQuery ?? result.benefitStatus.id}: ${statusWord}${replayNote} (audit: ${result.auditId})\n`
        );
      }
      return 0;
    }

    if (command === 'reconcile') {
      const target = parsed.positionals[1];
      if (!target) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          'Usage: perks-reminder reconcile <file.csv|file.pdf|-> [--preview|--apply] [--player P] [--card <id>] [--json]'
        );
      }

      const isPreview = parsed.booleans.has('--preview');
      const isApply = parsed.booleans.has('--apply');
      if (isPreview && isApply) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          'Cannot specify both --preview and --apply.'
        );
      }

      let rawBuffer: Buffer;
      let fileName: string | null = null;
      if (target === '-') {
        rawBuffer = await readStdin();
      } else {
        const resolvedFile = expandUserPath(target, { homeDir, cwd });
        fileName = path.basename(resolvedFile);
        try {
          rawBuffer = fs.readFileSync(resolvedFile);
        } catch (error) {
          throw new PerksCoreError(
            PerksErrorCode.NOT_FOUND,
            `Failed to read statement file ${resolvedFile}: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      }

      const isPdf =
        (fileName !== null && /\.pdf$/i.test(fileName)) ||
        rawBuffer.subarray(0, 16).toString('latin1').includes('%PDF-');

      let text: string;
      let sourceFormat: StatementSourceFormat | undefined;
      if (isPdf) {
        sourceFormat = 'pdf';
        try {
          text = extractTextFromPdfBuffer(rawBuffer);
        } catch (error) {
          throw new PerksCoreError(
            PerksErrorCode.VALIDATION_ERROR,
            error instanceof Error ? error.message : String(error)
          );
        }
        if (!text.trim()) {
          throw new PerksCoreError(
            PerksErrorCode.VALIDATION_ERROR,
            'No selectable text streams were found in this PDF. Export a CSV statement or pass extracted lines.'
          );
        }
      } else {
        text = rawBuffer.toString('utf8');
        if (fileName && /\.(?:csv|tsv)$/i.test(fileName)) {
          sourceFormat = 'csv';
        }
      }

      const idempotencyKey = parsed.values.get('--idempotency-key');
      const result = await reconcileStatementLines(repo, catalog, {
        text,
        sourceFormat,
        fileName,
        mode: isPreview ? 'preview' : 'apply',
        playerFilter: parsed.values.get('--player') ?? null,
        creditCardId: parsed.values.get('--card') ?? null,
        idempotencyKey,
        audit: {
          actor: 'human',
          toolName: 'reconcile_statement_lines',
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
        now: getNow(),
      });

      if (jsonMode) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        const lines = [
          `Reconcile (${result.mode}) — credit lines: ${result.metadata.creditLinesDetected}, matched: ${result.matchedBenefits.length}, applied: ${result.summary.appliedCount} (${formatUsd(result.summary.totalRecordedAmount)}), already claimed: ${result.alreadyClaimedBenefits.length}, ambiguous: ${result.ambiguousCredits.length}, missing: ${result.missingCredits.length}`,
        ];
        if (result.auditId) {
          lines.push(`Audit: ${result.auditId} (rev ${result.revision})`);
        }
        for (const amb of result.ambiguousCredits) {
          lines.push(
            `  Ambiguous: ${amb.line.description} (${formatUsd(amb.line.amount)}) -> ${amb.candidates.map((c) => `${c.card?.displayName ?? 'Card'} (${c.benefitDescription})`).join(' | ')}`
          );
        }
        writeStdout(`${lines.join('\n')}\n`);
      }
      return 0;
    }

    if (command === 'undo') {
      const auditIdArg = parsed.positionals[1];
      if (auditIdArg && parsed.listLimitSpecified) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          'Provide either <auditId> or --list [N], not both.'
        );
      }

      const listRecentLimit = parsed.listLimitSpecified
        ? parsed.listLimit !== undefined
          ? parsePositiveInt(parsed.listLimit, '--list')
          : 10
        : auditIdArg
          ? undefined
          : 10;

      const result = await undoOrListAuditEntries(repo, {
        auditId: auditIdArg,
        listRecentLimit,
        audit: { actor: 'human', toolName: 'undo_audit_entry' },
      });

      if (jsonMode) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
      } else if ('entries' in result) {
        if (result.entries.length === 0) {
          writeStdout('No audit log entries recorded yet.\n');
        } else {
          const lines = result.entries.map((entry) => {
            const undone = entry.undoneByAuditId ? ` [undone by ${entry.undoneByAuditId}]` : '';
            return `${entry.id}  ${entry.createdAt}  ${entry.toolName}  ${entry.summary}${undone}`;
          });
          writeStdout(`${lines.join('\n')}\n`);
        }
      } else {
        writeStdout(
          `${result.restoredSummary} (compensating audit: ${result.compensatingAuditId}, rev ${result.revision})\n`
        );
      }
      return 0;
    }

    if (command === 'export') {
      const doc = await exportLedgerV2(repo);
      const serialized = `${JSON.stringify(doc, null, 2)}\n`;
      const outArg = parsed.values.get('--out');
      if (outArg) {
        const outPath = expandUserPath(outArg, { homeDir, cwd });
        atomicWriteFileSync(outPath, serialized);
        if (jsonMode) {
          writeStdout(
            `${JSON.stringify(
              {
                outPath,
                revision: doc.revision,
                counts: {
                  cards: doc.cards.length,
                  customBenefits: doc.customBenefits.length,
                  benefitStatuses: doc.benefitStatuses.length,
                  trackingPreferences: doc.trackingPreferences.length,
                  statementClaims: doc.statementClaims.length,
                },
              },
              null,
              2
            )}\n`
          );
        } else {
          writeStdout(`Exported ledger.json v2.0 (rev ${doc.revision}) to ${outPath}\n`);
        }
      } else {
        writeStdout(serialized);
      }
      return 0;
    }

    if (command === 'import') {
      const fileArg = parsed.positionals[1];
      if (!fileArg) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          'Usage: perks-reminder import <file|-> [--mode merge|replace] [--json]'
        );
      }

      const modeRaw = parsed.values.get('--mode') ?? 'merge';
      if (modeRaw !== 'merge' && modeRaw !== 'replace') {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          `Invalid --mode "${modeRaw}"; expected merge or replace.`
        );
      }

      let rawText: string;
      if (fileArg === '-') {
        rawText = (await readStdin()).toString('utf8');
      } else {
        const resolvedFile = expandUserPath(fileArg, { homeDir, cwd });
        try {
          rawText = fs.readFileSync(resolvedFile, 'utf8');
        } catch (error) {
          throw new PerksCoreError(
            PerksErrorCode.NOT_FOUND,
            `Failed to read import file ${resolvedFile}: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch (error) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          `Import file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
        );
      }

      const result = await importLedgerV2(repo, parsedJson, modeRaw as ImportLedgerMode, {
        actor: 'human',
        toolName: 'import_ledger_v2',
      });

      if (jsonMode) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        writeStdout(
          `Imported ledger.json v2.0 (${result.mode}) -> rev ${result.revision} (${result.counts.cards} cards, ${result.counts.benefitStatuses} statuses, ${result.counts.customBenefits} custom benefits, ${result.counts.statementClaims} claims)\n`
        );
      }
      return 0;
    }

    if (command === 'ics') {
      const daysRaw = parsed.values.get('--days') ?? parsed.values.get('--horizon');
      const horizonDays =
        daysRaw !== undefined ? parseNonNegativeInt(daysRaw, '--days') : 45;
      const result = await exportExpiringIcs(repo, catalog, {
        horizonDays,
        playerLabel: parsed.values.get('--player'),
        now: getNow(),
      });

      const outArg = parsed.values.get('--out');
      if (outArg) {
        const outPath = expandUserPath(outArg, { homeDir, cwd });
        atomicWriteFileSync(outPath, result.ics, 0o644);
        if (jsonMode) {
          writeStdout(
            `${JSON.stringify(
              {
                outPath,
                eventCount: result.eventCount,
                generatedAt: result.generatedAt,
              },
              null,
              2
            )}\n`
          );
        } else {
          writeStdout(
            `Wrote ${result.eventCount} expiring perk reminder(s) to ${outPath}\n`
          );
        }
      } else if (jsonMode) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        writeStdout(result.ics);
      }
      return 0;
    }

    if (command === 'ingest') {
      const fileArg = parsed.positionals[1];
      const canReadImplicitStdin =
        !fileArg && (runtime.readStdinBuffer !== undefined || !process.stdin.isTTY);
      if (!fileArg && !canReadImplicitStdin) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          'Usage: perks-reminder ingest <file.json|-> [--dry-run] [--no-create-missing] [--idempotency-key <key>] [--ledger <path>] [--json]'
        );
      }

      let rawText: string;
      if (!fileArg || fileArg === '-') {
        rawText = (await readStdin()).toString('utf8');
      } else {
        const resolvedFile = expandUserPath(fileArg, { homeDir, cwd });
        try {
          rawText = fs.readFileSync(resolvedFile, 'utf8');
        } catch (error) {
          throw new PerksCoreError(
            PerksErrorCode.NOT_FOUND,
            `Failed to read ingest file ${resolvedFile}: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      }

      if (!rawText.trim()) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          'Ingest input is empty; provide a valid JSON payload.'
        );
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch (error) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          `Ingest input is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
        );
      }

      const validated = IngestBenefitStatusInputSchema.safeParse(parsedJson);
      if (!validated.success) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          `Invalid ingest payload: ${validated.error.issues[0]?.message ?? 'schema mismatch'}`,
          { details: { issues: validated.error.issues } }
        );
      }

      const dryRun = parsed.booleans.has('--dry-run') ? true : validated.data.dryRun;
      const createMissingCards = parsed.booleans.has('--no-create-missing')
        ? false
        : validated.data.createMissingCards;
      const idempotencyKey =
        parsed.values.get('--idempotency-key') ?? validated.data.idempotencyKey;

      const result = await ingestBenefitStatus(repo, catalog, {
        ...validated.data,
        dryRun,
        createMissingCards,
        idempotencyKey,
        audit: {
          actor: 'human',
          toolName: 'ingest_benefit_status',
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
        now: getNow(),
      });

      if (jsonMode) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        writeStdout(formatIngestSummary(result, Boolean(dryRun)));
      }
      return 0;
    }

    if (command === 'best') {
      const query = parsed.positionals.slice(1).join(' ').trim();
      if (!query) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          'Missing spend query. Example: perks-reminder best "Costco" or perks-reminder best "日本拉面" --foreign',
        );
      }

      const rawCategory = parsed.values.get('--category')?.trim();
      let category: SpendCategory | undefined;
      if (rawCategory) {
        if (!(SPEND_CATEGORIES as readonly string[]).includes(rawCategory)) {
          throw new PerksCoreError(
            PerksErrorCode.VALIDATION_ERROR,
            `Invalid --category "${rawCategory}". Valid values: ${SPEND_CATEGORIES.join(', ')}`,
          );
        }
        category = rawCategory as SpendCategory;
      }

      const limitRaw = parsed.values.get('--limit');
      const limit = limitRaw ? parsePositiveInt(limitRaw, '--limit') : 3;
      const isForeignTransaction = parsed.booleans.has('--foreign') ? true : undefined;
      const valuationMode = parsed.booleans.has('--cashback') ? 'cashback' : 'points';
      const playerLabel = parsed.values.get('--player');
      const includeCatalogGaps = parsed.booleans.has('--catalog-gaps');

      const result = await recommendBestCard(repo, catalog, {
        query,
        category,
        isForeignTransaction,
        valuationMode,
        playerLabel,
        includeCatalogGaps,
        limit,
        now: getNow(),
      });

      if (jsonMode) {
        writeStdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        const lines: string[] = [];
        const flags = [
          `category=${result.resolved.category}`,
          result.resolved.merchant ? `merchant=${result.resolved.merchant}` : '',
          result.resolved.isForeignTransaction ? 'FOREIGN' : 'domestic',
          `mode=${result.resolved.valuationMode}`,
        ]
          .filter(Boolean)
          .join(' · ');
        lines.push(`Best Card for "${result.resolved.rawQuery}" (${flags})`);

        if (result.activePerkAlerts.length > 0) {
          lines.push('');
          lines.push('Active Unused Perks (use these first!):');
          for (const alert of result.activePerkAlerts) {
            lines.push(
              `  * ${alert.cardDisplayName ?? 'Standalone'}: ${alert.description} — ${formatUsd(alert.remainingAmount)} left (safe by ${alert.safeByDate})`,
            );
          }
        }

        if (result.bestCard) {
          const b = result.bestCard;
          const rateTag = b.rateType === 'cashback' ? `${b.matchedRate}%` : `${b.matchedRate}x`;
          const ftfTag = b.appliedFtfPct > 0 ? ` - ${b.appliedFtfPct}% FTF` : '';
          lines.push('');
          lines.push(
            `#1 ${b.cardDisplayName} — ${rateTag} (${b.effectiveReturnPct.toFixed(2)}% net${ftfTag})`,
          );
          for (const note of b.notes) {
            lines.push(`   Note: ${note}`);
          }
        } else {
          lines.push('');
          lines.push('No matching profiled card found in your active wallet.');
        }

        if (result.runnerUps.length > 0) {
          lines.push('');
          lines.push('Runner-ups:');
          result.runnerUps.forEach((c, idx) => {
            const rateTag = c.rateType === 'cashback' ? `${c.matchedRate}%` : `${c.matchedRate}x`;
            const ftfTag = c.appliedFtfPct > 0 ? ` - ${c.appliedFtfPct}% FTF` : '';
            lines.push(
              `  #${idx + 2} ${c.cardDisplayName} — ${rateTag} (${c.effectiveReturnPct.toFixed(2)}% net${ftfTag})`,
            );
          });
        }

        if (result.excludedCards.length > 0) {
          lines.push('');
          lines.push('Excluded:');
          for (const ex of result.excludedCards) {
            lines.push(`  - ${ex.cardDisplayName}: ${ex.reason}`);
          }
        }

        if (result.warnings.length > 0) {
          lines.push('');
          lines.push('Warnings:');
          for (const w of result.warnings) {
            lines.push(`  ! ${w}`);
          }
        }

        writeStdout(`${lines.join('\n')}\n`);
      }
      return 0;
    }

    if (command === 'ui') {
      const portRaw = parsed.values.get('--port');
      const uiPort = portRaw === undefined ? 0 : parseNonNegativeInt(portRaw, '--port');
      if (uiPort > 65535) {
        throw new PerksCoreError(PerksErrorCode.VALIDATION_ERROR, '--port must be between 0 and 65535.');
      }
      const allowedHosts = (env.PERKS_UI_ALLOWED_HOSTS ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
      let server: StartedUiServer;
      try {
        server = await startUiServer({
          repo,
          getCatalog: currentCatalog,
          openCard: runtime.openCard ?? createOpenCardClient({ env, ...(runtime.fetchImpl ? { fetch: runtime.fetchImpl } : {}) }),
          staticDir: runtime.uiDir ?? (runtime.packageRoot ? path.join(runtime.packageRoot, 'dist', 'web') : undefined),
          port: uiPort,
          host: parsed.values.get('--host'),
          token: env.PERKS_UI_TOKEN?.trim() || undefined,
          trustProxyAuth: parsed.booleans.has('--trust-proxy-auth'),
          allowedHosts,
          now: getNow,
        });
      } catch (error) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          error instanceof Error ? error.message : 'Could not start the UI server.'
        );
      }

      const loopbackUrl = server.token !== undefined && server.url.includes('?t=');
      writeStdout(
        loopbackUrl
          ? `Perks Reminder UI: ${server.url}\nLedger: ${resolvedLedger.ledgerPath}\nPress Ctrl+C to stop.\n`
          : `Perks Reminder UI listening on port ${server.port} for ${allowedHosts.join(', ')} (authentication is the proxy's job).\nLedger: ${resolvedLedger.ledgerPath}\nPress Ctrl+C to stop.\n`
      );
      if (loopbackUrl && !parsed.booleans.has('--no-open')) openBrowser(server.url);

      const wait =
        runtime.waitForUiShutdown ??
        (() =>
          new Promise<void>((resolve) => {
            process.once('SIGINT', () => resolve());
            process.once('SIGTERM', () => resolve());
          }));
      try {
        await wait(server);
      } finally {
        await server.close();
      }
      return 0;
    }

    if (command === 'opencard') {
      const sub = parsed.positionals[1];
      const port =
        runtime.openCard ?? createOpenCardClient({ env, ...(runtime.fetchImpl ? { fetch: runtime.fetchImpl } : {}) });

      if (sub === 'search') {
        const query = parsed.positionals.slice(2).join(' ').trim();
        const country = parsed.values.get('--country');
        if (!query || (country !== undefined && country !== 'us' && country !== 'ca')) {
          throw new PerksCoreError(
            PerksErrorCode.VALIDATION_ERROR,
            'Usage: perks-reminder opencard search <query...> [--country us|ca] [--json]'
          );
        }
        const result = await searchOpenCard(repo, catalog, port, {
          query,
          ...(country ? { country: country as 'us' | 'ca' } : {}),
        });
        if (jsonMode) {
          writeStdout(`${JSON.stringify(result, null, 2)}\n`);
        } else if (result.results.length === 0) {
          writeStdout('No matching US or Canadian cards found in OpenCard DB.\n');
        } else {
          const lines = result.results.map((hit) => {
            const fee = hit.annualFee === null ? 'fee not published' : `fee ${hit.annualFee}`;
            const flag = hit.alreadyInCatalog
              ? `  [in catalog: ${hit.alreadyInCatalog}; use "perks-reminder add"]`
              : hit.alreadyImported
                ? '  [already imported]'
                : '';
            return `${hit.id}  ${hit.name} (${hit.issuer}, ${hit.country.toUpperCase()}, ${hit.status}, ${fee})${flag}`;
          });
          writeStdout(`${lines.join('\n')}\nImport with: perks-reminder opencard import <id> [--add]\n`);
        }
        return 0;
      }

      if (sub === 'import') {
        const openCardId = parsed.positionals[2];
        if (!openCardId) {
          throw new PerksCoreError(
            PerksErrorCode.VALIDATION_ERROR,
            'Usage: perks-reminder opencard import <openCardId> [--add] [--opened YYYY-MM-DD] [--nickname N] [--last4 D] [--player P] [--allow-discontinued] [--json]'
          );
        }
        const result = await importOpenCardCard(repo, catalog, port, {
          openCardId,
          addToWallet: parsed.booleans.has('--add'),
          openedDate: parsed.values.get('--opened'),
          nickname: parsed.values.get('--nickname'),
          playerLabel: parsed.values.get('--player'),
          lastFourDigits: parsed.values.get('--last4') ?? parsed.values.get('--last5'),
          allowDiscontinued: parsed.booleans.has('--allow-discontinued'),
          audit: { actor: 'human', toolName: 'import_card' },
          now: getNow(),
        });
        if (jsonMode) {
          writeStdout(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          const lines = [
            `${result.change === 'created' ? 'Imported' : result.change === 'updated' ? 'Updated' : 'Already up to date:'} ${result.card.name} (${result.card.cardCatalogKey}).`,
            `Tracked benefits: ${result.trackedBenefits.length}; kept as notes: ${result.card.notes.length}.`,
            result.card.sourceUrl ? `Issuer page: ${result.card.sourceUrl}` : 'No issuer page published.',
            result.walletCard ? `Added to your wallet (${result.walletCard.id}).` : 'Not added to your wallet; add it with: perks-reminder add ' + result.card.cardCatalogKey,
          ];
          if (result.auditId) lines.push(`Undo with: perks-reminder undo ${result.auditId}`);
          writeStdout(`${lines.join('\n')}\n`);
        }
        return 0;
      }

      if (sub === 'list') {
        const result = await listImportedCards(repo);
        if (jsonMode) {
          writeStdout(`${JSON.stringify(result, null, 2)}\n`);
        } else if (result.cards.length === 0) {
          writeStdout('No imported cards yet. Try: perks-reminder opencard search <name>\n');
        } else {
          writeStdout(
            `${result.cards
              .map(
                (card) =>
                  `${card.cardCatalogKey}  ${card.name} (${card.issuer}, ${card.currency}) — ${card.trackedCount} tracked, ${card.skippedCount} notes\n  source: ${card.sourceUrl ?? 'none'}\n  opencard: ${card.openCardUrl}`
              )
              .join('\n')}\n`
          );
        }
        return 0;
      }

      throw new PerksCoreError(
        PerksErrorCode.VALIDATION_ERROR,
        'Usage: perks-reminder opencard <search|import|list> ... (run "perks-reminder --help")'
      );
    }

    if (command === 'report-issue') {
      const validated = parseAgentIssueInput({
        category: parsed.values.get('--category'),
        title: parsed.values.get('--title') ?? '',
        description: parsed.values.get('--description') ?? '',
        ...(parsed.values.has('--card-slug') ? { cardSlug: parsed.values.get('--card-slug') } : {}),
        ...(parsed.values.has('--benefit-id') ? { benefitId: parsed.values.get('--benefit-id') } : {}),
        ...(parsed.values.has('--context') ? { sourceContext: parsed.values.get('--context') } : {}),
      });

      const link = reportAgentIssue(validated, { repo: env.PERKS_ISSUE_REPO?.trim() || undefined });
      const noOpen = parsed.booleans.has('--no-open');
      const opened = noOpen ? false : openBrowser(link.url);
      if (jsonMode) {
        writeStdout(`${JSON.stringify(link, null, 2)}\n`);
      } else {
        writeStdout(
          [
            `Prefilled GitHub issue for ${link.repo}${link.truncated ? ' (description truncated to fit the link)' : ''}:`,
            link.url,
            opened ? 'Opened in your browser; review it and click "Submit new issue".' : 'Open the link in a browser and click "Submit new issue".',
            '',
          ].join('\n')
        );
      }
      return 0;
    }

    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      `Unknown command "${command}". Run "perks-reminder --help" for usage.`
    );
  } catch (error) {
    if (isPerksCoreError(error)) {
      const payload = error.toPayload();
      if (jsonMode) {
        writeStderr(`${JSON.stringify({ error: payload }, null, 2)}\n`);
      } else {
        const lines = [`Error [${payload.code}]: ${payload.message}`];
        if (payload.candidates && payload.candidates.length > 0) {
          lines.push('Candidates:');
          for (const cand of payload.candidates) {
            if ('displayName' in cand) {
              const showDigits =
                cand.lastFourDigits && !cand.displayName.includes(cand.lastFourDigits);
              const showNick =
                cand.nickname && cand.displayName !== cand.nickname;
              const tags = [
                cand.playerLabel && !cand.displayName.includes(cand.playerLabel) ? `[${cand.playerLabel}]` : '',
                showDigits ? `••${cand.lastFourDigits}` : '',
                showNick ? `"${cand.nickname}"` : '',
              ]
                .filter(Boolean)
                .join(' ');
              lines.push(`  - ${cand.displayName}${tags ? ` ${tags}` : ''} (${cand.id})`);
            } else {
              lines.push(
                `  - ${cand.cardDisplayName ?? 'Card'} · ${cand.description} (${cand.benefitStatusId ?? cand.benefitCatalogKey ?? cand.customBenefitId})`
              );
            }
          }
        }
        writeStderr(`${lines.join('\n')}\n`);
      }
      return 1;
    }

    const message = error instanceof Error ? error.message : String(error);
    if (jsonMode) {
      writeStderr(
        `${JSON.stringify(
          { error: { code: PerksErrorCode.VALIDATION_ERROR, message } },
          null,
          2
        )}\n`
      );
    } else {
      writeStderr(`Error: ${message}\n`);
    }
    return 1;
  }
}
