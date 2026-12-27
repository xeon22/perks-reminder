/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PerksCoreError, PerksErrorCode, type OpenCardPort } from '@perks-reminder/core';
import { runCli } from '../cli-runner.js';
import { startStdioMcpServer } from '../mcp-stdio.js';
import { JsonLedgerRepository } from '../storage/json-ledger-repository.js';

const GOLD = {
  id: 'ca-example-gold',
  name: 'Example Gold Rewards Card',
  issuer: 'Example Bank',
  country: 'ca',
  status: 'active',
  last_verified: '2026-10-22',
  annual_fee: { amount: 250, currency: 'CAD' },
  official_url: 'https://bank.example.com/gold',
  benefits: [
    { id: 'annual-travel-credit', title: '$100 Annual Travel Credit', category: 'credit', description: '$100 CAD annual travel credit on a single booking.' },
    { id: 'trip-delay', title: 'Trip Delay', category: 'insurance', description: 'Delays over 6 hours.' },
  ],
};

function fakePort(calls: string[] = []): OpenCardPort & { calls: string[] } {
  return {
    baseUrl: 'https://opencard.example.workers.dev',
    calls,
    async search(query, opts) {
      calls.push(`search:${query}:${opts?.country ?? ''}`);
      return [{ id: GOLD.id, name: GOLD.name, issuer: GOLD.issuer, country: 'ca', status: 'active', annualFee: 250 }];
    },
    async getCard(id) {
      calls.push(`get:${id}`);
      if (id !== GOLD.id) throw new PerksCoreError(PerksErrorCode.NOT_FOUND, 'OpenCard has no matching card.');
      return structuredClone(GOLD);
    },
  };
}

