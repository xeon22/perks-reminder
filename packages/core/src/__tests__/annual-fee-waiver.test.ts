/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import { addCards, getDefaultCatalogIndex, getWalletSummary, InMemoryLedgerRepository, updateCard } from '../index.js';

const NOW = new Date('2026-12-27T12:00:00.000Z');
const catalog = getDefaultCatalogIndex();
const newRepo = () => new InMemoryLedgerRepository({ catalog, now: () => NOW });

describe('annual fee waiver', () => {
  it('defaults to not waived and can be set when adding', async () => {
    const repo = newRepo();
    await addCards(repo, catalog, { cards: [{ cardCatalogKey: 'card:csp' }, { cardCatalogKey: 'card:csp', annualFeeWaived: true }], now: NOW });
    const cards = (await getWalletSummary(repo, catalog, { now: NOW })).cards;
    expect(cards.map((c) => c.annualFeeWaived).sort()).toEqual([false, true]);
  });

  it('removes the waived fee from the card, the fee totals and net ROI, but keeps the list fee for display', async () => {
    const repo = newRepo();
    const added = await addCards(repo, catalog, { cards: [{ cardCatalogKey: 'card:csp' }], now: NOW });
    const id = added.cards[0].id;
    const before = await getWalletSummary(repo, catalog, { now: NOW });
    const fee = before.cards[0].annualFeeAmount;
    expect(fee).toBeGreaterThan(0);

    await updateCard(repo, catalog, { cardId: id, annualFeeWaived: true, now: NOW });
    const after = await getWalletSummary(repo, catalog, { now: NOW });
    expect(after.cards[0]).toMatchObject({ annualFeeWaived: true, annualFeeAmount: fee, totalAnnualFee: 0 });
    expect(after.totals.annualFeesUsd).toBe(before.totals.annualFeesUsd - fee);
    expect(after.totalsByCurrency.USD.annualFees).toBe(after.totals.annualFeesUsd);
    expect(after.totals.netRoiUsd).toBeCloseTo(after.totals.claimedUsd - after.totals.annualFeesUsd, 2);

    await updateCard(repo, catalog, { cardId: id, annualFeeWaived: false, now: NOW });
    expect((await getWalletSummary(repo, catalog, { now: NOW })).cards[0].totalAnnualFee).toBe(fee);
  });

  it('waives only the card’s own fee: an enabled supplementary card fee is still charged', async () => {
    const repo = newRepo();
    await addCards(repo, catalog, {
      cards: [{ cardCatalogKey: 'card:csp', annualFeeWaived: true, supplementaryCard: true, supplementaryCardFee: 50 }],
      now: NOW,
    });
    expect((await getWalletSummary(repo, catalog, { now: NOW })).cards[0]).toMatchObject({ totalAnnualFee: 50, supplementaryCardFee: 50 });
  });

  it('survives export and import, and a ledger written before the field existed still loads', async () => {
    const repo = newRepo();
    await addCards(repo, catalog, { cards: [{ cardCatalogKey: 'card:csp', annualFeeWaived: true }], now: NOW });
    const doc = await repo.exportLedgerV2();
    expect(doc.cards[0].annualFeeWaived).toBe(true);
    const legacy = JSON.parse(JSON.stringify(doc));
    delete legacy.cards[0].annualFeeWaived;
    const other = newRepo();
    await other.importLedgerV2(legacy, { mode: 'replace' });
    expect((await getWalletSummary(other, catalog, { now: NOW })).cards[0].annualFeeWaived).toBe(false);
  });
});
