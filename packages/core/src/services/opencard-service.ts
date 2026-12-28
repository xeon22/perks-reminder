// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import {
  isImportedCardKey,
  withImportedCards,
  type ImportedBenefitDef,
  type ImportedCardRecord,
} from '../catalog/imported-cards.js';
import type { CatalogIndex } from '../catalog/catalog-index.js';
import { mapOpenCardToImportedCard, type SkippedBenefit } from '../opencard/mapper.js';
import type { OpenCardPort, OpenCardSearchHit } from '../opencard/types.js';
import type { AuditMeta, LedgerRepository } from '../repository/types.js';
import type { CardRecord } from '../repository/ledger-schema.js';
import { PerksCoreError, PerksErrorCode } from '../types/index.js';
import { addCards } from './card-service.js';

const OPENCARD_ID_PATTERN = /^[a-z]{2}-[a-z0-9][a-z0-9-]*$/;
const IDENTITY_STOP_WORDS = new Set([
  'the', 'from', 'card', 'cards', 'credit', 'american', 'express', 'amex', 'by', 'a', 'of', 'and',
  'visa', 'signature', 'infinite', 'mastercard', 'world', 'elite', 'rewards', 'reward',
]);

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[®™℠©]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function issuerIdentity(issuer: string): string {
  return normalizeText(issuer).replace(/^american express$/, 'amex').replace(/^u s bank$/, 'us bank');
}

/** Issuer plus the distinguishing words of the name, order- and brand-noise-insensitive. */
function cardIdentity(name: string, issuer: string): string {
  const issuerWords = new Set(normalizeText(issuer).split(' '));
  const tokens = normalizeText(name)
    .split(' ')
    .filter((token) => token && !IDENTITY_STOP_WORDS.has(token) && !issuerWords.has(token));
  return `${issuerIdentity(issuer)}|${[...new Set(tokens)].sort().join(' ')}`;
}

/** The curated catalog key of a card equivalent to `{name, issuer}`, or null. */
function findCuratedEquivalent(catalog: CatalogIndex, name: string, issuer: string): string | null {
  const wanted = cardIdentity(name, issuer);
  const exact = catalog.getCardByName(name);
  if (exact && !isImportedCardKey(exact.catalogKey) && issuerIdentity(exact.issuer) === issuerIdentity(issuer)) {
    return exact.catalogKey;
  }
  for (const card of catalog.cards) {
    if (isImportedCardKey(card.catalogKey)) continue;
    if (cardIdentity(card.name, card.issuer) === wanted) return card.catalogKey;
  }
  return null;
}

export interface TrackedBenefitSummary {
  catalogKey: string;
  description: string;
  maxAmount: number;
  frequency: ImportedBenefitDef['frequency'];
}

export interface ImportOpenCardInput {
  openCardId: string;
  addToWallet?: boolean;
  openedDate?: string;
  nickname?: string;
  playerLabel?: string;
  lastFourDigits?: string;
  supplementaryCard?: boolean;
  annualFeeWaived?: boolean;
  supplementaryCardFee?: number;
  allowDiscontinued?: boolean;
  /** Reject with CONFLICT_REVISION when the ledger moved since the caller last read it. */
  expectedRevision?: number;
  audit: AuditMeta;
  now: Date;
}

export interface ImportOpenCardResult {
  change: 'created' | 'updated' | 'unchanged';
  card: ImportedCardRecord;
  trackedBenefits: TrackedBenefitSummary[];
  skipped: SkippedBenefit[];
  walletCard?: CardRecord;
  /** Undo handle for the whole import (and wallet add); null when nothing changed. */
  auditId: string | null;
  revision: number;
}

export interface SearchOpenCardResult {
  results: Array<OpenCardSearchHit & { alreadyInCatalog: string | null; alreadyImported: boolean }>;
}

export async function searchOpenCard(
  repo: LedgerRepository,
  catalog: CatalogIndex,
  port: OpenCardPort,
  input: { query: string; country?: 'us' | 'ca' }
): Promise<SearchOpenCardResult> {
  const hits = await port.search(input.query, input.country ? { country: input.country } : undefined);
  const imported = new Set((await repo.listImportedCards()).map((card) => card.id));
  return {
    results: hits
      .filter((hit) => hit.country === 'us' || hit.country === 'ca')
      .map((hit) => ({
        ...hit,
        alreadyInCatalog: findCuratedEquivalent(catalog, hit.name, hit.issuer),
        alreadyImported: imported.has(`card:oc:${hit.id}`),
      })),
  };
}

