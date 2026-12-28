// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import {
  HttpsUrlSchema,
  ImportedCardRecordSchema,
  type ImportedBenefitDef,
  type ImportedCardDetails,
  type ImportedCardRecord,
  type ImportedNote,
} from '../catalog/imported-cards.js';
import { PerksCoreError, PerksErrorCode } from '../types/index.js';
import { OpenCardCardSchema, type OpenCardCard } from './types.js';

export type Currency = 'USD' | 'CAD';

export interface MapContext {
  baseUrl: string;
  now: Date;
  allowDiscontinued?: boolean;
}

export interface SkippedBenefit {
  id: string;
  title: string;
  reason: string;
}

export type ParseCreditResult =
  | { ok: true; benefit: Omit<ImportedBenefitDef, 'catalogKey'> }
  | { ok: false; reason: string };

const AMOUNT_PATTERN = /(US|CA|C|U\.S\.)?\s?\$\s?([\d,]+(?:\.\d{1,2})?)(?:\s?(USD|CAD))?|\b(USD|CAD)\s?([\d,]+(?:\.\d{1,2})?)/gi;
const SPEND_CONDITION_PATTERNS = [
  /\bafter\s+(?:you\s+)?(?:spend|spending|spent)\b/i,
  /\bafter\s+(?:us|ca|c)?\$\s?[\d,.]+\s*[kKmM]?\s+(?:in\s+)?(?:spend|purchases)\b/i,
  /\bwith\s+(?:us|ca|c)?\$\s?[\d,.]+\s*[kKmM]?\s+(?:in\s+)?(?:spend|spending|purchases)\b/i,
  /\bspend(?:ing)?\s+(?:of\s+)?(?:at least\s+)?(?:us|ca|c)?\$/i,
];
const ONE_TIME_PATTERN = /\bone[-\s]time\b|\bsign[-\s]?up\b|\bwelcome\b|\bfirst[-\s]year\b|\bintroductory\b/i;

interface Cadence {
  frequency: ImportedBenefitDef['frequency'];
  occurrencesInCycle?: number;
}

const CADENCE_PATTERNS: Array<{ name: string; pattern: RegExp; cadence: Cadence }> = [
  { name: 'monthly', pattern: /\bmonthly\b|\beach month\b|\bper month\b|\bevery month\b|\ba month\b|\/\s?month\b/i, cadence: { frequency: 'MONTHLY' } },
  { name: 'quarterly', pattern: /\bquarterly\b|\beach quarter\b|\bper quarter\b|\bevery quarter\b/i, cadence: { frequency: 'QUARTERLY' } },
  {
    name: 'semi-annual',
    pattern: /\bsemi[-\s]?annual(?:ly)?\b|\bbi[-\s]?annual(?:ly)?\b|\btwice (?:a|per) year\b|\bevery (?:six|6) months\b|\bper half\b/i,
    cadence: { frequency: 'YEARLY', occurrencesInCycle: 2 },
  },
  {
    name: 'annual',
    pattern: /\bannual(?:ly)?\b|\byearly\b|\bper (?:calendar )?year\b|\beach (?:calendar )?year\b|\bevery year\b|\ba year\b|\bper cardmember year\b|\/\s?year\b/i,
    cadence: { frequency: 'YEARLY' },
  },
];

function normalizeAmount(raw: string): number {
  return Number(raw.replace(/,/g, ''));
}

interface FoundAmount {
  value: number;
  currency: Currency | null;
}

function findAmounts(text: string): FoundAmount[] {
  const found: FoundAmount[] = [];
  for (const match of text.matchAll(AMOUNT_PATTERN)) {
    const prefix = (match[1] ?? '').toUpperCase().replace(/\./g, '');
    const suffix = (match[3] ?? match[4] ?? '').toUpperCase();
    const raw = match[2] ?? match[5];
    let currency: Currency | null = null;
    if (prefix === 'CA' || prefix === 'C' || suffix === 'CAD') currency = 'CAD';
    else if (prefix === 'US' || prefix === 'U' || suffix === 'USD') currency = 'USD';
    found.push({ value: normalizeAmount(raw), currency });
  }
  return found;
}

