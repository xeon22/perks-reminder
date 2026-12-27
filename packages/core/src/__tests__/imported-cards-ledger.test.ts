/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import {
  createEmptyLedgerDocumentV2,
  InMemoryLedgerRepository,
  LedgerDocumentV2Schema,
  PerksCoreError,
} from '../index.js';
import { ImportedCardRecordSchema } from '../catalog/imported-cards.js';
import { makeImportedCard } from './fixtures/imported-card.js';

const NOW = new Date('2026-12-27T12:00:00.000Z');
const audit = { actor: 'agent' as const, toolName: 'import_card' };

function newRepo(): InMemoryLedgerRepository {
  return new InMemoryLedgerRepository({ now: () => NOW });
}

describe('ledger schema 2.1: importedCards', () => {
  it('loads a 2.0 ledger with no importedCards', async () => {
    const doc = createEmptyLedgerDocumentV2({ now: NOW });
    expect(doc.schemaVersion).toBe('2.0');
    const repo = new InMemoryLedgerRepository({ initialDocument: doc, now: () => NOW });
    expect(await repo.listImportedCards()).toEqual([]);
    expect((await repo.exportLedgerV2()).schemaVersion).toBe('2.0');
  });

  it('upsertImportedCard bumps schemaVersion to 2.1, persists, and reports created', async () => {
    const repo = newRepo();
    const res = await repo.upsertImportedCard(makeImportedCard(), audit);
    expect(res.change).toBe('created');
    expect(res.auditId).toEqual(expect.any(String));
    expect(res.revision).toBe(1);
    const exported = await repo.exportLedgerV2();
    expect(exported.schemaVersion).toBe('2.1');
    expect(exported.importedCards).toHaveLength(1);
    expect(LedgerDocumentV2Schema.parse(exported).importedCards?.[0].cardCatalogKey).toBe(
      'card:oc:us-example-travel-card'
    );
  });

  it('an identical upsert is unchanged: no new revision and no audit entry', async () => {
    const repo = newRepo();
    await repo.upsertImportedCard(makeImportedCard(), audit);
    const before = await repo.getRevision();
    const res = await repo.upsertImportedCard(makeImportedCard(), audit);
    expect(res.change).toBe('unchanged');
    expect(res.auditId).toBeNull();
    expect(await repo.getRevision()).toBe(before);
  });

  it('a changed upsert reports updated and keeps one record per key', async () => {
    const repo = newRepo();
    await repo.upsertImportedCard(makeImportedCard(), audit);
    const res = await repo.upsertImportedCard(makeImportedCard({ annualFee: 175 }), audit);
    expect(res.change).toBe('updated');
    const list = await repo.listImportedCards();
    expect(list).toHaveLength(1);
    expect(list[0].annualFee).toBe(175);
  });

  it('undo of a create removes the card; undo of an update restores the previous definition', async () => {
    const repo = newRepo();
    const created = await repo.upsertImportedCard(makeImportedCard(), audit);
    const updated = await repo.upsertImportedCard(makeImportedCard({ annualFee: 175 }), audit);
    await repo.undoAuditEntry(updated.auditId as string, { actor: 'human', toolName: 'undo_audit_entry' });
    expect((await repo.listImportedCards())[0].annualFee).toBe(150);
    await repo.undoAuditEntry(created.auditId as string, { actor: 'human', toolName: 'undo_audit_entry' });
    expect(await repo.listImportedCards()).toEqual([]);
  });

  it('refuses to undo an import while wallet cards still use the imported card', async () => {
    const repo = newRepo();
    const created = await repo.upsertImportedCard(makeImportedCard(), audit);
    await repo.createCards(
      [{ cardCatalogKey: 'card:oc:us-example-travel-card', name: 'Example Travel Card', issuer: 'Example Bank' }],
      audit
    );
    await expect(
      repo.undoAuditEntry(created.auditId as string, { actor: 'human', toolName: 'undo_audit_entry' })
    ).rejects.toMatchObject({ code: 'CONFLICT_REVISION' });
    expect(await repo.listImportedCards()).toHaveLength(1);
  });

  it('a 2.1 ledger round-trips through replace import and merge import', async () => {
    const source = newRepo();
    await source.upsertImportedCard(makeImportedCard(), audit);
    const doc = await source.exportLedgerV2();

    const replaced = newRepo();
    await replaced.importLedgerV2(doc, 'replace');
    expect(await replaced.listImportedCards()).toHaveLength(1);
    expect((await replaced.exportLedgerV2()).schemaVersion).toBe('2.1');

    const merged = newRepo();
    await merged.importLedgerV2(doc, 'merge');
    expect(await merged.listImportedCards()).toHaveLength(1);
  });

  it('merge keeps the newer definition by provenance.lastVerified', async () => {
    const repo = newRepo();
    await repo.upsertImportedCard(makeImportedCard({ annualFee: 150 }), audit);
    const newer = makeImportedCard({ annualFee: 200 });
    newer.provenance = { ...newer.provenance, lastVerified: '2026-12-01' };
    const older = makeImportedCard({ annualFee: 99 });
    older.provenance = { ...older.provenance, lastVerified: '2026-01-01' };

    const src1 = newRepo();
    await src1.upsertImportedCard(newer, audit);
    await repo.importLedgerV2(await src1.exportLedgerV2(), 'merge');
    expect((await repo.listImportedCards())[0].annualFee).toBe(200);

    const src2 = newRepo();
    await src2.upsertImportedCard(older, audit);
    await repo.importLedgerV2(await src2.exportLedgerV2(), 'merge');
    expect((await repo.listImportedCards())[0].annualFee).toBe(200);
  });

  it('rejects non-https and script URLs in imported cards', async () => {
    for (const bad of ['http://cards.example.com/x', 'javascript:alert(1)', 'data:text/html,hi']) {
      expect(ImportedCardRecordSchema.safeParse(makeImportedCard({ sourceUrl: bad })).success).toBe(false);
      expect(ImportedCardRecordSchema.safeParse(makeImportedCard({ imageUrl: bad })).success).toBe(false);
    }
    await expect(
      newRepo().upsertImportedCard(makeImportedCard({ openCardUrl: 'ftp://x' }), audit)
    ).rejects.toBeInstanceOf(PerksCoreError);
  });

  it('requires id to equal cardCatalogKey and a card:oc: key', () => {
    expect(ImportedCardRecordSchema.safeParse(makeImportedCard({ id: 'other' })).success).toBe(false);
    expect(
      ImportedCardRecordSchema.safeParse(makeImportedCard({ id: 'card:chase', cardCatalogKey: 'card:chase' })).success
    ).toBe(false);
  });
});