export async function listImportedCards(
  repo: LedgerRepository
): Promise<{ cards: Array<ImportedCardRecord & { trackedCount: number; skippedCount: number }> }> {
  const cards = await repo.listImportedCards();
  return {
    cards: cards.map((card) => ({
      ...card,
      trackedCount: card.benefits.length,
      skippedCount: card.notes.length,
    })),
  };
}

/**
 * Combines a re-fetched record with the stored one: benefit keys stay stable, and a tracked
 * benefit that disappeared upstream is kept (user statuses may reference it) with a note.
 */
function mergeForUpdate(existing: ImportedCardRecord, incoming: ImportedCardRecord): ImportedCardRecord {
  const incomingKeys = new Set(incoming.benefits.map((b) => b.catalogKey));
  const retained = existing.benefits.filter((b) => !incomingKeys.has(b.catalogKey));
  const removedNotes = retained.map((b) => ({
    id: `removed:${b.catalogKey.split(':').slice(3).join(':')}`,
    title: `No longer listed by OpenCard: ${b.description}`.slice(0, 200),
    category: 'removed',
    description: 'Kept so existing tracking history stays valid; verify with the issuer.',
  }));
  const notes = [
    ...incoming.notes,
    ...removedNotes.filter((n) => !incoming.notes.some((existingNote) => existingNote.id === n.id)),
  ];
  return { ...incoming, benefits: [...incoming.benefits, ...retained], notes };
}

async function fetchAndMap(
  catalog: CatalogIndex,
  port: OpenCardPort,
  input: { openCardId: string; allowDiscontinued?: boolean; now: Date }
): Promise<{ mapped: ImportedCardRecord; skipped: SkippedBenefit[] }> {
  if (!OPENCARD_ID_PATTERN.test(input.openCardId)) {
    throw new PerksCoreError(PerksErrorCode.VALIDATION_ERROR, `Invalid OpenCard card id "${input.openCardId}".`);
  }

  const raw = await port.getCard(input.openCardId);
  const { card: mapped, skipped } = mapOpenCardToImportedCard(raw, {
    baseUrl: port.baseUrl,
    now: input.now,
    allowDiscontinued: input.allowDiscontinued,
  });

  const curatedKey = findCuratedEquivalent(catalog, mapped.name, mapped.issuer);
  if (curatedKey) {
    throw new PerksCoreError(
      PerksErrorCode.ALREADY_IN_CATALOG,
      `ALREADY_IN_CATALOG: "${mapped.name}" is already in the curated catalog as ${curatedKey}; add it with add_cards instead.`,
      { details: { cardCatalogKey: curatedKey } }
    );
  }
  return { mapped, skipped };
}

export interface PreviewOpenCardResult {
  /** Ledger revision at preview time; pass it back as expectedRevision when importing. */
  revision: number;
  wouldChange: 'created' | 'updated' | 'unchanged';
  card: ImportedCardRecord;
  trackedBenefits: TrackedBenefitSummary[];
  skipped: SkippedBenefit[];
  alreadyImported: boolean;
}

function summarizeTracked(card: ImportedCardRecord): TrackedBenefitSummary[] {
  return card.benefits.map((b) => ({
    catalogKey: b.catalogKey,
    description: b.description,
    maxAmount: b.maxAmount,
    frequency: b.frequency,
  }));
}

/**
 * True when the incoming record is newer, or carries different content than the stored one
 * (for example fields this version now keeps). Retrieval timestamps alone never count.
 */
function shouldUpdate(existing: ImportedCardRecord, incoming: ImportedCardRecord): boolean {
  if (incoming.provenance.lastVerified > existing.provenance.lastVerified) return true;
  if (incoming.provenance.lastVerified < existing.provenance.lastVerified) return false;
  const comparable = (card: ImportedCardRecord) => {
    const { importedAt: _importedAt, provenance, ...rest } = mergeForUpdate(existing, card);
    const { retrievedAt: _retrievedAt, ...stableProvenance } = provenance;
    return JSON.stringify({ ...rest, provenance: stableProvenance });
  };
  const { importedAt: _i, provenance: existingProvenance, ...existingRest } = existing;
  const { retrievedAt: _r, ...existingStable } = existingProvenance;
  return comparable(incoming) !== JSON.stringify({ ...existingRest, provenance: existingStable });
}

