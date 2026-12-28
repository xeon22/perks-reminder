// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

export type Currency = "USD" | "CAD";

export interface SearchResult {
  id: string;
  name: string;
  issuer: string;
  country: string;
  status: string;
  annualFee: number | null;
  alreadyInCatalog: string | null;
  alreadyImported: boolean;
}

export interface TrackedBenefit {
  catalogKey: string;
  description: string;
  maxAmount: number;
  frequency: string;
}

export interface SkippedBenefit {
  id: string;
  title: string;
  reason: string;
}

export interface ImportedCardSummary {
  id: string;
  cardCatalogKey: string;
  name: string;
  issuer: string;
  currency: Currency;
  annualFee: number | null;
  imageUrl?: string;
  sourceUrl: string | null;
  openCardUrl: string;
  sources?: string[];
  provenance: { lastVerified: string; attribution?: string; license?: string };
  trackedCount?: number;
  skippedCount?: number;
  benefits?: Array<{
    catalogKey: string;
    description: string;
    maxAmount: number;
    frequency: string;
  }>;
  notes?: Array<{
    id: string;
    title: string;
    category: string;
    description: string;
    conditions?: string;
  }>;
  network?: string;
  details?: {
    networkTier?: string;
    rewards?: {
      currencyLabel?: string;
      baseRate?: string;
      categories: Array<{ label: string; rate?: number }>;
      redemptionNotes?: string;
    };
    signupBonus?: string;
    apr?: string;
    fxFee?: string;
    firstYearFee?: number;
    feeWaiver?: string;
    travelPerks?: string[];
    creditRequired?: string;
    upstreamNotes?: string;
  };
}

export interface WalletCard {
  id: string;
  cardCatalogKey: string;
  name: string;
  displayName: string;
  issuer: string;
  nickname: string | null;
  lastFourDigits: string | null;
  supplementaryCard?: boolean;
  annualFeeWaived?: boolean;
  supplementaryCardFee?: number;
  totalAnnualFee?: number;
  openedDate: string | null;
  annualFeeAmount: number;
  annualFeeKnown: boolean;
  currency: Currency;
  annualFeeDueDate: string | null;
}

export interface WalletBenefit {
  id: string;
  creditCardId: string | null;
  description: string;
  frequency: string;
  maxAmount: number;
  usedAmount: number;
  remainingAmount: number;
  isCompleted: boolean;
  isNotUsable?: boolean;
  occurrenceIndex?: number;
  cycleEndDate: string;
  daysUntilCycleEnd: number;
}

export interface WalletTotals {
  claimed: number;
  remaining: number;
  annualFees: number;
  netRoi: number;
}

export interface Wallet {
  isEmpty: boolean;
  totalsByCurrency: Record<Currency, WalletTotals>;
  cards: WalletCard[];
  benefitStatuses: WalletBenefit[];
}

export interface Preview {
  revision: number;
  wouldChange: "created" | "updated" | "unchanged";
  alreadyImported: boolean;
  card: ImportedCardSummary;
  trackedBenefits: TrackedBenefit[];
  skipped: SkippedBenefit[];
}

export interface ImportInput {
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
  expectedRevision?: number;
}

export interface ImportResult {
  change: "created" | "updated" | "unchanged";
  card: ImportedCardSummary;
  trackedBenefits: TrackedBenefit[];
  skipped: SkippedBenefit[];
  auditId: string | null;
  revision: number;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
      },
    });
  } catch {
    throw new ApiError(
      0,
      "NETWORK",
      "Could not reach the Perks Reminder server.",
    );
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Non-JSON bodies are reported through the status below.
  }
  if (!response.ok) {
    const error = (
      body as { error?: { code?: string; message?: string } } | null
    )?.error;
    throw new ApiError(
      response.status,
      error?.code ?? "HTTP_ERROR",
      error?.message ??
        (response.status === 401
          ? 'Session expired. Reopen the URL printed by "perks-reminder ui".'
          : `Request failed (HTTP ${response.status}).`),
    );
  }
  return body as T;
}

export const searchCards = (q: string, country?: "us" | "ca") =>
  request<{ results: SearchResult[] }>(
    `/api/opencard/search?q=${encodeURIComponent(q)}${country ? `&country=${country}` : ""}`,
  );

export const previewCard = (id: string) =>
  request<Preview>(`/api/opencard/preview?id=${encodeURIComponent(id)}`);

export const importCard = (input: ImportInput) =>
  request<ImportResult>("/api/opencard/import", {
    method: "POST",
    body: JSON.stringify(input),
  });

export interface AddToWalletInput {
  cardCatalogKey: string;
  nickname?: string;
  lastFourDigits?: string;
  openedDate?: string;
  supplementaryCard?: boolean;
  annualFeeWaived?: boolean;
  supplementaryCardFee?: number;
}

