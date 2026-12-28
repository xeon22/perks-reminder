// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { z } from 'zod';

/** The subset of an OpenCard DB card record Perks Reminder reads. Unknown fields are ignored. */
export const OpenCardBenefitSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  category: z.string().min(1),
  description: z.string().default(''),
  details: z.object({ conditions: z.string().nullish() }).passthrough().nullish(),
});

export const OpenCardCardSchema = z.object({
  id: z.string().regex(/^[a-z]{2}-[a-z0-9][a-z0-9-]*$/, 'Unexpected OpenCard id.'),
  schema_version: z.string().default('unknown'),
  name: z.string().min(1),
  country: z.string().min(1),
  issuer: z.string().min(1),
  network: z.string().nullish(),
  network_tier: z.string().nullish(),
  type: z.string().nullish(),
  segment: z.string().nullish(),
  status: z.string().min(1),
  annual_fee: z
    .object({
      amount: z.number().finite().nonnegative().nullish(),
      currency: z.string().nullish(),
      first_year: z.number().finite().nonnegative().nullish(),
      waiver_conditions: z.string().nullish(),
    })
    .nullish(),
  apr: z
    .object({
      purchase: z
        .object({ min: z.number().nullish(), max: z.number().nullish(), type: z.string().nullish() })
        .nullish(),
      notes: z.string().nullish(),
    })
    .nullish(),
  fx_fee: z.object({ percent: z.number().nullish(), notes: z.string().nullish() }).nullish(),
  credit_required: z.object({ score_band: z.string().nullish(), notes: z.string().nullish() }).nullish(),
  signup_bonus: z.object({ description: z.string().nullish() }).nullish(),
  travel_perks: z
    .object({
      lounge_access: z.unknown().nullish(),
      tsa_precheck_credit: z.unknown().nullish(),
      global_entry_credit: z.unknown().nullish(),
      free_checked_bags: z.unknown().nullish(),
      hotel_status: z.unknown().nullish(),
      other: z.array(z.string()).nullish(),
    })
    .nullish(),
  notes: z.string().nullish(),
  rewards: z
    .object({
      currency_label: z.string().nullish(),
      redemption_notes: z.string().nullish(),
      base_rate: z
        .object({ points_per_dollar: z.number().nullish(), description: z.string().nullish() })
        .nullish(),
      categories: z
        .array(z.object({ label: z.string(), points_per_dollar: z.number().nullish() }))
        .nullish(),
    })
    .nullish(),
  benefits: z.array(OpenCardBenefitSchema).default([]),
  official_url: z.string().nullish(),
  image: z.object({ url: z.string().nullish() }).nullish(),
  last_verified: z.string().min(1),
  sources: z.array(z.string()).nullish(),
});
export type OpenCardCard = z.infer<typeof OpenCardCardSchema>;

/** A search hit from `GET /v1/search`. */
export interface OpenCardSearchHit {
  id: string;
  name: string;
  issuer: string;
  country: string;
  status: string;
  annualFee: number | null;
}

/** Network access is injected so core stays runtime-agnostic. */
export interface OpenCardPort {
  search(query: string, opts?: { country?: 'us' | 'ca' }): Promise<OpenCardSearchHit[]>;
  getCard(id: string): Promise<unknown>;
  /** Base URL used to build the stored `openCardUrl`. */
  readonly baseUrl: string;
}
