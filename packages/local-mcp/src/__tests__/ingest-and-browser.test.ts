/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createEmptyLedgerDocumentV2,
  getDefaultCatalogIndex,
  InMemoryLedgerRepository,
  addCards,
  setBenefitUsage,
  setTrackingMode,
  BenefitTrackingMode,
} from '@perks-reminder/core';
import { runCli, type CliRuntimeOptions } from '../cli-runner.js';
import {
  DEFAULT_WEB_URL,
  deleteStoredCredentials,
  readStoredCredentials,
  resolveCredentialsPath,
  resolveWebUrl,
  toPublicCredentialsSummary,
  writeStoredCredentials,
} from '../storage/credentials.js';
import { isSafeBrowserUrl, openUrlInBrowser } from '../browser.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('credentials storage (0o600 atomic writes & env precedence)', () => {
  let tmpDir: string;
  let homeDir: string;

  beforeEach(() => {
    tmpDir = makeTempDir('perks-creds-');
    homeDir = path.join(tmpDir, 'home');
    fs.mkdirSync(homeDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('resolves PERKS_CREDENTIALS_PATH over default ~/.perks-reminder/credentials.json and writes atomically with 0o600 permissions', () => {
    const defaultPath = resolveCredentialsPath({ env: {}, homeDir });
    expect(defaultPath).toBe(path.join(homeDir, '.perks-reminder', 'credentials.json'));

    const customEnvPath = path.join(tmpDir, 'custom', 'creds.json');
    const resolvedEnv = resolveCredentialsPath({
      env: { PERKS_CREDENTIALS_PATH: customEnvPath },
      homeDir,
    });
    expect(resolvedEnv).toBe(customEnvPath);

    const rawPat = 'pr_pat_SUPER_SECRET_NEVER_PRINT_TOKEN_1234567890';
    const savedPath = writeStoredCredentials(
      {
        webUrl: 'https://www.perks-reminder.com/',
        token: rawPat,
        tokenPrefix: 'pr_pat_SUPER',
        email: 'alice@example.com',
        name: 'Alice',
        createdAt: '2026-12-05T12:00:00.000Z',
      },
      { env: { PERKS_CREDENTIALS_PATH: customEnvPath }, homeDir }
    );
    expect(savedPath).toBe(customEnvPath);

    if (process.platform !== 'win32') {
      const stat = fs.statSync(savedPath);
      expect(stat.mode & 0o777).toBe(0o600);
    }

    const loaded = readStoredCredentials({
      env: { PERKS_CREDENTIALS_PATH: customEnvPath },
      homeDir,
    });
    expect(loaded).toEqual({
      webUrl: DEFAULT_WEB_URL,
      token: rawPat,
      tokenPrefix: 'pr_pat_SUPER',
      email: 'alice@example.com',
      name: 'Alice',
      createdAt: '2026-12-05T12:00:00.000Z',
    });

    const pub = toPublicCredentialsSummary(loaded!);
    expect(pub).not.toHaveProperty('token');
    expect(JSON.stringify(pub)).not.toContain(rawPat);

    expect(resolveWebUrl({ env: {}, storedWebUrl: 'http://127.0.0.1:4321/' })).toBe(
      'http://127.0.0.1:4321'
    );
    expect(
      resolveWebUrl({
        env: { PERKS_WEB_URL: 'https://staging.example.com/' },
        storedWebUrl: 'http://127.0.0.1:4321',
      })
    ).toBe('https://staging.example.com');
    expect(
      resolveWebUrl({
        cliWebUrl: 'http://127.0.0.1:9999/',
        env: { PERKS_WEB_URL: 'https://staging.example.com' },
        storedWebUrl: 'http://127.0.0.1:4321',
      })
    ).toBe('http://127.0.0.1:9999');

    const del1 = deleteStoredCredentials({
      env: { PERKS_CREDENTIALS_PATH: customEnvPath },
      homeDir,
    });
    expect(del1.deleted).toBe(true);
    const del2 = deleteStoredCredentials({
      env: { PERKS_CREDENTIALS_PATH: customEnvPath },
      homeDir,
    });
    expect(del2.deleted).toBe(false);
    expect(
      readStoredCredentials({ env: { PERKS_CREDENTIALS_PATH: customEnvPath }, homeDir })
    ).toBeNull();
  });
});

describe('perks-reminder CLI ingest, browser URL safety, and non-monetary status formatting', () => {
  const fixedNow = new Date('2026-12-05T12:00:00.000Z');
  let tmpDir: string;
  let homeDir: string;

  beforeEach(() => {
    tmpDir = makeTempDir('perks-cli-sync-');
    homeDir = path.join(tmpDir, 'home');
    fs.mkdirSync(homeDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function execCli(
    argv: string[],
    extra: Partial<CliRuntimeOptions> = {}
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    let stdout = '';
    let stderr = '';
    const code = await runCli(argv, {
      env: {},
      homeDir,
      cacheDir: path.join(homeDir, '.perks-reminder'),
      cwd: tmpDir,
      now: () => fixedNow,
      isTTY: false,
      sleep: async () => {},
      openBrowser: () => true,
      writeStdout: (chunk) => {
        stdout += chunk;
      },
      writeStderr: (chunk) => {
        stderr += chunk;
      },
      ...extra,
    });
    return { code, stdout, stderr };
  }

  it('runs perks-reminder ingest from file and stdin with --dry-run, idempotency replay, and formats non-monetary perks cleanly in status & ingest', async () => {
    const ledgerPath = path.join(tmpDir, 'ingest-ledger.json');
    const payloadPath = path.join(tmpDir, 'payload.json');

    const payload = {
      cards: [
        {
          card: 'Amex Plat',
          lastFourDigits: '10001',
          playerLabel: 'P1',
          benefits: [
            { benefit: 'Monthly Uber Cash', trackingMode: 'AUTO_CLAIM' },
            { benefit: 'Equinox', trackingMode: 'IGNORE' },
            { benefit: 'Lululemon', status: 'completed', usedAmount: 75 },
            { benefit: 'Uber Cash', status: 'completed' },
          ],
        },
        {
          card: 'Hilton Aspire',
          lastFourDigits: '30003',
          playerLabel: 'P1',
          benefits: [
            { benefit: 'Annual Free Night Reward', status: 'completed' },
          ],
        },
        {
          card: 'Totally Fake Mystery Card',
        },
      ],
      idempotencyKey: 'cli-ingest-key-1',
    };
    fs.writeFileSync(payloadPath, JSON.stringify(payload, null, 2), 'utf8');

    // 1. Dry-run preview does not mutate ledger
    const dryRunRes = await execCli([
      'ingest',
      payloadPath,
      '--dry-run',
      '--ledger',
      ledgerPath,
      '--json',
    ]);
    expect(dryRunRes.code).toBe(0);
    const dryRunData = JSON.parse(dryRunRes.stdout);
    expect(dryRunData.applied).toBe(false);
    expect(dryRunData.cardsCreated).toHaveLength(2);
    expect(dryRunData.unresolved).toHaveLength(1);

    // Ledger should still be empty after dry-run
    const afterDry = await execCli(['status', '--ledger', ledgerPath, '--json']);
    expect(JSON.parse(afterDry.stdout).isEmpty).toBe(true);

    // 2. Apply via human-readable CLI output
    const applyRes = await execCli(['ingest', payloadPath, '--ledger', ledgerPath]);
    expect(applyRes.code).toBe(0);
    expect(applyRes.stdout).toContain('Ingest (applied)');
    expect(applyRes.stdout).toContain('Cards created (2):');
    expect(applyRes.stdout).toContain('Annual Free Night Reward: completed (non-monetary)');
    expect(applyRes.stdout).toContain('Tracking modes updated (2):');
    expect(applyRes.stdout).toContain('Needs disambiguation (1):');
    expect(applyRes.stdout).toContain('Unresolved (1):');
    expect(applyRes.stdout).toContain('Undo with: perks-reminder undo aud_');

    // 3. Replay with identical payload over stdin (-) returns replayed: true
    const replayRes = await execCli(['ingest', '-', '--ledger', ledgerPath, '--json'], {
      readStdinBuffer: async () => Buffer.from(JSON.stringify(payload), 'utf8'),
    });
    expect(replayRes.code).toBe(0);
    expect(JSON.parse(replayRes.stdout).replayed).toBe(true);

    // 4. Verify non-monetary status formatting on Hilton Aspire Annual Free Night Reward
    // Completed non-monetary perk should render "completed (non-monetary)" (never "$0 left (used $0/$0)")
    const completedStatus = await execCli([
      'status',
      '--status',
      'completed',
      '--ledger',
      ledgerPath,
    ]);
    expect(completedStatus.code).toBe(0);
    expect(completedStatus.stdout).toContain(
      'Annual Free Night Reward: completed (non-monetary)'
    );
    expect(completedStatus.stdout).not.toContain('used $0/$0');

    // Mark Annual Free Night Reward unused -> open status should render "open (non-monetary)"
    const markUnused = await execCli([
      'use',
      'Hilton Aspire',
      'Annual Free Night Reward',
      '--unused',
      '--ledger',
      ledgerPath,
      '--json',
    ]);
    expect(markUnused.code).toBe(0);

    const openStatus = await execCli(['status', '--status', 'open', '--ledger', ledgerPath]);
    expect(openStatus.code).toBe(0);
    expect(openStatus.stdout).toContain('Annual Free Night Reward: open (non-monetary)');
    expect(openStatus.stdout).not.toContain('$0 left (used $0/$0)');
  });

  it('rejects non-http(s) and shell-metacharacter URLs in isSafeBrowserUrl and openUrlInBrowser', async () => {
    expect(isSafeBrowserUrl('https://example.com/issues/new?title=Hello')).toBe(true);
    expect(isSafeBrowserUrl('http://127.0.0.1:3000/?t=abc')).toBe(true);

    const maliciousUrls = [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://evil.example/auth/cli?code=ABCD&calc.exe',
      'https://evil.example/auth/cli?code=ABCD|whoami',
      'https://evil.example/auth/cli?code=ABCD;id',
      'https://evil.example/auth/cli?code=ABCD^calc',
      'https://evil.example/auth/cli?code=ABCD>out',
      'https://evil.example/auth/cli?code=ABCD\ncalc',
      'https://evil.example/auth/cli?code=ABCD EFGH',
      'https://user:pass@evil.example/auth/cli?code=ABCD-EFGH',
    ];

    for (const badUrl of maliciousUrls) {
      expect(isSafeBrowserUrl(badUrl)).toBe(false);
      expect(openUrlInBrowser(badUrl, 'win32')).toBe(false);
      expect(openUrlInBrowser(badUrl, 'darwin')).toBe(false);
    }
  });
});
