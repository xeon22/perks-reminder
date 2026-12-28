/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import fs from 'node:fs';
import path from 'node:path';
import {
  getDefaultCatalogIndex,
  getWalletSummary,
  importOpenCardCard,
  InMemoryLedgerRepository,
  listImportedCards,
  previewOpenCardCard,
  PerksCoreError,
  PerksErrorCode,
  searchOpenCard,
  withImportedCards,
  type AuditMeta,
  type OpenCardPort,
} from '../index.js';

const NOW = new Date('2026-12-27T12:00:00.000Z');
const audit: AuditMeta = { actor: 'agent', toolName: 'import_card' };
const catalog = getDefaultCatalogIndex();

function fixture(id: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'opencard', `${id}.json`), 'utf8'));
}

function fakePort(cards: Record<string, any>, calls: string[] = []): OpenCardPort & { calls: string[] } {
  return {
    baseUrl: 'https://opencard.example.workers.dev',
    calls,
    async search(query) {
      calls.push(`search:${query}`);
      return Object.values(cards).map((c) => ({
        id: c.id,
        name: c.name,
        issuer: c.issuer,
        country: c.country,
        status: c.status,
        annualFee: c.annual_fee?.amount ?? null,
      }));
    },
    async getCard(id) {
      calls.push(`get:${id}`);
      if (!cards[id]) throw new PerksCoreError(PerksErrorCode.NOT_FOUND, 'OpenCard has no matching card.');
      return structuredClone(cards[id]);
    },
  };
}

function newRepo() {
  return new InMemoryLedgerRepository({ catalog, now: () => NOW });
}

const caCard = () => fixture('ca-amex-gold-rewards');
const base = { audit, now: NOW };

