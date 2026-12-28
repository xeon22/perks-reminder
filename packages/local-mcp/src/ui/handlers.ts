// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  addCards,
  updateCard,
  getWalletSummary,
  manageCustomBenefit,
  setBenefitUsage,
  importOpenCardCard,
  isPerksCoreError,
  listImportedCards,
  PERKS_REMINDER_VERSION,
  PerksCoreError,
  previewOpenCardCard,
  PerksErrorCode,
  searchOpenCard,
  type CatalogIndex,
  type OpenCardPort,
} from '@perks-reminder/core';
import type { JsonLedgerRepository } from '../storage/json-ledger-repository.js';

export const MAX_BODY_BYTES = 64 * 1024;

export interface ApiContext {
  repo: JsonLedgerRepository;
  getCatalog: () => CatalogIndex;
  openCard: OpenCardPort;
  now: () => Date;
}

const ImportBodySchema = z
  .object({
    openCardId: z.string().min(1).max(120),
    addToWallet: z.boolean().optional(),
    openedDate: z.string().max(10).optional(),
    nickname: z.string().max(80).optional(),
    playerLabel: z.string().max(40).optional(),
    lastFourDigits: z.string().max(5).optional(),
    supplementaryCard: z.boolean().optional(),
    annualFeeWaived: z.boolean().optional(),
    supplementaryCardFee: z.number().finite().nonnegative().max(100000).optional(),
    allowDiscontinued: z.boolean().optional(),
    expectedRevision: z.number().int().nonnegative().optional(),
  })
  .strict();

const AddToWalletBodySchema = z
  .object({
    cardCatalogKey: z.string().min(1).max(200),
    openedDate: z.string().max(10).optional(),
    nickname: z.string().max(80).optional(),
    playerLabel: z.string().max(40).optional(),
    lastFourDigits: z.string().max(5).optional(),
    supplementaryCard: z.boolean().optional(),
    annualFeeWaived: z.boolean().optional(),
    supplementaryCardFee: z.number().finite().nonnegative().max(100000).optional(),
  })
  .strict();

const UpdateWalletCardBodySchema = z
  .object({
    cardId: z.string().min(1).max(200),
    supplementaryCard: z.boolean().optional(),
    annualFeeWaived: z.boolean().optional(),
    supplementaryCardFee: z.number().finite().nonnegative().max(100000).optional(),
  })
  .strict();

const CustomBenefitBodySchema = z
  .object({
    cardId: z.string().min(1).max(200),
    description: z.string().trim().min(1).max(200),
    kind: z.enum(['visits', 'credit']),
    count: z.number().int().min(1).max(12).optional(),
    amount: z.number().finite().positive().max(1_000_000).optional(),
    frequency: z.enum(['WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY']),
    category: z.string().trim().min(1).max(40).optional(),
  })
  .strict()
  .refine((b) => (b.kind === 'visits' ? b.count !== undefined && b.amount === undefined : b.amount !== undefined && b.count === undefined), {
    message: 'Use count for visits, or amount for a dollar credit, but not both.',
    path: ['kind'],
  });

const WalletStatusSchema = z.enum(['open', 'completed', 'ignored', 'all']);

const BenefitUsageBodySchema = z
  .object({
    benefitStatusId: z.string().min(1).max(200),
    action: z.enum(['add', 'complete', 'reset', 'not-usable']),
    amount: z.number().finite().positive().max(1_000_000).optional(),
  })
  .strict()
  .refine((body) => (body.action === 'add') === (body.amount !== undefined), {
    message: 'amount is required for "add" and not allowed for other actions.',
    path: ['amount'],
  });

const STATUS_BY_CODE: Record<string, number> = {
  [PerksErrorCode.VALIDATION_ERROR]: 400,
  [PerksErrorCode.NOT_FOUND]: 404,
  [PerksErrorCode.ALREADY_IN_CATALOG]: 409,
  [PerksErrorCode.CONFLICT_REVISION]: 409,
  [PerksErrorCode.AMBIGUOUS_CARD]: 409,
  [PerksErrorCode.AMBIGUOUS_BENEFIT]: 409,
  [PerksErrorCode.RATE_LIMITED]: 429,
  [PerksErrorCode.EXTERNAL_SERVICE_ERROR]: 502,
};

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

export function sendError(res: ServerResponse, error: unknown): void {
  if (isPerksCoreError(error)) {
    sendJson(res, STATUS_BY_CODE[error.code] ?? 400, { error: error.toPayload() });
    return;
  }
  if (error instanceof z.ZodError) {
    sendJson(res, 400, {
      error: {
        code: PerksErrorCode.VALIDATION_ERROR,
        message: `Invalid request: ${error.issues[0]?.path.join('.') || 'body'}: ${error.issues[0]?.message ?? 'invalid'}.`,
      },
    });
    return;
  }
  sendJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error.' } });
}