const CATEGORY_KEYWORDS: Array<[RegExp, string]> = [
  [/hotel|resort|stay|lodging/i, 'Travel'],
  [/airline|flight|airfare|travel|nexus|global entry|precheck|clear/i, 'Travel'],
  [/dining|restaurant|food|grocery|doordash|grubhub|uber eats/i, 'Dining'],
  [/streaming|disney|netflix|entertainment|spotify|music/i, 'Entertainment'],
  [/wireless|phone|internet/i, 'Wireless'],
  [/ride|uber|lyft/i, 'Rideshare'],
  [/shop|retail|saks|walmart|amazon|dell|adobe/i, 'Shopping'],
  [/fitness|gym|wellness|peloton/i, 'Wellness'],
];

function categoryFor(text: string): string {
  for (const [pattern, category] of CATEGORY_KEYWORDS) {
    if (pattern.test(text)) return category;
  }
  return 'Statement Credit';
}

/**
 * Parses one OpenCard `credit` benefit into a trackable recurring credit.
 * Fails closed: exactly one amount, a known currency, and one cadence are required.
 */
export function parseCreditBenefit(
  text: { title: string; description: string },
  cardCurrency: Currency
): ParseCreditResult {
  const full = `${text.title}. ${text.description}`.trim();

  if (/\d\s?%/.test(full)) {
    return { ok: false, reason: 'Percent-based credit; no fixed amount to track.' };
  }
  if (SPEND_CONDITION_PATTERNS.some((pattern) => pattern.test(full))) {
    return { ok: false, reason: 'Credit depends on a spend condition.' };
  }
  if (ONE_TIME_PATTERN.test(full)) {
    return { ok: false, reason: 'One-time or non-recurring credit.' };
  }

  const amounts = findAmounts(full);
  const distinct = new Set(amounts.map((a) => a.value));
  if (distinct.size === 0) {
    return { ok: false, reason: 'No fixed amount found.' };
  }
  if (distinct.size > 1) {
    return { ok: false, reason: 'Multiple different amounts found; amount is ambiguous.' };
  }
  const explicit = new Set(amounts.map((a) => a.currency).filter((c): c is Currency => c !== null));
  if (explicit.size > 1) {
    return { ok: false, reason: 'Mixed currencies in one credit.' };
  }
  if (explicit.size === 1 && !explicit.has(cardCurrency)) {
    return { ok: false, reason: `Credit currency differs from the card currency (${cardCurrency}).` };
  }

  // "semi-annual" and "bi-annual" contain the word "annual"; remove them before testing the plain annual cadence.
  const semiPattern = CADENCE_PATTERNS.find((entry) => entry.name === 'semi-annual')!.pattern;
  const withoutSemi = full.replace(new RegExp(semiPattern.source, 'gi'), ' ');
  const cadences = CADENCE_PATTERNS.filter((entry) =>
    entry.pattern.test(entry.name === 'annual' ? withoutSemi : full)
  );
  if (cadences.length === 0) {
    return { ok: false, reason: 'No clear recurring cadence found.' };
  }
  if (cadences.length > 1) {
    return { ok: false, reason: 'Multiple cadences found; cadence is ambiguous.' };
  }
  const { cadence } = cadences[0];
  const maxAmount = [...distinct][0];
  const category = categoryFor(full);

  if (cadence.frequency === 'YEARLY' && /\bcalendar year\b/i.test(full) && !cadence.occurrencesInCycle) {
    return {
      ok: true,
      benefit: {
        description: text.title,
        category,
        maxAmount,
        frequency: 'YEARLY',
        cycleAlignment: 'CALENDAR_FIXED',
        fixedCycleStartMonth: 1,
        fixedCycleDurationMonths: 12,
      },
    };
  }
  return {
    ok: true,
    benefit: {
      description: text.title,
      category,
      maxAmount,
      frequency: cadence.frequency,
      cycleAlignment: cadence.frequency === 'YEARLY' ? 'CARD_ANNIVERSARY' : 'CALENDAR_FIXED',
      ...(cadence.occurrencesInCycle ? { occurrencesInCycle: cadence.occurrencesInCycle } : {}),
    },
  };
}

function isDefaultPlaceholder(url: string | null | undefined): boolean {
  return typeof url === 'string' && /\/v1\/assets\/default-card\./.test(url);
}

function httpsOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = HttpsUrlSchema.safeParse(value.trim());
  return parsed.success ? parsed.data : null;
}