describe('importOpenCardCard', () => {
  it('creates the imported card and reports tracked and skipped benefits', async () => {
    const repo = newRepo();
    const port = fakePort({ 'ca-amex-gold-rewards': caCard() });
    const result = await importOpenCardCard(repo, catalog, port, { ...base, openCardId: 'ca-amex-gold-rewards' });
    expect(result.change).toBe('created');
    expect(result.card.cardCatalogKey).toBe('card:oc:ca-amex-gold-rewards');
    expect(result.trackedBenefits.map((b) => b.catalogKey)).toEqual(['benefit:oc:ca-amex-gold-rewards:annual-travel-credit']);
    expect(result.skipped.map((s) => s.id)).toEqual(['nexus-credit']);
    expect(result.walletCard).toBeUndefined();
    expect((await repo.listImportedCards()).map((c) => c.id)).toEqual(['card:oc:ca-amex-gold-rewards']);
    expect((await listImportedCards(repo)).cards[0]).toMatchObject({ trackedCount: 1, skippedCount: 1 });
  });

  it('adds the card to the wallet in the same revision as the import', async () => {
    const repo = newRepo();
    const before = await repo.getRevision();
    const result = await importOpenCardCard(repo, catalog, fakePort({ 'ca-amex-gold-rewards': caCard() }), {
      ...base,
      openCardId: 'ca-amex-gold-rewards',
      addToWallet: true,
      openedDate: '2026-03-01',
      nickname: 'Travel',
    });
    expect(await repo.getRevision()).toBe(before + 1);
    expect(result.walletCard).toMatchObject({ cardCatalogKey: 'card:oc:ca-amex-gold-rewards', nickname: 'Travel' });
    const overlay = (await import('../index.js')).withImportedCards(catalog, await repo.listImportedCards());
    const summary = await getWalletSummary(repo, overlay, { now: NOW });
    expect(JSON.stringify(summary)).toContain('Gold Rewards');
  });

  it('refreshes a stored record whose content is older than the mapper even when lastVerified is unchanged', async () => {
    const repo = newRepo();
    const port = fakePort({ 'ca-amex-gold-rewards': caCard() });
    await importOpenCardCard(repo, catalog, port, { ...base, openCardId: 'ca-amex-gold-rewards' });
    const stored = (await repo.listImportedCards())[0];
    const { details: _details, ...legacy } = stored; // a record imported before details were kept
    await repo.upsertImportedCard(legacy as typeof stored, audit, { now: NOW });
    expect((await repo.listImportedCards())[0].details).toBeUndefined();

    const preview = await previewOpenCardCard(repo, catalog, port, { openCardId: 'ca-amex-gold-rewards', now: NOW });
    expect(preview.wouldChange).toBe('updated');
    const again = await importOpenCardCard(repo, catalog, port, { ...base, openCardId: 'ca-amex-gold-rewards' });
    expect(again.change).toBe('updated');
    expect((await repo.listImportedCards())[0].details?.signupBonus).toContain('Membership Rewards');
    const third = await importOpenCardCard(repo, catalog, port, { ...base, openCardId: 'ca-amex-gold-rewards' });
    expect(third.change).toBe('unchanged');
  });

  it('is unchanged when the same data is imported again', async () => {
    const repo = newRepo();
    const port = fakePort({ 'ca-amex-gold-rewards': caCard() });
    await importOpenCardCard(repo, catalog, port, { ...base, openCardId: 'ca-amex-gold-rewards' });
    const revision = await repo.getRevision();
    const again = await importOpenCardCard(repo, catalog, port, { ...base, openCardId: 'ca-amex-gold-rewards' });
    expect(again.change).toBe('unchanged');
    expect(await repo.getRevision()).toBe(revision);
  });

  it('updates only when last_verified is newer, keeping benefit keys and user statuses', async () => {
    const repo = newRepo();
    const original = caCard();
    await importOpenCardCard(repo, catalog, fakePort({ [original.id]: original }), {
      ...base,
      openCardId: original.id,
      addToWallet: true,
      openedDate: '2026-03-01',
    });
    const statusesBefore = (await repo.exportLedgerV2()).benefitStatuses.map((s) => s.id).sort();
    expect(statusesBefore.length).toBeGreaterThan(0);

    const older = { ...original, annual_fee: { ...original.annual_fee, amount: 999 }, last_verified: '2026-01-01' };
    const stale = await importOpenCardCard(repo, catalog, fakePort({ [original.id]: older }), { ...base, openCardId: original.id });
    expect(stale.change).toBe('unchanged');
    expect(stale.card.annualFee).toBe(250);

    const newer = { ...original, annual_fee: { ...original.annual_fee, amount: 299 }, last_verified: '2026-12-01' };
    const updated = await importOpenCardCard(repo, catalog, fakePort({ [original.id]: newer }), { ...base, openCardId: original.id });
    expect(updated.change).toBe('updated');
    expect(updated.card.annualFee).toBe(299);
    expect(updated.card.benefits[0].catalogKey).toBe('benefit:oc:ca-amex-gold-rewards:annual-travel-credit');
    expect((await repo.exportLedgerV2()).benefitStatuses.map((s) => s.id).sort()).toEqual(statusesBefore);
  });

  it('keeps a tracked benefit that disappears upstream and notes its removal', async () => {
    const repo = newRepo();
    const original = caCard();
    await importOpenCardCard(repo, catalog, fakePort({ [original.id]: original }), { ...base, openCardId: original.id });
    const trimmed = {
      ...original,
      benefits: original.benefits.filter((b: any) => b.id !== 'annual-travel-credit'),
      last_verified: '2026-12-01',
    };
    const result = await importOpenCardCard(repo, catalog, fakePort({ [original.id]: trimmed }), { ...base, openCardId: original.id });
    expect(result.card.benefits.map((b) => b.catalogKey)).toEqual(['benefit:oc:ca-amex-gold-rewards:annual-travel-credit']);
    expect(result.card.notes.some((n) => n.id === 'removed:annual-travel-credit')).toBe(true);
  });

  it('refuses a card already in the curated catalog and names the curated key', async () => {
    const repo = newRepo();
    const csp = fixture('us-chase-sapphire-preferred');
    const error = await importOpenCardCard(repo, catalog, fakePort({ [csp.id]: csp }), { ...base, openCardId: csp.id }).then(
      () => null,
      (e) => e
    );
    expect(error).toBeInstanceOf(PerksCoreError);
    expect(error.code).toBe(PerksErrorCode.ALREADY_IN_CATALOG);
    expect(error.message).toMatch(/ALREADY_IN_CATALOG/);
    expect(error.message).toContain('card:csp');
    expect(await repo.listImportedCards()).toEqual([]);
  });

  it('writes nothing when the port fails, the card is cn, or the card is discontinued', async () => {
    const repo = newRepo();
    const revision = await repo.getRevision();
    await expect(importOpenCardCard(repo, catalog, fakePort({}), { ...base, openCardId: 'us-missing' })).rejects.toMatchObject({
      code: PerksErrorCode.NOT_FOUND,
    });
    const cn = fixture('cn-ccb-unionpay-diamond');
    await expect(importOpenCardCard(repo, catalog, fakePort({ [cn.id]: cn }), { ...base, openCardId: cn.id })).rejects.toMatchObject({
      code: PerksErrorCode.VALIDATION_ERROR,
    });
    const old = fixture('us-amex-mercedes-benz');
    await expect(importOpenCardCard(repo, catalog, fakePort({ [old.id]: old }), { ...base, openCardId: old.id })).rejects.toThrow(/discontinued/);
    expect((await importOpenCardCard(repo, catalog, fakePort({ [old.id]: old }), { ...base, openCardId: old.id, allowDiscontinued: true })).change).toBe('created');
    expect(await repo.getRevision()).toBe(revision + 1);
  });

  it('rolls the import back when add-to-wallet input is invalid', async () => {
    const repo = newRepo();
    const revision = await repo.getRevision();
    await expect(
      importOpenCardCard(repo, catalog, fakePort({ 'ca-amex-gold-rewards': caCard() }), {
        ...base,
        openCardId: 'ca-amex-gold-rewards',
        addToWallet: true,
        openedDate: 'not-a-date',
      })
    ).rejects.toMatchObject({ code: PerksErrorCode.VALIDATION_ERROR });
    expect(await repo.getRevision()).toBe(revision);
    expect(await repo.listImportedCards()).toEqual([]);
  });

  it('rejects a malformed OpenCard id before any fetch', async () => {
    const port = fakePort({});
    await expect(importOpenCardCard(newRepo(), catalog, port, { ...base, openCardId: '../x' })).rejects.toMatchObject({
      code: PerksErrorCode.VALIDATION_ERROR,
    });
    expect(port.calls).toEqual([]);
  });
});

