// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
// Transitional: removed in the report_issue task (Task 2) once issues become prefilled GitHub links.

import {
  PerksCoreError,
  PerksErrorCode,
  type AgentIssueReceipt,
  type ValidatedAgentIssueInput,
} from '@perks-reminder/core';

interface FetchOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function getFetch(fetchImpl?: typeof fetch): typeof fetch {
  const resolved = fetchImpl ?? globalThis.fetch;
  if (typeof resolved !== 'function') {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      'Fetch API is unavailable in this Node runtime.'
    );
  }
  return resolved;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  options: FetchOptions = {}
): Promise<Response> {
  const fetchImpl = getFetch(options.fetchImpl);
  const timeoutMs = options.timeoutMs ?? 15_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function readJsonSafe(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const text = await response.text();
    if (!text.trim()) return null;
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function pickErrorMessage(body: Record<string, unknown> | null, fallback: string): string {
  if (body) {
    if (typeof body.error === 'string' && body.error.trim()) return body.error.trim();
    if (body.error && typeof body.error === 'object') {
      const nested = body.error as Record<string, unknown>;
      if (typeof nested.message === 'string' && nested.message.trim()) {
        return nested.message.trim();
      }
    }
    if (typeof body.error_description === 'string' && body.error_description.trim()) {
      return body.error_description.trim();
    }
    if (typeof body.message === 'string' && body.message.trim()) return body.message.trim();
  }
  return fallback;
}

export async function submitAgentIssue(
  webUrl: string,
  token: string,
  input: ValidatedAgentIssueInput,
  options: FetchOptions = {}
): Promise<AgentIssueReceipt> {
  const endpoint = `${webUrl}/api/agent/issues`;
  let response: Response;
  try {
    response = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(input),
      },
      options
    );
  } catch (error) {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      `Could not reach ${endpoint}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const body = await readJsonSafe(response);
  if (response.status === 401) {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      'Authentication failed (HTTP 401). Your token may have been revoked; run "perks-reminder auth login" to reconnect.'
    );
  }

  if (!response.ok) {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      `Failed to submit issue to ${webUrl} (HTTP ${response.status}): ${pickErrorMessage(body, 'Unexpected server response.')}`
    );
  }

  const issueId = typeof body?.issueId === 'string' ? body.issueId.trim() : '';
  const submittedAt = typeof body?.submittedAt === 'string' ? body.submittedAt.trim() : '';
  if (!issueId || !submittedAt) {
    throw new PerksCoreError(
      PerksErrorCode.VALIDATION_ERROR,
      `Server at ${webUrl} returned an incomplete issue receipt.`
    );
  }

  return {
    issueId,
    status: 'open',
    category: input.category,
    title: typeof body?.title === 'string' && body.title.trim() ? body.title.trim() : input.title,
    ...(typeof body?.cardSlug === 'string' && body.cardSlug.trim()
      ? { cardSlug: body.cardSlug.trim() }
      : input.cardSlug
        ? { cardSlug: input.cardSlug }
        : {}),
    ...(typeof body?.benefitId === 'string' && body.benefitId.trim()
      ? { benefitId: body.benefitId.trim() }
      : input.benefitId
        ? { benefitId: input.benefitId }
        : {}),
    submittedAt,
  };
}
