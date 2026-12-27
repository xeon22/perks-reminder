// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { z } from 'zod';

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
