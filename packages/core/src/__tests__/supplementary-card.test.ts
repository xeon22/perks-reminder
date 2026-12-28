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

  it('adds the supplementary fee to the card, to the fee totals, and to net ROI', async () => {
    const repo = newRepo();
    await addCards(repo, catalog, { cards: [{ cardCatalogKey: 'card:csp' }], now: NOW });
    const base = await getWalletSummary(repo, catalog, { now: NOW });
    const csp = base.cards[0];

    await addCards(repo, catalog, { cards: [{ cardCatalogKey: 'card:csp', supplementaryCard: true, supplementaryCardFee: 50 }], now: NOW });
    const after = await getWalletSummary(repo, catalog, { now: NOW });
    const withFee = after.cards.find((c) => c.supplementaryCard)!;
    expect(withFee).toMatchObject({ annualFeeAmount: csp.annualFeeAmount, supplementaryCardFee: 50, totalAnnualFee: csp.annualFeeAmount + 50 });
    expect(csp).toMatchObject({ supplementaryCardFee: 0, totalAnnualFee: csp.annualFeeAmount });
    expect(after.totals.annualFeesUsd).toBe(base.totals.annualFeesUsd + csp.annualFeeAmount + 50);
    expect(after.totalsByCurrency.USD.annualFees).toBe(after.totals.annualFeesUsd);
    expect(after.totals.netRoiUsd).toBeCloseTo(after.totals.claimedUsd - after.totals.annualFeesUsd, 2);
  });

  it('ignores a stored supplementary fee while the flag is off, and counts it again when turned back on', async () => {
    const repo = newRepo();
    const added = await addCards(repo, catalog, { cards: [{ cardCatalogKey: 'card:csp', supplementaryCard: true, supplementaryCardFee: 50 }], now: NOW });
    const id = added.cards[0].id;
    const on = (await getWalletSummary(repo, catalog, { now: NOW })).cards[0].totalAnnualFee;
    await updateCard(repo, catalog, { cardId: id, supplementaryCard: false, now: NOW });
    const off = (await getWalletSummary(repo, catalog, { now: NOW })).cards[0];
    expect(off.supplementaryCardFee).toBe(0);
    expect(off.totalAnnualFee).toBe(on - 50);
    await updateCard(repo, catalog, { cardId: id, supplementaryCard: true, now: NOW });
    expect((await getWalletSummary(repo, catalog, { now: NOW })).cards[0].totalAnnualFee).toBe(on);
    await updateCard(repo, catalog, { cardId: id, supplementaryCardFee: 75, now: NOW });
    expect((await getWalletSummary(repo, catalog, { now: NOW })).cards[0].supplementaryCardFee).toBe(75);
  });

  it('rejects a negative supplementary fee', async () => {
    const repo = newRepo();
    await expect(
      addCards(repo, catalog, { cards: [{ cardCatalogKey: 'card:csp', supplementaryCard: true, supplementaryCardFee: -5 }], now: NOW })
    ).rejects.toBeDefined();
  });
});
