// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { z } from 'zod';
import { CatalogIndex } from './catalog-index.js';
import type { StaticPredefinedBenefit, StaticPredefinedCard } from './static-catalog.js';

/** https-only URL; rejects javascript:, data:, http:, and anything unparsable. */
export const HttpsUrlSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Must be an https URL.');

export const IMPORTED_CARD_KEY_PREFIX = 'card:oc:';
export const IMPORTED_BENEFIT_KEY_PREFIX = 'benefit:oc:';

export const ImportedBenefitDefSchema = z.object({
  catalogKey: z.string().startsWith(IMPORTED_BENEFIT_KEY_PREFIX),
  description: z.string().min(1),
  category: z.string().min(1),
  maxAmount: z.number().finite().nonnegative(),
  frequency: z.enum(['MONTHLY', 'QUARTERLY', 'YEARLY', 'ONE_TIME']),
  cycleAlignment: z.enum(['CARD_ANNIVERSARY', 'CALENDAR_FIXED']),
  fixedCycleStartMonth: z.number().int().min(1).max(12).optional(),
  fixedCycleDurationMonths: z.number().int().min(1).optional(),
  occurrencesInCycle: z.number().int().min(1).max(12).optional(),
});
export type ImportedBenefitDef = z.infer<typeof ImportedBenefitDefSchema>;

export const ImportedNoteSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  category: z.string().min(1),
  description: z.string(),
  /** Conditions or fine print published with the benefit (text only). */
  conditions: z.string().max(1000).optional(),
});
export type ImportedNote = z.infer<typeof ImportedNoteSchema>;

export const ImportedCardProvenanceSchema = z.object({
  provider: z.literal('opencard-db'),
  openCardId: z.string().min(1),
  lastVerified: z.string().min(1),
  schemaVersion: z.string().min(1),
  retrievedAt: z.string().min(1),
  license: z.literal('CC-BY-4.0'),
  attribution: z.string().min(1),
  modifications: z.string().min(1),
});

/** Reference details published for the card. All plain text; none of it is tracked or computed on. */
export const ImportedCardDetailsSchema = z.object({
  networkTier: z.string().max(60).optional(),
  rewards: z
    .object({
      currencyLabel: z.string().max(100).optional(),
      baseRate: z.string().max(300).optional(),
      categories: z.array(z.object({ label: z.string().max(300), rate: z.number().finite().optional() })).max(40),
      redemptionNotes: z.string().max(1000).optional(),
    })
    .optional(),
  signupBonus: z.string().max(1000).optional(),
  apr: z.string().max(500).optional(),
  fxFee: z.string().max(300).optional(),
  firstYearFee: z.number().finite().nonnegative().optional(),
  feeWaiver: z.string().max(500).optional(),
  travelPerks: z.array(z.string().max(300)).max(30).optional(),
  creditRequired: z.string().max(300).optional(),
  upstreamNotes: z.string().max(1500).optional(),
});
export type ImportedCardDetails = z.infer<typeof ImportedCardDetailsSchema>;

export const ImportedCardRecordSchema = z
  .object({
    /** Collection id; always equal to `cardCatalogKey`. */
    id: z.string().min(1),
    cardCatalogKey: z.string().startsWith(IMPORTED_CARD_KEY_PREFIX),
    name: z.string().min(1),
    issuer: z.string().min(1),
    country: z.enum(['us', 'ca']),
    currency: z.enum(['USD', 'CAD']),
    /** `null` means the issuer publishes no fixed fee; never treat as zero. */
    annualFee: z.number().finite().nonnegative().nullable(),
    network: z.string().optional(),
    type: z.string().optional(),
    segment: z.string().optional(),
    imageUrl: HttpsUrlSchema.optional(),
    rewardsSummary: z.string().optional(),
    details: ImportedCardDetailsSchema.optional(),
    benefits: z.array(ImportedBenefitDefSchema),
    notes: z.array(ImportedNoteSchema),
    sourceUrl: HttpsUrlSchema.nullable(),
    openCardUrl: HttpsUrlSchema,
    sources: z.array(HttpsUrlSchema),
    provenance: ImportedCardProvenanceSchema,
    importedAt: z.string().min(1),
  })
  .refine((card) => card.id === card.cardCatalogKey, {
    path: ['id'],
    message: 'Imported card id must equal cardCatalogKey.',
  });
export type ImportedCardRecord = z.infer<typeof ImportedCardRecordSchema>;

function toStaticBenefit(card: ImportedCardRecord, benefit: ImportedBenefitDef): StaticPredefinedBenefit {
  return {
    catalogKey: benefit.catalogKey,
    parentCatalogKey: card.cardCatalogKey,
    category: benefit.category,
    description: benefit.description,
    percentage: 100,
    maxAmount: benefit.maxAmount,
    frequency: benefit.frequency,
    cycleAlignment: benefit.cycleAlignment,
    ...(benefit.fixedCycleStartMonth !== undefined ? { fixedCycleStartMonth: benefit.fixedCycleStartMonth } : {}),
    ...(benefit.fixedCycleDurationMonths !== undefined
      ? { fixedCycleDurationMonths: benefit.fixedCycleDurationMonths }
      : {}),
    ...(benefit.occurrencesInCycle !== undefined ? { occurrencesInCycle: benefit.occurrencesInCycle } : {}),
  };
}

/** Projects an imported card into the static catalog shape (unpublished fee becomes 0 here only). */
export function importedCardToStaticCard(card: ImportedCardRecord): StaticPredefinedCard {
  return {
    catalogKey: card.cardCatalogKey,
    name: card.name,
    issuer: card.issuer,
    annualFee: card.annualFee ?? 0,
    currency: card.currency,
    annualFeeKnown: card.annualFee !== null,
    imageUrl: card.imageUrl ?? null,
    benefits: card.benefits.map((benefit) => toStaticBenefit(card, benefit)),
    ...(card.sourceUrl ? { issuerSourceUrl: card.sourceUrl } : {}),
  };
}

export function isImportedCardKey(cardCatalogKey: string): boolean {
  return cardCatalogKey.startsWith(IMPORTED_CARD_KEY_PREFIX);
}

/**
 * Overlays imported cards onto `base`. Returns `base` itself when nothing was imported.
 * Imported cards are listed first so a curated card always wins a name lookup.
 * The overlay is not run through static-catalog validation, so curated invariants
 * (for example the AMEX registry) stay untouched.
 */
export function withImportedCards(base: CatalogIndex, imported: readonly ImportedCardRecord[]): CatalogIndex {
  if (imported.length === 0) return base;
  return new CatalogIndex(
    [...imported.map(importedCardToStaticCard), ...base.cards],
    base.usageWays,
    base.version,
    base.retiredBenefits,
    base.transitions
  );
}

/**
 * Returns a supplier of the overlaid catalog, rebuilding only when the base index or the
 * imported cards change (compared by id, lastVerified, and importedAt).
 */
export function createImportedCardOverlay(
  getBase: () => CatalogIndex,
  getImported: () => readonly ImportedCardRecord[]
): () => CatalogIndex {
  let lastBase: CatalogIndex | undefined;
  let lastSignature: string | undefined;
  let lastResult: CatalogIndex | undefined;
  return () => {
    const base = getBase();
    const imported = getImported();
    const signature = imported
      .map((card) => `${card.id}|${card.provenance.lastVerified}|${card.importedAt}|${card.annualFee}`)
      .join(';');
    if (!lastResult || base !== lastBase || signature !== lastSignature) {
      lastResult = withImportedCards(base, imported);
      lastBase = base;
      lastSignature = signature;
    }
    return lastResult;
  };
}
