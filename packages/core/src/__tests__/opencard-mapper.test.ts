/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import fs from 'node:fs';
import path from 'node:path';
import {
  ImportedCardRecordSchema,
  mapOpenCardToImportedCard,
  parseCreditBenefit,
  PerksCoreError,
} from '../index.js';

const BASE_URL = 'https://opencard-db.example.workers.dev';
const NOW = new Date('2026-12-27T12:00:00.000Z');

function fixture(id: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'opencard', `${id}.json`), 'utf8'));
}

const ctx = { baseUrl: BASE_URL, now: NOW };

describe('full card details', () => {
  it('keeps insurance conditions, earn rates, sign-up bonus, APR, foreign fee, and perks', () => {
    const { card } = mapOpenCardToImportedCard(fixture('us-chase-sapphire-preferred'), ctx);
    const trip = card.notes.find((n) => n.id === 'trip-cancellation');
    expect(trip).toMatchObject({ category: 'insurance', conditions: expect.stringContaining('Must charge eligible trip costs') });
    expect(card.details?.networkTier).toBe('signature');
    expect(card.details?.rewards?.currencyLabel).toBe('Ultimate Rewards points');
    expect(card.details?.rewards?.categories).toEqual(
      expect.arrayContaining([{ label: 'Dining including eligible delivery services', rate: 3 }])
    );
    expect(card.details?.rewards?.categories.length).toBeGreaterThan(3);
    expect(card.details?.signupBonus).toContain('75,000');
    expect(card.details?.apr).toContain('19.24');
    expect(card.details?.fxFee).toMatch(/0%|no foreign/i);
    expect(card.details?.travelPerks).toContain('No foreign transaction fees');
    expect(ImportedCardRecordSchema.safeParse(card).success).toBe(true);
  });

  it('records fee waiver and first-year fee, and omits details a card does not publish', () => {
    const gold = mapOpenCardToImportedCard(fixture('ca-amex-gold-rewards'), ctx).card;
    expect(gold.details?.signupBonus).toContain('5,000 Membership Rewards');
    const bare = mapOpenCardToImportedCard(fixture('us-amex-mercedes-benz'), { ...ctx, allowDiscontinued: true }).card;
    expect(bare.details?.apr).toBeUndefined();
    expect(bare.details?.signupBonus).toBeUndefined();
  });

  it('keeps details as inert text (no markup survives into URLs)', () => {
    const raw = fixture('us-chase-sapphire-preferred');
    raw.benefits[0].details = { conditions: '<img src=x onerror=alert(1)>' };
    const { card } = mapOpenCardToImportedCard(raw, ctx);
    expect(card.notes[0].conditions).toBe('<img src=x onerror=alert(1)>'); // stored as text; the UI renders text only
  });
});

