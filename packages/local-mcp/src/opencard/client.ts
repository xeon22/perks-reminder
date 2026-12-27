// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import {
  PerksCoreError,
  PerksErrorCode,
  type OpenCardPort,
  type OpenCardSearchHit,
} from '@perks-reminder/core';

export const DEFAULT_OPENCARD_BASE_URL = 'https://opencard-db.davidweng.workers.dev';
const CLIENT_NAME = 'perks-reminder';
const MAX_QUERY_LENGTH = 100;
const MAX_RESPONSE_CHARS = 2_000_000;
const CARD_ID_PATTERN = /^[a-z]{2}-[a-z0-9][a-z0-9-]*$/;

export interface OpenCardClientOptions {
  baseUrl?: string;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  timeoutMs?: number;
  cacheTtlMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

function resolveBaseUrl(options: OpenCardClientOptions): string {
  const raw = (options.baseUrl ?? options.env?.PERKS_OPENCARD_BASE_URL ?? DEFAULT_OPENCARD_BASE_URL).trim();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new PerksCoreError(PerksErrorCode.VALIDATION_ERROR, `Invalid OpenCard base URL "${raw}".`);
  }
  if (parsed.protocol !== 'https:') {
    // Imported records must carry an https openCardUrl, which is derived from this base.
    throw new PerksCoreError(PerksErrorCode.VALIDATION_ERROR, `OpenCard base URL must be https: "${raw}".`);
  }
  return raw.replace(/\/+$/, '');
}

function unexpected(what: string): PerksCoreError {
  return new PerksCoreError(PerksErrorCode.EXTERNAL_SERVICE_ERROR, `OpenCard returned an unexpected ${what}.`);
}

function toHit(raw: unknown): OpenCardSearchHit | null {
  if (!raw || typeof raw !== 'object') return null;
  const card = raw as Record<string, unknown>;
  const fee = card.annual_fee as { amount?: unknown } | null | undefined;
  if (
    typeof card.id !== 'string' ||
    typeof card.name !== 'string' ||
    typeof card.issuer !== 'string' ||
    typeof card.country !== 'string' ||
    typeof card.status !== 'string'
  ) {
    return null;
  }
  return {
    id: card.id,
    name: card.name,
    issuer: card.issuer,
    country: card.country,
    status: card.status,
    annualFee: typeof fee?.amount === 'number' ? fee.amount : null,
  };
}

export function createOpenCardClient(options: OpenCardClientOptions = {}): OpenCardPort {
  const baseUrl = resolveBaseUrl(options);
  const timeoutMs = options.timeoutMs ?? 10_000;
  const cacheTtlMs = options.cacheTtlMs ?? 5 * 60_000;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const cache = new Map<string, { expires: number; value: unknown }>();

  const request = async (path: string): Promise<unknown> => {
    const cached = cache.get(path);
    if (cached && cached.expires > now()) return cached.value;

    const fetchImpl = options.fetch ?? globalThis.fetch;
    let lastStatus = 0;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Response;
      let text: string | null = null;
      try {
        try {
          response = await fetchImpl(`${baseUrl}${path}`, {
            method: 'GET',
            headers: { Accept: 'application/json', 'X-Client-Name': CLIENT_NAME },
            signal: controller.signal,
          });
          // The timeout also covers reading the body, so a stalled response cannot hang the caller.
          if (response.ok) text = await response.text();
        } catch (error) {
          const aborted = (error as { name?: string } | undefined)?.name === 'AbortError';
          throw new PerksCoreError(
            PerksErrorCode.EXTERNAL_SERVICE_ERROR,
            aborted
              ? `OpenCard request timed out after ${timeoutMs}ms.`
              : `Could not reach OpenCard at ${baseUrl}: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      } finally {
        clearTimeout(timer);
      }

      if (response.status === 429) {
        const retryAfter = Number(response.headers.get('Retry-After'));
        throw new PerksCoreError(
          PerksErrorCode.RATE_LIMITED,
          `OpenCard rate limit reached; retry in ${Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 60}s.`
        );
      }
      if (response.status === 404) {
        throw new PerksCoreError(PerksErrorCode.NOT_FOUND, 'OpenCard has no matching card.');
      }
      if (response.status >= 500) {
        lastStatus = response.status;
        if (attempt === 0) {
          await sleep(300);
          continue;
        }
        break;
      }
      if (!response.ok || text === null) {
        throw new PerksCoreError(
          PerksErrorCode.EXTERNAL_SERVICE_ERROR,
          `OpenCard returned HTTP ${response.status}.`
        );
      }
      if (text.length > MAX_RESPONSE_CHARS) throw unexpected('response (too large)');

      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw unexpected('response (not JSON)');
      }
      cache.set(path, { expires: now() + cacheTtlMs, value: body });
      return body;
    }
    throw new PerksCoreError(
      PerksErrorCode.EXTERNAL_SERVICE_ERROR,
      `OpenCard is unavailable (HTTP ${lastStatus}); try again later.`
    );
  };

  return {
    baseUrl,

    async search(query, opts) {
      const q = query.trim();
      if (!q || q.length > MAX_QUERY_LENGTH) {
        throw new PerksCoreError(
          PerksErrorCode.VALIDATION_ERROR,
          `Search text must be 1-${MAX_QUERY_LENGTH} characters.`
        );
      }
      const country = opts?.country ? `&country=${encodeURIComponent(opts.country)}` : '';
      const body = (await request(`/v1/search?q=${encodeURIComponent(q)}${country}`)) as { data?: unknown } | null;
      if (!body || !Array.isArray(body.data)) throw unexpected('search response');
      return body.data.map(toHit).filter((hit): hit is OpenCardSearchHit => hit !== null);
    },

    async getCard(id) {
      if (!CARD_ID_PATTERN.test(id)) {
        throw new PerksCoreError(PerksErrorCode.VALIDATION_ERROR, `Invalid OpenCard card id "${id}".`);
      }
      const body = (await request(`/v1/cards/${encodeURIComponent(id)}`)) as Record<string, unknown> | null;
      if (!body || typeof body !== 'object') throw unexpected('card response');
      if (typeof body.id !== 'string' && body.data && typeof body.data === 'object') return body.data;
      return body;
    },
  };
}