function summarizeRewards(rewards: OpenCardCard['rewards']): string | undefined {
  if (!rewards) return undefined;
  const parts: string[] = [];
  if (rewards.currency_label) parts.push(rewards.currency_label);
  const base = rewards.base_rate?.description ?? (rewards.base_rate?.points_per_dollar != null ? `${rewards.base_rate.points_per_dollar}x base` : null);
  if (base) parts.push(base);
  for (const category of (rewards.categories ?? []).slice(0, 3)) {
    parts.push(category.points_per_dollar != null ? `${category.label} ${category.points_per_dollar}x` : category.label);
  }
  const summary = parts.join('; ').slice(0, 300);
  return summary || undefined;
}

const clip = (value: string | null | undefined, max: number): string | undefined => {
  const text = value?.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : undefined;
};

function buildDetails(src: OpenCardCard): ImportedCardDetails | undefined {
  const details: ImportedCardDetails = {};
  if (src.network_tier) details.networkTier = clip(src.network_tier, 60);

  const rewards = src.rewards;
  if (rewards) {
    const categories = (rewards.categories ?? []).slice(0, 40).map((c) => ({
      label: c.label.slice(0, 300),
      ...(c.points_per_dollar != null ? { rate: c.points_per_dollar } : {}),
    }));
    const baseRate = clip(rewards.base_rate?.description ?? (rewards.base_rate?.points_per_dollar != null ? `${rewards.base_rate.points_per_dollar}x on other purchases` : undefined), 300);
    const currencyLabel = clip(rewards.currency_label, 100);
    const redemptionNotes = clip(rewards.redemption_notes, 1000);
    if (categories.length || baseRate || currencyLabel || redemptionNotes) {
      details.rewards = {
        ...(currencyLabel ? { currencyLabel } : {}),
        ...(baseRate ? { baseRate } : {}),
        categories,
        ...(redemptionNotes ? { redemptionNotes } : {}),
      };
    }
  }

  const bonus = clip(src.signup_bonus?.description, 1000);
  if (bonus) details.signupBonus = bonus;

  const purchase = src.apr?.purchase;
  if (purchase && (purchase.min != null || purchase.max != null)) {
    const range = purchase.min != null && purchase.max != null && purchase.min !== purchase.max ? `${purchase.min}%–${purchase.max}%` : `${purchase.max ?? purchase.min}%`;
    details.apr = `Purchase ${range}${purchase.type ? ` ${purchase.type}` : ''}`.slice(0, 500);
  } else if (clip(src.apr?.notes, 500)) {
    details.apr = clip(src.apr?.notes, 500);
  }

  const fx = src.fx_fee;
  if (fx && (fx.percent != null || fx.notes)) {
    details.fxFee = [fx.percent != null ? `${fx.percent}%` : null, clip(fx.notes, 250)].filter(Boolean).join(' — ');
  }

  if (src.annual_fee?.first_year != null && src.annual_fee.first_year !== src.annual_fee.amount) {
    details.firstYearFee = src.annual_fee.first_year;
  }
  const waiver = clip(src.annual_fee?.waiver_conditions, 500);
  if (waiver) details.feeWaiver = waiver;

  const perks = src.travel_perks;
  if (perks) {
    const named: Array<[string, unknown]> = [
      ['Lounge access', perks.lounge_access],
      ['TSA PreCheck credit', perks.tsa_precheck_credit],
      ['Global Entry credit', perks.global_entry_credit],
      ['Free checked bags', perks.free_checked_bags],
      ['Hotel status', perks.hotel_status],
    ];
    const list = [
      ...named.filter(([, value]) => value != null && value !== false).map(([label, value]) => (typeof value === 'string' ? `${label}: ${value}` : label)),
      ...(perks.other ?? []),
    ]
      .map((perk) => perk.slice(0, 300))
      .slice(0, 30);
    if (list.length) details.travelPerks = list;
  }

  const credit = clip(src.credit_required?.notes ?? src.credit_required?.score_band?.replace(/_/g, ' '), 300);
  if (credit) details.creditRequired = credit;
  const upstream = clip(src.notes, 1500);
  if (upstream) details.upstreamNotes = upstream;

  return Object.keys(details).length > 0 ? details : undefined;
}

