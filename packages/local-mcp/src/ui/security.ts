// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

export const TOKEN_HEADER = 'x-perks-token';
export const TOKEN_COOKIE = 'perks_ui';

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' https:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

export interface SecurityConfig {
  port: number;
  /** Token required on every request except /healthz when set. */
  token?: string;
  /** When non-empty, replaces the loopback Host check. */
  allowedHosts: readonly string[];
}

export interface CheckableRequest {
  method?: string;
  url?: string;
  headers: IncomingHttpHeaders;
}

export type RequestDecision =
  | { ok: true; exchangeToken?: boolean }
  | { ok: false; status: 401 | 403 | 405 | 415 };

export function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost' || host === '[::1]';
}

export function generateToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function hostMatches(host: string, cfg: SecurityConfig): boolean {
  const normalized = host.trim().toLowerCase();
  if (!normalized) return false;
  if (cfg.allowedHosts.length > 0) {
    const bare = normalized.replace(/:\d+$/, '');
    return cfg.allowedHosts.some((entry) => {
      const allowed = entry.trim().toLowerCase();
      return allowed === normalized || allowed === bare;
    });
  }
  const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'];
  return loopbackHosts.some((name) => normalized === `${name}:${cfg.port}`);
}

function readCookie(headers: IncomingHttpHeaders, name: string): string | undefined {
  const raw = headers.cookie;
  if (!raw) return undefined;
  for (const part of raw.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return undefined;
}

function pathOf(url: string | undefined): { pathname: string; query: URLSearchParams } {
  try {
    const parsed = new URL(url ?? '/', 'http://placeholder.invalid');
    return { pathname: parsed.pathname, query: parsed.searchParams };
  } catch {
    return { pathname: '/', query: new URLSearchParams() };
  }
}

/** Decides whether a request may proceed. Pure: never writes a response. */
export function checkRequest(req: CheckableRequest, cfg: SecurityConfig): RequestDecision {
  const method = (req.method ?? 'GET').toUpperCase();
  const { pathname, query } = pathOf(req.url);
  if (pathname === '/healthz' && (method === 'GET' || method === 'HEAD')) return { ok: true };

  if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') return { ok: false, status: 405 };

  const host = String(req.headers.host ?? '');
  if (!hostMatches(host, cfg)) return { ok: false, status: 403 };

  if (method === 'POST') {
    const origin = req.headers.origin;
    if (origin !== undefined) {
      let originHost: string;
      try {
        originHost = new URL(String(origin)).host.toLowerCase();
      } catch {
        return { ok: false, status: 403 };
      }
      if (originHost !== host.trim().toLowerCase()) return { ok: false, status: 403 };
    }
    if (!/^application\/json(\s*;|$)/i.test(String(req.headers['content-type'] ?? ''))) {
      return { ok: false, status: 415 };
    }
  }

  if (!cfg.token) return { ok: true };

  const header = req.headers[TOKEN_HEADER];
  const presented = (typeof header === 'string' ? header : undefined) ?? readCookie(req.headers, TOKEN_COOKIE);
  if (presented !== undefined && safeEqual(presented, cfg.token)) return { ok: true };

  const offered = query.get('t');
  if (
    method === 'GET' &&
    !pathname.startsWith('/api/') &&
    offered !== null &&
    safeEqual(offered, cfg.token)
  ) {
    return { ok: true, exchangeToken: true };
  }
  return { ok: false, status: 401 };
}
