/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { runCli } from '../cli-runner.js';
import { startStdioMcpServer } from '../mcp-stdio.js';
import { JsonLedgerRepository } from '../storage/json-ledger-repository.js';
import { makeImportedCard } from './helpers/imported-card.js';

const KEY = 'card:oc:us-example-travel-card';

describe('imported cards resolve through the stdio MCP server and CLI', () => {
  let tmpDir: string;
  let homeDir: string;
  let ledgerPath: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perks-overlay-'));
    homeDir = path.join(tmpDir, 'home');
    fs.mkdirSync(homeDir, { recursive: true });
    ledgerPath = path.join(tmpDir, 'ledger.json');
    await new JsonLedgerRepository({ ledgerPath }).upsertImportedCard(makeImportedCard(), {
      actor: 'agent',
      toolName: 'import_card',
    });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function connect() {
    const started = await startStdioMcpServer({
      ledgerPath,
      homeDir,
      env: {},
      stdin: new PassThrough(),
      stdout: new PassThrough(),
    });
    await started.transport.close();
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'overlay-test', version: '1.0.0' });
    await Promise.all([started.server.connect(st), client.connect(ct)]);
    return { client, started };
  }

  const text = (res: unknown) => JSON.parse(((res as { content: Array<{ text: string }> }).content)[0].text);

  it('list_catalog marks imported cards, and add_cards adds one by key', async () => {
    const { client, started } = await connect();
    try {
      const listed = text(await client.callTool({ name: 'list_catalog', arguments: { query: 'Example Travel' } }));
      const entry = listed.cards.find((c: { cardCatalogKey: string }) => c.cardCatalogKey === KEY);
      expect(entry).toBeDefined();
      expect(entry.source).toBe('imported');

      const curated = text(await client.callTool({ name: 'list_catalog', arguments: { query: 'Platinum' } }));
      expect(curated.cards.every((c: { source: string }) => c.source === 'catalog')).toBe(true);

      const added = await client.callTool({
        name: 'add_cards',
        arguments: { cards: [{ cardCatalogKey: KEY, openedDate: '2026-03-01' }] },
      });
      expect(added.isError).toBeFalsy();
      const summary = text(await client.callTool({ name: 'get_wallet_summary', arguments: {} }));
      expect(JSON.stringify(summary)).toContain('Example Travel Card');
    } finally {
      await client.close();
      await started.close();
    }
  });

  it('CLI status sees an imported card added through the shared ledger', async () => {
    const { client, started } = await connect();
    try {
      await client.callTool({ name: 'add_cards', arguments: { cards: [{ cardCatalogKey: KEY, openedDate: '2026-03-01' }] } });
    } finally {
      await client.close();
      await started.close();
    }
    let stdout = '';
    const code = await runCli(['status', '--ledger', ledgerPath, '--json'], {
      env: {},
      homeDir,
      cacheDir: path.join(homeDir, '.perks-reminder'),
      cwd: tmpDir,
      now: () => new Date('2026-12-27T12:00:00.000Z'),
      writeStdout: (s) => {
        stdout += s;
      },
    });
    expect(code).toBe(0);
    expect(stdout).toContain('Example Travel Card');
  });
});