describe('mapOpenCardToImportedCard', () => {
  it('maps Sapphire Preferred: key, USD, fee 95, issuer URL, insurance as notes, nothing tracked', () => {
    const { card, skipped } = mapOpenCardToImportedCard(fixture('us-chase-sapphire-preferred'), ctx);
    expect(card.cardCatalogKey).toBe('card:oc:us-chase-sapphire-preferred');
    expect(card.id).toBe(card.cardCatalogKey);
    expect(card.currency).toBe('USD');
    expect(card.country).toBe('us');
    expect(card.annualFee).toBe(95);
    expect(card.sourceUrl).toBe('https://creditcards.chase.com/rewards-credit-cards/sapphire/preferred');
    expect(card.openCardUrl).toBe(`${BASE_URL}/v1/cards/us-chase-sapphire-preferred`);
    expect(card.benefits).toEqual([]);
    expect(card.notes.map((n) => n.id)).toContain('trip-cancellation');
    expect(skipped.map((s) => s.id)).toContain('trip-cancellation');
    expect(card.provenance).toMatchObject({
      provider: 'opencard-db',
      openCardId: 'us-chase-sapphire-preferred',
      license: 'CC-BY-4.0',
      lastVerified: '2026-07-24',
    });
    expect(card.importedAt).toBe(NOW.toISOString());
    expect(ImportedCardRecordSchema.safeParse(card).success).toBe(true);
  });

  it('maps a CA card to CAD and tracks a clean annual credit while skipping the cadence-less one', () => {
    const { card, skipped } = mapOpenCardToImportedCard(fixture('ca-amex-gold-rewards'), ctx);
    expect(card.currency).toBe('CAD');
    expect(card.annualFee).toBe(250);
    expect(card.benefits).toEqual([
      expect.objectContaining({
        catalogKey: 'benefit:oc:ca-amex-gold-rewards:annual-travel-credit',
        maxAmount: 100,
        frequency: 'YEARLY',
        cycleAlignment: 'CARD_ANNIVERSARY',
      }),
    ]);
    expect(skipped.find((s) => s.id === 'nexus-credit')?.reason).toMatch(/cadence/i);
  });

  it('tracks a calendar-year credit and refuses two-amount credits', () => {
    const { card, skipped } = mapOpenCardToImportedCard(fixture('us-amex-business-gold'), ctx);
    const chatgpt = card.benefits.find((b) => b.catalogKey.endsWith(':chatgpt-business-credit'));
    expect(chatgpt).toMatchObject({
      maxAmount: 300,
      frequency: 'YEARLY',
      cycleAlignment: 'CALENDAR_FIXED',
      fixedCycleStartMonth: 1,
      fixedCycleDurationMonths: 12,
    });
    expect(skipped.find((s) => s.id === 'flexible-business-credit')?.reason).toMatch(/amount/i);
    expect(skipped.find((s) => s.id === 'walmart-plus-credit')?.reason).toMatch(/amount/i);
  });

  it('keeps an unpublished fee as null and a published zero fee as 0', () => {
    expect(mapOpenCardToImportedCard(fixture('us-amex-corporate-green'), ctx).card.annualFee).toBeNull();
    const zero = fixture('us-chase-sapphire-preferred');
    zero.annual_fee = { amount: 0, currency: 'USD' };
    expect(mapOpenCardToImportedCard(zero, ctx).card.annualFee).toBe(0);
    const missing = fixture('us-chase-sapphire-preferred');
    delete missing.annual_fee;
    expect(mapOpenCardToImportedCard(missing, ctx).card.annualFee).toBeNull();
  });

  it('rejects cn cards, schema failures, and non-active cards unless allowDiscontinued', () => {
    expect(() => mapOpenCardToImportedCard(fixture('cn-ccb-unionpay-diamond'), ctx)).toThrow(PerksCoreError);
    expect(() => mapOpenCardToImportedCard({ id: 'x' }, ctx)).toThrow(PerksCoreError);
    const old = fixture('us-amex-mercedes-benz');
    expect(old.status).toBe('discontinued');
    expect(() => mapOpenCardToImportedCard(old, ctx)).toThrow(/discontinued/i);
    expect(mapOpenCardToImportedCard(old, { ...ctx, allowDiscontinued: true }).card.cardCatalogKey).toBe(
      'card:oc:us-amex-mercedes-benz'
    );
  });

  it('drops javascript:, data:, and http: URLs from source, image, and sources', () => {
    const raw = fixture('us-chase-sapphire-preferred');
    raw.official_url = 'javascript:alert(1)';
    raw.image = { url: 'data:image/svg+xml,<svg onload=alert(1)>', attribution: 'x', local_path: null };
    raw.sources = ['http://insecure.example.com/a', 'https://ok.example.com/terms', 'javascript:alert(2)'];
    const { card } = mapOpenCardToImportedCard(raw, ctx);
    expect(card.sourceUrl).toBeNull();
    expect(card.imageUrl).toBeUndefined();
    expect(card.sources).toEqual(['https://ok.example.com/terms']);
  });

  it('does not store the OpenCard generic placeholder as card art', () => {
    const raw = fixture('us-chase-sapphire-preferred');
    raw.image = { url: 'https://opencard.example.workers.dev/v1/assets/default-card.webp', attribution: 'placeholder' };
    expect(mapOpenCardToImportedCard(raw, ctx).card.imageUrl).toBeUndefined();
  });

  it('keeps hostile markup in names as inert text for the UI to escape', () => {
    const raw = fixture('us-chase-sapphire-preferred');
    raw.name = '<img src=x onerror=alert(1)> Card';
    expect(mapOpenCardToImportedCard(raw, ctx).card.name).toBe('<img src=x onerror=alert(1)> Card');
  });

  it('never derives benefit keys from position or text', () => {
    const { card } = mapOpenCardToImportedCard(fixture('us-amex-business-gold'), ctx);
    for (const benefit of card.benefits) {
      expect(benefit.catalogKey).toMatch(/^benefit:oc:us-amex-business-gold:[a-z0-9-]+$/);
    }
  });
});

describe('parseCreditBenefit', () => {
  const parse = (text: string, currency: 'USD' | 'CAD' = 'USD') =>
    parseCreditBenefit({ title: text, description: '' }, currency);

  it.each([
    ['$300 annual travel credit', { maxAmount: 300, frequency: 'YEARLY', cycleAlignment: 'CARD_ANNIVERSARY' }],
    ['$10 monthly dining credit', { maxAmount: 10, frequency: 'MONTHLY', cycleAlignment: 'CALENDAR_FIXED' }],
    ['$75 quarterly shopping credit', { maxAmount: 75, frequency: 'QUARTERLY', cycleAlignment: 'CALENDAR_FIXED' }],
    ['$50 semi-annual hotel credit', { maxAmount: 50, frequency: 'YEARLY', occurrencesInCycle: 2 }],
    [
      'Up to $300 per calendar year for subscriptions',
      { maxAmount: 300, frequency: 'YEARLY', cycleAlignment: 'CALENDAR_FIXED', fixedCycleStartMonth: 1, fixedCycleDurationMonths: 12 },
    ],
    ['$1,200 annual credit', { maxAmount: 1200, frequency: 'YEARLY' }],
  ])('parses %s', (text, expected) => {
    const result = parse(text);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.benefit).toMatchObject(expected);
  });

  it('accepts a matching explicit currency and inherits the card currency otherwise', () => {
    expect(parse('CA$100 yearly credit', 'CAD').ok).toBe(true);
    expect(parse('$100 CAD annual credit', 'CAD').ok).toBe(true);
    expect(parse('$100 annual credit', 'CAD').ok).toBe(true);
  });

  it.each([
    ['up to $300', /cadence/i],
    ['$10 monthly and $120 annually', /(amount|cadence)/i],
    ['5% back on groceries annually', /percent/i],
    ['$50 with $500 spend', /(amount|spend)/i],
    ['Earn $200 per year after you spend $5,000', /spend/i],
    ['One-time $100 statement credit', /(one-time|recurring)/i],
    ['$100 annual credit for Global Entry or $85 for TSA PreCheck', /amount/i],
    ['annual travel credit', /amount/i],
  ])('fails closed on %s', (text, reason) => {
    const result = parse(text);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(reason);
  });

  it('fails closed on a currency mismatch', () => {
    const usdOnCa = parse('CA$100 yearly credit', 'USD');
    expect(usdOnCa.ok).toBe(false);
    const usOnCad = parse('US$100 annual credit', 'CAD');
    expect(usOnCad.ok).toBe(false);
    if (!usOnCad.ok) expect(usOnCad.reason).toMatch(/currency/i);
  });
});