/** Fetches and maps a card exactly as importOpenCardCard would, without writing anything. */
export async function previewOpenCardCard(
  repo: LedgerRepository,
  catalog: CatalogIndex,
  port: OpenCardPort,
  input: { openCardId: string; allowDiscontinued?: boolean; now: Date }
): Promise<PreviewOpenCardResult> {
  const { mapped, skipped } = await fetchAndMap(catalog, port, input);
  const existing = (await repo.listImportedCards()).find((c) => c.id === mapped.id);
  const wouldChange = !existing
    ? 'created'
    : shouldUpdate(existing, mapped)
      ? 'updated'
      : 'unchanged';
  return {
    revision: await repo.getRevision(),
    wouldChange,
    card: wouldChange === 'unchanged' && existing ? existing : mapped,
    trackedBenefits: summarizeTracked(wouldChange === 'unchanged' && existing ? existing : mapped),
    skipped,
    alreadyImported: existing !== undefined,
  };
}

export async function importOpenCardCard(
  repo: LedgerRepository,
  catalog: CatalogIndex,
  port: OpenCardPort,
  input: ImportOpenCardInput
): Promise<ImportOpenCardResult> {
  const { mapped, skipped } = await fetchAndMap(catalog, port, input);

  const batch = await repo.runAtomicBatch(
    { audit: { ...input.audit, toolName: input.audit.toolName || 'import_card' }, now: input.now, catalog },
    async (staging) => {
      if (input.expectedRevision !== undefined) {
        const actual = await staging.getRevision();
        if (actual !== input.expectedRevision) {
          throw new PerksCoreError(
            PerksErrorCode.CONFLICT_REVISION,
            `The ledger changed (revision ${actual}, expected ${input.expectedRevision}); reload and retry.`,
            { expectedRevision: input.expectedRevision, actualRevision: actual }
          );
        }
      }
      const existing = (await staging.listImportedCards()).find((c) => c.id === mapped.id);
      let change: 'created' | 'updated' | 'unchanged';
      let stored: ImportedCardRecord;

      if (existing && !shouldUpdate(existing, mapped)) {
        change = 'unchanged';
        stored = existing;
      } else {
        const next = existing ? mergeForUpdate(existing, mapped) : mapped;
        const upserted = await staging.upsertImportedCard(next, input.audit, { now: input.now });
        change = upserted.change;
        stored = upserted.card;
      }

      let walletCard: CardRecord | undefined;
      if (input.addToWallet) {
        const overlay = withImportedCards(catalog, await staging.listImportedCards());
        const added = await addCards(staging, overlay, {
          cards: [
            {
              cardCatalogKey: stored.cardCatalogKey,
              openedDate: input.openedDate,
              nickname: input.nickname,
              playerLabel: input.playerLabel,
              lastFourDigits: input.lastFourDigits,
              ...(input.supplementaryCard ? { supplementaryCard: true } : {}),
              ...(input.annualFeeWaived ? { annualFeeWaived: true } : {}),
              ...(input.supplementaryCardFee !== undefined ? { supplementaryCardFee: input.supplementaryCardFee } : {}),
            },
          ],
          audit: input.audit,
          now: input.now,
        });
        walletCard = added.cards[0];
      }

      return {
        value: { change, stored, walletCard },
        mutated: change !== 'unchanged' || walletCard !== undefined,
        summary: `${input.addToWallet ? 'Imported and added' : 'Imported'} ${stored.name} from OpenCard (${change})`,
        targetIds: [stored.id, ...(walletCard ? [walletCard.id] : [])],
      };
    }
  );

  const { change, stored, walletCard } = batch.value;
  return {
    change,
    card: stored,
    trackedBenefits: summarizeTracked(stored),
    skipped,
    ...(walletCard ? { walletCard } : {}),
    auditId: batch.auditId,
    revision: batch.revision,
  };
}
