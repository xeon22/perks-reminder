// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import type { ImportedCardRecord } from '../../catalog/imported-cards.js';

/** A valid imported card used across ledger, overlay, and service tests. */
export function makeImportedCard(overrides: Partial<ImportedCardRecord> = {}): ImportedCardRecord {
  const openCardId = 'us-example-travel-card';
  return {
    id: `card:oc:${openCardId}`,
    cardCatalogKey: `card:oc:${openCardId}`,
    name: 'Example Travel Card',
    issuer: 'Example Bank',
    country: 'us',
    currency: 'USD',
    annualFee: 150,
    network: 'visa',
    type: 'credit',
    segment: 'personal',
    imageUrl: 'https://cards.example.com/example-travel.png',
    rewardsSummary: '3x on travel, 1x on everything else',
    benefits: [
      {
        catalogKey: `benefit:oc:${openCardId}:travel-credit`,
        description: '$100 annual travel credit',
        category: 'travel',
        maxAmount: 100,
        frequency: 'YEARLY',
        cycleAlignment: 'CARD_ANNIVERSARY',
      },
    ],
    notes: [
      {
        id: 'trip-delay',
        title: 'Trip Delay Insurance',
        category: 'insurance',
        description: 'Reimbursement for delays over 6 hours.',
      },
    ],
    sourceUrl: 'https://cards.example.com/travel',
    openCardUrl: `https://opencard-db.example.workers.dev/v1/cards/${openCardId}`,
    sources: ['https://cards.example.com/travel/terms'],
    provenance: {
      provider: 'opencard-db',
      openCardId,
      lastVerified: '2026-11-01',
      schemaVersion: '1.0',
      retrievedAt: '2026-12-27T12:00:00.000Z',
      license: 'CC-BY-4.0',
      attribution: 'OpenCard DB contributors, CC BY 4.0',
      modifications: 'Fields mapped to Perks Reminder; recurring credits parsed from benefit text.',
    },
    importedAt: '2026-12-27T12:00:00.000Z',
    ...overrides,
  };
}
