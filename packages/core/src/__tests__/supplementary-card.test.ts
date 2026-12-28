/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import { addCards, getDefaultCatalogIndex, getWalletSummary, InMemoryLedgerRepository, updateCard } from '../index.js';

const NOW = new Date('2026-12-27T12:00:00.000Z');
const catalog = getDefaultCatalogIndex();
const newRepo = () => new InMemoryLedgerRepository({ catalog, now: () => NOW });

describe('supplementary card flag', () => {
  it('defaults to off, can be set when adding, and is reported in the wallet summary', async () => {
    const repo = newRepo();
    await addCards(repo, catalog, { cards: [{ cardCatalogKey: 'card:csp' }], now: NOW });
    await addCards(repo, catalog, { cards: [{ cardCatalogKey: 'card:csp', supplementaryCard: true }], now: NOW });
    const summary = await getWalletSummary(repo, catalog, { now: NOW });
    expect(summary.cards.map((c) => c.supplementaryCard).sort()).toEqual([false, true]);
  });

  it('can be toggled with updateCard and back off again', async () => {
    const repo = newRepo();
    const added = await addCards(repo, catalog, { cards: [{ cardCatalogKey: 'card:csp' }], now: NOW });
    const id = added.cards[0].id;
    await updateCard(repo, catalog, { cardId: id, supplementaryCard: true, now: NOW });
    expect((await getWalletSummary(repo, catalog, { now: NOW })).cards[0].supplementaryCard).toBe(true);
    await updateCard(repo, catalog, { cardId: id, supplementaryCard: false, now: NOW });
    expect((await getWalletSummary(repo, catalog, { now: NOW })).cards[0].supplementaryCard).toBe(false);
  });

  it('survives export and import, and a ledger written before the field existed still loads', async () => {
    const repo = newRepo();
    await addCards(repo, catalog, { cards: [{ cardCatalogKey: 'card:csp', supplementaryCard: true }], now: NOW });
    const doc = await repo.exportLedgerV2();
    expect(doc.cards[0].supplementaryCard).toBe(true);

    const legacy = JSON.parse(JSON.stringify(doc));
    delete legacy.cards[0].supplementaryCard;
    const other = newRepo();
    await other.importLedgerV2(legacy, { mode: 'replace' });
    expect((await getWalletSummary(other, catalog, { now: NOW })).cards[0].supplementaryCard).toBe(false);
  });
});