class BodyTooLargeError extends Error {}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    // Keep draining an oversized body (discarding it) so the client can read the 413;
    // the server's request timeout bounds a client that never stops.
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(new BodyTooLargeError());
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'));
      } catch {
        reject(new PerksCoreError(PerksErrorCode.VALIDATION_ERROR, 'Request body must be valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

/** Handles `/api/*`. Returns false when the path is not an API route. */
export async function handleApi(
  ctx: ApiContext,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL
): Promise<boolean> {
  if (!url.pathname.startsWith('/api/')) return false;
  const method = (req.method ?? 'GET').toUpperCase();

  try {
    if (method === 'GET' && url.pathname === '/api/opencard/search') {
      const query = (url.searchParams.get('q') ?? '').trim();
      const country = url.searchParams.get('country') ?? undefined;
      if (!query || query.length > 100 || (country !== undefined && country !== 'us' && country !== 'ca')) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          'Search needs q (1-100 characters) and an optional country of us or ca.'
        );
      }
      sendJson(
        res,
        200,
        await searchOpenCard(ctx.repo, ctx.getCatalog(), ctx.openCard, {
          query,
          ...(country ? { country: country as 'us' | 'ca' } : {}),
        })
      );
      return true;
    }

    if (method === 'GET' && url.pathname === '/api/opencard/preview') {
      const id = (url.searchParams.get('id') ?? '').trim();
      if (!id) {
        throw new PerksCoreError(PerksErrorCode.VALIDATION_ERROR, 'Preview needs an id.');
      }
      sendJson(
        res,
        200,
        await previewOpenCardCard(ctx.repo, ctx.getCatalog(), ctx.openCard, {
          openCardId: id,
          allowDiscontinued: url.searchParams.get('allowDiscontinued') === 'true',
          now: ctx.now(),
        })
      );
      return true;
    }

    if (method === 'POST' && url.pathname === '/api/opencard/import') {
      const body = ImportBodySchema.parse(await readJsonBody(req));
      sendJson(
        res,
        200,
        await importOpenCardCard(ctx.repo, ctx.getCatalog(), ctx.openCard, {
          ...body,
          audit: { actor: 'human', toolName: 'import_card', clientName: 'perks-ui' },
          now: ctx.now(),
        })
      );
      return true;
    }

    if (method === 'POST' && url.pathname === '/api/wallet/cards') {
      // Uses the stored record only; no OpenCard call, so it works when OpenCard is unreachable.
      const { cardCatalogKey, ...fields } = AddToWalletBodySchema.parse(await readJsonBody(req));
      sendJson(
        res,
        200,
        await addCards(ctx.repo, ctx.getCatalog(), {
          cards: [{ cardCatalogKey, ...fields }],
          audit: { actor: 'human', toolName: 'add_cards', clientName: 'perks-ui' },
          now: ctx.now(),
        })
      );
      return true;
    }

    if (method === 'POST' && url.pathname === '/api/wallet/benefits/custom') {
      const body = CustomBenefitBodySchema.parse(await readJsonBody(req));
      const now = ctx.now();
      const result = await manageCustomBenefit(ctx.repo, ctx.getCatalog(), {
        action: 'create',
        creditCardId: body.cardId,
        description: body.description,
        category: body.category ?? (body.kind === 'visits' ? 'perk' : 'credit'),
        // Counted perks carry no dollar value, so they never change claimed or remaining totals.
        maxAmount: body.kind === 'credit' ? body.amount! : null,
        occurrencesInCycle: body.kind === 'visits' ? body.count! : 1,
        frequency: body.frequency,
        startDate: now.toISOString().slice(0, 10),
        audit: { actor: 'human', toolName: 'manage_custom_benefit', clientName: 'perks-ui' },
        now,
      });
      sendJson(res, 200, { auditId: result.auditId, revision: result.revision });
      return true;
    }

    if (method === 'POST' && url.pathname === '/api/wallet/benefits/usage') {
      const { benefitStatusId, action, amount } = BenefitUsageBodySchema.parse(await readJsonBody(req));
      const result = await setBenefitUsage(ctx.repo, ctx.getCatalog(), {
        benefitStatusId,
        ...(action === 'add' ? { addAmount: amount } : {}),
        ...(action === 'complete' ? { markComplete: true } : {}),
        ...(action === 'reset' ? { markUnused: true } : {}),
        ...(action === 'not-usable' ? { markNotUsable: true } : {}),
        audit: { actor: 'human', toolName: 'set_benefit_usage', clientName: 'perks-ui' },
        now: ctx.now(),
      });
      sendJson(res, 200, { auditId: result.auditId, revision: result.revision });
      return true;
    }

    if (method === 'POST' && url.pathname === '/api/wallet/cards/update') {
      const body = UpdateWalletCardBodySchema.parse(await readJsonBody(req));
      sendJson(
        res,
        200,
        await updateCard(ctx.repo, ctx.getCatalog(), {
          ...body,
          audit: { actor: 'human', toolName: 'update_card', clientName: 'perks-ui' },
          now: ctx.now(),
        })
      );
      return true;
    }

    if (method === 'GET' && url.pathname === '/api/version') {
      sendJson(res, 200, { version: PERKS_REMINDER_VERSION });
      return true;
    }

    if (method === 'GET' && url.pathname === '/api/imported') {
      sendJson(res, 200, await listImportedCards(ctx.repo));
      return true;
    }

    if (method === 'GET' && url.pathname === '/api/wallet') {
      sendJson(res, 200, await getWalletSummary(ctx.repo, ctx.getCatalog(), {
          now: ctx.now(),
          // The UI asks for status=all so used and not-usable benefits stay visible and can be reset.
          status: WalletStatusSchema.parse(url.searchParams.get('status') ?? 'open'),
        }));
      return true;
    }

    sendJson(res, 404, { error: { code: PerksErrorCode.NOT_FOUND, message: 'Unknown API route.' } });
    return true;
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      sendJson(res, 413, { error: { code: PerksErrorCode.VALIDATION_ERROR, message: 'Request body is too large.' } });
      return true;
    }
    sendError(res, error);
    return true;
  }
}