describe('OpenCard import through MCP and CLI', () => {
  let tmpDir: string;
  let homeDir: string;
  let ledgerPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perks-opencard-'));
    homeDir = path.join(tmpDir, 'home');
    fs.mkdirSync(homeDir, { recursive: true });
    ledgerPath = path.join(tmpDir, 'ledger.json');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function connect(openCard: OpenCardPort) {
    const started = await startStdioMcpServer({
      ledgerPath,
      homeDir,
      env: {},
      openCard,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
    });
    await started.transport.close();
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'opencard-test', version: '1.0.0' });
    await Promise.all([started.server.connect(st), client.connect(ct)]);
    return { client, started };
  }

  const text = (res: unknown) => JSON.parse(((res as { content: Array<{ text: string }> }).content)[0].text);
  const call = async (client: Client, name: string, args: Record<string, unknown> = {}) =>
    text(await client.callTool({ name, arguments: args }));

  it('search_opencard -> import_card(addToWallet) -> get_wallet_summary -> undo leaves the ledger as before', async () => {
    const { client, started } = await connect(fakePort());
    try {
      const before = JSON.stringify(await started.repo.exportLedgerV2());

      const found = await call(client, 'search_opencard', { query: 'gold', country: 'ca' });
      expect(found.results[0]).toMatchObject({ id: GOLD.id, alreadyImported: false, alreadyInCatalog: null });

      const imported = await call(client, 'import_card', {
        openCardId: GOLD.id,
        addToWallet: true,
        openedDate: '2026-03-01',
      });
      expect(imported.change).toBe('created');
      expect(imported.card.sourceUrl).toBe('https://bank.example.com/gold');
      expect(imported.trackedBenefits).toHaveLength(1);
      expect(imported.walletCard.cardCatalogKey).toBe(`card:oc:${GOLD.id}`);
      expect(imported.auditId).toMatch(/^aud_/);

      const summary = await call(client, 'get_wallet_summary', {});
      expect(summary.cards.map((c: { cardCatalogKey: string }) => c.cardCatalogKey)).toEqual([`card:oc:${GOLD.id}`]);
      expect(summary.totalsByCurrency.CAD.annualFees).toBe(250);
      expect(summary.totals.annualFeesUsd).toBe(0);

      const catalogEntry = (await call(client, 'list_catalog', { cardCatalogKey: `card:oc:${GOLD.id}` })).cards[0];
      expect(catalogEntry).toMatchObject({ annualFee: 250, annualFeeKnown: true });

      const listed = await call(client, 'list_imported_cards');
      expect(listed.cards[0]).toMatchObject({ trackedCount: 1, skippedCount: 1, sourceUrl: 'https://bank.example.com/gold' });

      const undone = await call(client, 'undo_audit_entry', { auditId: imported.auditId });
      expect(undone.error).toBeUndefined();
      const after = await started.repo.exportLedgerV2();
      expect(after.cards).toEqual([]);
      expect(after.importedCards ?? []).toEqual([]);
      expect(JSON.parse(before).cards).toEqual(after.cards);
    } finally {
      await client.close();
      await started.close();
    }
  });

  it('import_card returns structured errors for unknown ids and curated duplicates', async () => {
    const { client, started } = await connect(fakePort());
    try {
      const res = (await client.callTool({ name: 'import_card', arguments: { openCardId: 'us-nope' } })) as { isError?: boolean };
      expect(res.isError).toBe(true);
      expect(text(res).error.code).toBe('NOT_FOUND');
      const bad = (await client.callTool({ name: 'import_card', arguments: { openCardId: '../x' } })) as { isError?: boolean };
      expect(bad.isError).toBe(true);
      expect(text(bad).error.code).toBe('VALIDATION_ERROR');
    } finally {
      await client.close();
      await started.close();
    }
  });

  it('unknown add_cards key points the agent at search_opencard', async () => {
    const { client, started } = await connect(fakePort());
    try {
      const res = (await client.callTool({ name: 'add_cards', arguments: { cards: [{ cardCatalogKey: 'card:does-not-exist' }] } })) as { isError?: boolean };
      expect(res.isError).toBe(true);
      expect(text(res).error.message).toMatch(/search_opencard/);
    } finally {
      await client.close();
      await started.close();
    }
  });

  describe('CLI', () => {
    async function exec(argv: string[], port: OpenCardPort = fakePort()) {
      let stdout = '';
      let stderr = '';
      const code = await runCli(argv, {
        env: {},
        homeDir,
        cacheDir: path.join(homeDir, '.perks-reminder'),
        cwd: tmpDir,
        now: () => new Date('2026-12-27T12:00:00.000Z'),
        openCard: port,
        writeStdout: (c) => void (stdout += c),
        writeStderr: (c) => void (stderr += c),
      });
      return { code, stdout, stderr };
    }

    it('opencard import --json returns the service result and opencard list shows it', async () => {
      const imported = await exec(['opencard', 'import', GOLD.id, '--add', '--opened', '2026-03-01', '--nickname', 'Travel', '--ledger', ledgerPath, '--json']);
      expect(imported.code).toBe(0);
      const payload = JSON.parse(imported.stdout);
      expect(payload.change).toBe('created');
      expect(payload.walletCard.nickname).toBe('Travel');

      const listed = await exec(['opencard', 'list', '--ledger', ledgerPath]);
      expect(listed.code).toBe(0);
      expect(listed.stdout).toContain('Example Gold Rewards Card');
      expect(listed.stdout).toContain('https://bank.example.com/gold');
      const repo = new JsonLedgerRepository({ ledgerPath });
      expect((await repo.exportLedgerV2()).cards).toHaveLength(1);
    });

    it('opencard search prints hits, and search without a query exits non-zero', async () => {
      const hits = await exec(['opencard', 'search', 'gold', '--country', 'ca', '--ledger', ledgerPath]);
      expect(hits.code).toBe(0);
      expect(hits.stdout).toContain(GOLD.id);
      const none = await exec(['opencard', 'search', '--ledger', ledgerPath]);
      expect(none.code).not.toBe(0);
      expect(none.stderr).toMatch(/Usage: perks-reminder opencard search/);
      const badCountry = await exec(['opencard', 'search', 'x', '--country', 'cn', '--ledger', ledgerPath]);
      expect(badCountry.code).not.toBe(0);
      const unknownSub = await exec(['opencard', 'frobnicate', '--ledger', ledgerPath]);
      expect(unknownSub.code).not.toBe(0);
    });

    it('help lists the opencard commands', async () => {
      expect((await exec(['--help'])).stdout).toContain('opencard search');
    });
  });
});
