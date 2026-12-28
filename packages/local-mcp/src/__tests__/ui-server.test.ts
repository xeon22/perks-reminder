/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  createImportedCardOverlay,
  getDefaultCatalogIndex,
  PerksCoreError,
  PerksErrorCode,
  type OpenCardPort,
} from '@perks-reminder/core';
import { JsonLedgerRepository } from '../storage/json-ledger-repository.js';
import { startUiServer, type StartedUiServer, type StartUiServerOptions } from '../ui/server.js';
import { makeImportedCard } from './helpers/imported-card.js';

const GOLD = {
  id: 'ca-example-gold',
  name: 'Example Gold Rewards Card',
  issuer: 'Example Bank',
  country: 'ca',
  status: 'active',
  last_verified: '2026-10-22',
  annual_fee: { amount: 250, currency: 'CAD' },
  official_url: 'https://bank.example.com/gold',
  benefits: [{ id: 'annual-travel-credit', title: '$100 Annual Travel Credit', category: 'credit', description: '$100 CAD annual travel credit.' }],
};
const CSP_CARD = { ...GOLD, id: 'us-chase-sapphire-preferred', name: 'Chase Sapphire Preferred® Card', issuer: 'Chase', country: 'us', annual_fee: { amount: 95, currency: 'USD' } };

function fakePort(overrides: Partial<OpenCardPort> = {}): OpenCardPort {
  const cards: Record<string, any> = { [GOLD.id]: GOLD, [CSP_CARD.id]: CSP_CARD };
  return {
    baseUrl: 'https://opencard.example.workers.dev',
    async search() {
      return Object.values(cards).map((c) => ({ id: c.id, name: c.name, issuer: c.issuer, country: c.country, status: c.status, annualFee: c.annual_fee.amount }));
    },
    async getCard(id) {
      if (!cards[id]) throw new PerksCoreError(PerksErrorCode.NOT_FOUND, 'OpenCard has no matching card.');
      return structuredClone(cards[id]);
    },
    ...overrides,
  };
}

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  json: () => any;
}