/** Maps a raw OpenCard record (validated here) to an imported card plus the benefits it could not track. */
export function mapOpenCardToImportedCard(
  raw: unknown,
  ctx: MapContext
): { card: ImportedCardRecord; skipped: SkippedBenefit[] } {
  const parsed = OpenCardCardSchema.safeParse(raw);
  if (!parsed.success) {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      `Unexpected OpenCard record: ${parsed.error.issues[0]?.path.join('.') || 'record'}: ${parsed.error.issues[0]?.message ?? 'invalid'}.`
    );
  }
  const src = parsed.data;
  const country = src.country.toLowerCase();
  if (country !== 'us' && country !== 'ca') {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      `OpenCard card ${src.id} is for country "${src.country}"; only US and Canadian cards can be imported.`
    );
  }
  if (src.status !== 'active' && !(src.status === 'discontinued' && ctx.allowDiscontinued)) {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      src.status === 'discontinued'
        ? `OpenCard card ${src.id} is discontinued; set allowDiscontinued to import it for an existing cardholder.`
        : `OpenCard card ${src.id} has status "${src.status}" and cannot be imported.`
    );
  }

  const currency: Currency = country === 'ca' ? 'CAD' : 'USD';
  const cardKey = `card:oc:${src.id}`;
  const benefits: ImportedBenefitDef[] = [];
  const notes: ImportedNote[] = [];
  const skipped: SkippedBenefit[] = [];

  for (const benefit of src.benefits) {
    let reason: string | null = null;
    if (benefit.category === 'credit') {
      const result = parseCreditBenefit({ title: benefit.title, description: benefit.description }, currency);
      if (result.ok) {
        benefits.push({ catalogKey: `benefit:oc:${src.id}:${benefit.id}`, ...result.benefit });
        continue;
      }
      reason = result.reason;
    } else {
      reason = `Category "${benefit.category}" is not a trackable recurring credit.`;
    }
    skipped.push({ id: benefit.id, title: benefit.title, reason });
    notes.push({
      id: benefit.id,
      title: benefit.title,
      category: benefit.category,
      description: benefit.description.slice(0, 1000),
      ...(clip(benefit.details?.conditions, 1000) ? { conditions: clip(benefit.details?.conditions, 1000) } : {}),
    });
  }

  const base = ctx.baseUrl.replace(/\/+$/, '');
  const record: ImportedCardRecord = {
    id: cardKey,
    cardCatalogKey: cardKey,
    name: src.name,
    issuer: src.issuer,
    country,
    currency,
    annualFee: src.annual_fee?.amount ?? null,
    ...(src.network ? { network: src.network } : {}),
    ...(src.type ? { type: src.type } : {}),
    ...(src.segment ? { segment: src.segment } : {}),
    ...(!isDefaultPlaceholder(src.image?.url) && httpsOrNull(src.image?.url)
      ? { imageUrl: httpsOrNull(src.image?.url) as string }
      : {}),
    ...(summarizeRewards(src.rewards) ? { rewardsSummary: summarizeRewards(src.rewards) } : {}),
    ...(buildDetails(src) ? { details: buildDetails(src) } : {}),
    benefits,
    notes,
    sourceUrl: httpsOrNull(src.official_url),
    openCardUrl: `${base}/v1/cards/${encodeURIComponent(src.id)}`,
    sources: (src.sources ?? []).map((url) => httpsOrNull(url)).filter((url): url is string => url !== null),
    provenance: {
      provider: 'opencard-db',
      openCardId: src.id,
      lastVerified: src.last_verified,
      schemaVersion: src.schema_version,
      retrievedAt: ctx.now.toISOString(),
      license: 'CC-BY-4.0',
      attribution: `OpenCard DB (https://github.com/thedavidweng/opencard-db), CC BY 4.0, record ${src.id}, last verified ${src.last_verified}`,
      modifications:
        'Fields mapped to Perks Reminder terms; recurring statement credits parsed from benefit text; all other benefits stored as notes.',
    },
    importedAt: ctx.now.toISOString(),
  };

  const validated = ImportedCardRecordSchema.safeParse(record);
  if (!validated.success) {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      `OpenCard card ${src.id} could not be imported: ${validated.error.issues[0]?.path.join('.')}: ${validated.error.issues[0]?.message}.`
    );
  }
  return { card: validated.data, skipped };
}