describe('importOpenCardCard with an already-overlaid catalog', () => {
  it('does not duplicate imported cards when callers pass the overlay, and adds the wallet card', async () => {
    const repo = newRepo();
    const gold = caCard();
    const port = fakePort({ [gold.id]: gold });
    await importOpenCardCard(repo, catalog, port, { ...base, openCardId: gold.id });
    const overlaid = withImportedCards(catalog, await repo.listImportedCards());
    const again = await importOpenCardCard(repo, overlaid, port, { ...base, openCardId: gold.id, addToWallet: true });
    expect(again.change).toBe('unchanged');
    expect(again.walletCard?.cardCatalogKey).toBe(gold.id.replace(/^/, 'card:oc:'));
    expect((await repo.exportLedgerV2()).cards).toHaveLength(1);
  });
});

describe('curated duplicate rule', () => {
  it.each([
    ['The Platinum Card®', 'American Express', 'card:amex-platinum'],
    ['Chase Freedom Unlimited® Credit Card', 'Chase', undefined],
  ])('matches %s', async (name, issuer, expectedKey) => {
    const hit = { id: 'us-x', name, issuer, country: 'us', status: 'active', annualFee: 0 };
    const port: OpenCardPort = { baseUrl: 'https://x.example.com', search: async () => [hit], getCard: async () => ({}) };
    const { results } = await searchOpenCard(newRepo(), catalog, port, { query: 'x' });
    expect(results[0].alreadyInCatalog).not.toBeNull();
    if (expectedKey) expect(results[0].alreadyInCatalog).toBe(catalog.getCardByName('American Express Platinum Card')?.catalogKey);
  });

  it('does not treat a business or co-brand variant as the personal card', async () => {
    const hit = { id: 'us-y', name: 'Delta SkyMiles® Gold Business American Express Card', issuer: 'American Express', country: 'us', status: 'active', annualFee: 0 };
    const personal = { ...hit, id: 'us-z', name: 'Delta SkyMiles® Gold American Express Card' };
    const port: OpenCardPort = { baseUrl: 'https://x.example.com', search: async () => [hit, personal], getCard: async () => ({}) };
    const { results } = await searchOpenCard(newRepo(), catalog, port, { query: 'x' });
    const keys = results.map((r) => r.alreadyInCatalog);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('does not flag a card the curated catalog lacks', async () => {
    const hit = { id: 'us-q', name: 'Totally New Bank Rewards Card', issuer: 'New Bank', country: 'us', status: 'active', annualFee: 0 };
    const port: OpenCardPort = { baseUrl: 'https://x.example.com', search: async () => [hit], getCard: async () => ({}) };
    expect((await searchOpenCard(newRepo(), catalog, port, { query: 'x' })).results[0].alreadyInCatalog).toBeNull();
  });
});

describe('importOpenCardCard expectedRevision', () => {
  it('rejects a stale expectedRevision with CONFLICT_REVISION and writes nothing', async () => {
    const repo = newRepo();
    const gold = caCard();
    const port = fakePort({ [gold.id]: gold });
    const seen = await repo.getRevision();
    await importOpenCardCard(repo, catalog, port, { ...base, openCardId: gold.id });
    const stale = await importOpenCardCard(repo, catalog, port, {
      ...base,
      openCardId: gold.id,
      addToWallet: true,
      expectedRevision: seen,
    }).then(() => null, (e) => e);
    expect(stale).toBeInstanceOf(PerksCoreError);
    expect(stale.code).toBe(PerksErrorCode.CONFLICT_REVISION);
    expect(stale.expectedRevision).toBe(seen);
    expect(stale.actualRevision).toBe(seen + 1);
    expect((await repo.exportLedgerV2()).cards).toEqual([]);

    const current = await importOpenCardCard(repo, catalog, port, {
      ...base,
      openCardId: gold.id,
      addToWallet: true,
      expectedRevision: await repo.getRevision(),
    });
    expect(current.walletCard).toBeDefined();
  });
});

describe('previewOpenCardCard', () => {
  it('returns the mapped card, tracked benefits, and skipped reasons without writing', async () => {
    const repo = newRepo();
    const revision = await repo.getRevision();
    const port = fakePort({ 'ca-amex-gold-rewards': caCard() });
    const preview = await previewOpenCardCard(repo, catalog, port, { openCardId: 'ca-amex-gold-rewards', now: NOW });
    expect(preview.wouldChange).toBe('created');
    expect(preview.revision).toBe(revision);
    expect(preview.card.annualFee).toBe(250);
    expect(preview.trackedBenefits).toHaveLength(1);
    expect(preview.skipped[0]).toMatchObject({ id: 'nexus-credit' });
    expect(preview.skipped[0].reason).toMatch(/cadence/i);
    expect(await repo.getRevision()).toBe(revision);
    expect(await repo.listImportedCards()).toEqual([]);
  });

  it('reports unchanged after import, refuses curated duplicates, and rejects bad ids', async () => {
    const repo = newRepo();
    const port = fakePort({ 'ca-amex-gold-rewards': caCard(), 'us-chase-sapphire-preferred': fixture('us-chase-sapphire-preferred') });
    await importOpenCardCard(repo, catalog, port, { ...base, openCardId: 'ca-amex-gold-rewards' });
    expect((await previewOpenCardCard(repo, catalog, port, { openCardId: 'ca-amex-gold-rewards', now: NOW })).wouldChange).toBe('unchanged');
    await expect(previewOpenCardCard(repo, catalog, port, { openCardId: 'us-chase-sapphire-preferred', now: NOW })).rejects.toMatchObject({
      code: PerksErrorCode.ALREADY_IN_CATALOG,
    });
    await expect(previewOpenCardCard(repo, catalog, port, { openCardId: '../x', now: NOW })).rejects.toMatchObject({
      code: PerksErrorCode.VALIDATION_ERROR,
    });
  });
});

describe('unpublished fee in the MCP catalog listing', () => {
  it('is reported as null with annualFeeKnown false', async () => {
    const { createPerksMcpServer } = await import('../index.js');
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { makeImportedCard } = await import('./fixtures/imported-card.js');
    const repo = newRepo();
    await repo.upsertImportedCard(makeImportedCard({ annualFee: null }), audit, { now: NOW });
    const { withImportedCards } = await import('../index.js');
    const overlay = withImportedCards(catalog, await repo.listImportedCards());
    const server = createPerksMcpServer({ repo, catalog: overlay, now: () => NOW });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 't', version: '1' });
    await Promise.all([server.connect(st), client.connect(ct)]);
    const res = (await client.callTool({ name: 'list_catalog', arguments: { cardCatalogKey: 'card:oc:us-example-travel-card' } })) as any;
    const entry = JSON.parse(res.content[0].text).cards[0];
    expect(entry.annualFee).toBeNull();
    expect(entry.annualFeeKnown).toBe(false);
    await client.close();
  });
});

describe('searchOpenCard', () => {
  it('flags curated duplicates and already-imported cards, and hides non-US/CA cards', async () => {
    const repo = newRepo();
    const csp = fixture('us-chase-sapphire-preferred');
    const gold = caCard();
    const cn = fixture('cn-ccb-unionpay-diamond');
    const port = fakePort({ [csp.id]: csp, [gold.id]: gold, [cn.id]: cn });

    const first = await searchOpenCard(repo, catalog, port, { query: 'card' });
    expect(first.results.map((r) => r.id).sort()).toEqual(['ca-amex-gold-rewards', 'us-chase-sapphire-preferred']);
    expect(first.results.find((r) => r.id === csp.id)).toMatchObject({ alreadyInCatalog: 'card:csp', alreadyImported: false });
    expect(first.results.find((r) => r.id === gold.id)).toMatchObject({ alreadyInCatalog: null, alreadyImported: false });

    await importOpenCardCard(repo, catalog, port, { ...base, openCardId: gold.id });
    const second = await searchOpenCard(repo, catalog, port, { query: 'card' });
    expect(second.results.find((r) => r.id === gold.id)?.alreadyImported).toBe(true);
  });
});
