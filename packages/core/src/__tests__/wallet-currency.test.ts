/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import {
  addCards,
  getDefaultCatalogIndex,
  getWalletSummary,
  InMemoryLedgerRepository,
  setBenefitUsage,
  withImportedCards,
} from '../index.js';
import { makeImportedCard } from './fixtures/imported-card.js';

const NOW = new Date('2026-12-27T12:00:00.000Z');
const curated = getDefaultCatalogIndex();

async function setup() {
  const repo = new InMemoryLedgerRepository({ catalog: curated, now: () => NOW });
  const cad = makeImportedCard({
    id: 'card:oc:ca-example-gold',
    cardCatalogKey: 'card:oc:ca-example-gold',
    name: 'Example CAD Gold',
    country: 'ca',
    currency: 'CAD',
    annualFee: 250,
    benefits: [
      {
        catalogKey: 'benefit:oc:ca-example-gold:travel-credit',
        description: '$100 annual travel credit',
        category: 'Travel',
        maxAmount: 100,
        frequency: 'YEARLY',
        cycleAlignment: 'CARD_ANNIVERSARY',
      },
    ],
  });
  const noFee = makeImportedCard({
    id: 'card:oc:us-example-nofee',
    cardCatalogKey: 'card:oc:us-example-nofee',
    name: 'Example No Published Fee',
    annualFee: null,
    benefits: [],
  });
  await repo.upsertImportedCard(cad, { actor: 'agent', toolName: 't' }, { now: NOW });
  await repo.upsertImportedCard(noFee, { actor: 'agent', toolName: 't' }, { now: NOW });
  const catalog = withImportedCards(curated, await repo.listImportedCards());
  return { repo, catalog };
}

describe('currency-aware wallet summary', () => {
  it('never mixes USD and CAD in one total', async () => {
    const { repo, catalog } = await setup();
    await addCards(repo, catalog, {
      cards: [
        { cardCatalogKey: 'card:csp', openedDate: '2026-01-10' },
        { cardCatalogKey: 'card:oc:ca-example-gold', openedDate: '2026-02-01' },
      ],
      now: NOW,
    });
    await setBenefitUsage(repo, catalog, {
      cardQuery: 'Example CAD Gold',
      benefitQuery: 'travel credit',
      usedAmount: 40,
      now: NOW,
    });
    const summary = await getWalletSummary(repo, catalog, { now: NOW, status: 'all' });

    expect(summary.totalsByCurrency.CAD).toMatchObject({ annualFees: 250, claimed: 40, netRoi: -210 });
    expect(summary.totalsByCurrency.USD.annualFees).toBe(95);
    expect(summary.totalsByCurrency.USD.claimed).toBe(0);
    // legacy USD-named fields describe USD only
    expect(summary.totals.annualFeesUsd).toBe(95);
    expect(summary.totals.claimedUsd).toBe(0);
    const byKey = Object.fromEntries(summary.cards.map((c) => [c.cardCatalogKey, c]));
    expect(byKey['card:csp'].currency).toBe('USD');
    expect(byKey['card:oc:ca-example-gold'].currency).toBe('CAD');
  });

  it('excludes an unpublished fee from fee totals and flags it', async () => {
    const { repo, catalog } = await setup();
    await addCards(repo, catalog, {
      cards: [{ cardCatalogKey: 'card:oc:us-example-nofee' }, { cardCatalogKey: 'card:csp', openedDate: '2026-01-10' }],
      now: NOW,
    });
    const summary = await getWalletSummary(repo, catalog, { now: NOW });
    const noFee = summary.cards.find((c) => c.cardCatalogKey === 'card:oc:us-example-nofee')!;
    expect(noFee.annualFeeKnown).toBe(false);
    expect(summary.cards.find((c) => c.cardCatalogKey === 'card:csp')!.annualFeeKnown).toBe(true);
    expect(summary.totalsByCurrency.USD.annualFees).toBe(95);
    expect(summary.totals.annualFeesUsd).toBe(95);
  });

  it('stores no fee for an unpublished-fee card, so a later published fee is picked up', async () => {
    const { repo, catalog } = await setup();
    await addCards(repo, catalog, { cards: [{ cardCatalogKey: 'card:oc:us-example-nofee' }], now: NOW });
    expect((await repo.exportLedgerV2()).cards[0].annualFeeAmount).toBeNull();
    expect(catalog.getCardByKey('card:oc:us-example-nofee')?.annualFeeKnown).toBe(false);

    const noFee = (await repo.listImportedCards()).find((c) => c.id === 'card:oc:us-example-nofee')!;
    await repo.upsertImportedCard(
      { ...noFee, annualFee: 95, provenance: { ...noFee.provenance, lastVerified: '2026-12-01' } },
      { actor: 'agent', toolName: 't' },
      { now: NOW }
    );
    const refreshed = withImportedCards(curated, await repo.listImportedCards());
    const card = (await getWalletSummary(repo, refreshed, { now: NOW })).cards[0];
    expect(card).toMatchObject({ annualFeeAmount: 95, annualFeeKnown: true });
  });

  it('keeps a curated-only wallet identical to the legacy USD totals', async () => {
    const repo = new InMemoryLedgerRepository({ catalog: curated, now: () => NOW });
    await addCards(repo, curated, { shorthand: 'plat, csp', now: NOW });
    const summary = await getWalletSummary(repo, curated, { now: NOW });
    expect(summary.totalsByCurrency.CAD).toEqual({ claimed: 0, remaining: 0, annualFees: 0, netRoi: 0 });
    expect(summary.totalsByCurrency.USD).toEqual({
      claimed: summary.totals.claimedUsd,
      remaining: summary.totals.remainingUsd,
      annualFees: summary.totals.annualFeesUsd,
      netRoi: summary.totals.netRoiUsd,
    });
    expect(summary.cards.every((c) => c.currency === 'USD' && c.annualFeeKnown)).toBe(true);
  });

  it('does not count a CAD card benefit in USD remaining', async () => {
    const { repo, catalog } = await setup();
    await addCards(repo, catalog, {
      cards: [{ cardCatalogKey: 'card:oc:ca-example-gold', openedDate: '2026-02-01' }],
      now: NOW,
    });
    const summary = await getWalletSummary(repo, catalog, { now: NOW });
    expect(summary.totals.remainingUsd).toBe(0);
    expect(summary.totalsByCurrency.CAD.remaining).toBe(100);
  });

  it('reports an empty wallet with zeroed totalsByCurrency', async () => {
    const repo = new InMemoryLedgerRepository({ catalog: curated, now: () => NOW });
    const summary = await getWalletSummary(repo, curated, { now: NOW });
    expect(summary.isEmpty).toBe(true);
    expect(summary.totalsByCurrency.USD).toEqual({ claimed: 0, remaining: 0, annualFees: 0, netRoi: 0 });
  });
});