/** Adds an already-imported card to the wallet from the stored record (no OpenCard call). */
export const addToWallet = (input: AddToWalletInput) =>
  request<{
    cards: Array<{ id: string; nickname: string | null }>;
    auditId: string;
    revision: number;
  }>("/api/wallet/cards", {
    method: "POST",
    body: JSON.stringify(input),
  });

/** Changes the supplementary-card flag and/or its annual fee for a wallet card. */
export const updateWalletCard = (
  cardId: string,
  patch: {
    supplementaryCard?: boolean;
    supplementaryCardFee?: number;
    annualFeeWaived?: boolean;
  },
) =>
  request<{ auditId: string; revision: number }>("/api/wallet/cards/update", {
    method: "POST",
    body: JSON.stringify({ cardId, ...patch }),
  });

export type UsageAction = "add" | "complete" | "reset" | "not-usable";

export type TrackFrequency = "WEEKLY" | "MONTHLY" | "QUARTERLY" | "YEARLY";

export type TrackBenefitInput =
  | {
      cardId: string;
      description: string;
      kind: "visits";
      count: number;
      frequency: TrackFrequency;
      category?: string;
    }
  | {
      cardId: string;
      description: string;
      kind: "credit";
      amount: number;
      frequency: TrackFrequency;
      category?: string;
    };

/** Starts tracking a perk on a wallet card: a number of uses per cycle, or a dollar credit. */
export const trackBenefit = (input: TrackBenefitInput) =>
  request<{ auditId: string; revision: number }>(
    "/api/wallet/benefits/custom",
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );

/** Perks counted in uses rather than dollars have no amount. */
export const isCountedBenefit = (benefit: WalletBenefit) =>
  benefit.maxAmount === 0;

/** Records progress on a benefit: add an amount, mark it fully used, reset it, or mark it not usable. */
export const recordBenefitUsage = (
  benefitStatusId: string,
  action: UsageAction,
  amount?: number,
) =>
  request<{ auditId: string; revision: number }>("/api/wallet/benefits/usage", {
    method: "POST",
    body: JSON.stringify({
      benefitStatusId,
      action,
      ...(amount !== undefined ? { amount } : {}),
    }),
  });

/** What a wallet card costs per year, with a waiver and the supplementary part broken out. */
export function describeWalletFee(card: WalletCard): {
  total: string;
  breakdown: string | null;
} {
  const extra = card.supplementaryCard ? (card.supplementaryCardFee ?? 0) : 0;
  const supplementary = formatFee(extra, card.currency);
  if (card.annualFeeWaived) {
    const total = formatFee(card.totalAnnualFee ?? extra, card.currency);
    if (!card.annualFeeKnown)
      return {
        total,
        breakdown:
          extra > 0
            ? `Annual fee waived + ${supplementary} supplementary`
            : "Annual fee waived",
      };
    const list = formatFee(card.annualFeeAmount, card.currency);
    return {
      total,
      breakdown:
        extra > 0
          ? `${list} waived + ${supplementary} supplementary`
          : `${list} annual fee waived`,
    };
  }
  const base = card.annualFeeKnown
    ? formatFee(card.annualFeeAmount, card.currency)
    : "Fee varies";
  if (extra <= 0) return { total: base, breakdown: null };
  if (!card.annualFeeKnown)
    return {
      total: supplementary,
      breakdown: `Fee varies + ${supplementary} supplementary`,
    };
  return {
    total: formatFee(
      card.totalAnnualFee ?? card.annualFeeAmount + extra,
      card.currency,
    ),
    breakdown: `${base} + ${supplementary} supplementary`,
  };
}

export const getVersion = () => request<{ version: string }>("/api/version");

export const listImported = () =>
  request<{ cards: ImportedCardSummary[] }>("/api/imported");

export const getWallet = () => request<Wallet>("/api/wallet?status=all");

/** Returns the URL only when it is a plain https URL, otherwise null. */
export function safeHttpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

/** An unpublished fee is "Fee varies", never $0. */
export function formatFee(amount: number | null, currency: Currency): string {
  if (amount === null) return "Fee varies";
  const digits = Number.isInteger(amount) ? 0 : 2;
  const whole = amount.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return `${currency === "CAD" ? "CA$" : "$"}${whole}`;
}

export function describeError(error: unknown): string {
  if (!(error instanceof ApiError)) return "Something went wrong. Try again.";
  switch (error.code) {
    case "CONFLICT_REVISION":
      return "The ledger changed while you were working (another window or the CLI). Reload and retry.";
    case "ALREADY_IN_CATALOG": {
      const key = /as (card:[^\s;]+)/.exec(error.message)?.[1];
      return `This card is already in the catalog${key ? ` as ${key}` : ""}. Add it from your wallet instead of importing.`;
    }
    case "RATE_LIMITED":
      return error.message;
    case "EXTERNAL_SERVICE_ERROR":
      return error.message.includes("unavailable")
        ? error.message
        : `OpenCard unavailable: ${error.message}`;
    default:
      return error.message;
  }
}
