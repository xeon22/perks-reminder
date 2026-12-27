/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import {
  addCards,
  getDefaultCatalogIndex,
  InMemoryLedgerRepository,
  withImportedCards,
} from '../index.js';
import { makeImportedCard } from './fixtures/imported-card.js';

const NOW = new Date('2026-12-27T12:00:00.000Z');
const KEY = 'card:oc:us-example-travel-card';

describe('withImportedCards catalog overlay', () => {
  it('returns the same index when there are no imported cards', () => {
    const base = getDefaultCatalogIndex();
    expect(withImportedCards(base, [])).toBe(base);
  });

  it('resolves imported keys, benefits, and name searches without touching curated cards', () => {
    const base = getDefaultCatalogIndex();
    const overlay = withImportedCards(base, [makeImportedCard()]);

    const card = overlay.getCardByKey(KEY);
    expect(card).toMatchObject({ name: 'Example Travel Card', issuer: 'Example Bank', annualFee: 150 });
    expect(overlay.getBenefitByKey(`benefit:oc:us-example-travel-card:travel-credit`)?.benefit.maxAmount).toBe(100);
    expect(overlay.listCards({ query: 'Example Travel' }).map((c) => c.catalogKey)).toEqual([KEY]);

    expect(overlay.cards.filter((c) => !c.catalogKey.startsWith('card:oc:'))).toEqual(base.cards);
    expect(overlay.version).toBe(base.version);
  });

  it('treats an unpublished fee as zero in the catalog projection but keeps null on the record', () => {
    const overlay = withImportedCards(getDefaultCatalogIndex(), [makeImportedCard({ annualFee: null })]);
    expect(overlay.getCardByKey(KEY)?.annualFee).toBe(0);
  });

  it('never lets an imported card shadow a curated card by name', () => {
    const base = getDefaultCatalogIndex();
    const curated = base.cards[0];
    const clash = makeImportedCard({ name: curated.name });
    const overlay = withImportedCards(base, [clash]);
    expect(overlay.getCardByName(curated.name)?.catalogKey).toBe(curated.catalogKey);
    expect(overlay.getCardByKey(KEY)).toBeDefined();
  });

  it('lets add_cards add an imported card by key and materializes its benefit cycles', async () => {
    const overlay = withImportedCards(getDefaultCatalogIndex(), [makeImportedCard()]);
    const repo = new InMemoryLedgerRepository({ catalog: overlay, now: () => NOW });
    const res = await addCards(repo, overlay, {
      cards: [{ cardCatalogKey: KEY, openedDate: '2026-03-01' }],
      audit: { actor: 'agent', toolName: 'add_cards' },
      now: NOW,
    });
    expect(res.cards).toHaveLength(1);

    await repo.ensureCyclesMaterialized(NOW, overlay);
    const state = await repo.loadWalletState(NOW);
    const keys = state.benefitStatuses.map((s) => s.benefitCatalogKey);
    expect(keys).toContain('benefit:oc:us-example-travel-card:travel-credit');
  });

  it('rejects shorthand for imported cards that are not in the overlay', async () => {
    const base = getDefaultCatalogIndex();
    const repo = new InMemoryLedgerRepository({ catalog: base, now: () => NOW });
    await expect(
      addCards(repo, base, {
        cards: [{ cardCatalogKey: KEY }],
        audit: { actor: 'agent', toolName: 'add_cards' },
        now: NOW,
      })
    ).rejects.toThrow(/Unknown cardCatalogKey/);
  });
});