function request(
  server: { port: number },
  method: string,
  reqPath: string,
  opts: { headers?: Record<string, string>; body?: string | Buffer } = {}
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: server.port, method, path: reqPath, headers: opts.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body, json: () => JSON.parse(body) });
        });
      }
    );
    req.on('error', reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

describe('local UI server', () => {
  let tmpDir: string;
  let ledgerPath: string;
  let staticDir: string;
  let repo: JsonLedgerRepository;
  const started: StartedUiServer[] = [];

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perks-ui-'));
    ledgerPath = path.join(tmpDir, 'ledger.json');
    staticDir = path.join(tmpDir, 'static');
    fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Perks UI</title>');
    fs.writeFileSync(path.join(staticDir, 'assets', 'app.js'), 'console.log(1)');
    fs.writeFileSync(path.join(tmpDir, 'secret.txt'), 'top secret');
    repo = new JsonLedgerRepository({ ledgerPath });
  });

  afterEach(async () => {
    await Promise.all(started.splice(0).map((s) => s.close()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function start(extra: Partial<StartUiServerOptions> = {}): Promise<StartedUiServer> {
    const base = getDefaultCatalogIndex();
    const server = await startUiServer({
      repo,
      getCatalog: createImportedCardOverlay(() => base, () => repo.listImportedCardsSync()),
      openCard: fakePort(),
      staticDir,
      port: 0,
      token: 'test-token',
      now: () => new Date('2026-12-27T12:00:00.000Z'),
      ...extra,
    });
    started.push(server);
    return server;
  }

  const auth = { 'X-Perks-Token': 'test-token' };
  const json = { ...auth, 'Content-Type': 'application/json' };

  it('serves /healthz without a token or a matching Host', async () => {
    const server = await start();
    const res = await request(server, 'GET', '/healthz', { headers: { Host: 'anything.example' } });
    expect(res.status).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('requires the token for the API, and accepts it by header', async () => {
    const server = await start();
    expect((await request(server, 'GET', '/api/imported')).status).toBe(401);
    expect((await request(server, 'GET', '/api/imported', { headers: { 'X-Perks-Token': 'wrong' } })).status).toBe(401);
    const ok = await request(server, 'GET', '/api/imported', { headers: auth });
    expect(ok.status).toBe(200);
    expect(ok.json()).toEqual({ cards: [] });
  });

  it('exchanges ?t= on the first page load for an HttpOnly cookie', async () => {
    const server = await start();
    expect((await request(server, 'GET', '/')).status).toBe(401);
    const first = await request(server, 'GET', '/?t=test-token');
    expect(first.status).toBe(302);
    expect(first.headers.location).toBe('/');
    const cookie = String(first.headers['set-cookie']?.[0] ?? '');
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).not.toMatch(/Max-Age|Expires/i);
    const page = await request(server, 'GET', '/', { headers: { Cookie: cookie.split(';')[0] } });
    expect(page.status).toBe(200);
    expect(page.body).toContain('Perks UI');
    expect((await request(server, 'GET', '/?t=wrong')).status).toBe(401);
    expect((await request(server, 'GET', '/api/imported?t=test-token')).status).toBe(401);
  });

  it('rejects a Host that is not loopback with the right port', async () => {
    const server = await start();
    expect((await request(server, 'GET', '/api/imported', { headers: { ...auth, Host: 'evil.example' } })).status).toBe(403);
    expect((await request(server, 'GET', '/api/imported', { headers: { ...auth, Host: `localhost:${server.port}` } })).status).toBe(200);
    expect((await request(server, 'GET', '/api/imported', { headers: { ...auth, Host: `localhost:${server.port + 1}` } })).status).toBe(403);
  });

  it('rejects cross-origin writes and non-JSON bodies, and sets no CORS headers', async () => {
    const server = await start();
    const body = JSON.stringify({ openCardId: GOLD.id });
    const cross = await request(server, 'POST', '/api/opencard/import', { headers: { ...json, Origin: 'https://evil.example' }, body });
    expect(cross.status).toBe(403);
    const same = await request(server, 'POST', '/api/opencard/import', { headers: { ...json, Origin: `http://127.0.0.1:${server.port}` }, body });
    expect(same.status).toBe(200);
    expect(same.headers['access-control-allow-origin']).toBeUndefined();
    const form = await request(server, 'POST', '/api/opencard/import', { headers: { ...auth, 'Content-Type': 'text/plain' }, body });
    expect(form.status).toBe(415);
    const preflight = await request(server, 'OPTIONS', '/api/opencard/import', { headers: { ...auth, Origin: 'https://evil.example' } });
    expect([403, 404, 405]).toContain(preflight.status);
  });

  it('refuses a non-loopback bind unless the proxy is trusted and hosts are listed', async () => {
    await expect(start({ host: '0.0.0.0' })).rejects.toThrow(/trust-proxy-auth/);
    await expect(start({ host: '0.0.0.0', trustProxyAuth: true })).rejects.toThrow(/PERKS_UI_ALLOWED_HOSTS/);
  });

  it('behind a trusted proxy accepts only listed Hosts and needs no token', async () => {
    const server = await start({ host: '0.0.0.0', trustProxyAuth: true, allowedHosts: ['perks.example'], token: undefined });
    const ok = await request(server, 'GET', '/api/imported', { headers: { Host: 'perks.example' } });
    expect(ok.status).toBe(200);
    expect((await request(server, 'GET', '/api/imported', { headers: { Host: 'other.example' } })).status).toBe(403);
    expect((await request(server, 'GET', '/api/imported', { headers: { Host: `127.0.0.1:${server.port}` } })).status).toBe(403);
    expect((await request(server, 'GET', '/healthz', { headers: { Host: '10.0.0.5:8080' } })).status).toBe(200);
    const cross = await request(server, 'POST', '/api/opencard/import', {
      headers: { Host: 'perks.example', 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: '{}',
    });
    expect(cross.status).toBe(403);
    const sameOrigin = await request(server, 'POST', '/api/opencard/import', {
      headers: { Host: 'perks.example', 'Content-Type': 'application/json', Origin: 'https://perks.example' },
      body: JSON.stringify({ openCardId: GOLD.id }),
    });
    expect(sameOrigin.status).toBe(200);
  });

  it('still enforces an explicit token behind a trusted proxy', async () => {
    const server = await start({ host: '0.0.0.0', trustProxyAuth: true, allowedHosts: ['perks.example'], token: 'shared' });
    expect((await request(server, 'GET', '/api/imported', { headers: { Host: 'perks.example' } })).status).toBe(401);
    expect((await request(server, 'GET', '/api/imported', { headers: { Host: 'perks.example', 'X-Perks-Token': 'shared' } })).status).toBe(200);
  });

  it('searches, imports with add-to-wallet, and lists, updating the ledger', async () => {
    const server = await start();
    const search = await request(server, 'GET', '/api/opencard/search?q=gold&country=ca', { headers: auth });
    expect(search.status).toBe(200);
    expect(search.json().results.find((r: any) => r.id === GOLD.id)).toMatchObject({ alreadyImported: false, alreadyInCatalog: null });
    expect(search.json().results.find((r: any) => r.id === CSP_CARD.id).alreadyInCatalog).toBe('card:csp');

    const imported = await request(server, 'POST', '/api/opencard/import', {
      headers: json,
      body: JSON.stringify({ openCardId: GOLD.id, addToWallet: true, openedDate: '2026-03-01', nickname: 'Travel' }),
    });
    expect(imported.status).toBe(200);
    expect(imported.json()).toMatchObject({ change: 'created', walletCard: { nickname: 'Travel' } });
    expect((await repo.exportLedgerV2()).cards).toHaveLength(1);

    const listed = await request(server, 'GET', '/api/imported', { headers: auth });
    expect(listed.json().cards[0]).toMatchObject({ cardCatalogKey: `card:oc:${GOLD.id}`, sourceUrl: 'https://bank.example.com/gold', trackedCount: 1 });

    const wallet = await request(server, 'GET', '/api/wallet', { headers: auth });
    expect(wallet.json().totalsByCurrency.CAD.annualFees).toBe(250);
  });

  it('adds an already-imported card to the wallet without contacting OpenCard', async () => {
    const offline = fakePort({
      async getCard() {
        throw new PerksCoreError(PerksErrorCode.EXTERNAL_SERVICE_ERROR, 'OpenCard is down.');
      },
    });
    const server = await start({ openCard: offline });
    await repo.upsertImportedCard(makeImportedCard({ id: `card:oc:${GOLD.id}`, cardCatalogKey: `card:oc:${GOLD.id}` }), { actor: 'human', toolName: 't' }, { now: new Date('2026-12-27T12:00:00.000Z') });

    const res = await request(server, 'POST', '/api/wallet/cards', {
      headers: json,
      body: JSON.stringify({ cardCatalogKey: `card:oc:${GOLD.id}`, nickname: 'Travel', lastFourDigits: '1234', openedDate: '2026-03-01' }),
    });
    expect(res.status).toBe(200);
    expect(res.json()).toMatchObject({ cards: [{ nickname: 'Travel', lastFourDigits: '1234' }] });
    expect(res.json().auditId).toEqual(expect.any(String));
    expect((await repo.exportLedgerV2()).cards).toHaveLength(1);

    const unknown = await request(server, 'POST', '/api/wallet/cards', { headers: json, body: JSON.stringify({ cardCatalogKey: 'card:oc:does-not-exist' }) });
    expect(unknown.status).toBeGreaterThanOrEqual(400);
    expect(unknown.status).toBeLessThan(500);
    const extra = await request(server, 'POST', '/api/wallet/cards', { headers: json, body: JSON.stringify({ cardCatalogKey: `card:oc:${GOLD.id}`, bogus: 1 }) });
    expect(extra.status).toBe(400);
    expect((await repo.exportLedgerV2()).cards).toHaveLength(1);
  });

  it('sets the supplementary card flag when adding and when updating a wallet card', async () => {
    const server = await start();
    await repo.upsertImportedCard(makeImportedCard({ id: `card:oc:${GOLD.id}`, cardCatalogKey: `card:oc:${GOLD.id}` }), { actor: 'human', toolName: 't' }, { now: new Date('2026-12-27T12:00:00.000Z') });
    const added = await request(server, 'POST', '/api/wallet/cards', {
      headers: json,
      body: JSON.stringify({ cardCatalogKey: `card:oc:${GOLD.id}`, supplementaryCard: true }),
    });
    expect(added.status).toBe(200);
    const cardId = added.json().cards[0].id;
    expect((await request(server, 'GET', '/api/wallet', { headers: auth })).json().cards[0].supplementaryCard).toBe(true);

    const off = await request(server, 'POST', '/api/wallet/cards/update', { headers: json, body: JSON.stringify({ cardId, supplementaryCard: false }) });
    expect(off.status).toBe(200);
    expect((await request(server, 'GET', '/api/wallet', { headers: auth })).json().cards[0].supplementaryCard).toBe(false);

    const fee = await request(server, 'POST', '/api/wallet/cards/update', { headers: json, body: JSON.stringify({ cardId, supplementaryCard: true, supplementaryCardFee: 120 }) });
    expect(fee.status).toBe(200);
    expect((await request(server, 'GET', '/api/wallet', { headers: auth })).json().cards[0]).toMatchObject({ supplementaryCardFee: 120 });
    const negative = await request(server, 'POST', '/api/wallet/cards/update', { headers: json, body: JSON.stringify({ cardId, supplementaryCardFee: -1 }) });
    expect(negative.status).toBe(400);

    const unknown = await request(server, 'POST', '/api/wallet/cards/update', { headers: json, body: JSON.stringify({ cardId: 'nope', supplementaryCard: true }) });
    expect(unknown.status).toBe(404);
    const extra = await request(server, 'POST', '/api/wallet/cards/update', { headers: json, body: JSON.stringify({ cardId, nickname: 'x' }) });
    expect(extra.status).toBe(400);
  });

  it('records benefit usage from the wallet: add, complete, reset, not usable, with validation', async () => {
    const server = await start();
    const imported = await request(server, 'POST', '/api/opencard/import', {
      headers: json,
      body: JSON.stringify({ openCardId: GOLD.id, addToWallet: true, openedDate: '2026-03-01' }),
    });
    expect(imported.status).toBe(200);
    const statusOf = async () => (await request(server, 'GET', '/api/wallet?status=all', { headers: auth })).json().benefitStatuses.find((b: any) => /travel/i.test(b.description));
    const before = await statusOf();
    expect(before).toMatchObject({ usedAmount: 0, maxAmount: 100 });
    const post = (body: unknown) => request(server, 'POST', '/api/wallet/benefits/usage', { headers: json, body: JSON.stringify(body) });

    expect((await post({ benefitStatusId: before.id, action: 'add', amount: 40 })).status).toBe(200);
    expect(await statusOf()).toMatchObject({ usedAmount: 40, remainingAmount: 60 });
    expect((await post({ benefitStatusId: before.id, action: 'add', amount: 10 })).status).toBe(200);
    expect(await statusOf()).toMatchObject({ usedAmount: 50 });
    expect((await post({ benefitStatusId: before.id, action: 'complete' })).status).toBe(200);
    expect(await statusOf()).toMatchObject({ usedAmount: 100, isCompleted: true });
    const reset = await post({ benefitStatusId: before.id, action: 'reset' });
    expect(reset.status).toBe(200);
    expect(reset.json().auditId).toEqual(expect.any(String));
    expect(await statusOf()).toMatchObject({ usedAmount: 0, isCompleted: false });
    expect((await post({ benefitStatusId: before.id, action: 'not-usable' })).status).toBe(200);
    expect(await statusOf()).toMatchObject({ isNotUsable: true });

    expect((await post({ benefitStatusId: before.id, action: 'add' })).status).toBe(400);
    expect((await post({ benefitStatusId: before.id, action: 'add', amount: -5 })).status).toBe(400);
    expect((await post({ benefitStatusId: before.id, action: 'explode' })).status).toBe(400);
    expect((await post({ benefitStatusId: before.id, action: 'reset', extra: 1 })).status).toBe(400);
    expect((await post({ benefitStatusId: 'nope', action: 'complete' })).status).toBe(404);
  });

  it('tracks a count-based perk (6 lounge visits) and a dollar credit as claimable benefits', async () => {
    const server = await start();
    expect((await request(server, 'POST', '/api/opencard/import', {
      headers: json,
      body: JSON.stringify({ openCardId: GOLD.id, addToWallet: true, openedDate: '2026-03-01' }),
    })).status).toBe(200);
    const wallet = async () => (await request(server, 'GET', '/api/wallet?status=all', { headers: auth })).json();
    const cardId = (await wallet()).cards[0].id;
    const post = (path: string, body: unknown) => request(server, 'POST', path, { headers: json, body: JSON.stringify(body) });

    const visits = await post('/api/wallet/benefits/custom', { cardId, description: 'Lounge visits', kind: 'visits', count: 6, frequency: 'YEARLY', category: 'lounge' });
    expect(visits.status).toBe(200);
    expect(visits.json().auditId).toEqual(expect.any(String));
    const lounge = (await wallet()).benefitStatuses.filter((b: any) => b.description === 'Lounge visits');
    expect(lounge).toHaveLength(6);
    expect(lounge.every((b: any) => b.maxAmount === 0 && !b.isCompleted && b.creditCardId === cardId)).toBe(true);
    expect(new Set(lounge.map((b: any) => b.occurrenceIndex)).size).toBe(6);

    const used = await post('/api/wallet/benefits/usage', { benefitStatusId: lounge[0].id, action: 'complete' });
    expect(used.status).toBe(200);
    const after = (await wallet()).benefitStatuses.filter((b: any) => b.description === 'Lounge visits');
    expect(after.filter((b: any) => b.isCompleted)).toHaveLength(1);

    const credit = await post('/api/wallet/benefits/custom', { cardId, description: 'Dining credit', kind: 'credit', amount: 25, frequency: 'MONTHLY' });
    expect(credit.status).toBe(200);
    expect((await wallet()).benefitStatuses.find((b: any) => b.description === 'Dining credit')).toMatchObject({ maxAmount: 25 });

    for (const bad of [
      { cardId, description: 'x', kind: 'visits', frequency: 'YEARLY' },
      { cardId, description: 'x', kind: 'visits', count: 13, frequency: 'YEARLY' },
      { cardId, description: 'x', kind: 'visits', count: 0, frequency: 'YEARLY' },
      { cardId, description: 'x', kind: 'credit', frequency: 'YEARLY' },
      { cardId, description: 'x', kind: 'credit', amount: -1, frequency: 'YEARLY' },
      { cardId, description: 'x', kind: 'credit', amount: 5, count: 2, frequency: 'YEARLY' },
      { cardId, description: '', kind: 'visits', count: 2, frequency: 'YEARLY' },
      { cardId, description: 'x', kind: 'visits', count: 2, frequency: 'ONE_TIME' },
      { cardId, description: 'x', kind: 'visits', count: 2, frequency: 'YEARLY', extra: 1 },
    ]) {
      expect((await post('/api/wallet/benefits/custom', bad)).status).toBe(400);
    }
    expect((await post('/api/wallet/benefits/custom', { cardId: 'nope', description: 'x', kind: 'visits', count: 2, frequency: 'YEARLY' })).status).toBe(404);
  });

  it('waives and restores a card annual fee through add-to-wallet and update', async () => {
    const server = await start();
    const add = await request(server, 'POST', '/api/opencard/import', {
      headers: json,
      body: JSON.stringify({ openCardId: GOLD.id, addToWallet: true, annualFeeWaived: true }),
    });
    expect(add.status).toBe(200);
    const card = async () => (await request(server, 'GET', '/api/wallet', { headers: auth })).json().cards[0];
    expect(await card()).toMatchObject({ annualFeeWaived: true, totalAnnualFee: 0 });
    const cardId = (await card()).id;
    const post = (body: unknown) => request(server, 'POST', '/api/wallet/cards/update', { headers: json, body: JSON.stringify(body) });
    expect((await post({ cardId, annualFeeWaived: false })).status).toBe(200);
    const restored = await card();
    expect(restored.annualFeeWaived).toBe(false);
    expect(restored.totalAnnualFee).toBe(restored.annualFeeAmount);
    expect((await post({ cardId, annualFeeWaived: 'yes' })).status).toBe(400);
  });

  it('reports the running version at /api/version (token required)', async () => {
    const { PERKS_REMINDER_VERSION } = await import('@perks-reminder/core');
    const server = await start();
    const ok = await request(server, 'GET', '/api/version', { headers: auth });
    expect(ok.status).toBe(200);
    expect(ok.json()).toEqual({ version: PERKS_REMINDER_VERSION });
    expect((await request(server, 'GET', '/api/version')).status).toBe(401);
  });

  it('previews an import without writing, including skipped reasons', async () => {
    const server = await start();
    const before = await repo.getRevision();
    const res = await request(server, 'GET', `/api/opencard/preview?id=${GOLD.id}`, { headers: auth });
    expect(res.status).toBe(200);
    expect(res.json()).toMatchObject({ wouldChange: 'created', revision: before, card: { annualFee: 250, currency: 'CAD' } });
    expect(res.json().trackedBenefits).toHaveLength(1);
    expect(await repo.getRevision()).toBe(before);
    expect((await request(server, 'GET', '/api/opencard/preview', { headers: auth })).status).toBe(400);
    expect((await request(server, 'GET', `/api/opencard/preview?id=${CSP_CARD.id}`, { headers: auth })).status).toBe(409);
  });

  it('maps errors: duplicate 409, unknown 404, bad input 400, stale revision 409, OpenCard down 502, rate limit 429', async () => {
    const server = await start();
    const post = (body: unknown) =>
      request(server, 'POST', '/api/opencard/import', { headers: json, body: typeof body === 'string' ? body : JSON.stringify(body) });

    const dup = await post({ openCardId: CSP_CARD.id });
    expect(dup.status).toBe(409);
    expect(dup.json().error.code).toBe('ALREADY_IN_CATALOG');
    expect((await post({ openCardId: 'us-nope' })).status).toBe(404);
    expect((await post({ openCardId: '../x' })).status).toBe(400);
    expect((await post('{not json')).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect((await post({ openCardId: GOLD.id, addToWallet: 'yes' })).status).toBe(400);
    expect((await request(server, 'GET', '/api/opencard/search', { headers: auth })).status).toBe(400);
    expect((await request(server, 'GET', '/api/opencard/search?q=x&country=cn', { headers: auth })).status).toBe(400);

    const before = await repo.getRevision();
    expect((await post({ openCardId: GOLD.id })).status).toBe(200);
    const stale = await post({ openCardId: GOLD.id, addToWallet: true, expectedRevision: before });
    expect(stale.status).toBe(409);
    expect(stale.json().error.code).toBe('CONFLICT_REVISION');
    expect((await repo.exportLedgerV2()).cards).toEqual([]);

    const down = await start({ openCard: fakePort({ getCard: async () => { throw new PerksCoreError(PerksErrorCode.EXTERNAL_SERVICE_ERROR, 'OpenCard is unavailable (HTTP 503); try again later.'); } }) });
    const downRes = await request(down, 'POST', '/api/opencard/import', { headers: json, body: JSON.stringify({ openCardId: GOLD.id }) });
    expect(downRes.status).toBe(502);
    expect(downRes.json().error.message).toMatch(/unavailable/);

    const limited = await start({ openCard: fakePort({ search: async () => { throw new PerksCoreError(PerksErrorCode.RATE_LIMITED, 'OpenCard rate limit reached; retry in 42s.'); } }) });
    expect((await request(limited, 'GET', '/api/opencard/search?q=x', { headers: auth })).status).toBe(429);
  });

  it('does not leak internals on unexpected errors', async () => {
    const server = await start({ openCard: fakePort({ search: async () => { throw new Error('ECONNRESET /Users/secret/path'); } }) });
    const res = await request(server, 'GET', '/api/opencard/search?q=x', { headers: auth });
    expect(res.status).toBe(500);
    expect(res.body).not.toContain('/Users/secret');
  });

  it('keeps writes made by another process: the import reads the ledger fresh', async () => {
    const server = await start();
    const other = new JsonLedgerRepository({ ledgerPath });
    await other.upsertImportedCard(makeImportedCard(), { actor: 'human', toolName: 'import_card' });
    expect((await request(server, 'POST', '/api/opencard/import', { headers: json, body: JSON.stringify({ openCardId: GOLD.id }) })).status).toBe(200);
    expect((await repo.listImportedCards()).map((c) => c.id).sort()).toEqual(['card:oc:ca-example-gold', 'card:oc:us-example-travel-card']);
  });

  it('sends security headers on API and static responses', async () => {
    const server = await start();
    for (const res of [
      await request(server, 'GET', '/api/imported', { headers: auth }),
      await request(server, 'GET', '/healthz'),
      await request(server, 'GET', '/', { headers: { Cookie: `perks_ui=test-token` } }),
      await request(server, 'GET', '/api/imported'),
    ]) {
      expect(res.headers['content-security-policy']).toBe("default-src 'self'; img-src 'self' https:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it('serves static assets with the SPA fallback and blocks path traversal', async () => {
    const server = await start();
    const cookie = { Cookie: 'perks_ui=test-token' };
    const asset = await request(server, 'GET', '/assets/app.js', { headers: cookie });
    expect(asset.status).toBe(200);
    expect(asset.headers['content-type']).toMatch(/javascript/);
    expect((await request(server, 'GET', '/some/client/route', { headers: cookie })).body).toContain('Perks UI');
    expect((await request(server, 'GET', '/missing.js', { headers: cookie })).status).toBe(404);
    for (const p of ['/../secret.txt', '/../../etc/passwd', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/..%2f..%2fsecret.txt', '/%00', '/assets/%2e%2e/%2e%2e/secret.txt']) {
      const res = await request(server, 'GET', p, { headers: cookie });
      expect([400, 404]).toContain(res.status);
      expect(res.body).not.toContain('top secret');
    }
    expect((await request(server, 'GET', '/api/nope', { headers: auth })).status).toBe(404);
  });

  it('caps request bodies', async () => {
    const server = await start();
    const res = await request(server, 'POST', '/api/opencard/import', { headers: json, body: JSON.stringify({ openCardId: GOLD.id, nickname: 'x'.repeat(200_000) }) });
    expect(res.status).toBe(413);
  });
});
