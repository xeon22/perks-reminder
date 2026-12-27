/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonLedgerRepository } from '../storage/json-ledger-repository.js';

const audit = { actor: 'agent' as const, toolName: 'test' };
const card = (n: number) => ({ cardCatalogKey: 'card:csp', name: `Card ${n}`, issuer: 'Chase' });

describe('cross-process ledger writes', () => {
  let dir: string;
  let ledgerPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perks-lock-'));
    ledgerPath = path.join(dir, 'ledger.json');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('two writers with separate queues (as two processes would have) lose no writes', async () => {
    const a = new JsonLedgerRepository({ ledgerPath });
    const b = new JsonLedgerRepository({ ledgerPath });
    await a.createCards([card(0)], audit);
    const work = [] as Promise<unknown>[];
    for (let i = 1; i <= 15; i += 1) {
      work.push(a.createCards([card(i)], audit));
      work.push(b.createCards([card(100 + i)], audit));
    }
    await Promise.all(work);
    const doc = await new JsonLedgerRepository({ ledgerPath }).exportLedgerV2();
    expect(doc.cards).toHaveLength(31);
    expect(doc.revision).toBe(31);
  });

  it('recovers from a stale lock file left by a crashed process', async () => {
    const repo = new JsonLedgerRepository({ ledgerPath });
    await repo.createCards([card(0)], audit);
    const lock = `${ledgerPath}.lock`;
    fs.writeFileSync(lock, 'dead');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    await repo.createCards([card(1)], audit);
    expect((await repo.exportLedgerV2()).cards).toHaveLength(2);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('releases the lock when the transaction fails', async () => {
    const repo = new JsonLedgerRepository({ ledgerPath });
    await expect(repo.deleteCard('missing', audit)).rejects.toBeDefined();
    expect(fs.existsSync(`${ledgerPath}.lock`)).toBe(false);
  });
});
