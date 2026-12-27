// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { CatalogIndex, OpenCardPort } from '@perks-reminder/core';
import type { JsonLedgerRepository } from '../storage/json-ledger-repository.js';
import { handleApi, sendJson } from './handlers.js';
import {
  checkRequest,
  generateToken,
  isLoopbackHost,
  SECURITY_HEADERS,
  TOKEN_COOKIE,
  type SecurityConfig,
} from './security.js';

export interface StartUiServerOptions {
  repo: JsonLedgerRepository;
  getCatalog: () => CatalogIndex;
  openCard: OpenCardPort;
  /** Directory with the built UI (index.html). API-only when omitted. */
  staticDir?: string;
  port?: number;
  host?: string;
  /** Per-run token; generated for loopback binds when omitted. */
  token?: string;
  /** Required for any non-loopback bind: an authenticating proxy sits in front. */
  trustProxyAuth?: boolean;
  allowedHosts?: string[];
  now?: () => Date;
}

export interface StartedUiServer {
  /** URL to open (carries `?t=` on loopback binds). */
  url: string;
  port: number;
  token: string | undefined;
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function applySecurityHeaders(res: http.ServerResponse): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
}

function sendText(res: http.ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

function serveStatic(staticRoot: string, pathname: string, req: http.IncomingMessage, res: http.ServerResponse): void {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendText(res, 400, 'Bad request');
    return;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    sendText(res, 400, 'Bad request');
    return;
  }
  const segments = decoded.split('/').filter(Boolean);
  if (segments.some((segment) => segment === '..' || segment === '.')) {
    sendText(res, 404, 'Not found');
    return;
  }

  const root = fs.realpathSync(staticRoot);
  const resolveInside = (relative: string): string | null => {
    const candidate = path.join(root, relative);
    try {
      const real = fs.realpathSync(candidate);
      if (real !== root && !real.startsWith(root + path.sep)) return null;
      return fs.statSync(real).isFile() ? real : null;
    } catch {
      return null;
    }
  };

  const relative = segments.join('/');
  let file = relative ? resolveInside(relative) : resolveInside('index.html');
  if (!file && !path.extname(relative)) file = resolveInside('index.html');
  if (!file) {
    sendText(res, 404, 'Not found');
    return;
  }
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': body.length,
  });
  res.end((req.method ?? 'GET').toUpperCase() === 'HEAD' ? undefined : body);
}

export async function startUiServer(options: StartUiServerOptions): Promise<StartedUiServer> {
  const host = options.host ?? '127.0.0.1';
  const loopback = isLoopbackHost(host);
  const allowedHosts = (options.allowedHosts ?? []).map((entry) => entry.trim()).filter(Boolean);

  if (!loopback) {
    if (!options.trustProxyAuth) {
      throw new Error(
        `Refusing to bind ${host}: the UI has no login of its own. Put it behind an authenticating proxy and pass --trust-proxy-auth.`
      );
    }
    if (allowedHosts.length === 0) {
      throw new Error('A non-loopback bind needs the public host names in PERKS_UI_ALLOWED_HOSTS (comma separated).');
    }
  }

  const token = options.token ?? (loopback ? generateToken() : undefined);
  const now = options.now ?? (() => new Date());
  const ctx = { repo: options.repo, getCatalog: options.getCatalog, openCard: options.openCard, now };
  const staticRoot = options.staticDir && fs.existsSync(options.staticDir) ? options.staticDir : undefined;

  const cfgFor = (port: number): SecurityConfig => ({ port, token, allowedHosts });
  let boundPort = options.port ?? 0;

  const server = http.createServer((req, res) => {
    applySecurityHeaders(res);
    const decision = checkRequest(req, cfgFor(boundPort));
    const url = new URL(req.url ?? '/', 'http://placeholder.invalid');

    if (!decision.ok) {
      if (url.pathname.startsWith('/api/')) {
        sendJson(res, decision.status, {
          error: {
            code: decision.status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN',
            message:
              decision.status === 401
                ? 'Missing or invalid token. Open the URL printed by "perks-reminder ui".'
                : decision.status === 415
                  ? 'Send JSON with Content-Type: application/json.'
                  : 'Request rejected.',
          },
        });
      } else {
        sendText(res, decision.status, decision.status === 401 ? 'Unauthorized. Open the URL printed by "perks-reminder ui".' : 'Request rejected.');
      }
      return;
    }

    if (url.pathname === '/healthz') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }

    if (decision.exchangeToken && token) {
      res.writeHead(302, {
        Location: url.pathname,
        'Set-Cookie': `${TOKEN_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict`,
      });
      res.end();
      return;
    }

    // `new URL` collapses `/../` before the static handler could see it, so check the raw path too.
    const rawPath = (req.url ?? '/').split('?')[0];
    void handleApi(ctx, req, res, url).then((handled) => {
      if (handled) return;
      if (!staticRoot) {
        sendText(res, 404, 'Not found');
        return;
      }
      serveStatic(staticRoot, rawPath, req, res);
    });
  });
  server.requestTimeout = 15_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  boundPort = (server.address() as AddressInfo).port;

  const display = loopback ? `http://127.0.0.1:${boundPort}/` : `https://${allowedHosts[0]}/`;
  return {
    url: loopback && token ? `${display}?t=${token}` : display,
    port: boundPort,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
