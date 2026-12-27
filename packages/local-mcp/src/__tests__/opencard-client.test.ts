/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import { PerksCoreError, PerksErrorCode } from '@perks-reminder/core';
import { createOpenCardClient, DEFAULT_OPENCARD_BASE_URL } from '../opencard/client.js';

const BASE = 'https://opencard.example.workers.dev';

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

function card(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `Card ${id}`,
    issuer: 'Example Bank',
    country: 'us',
    status: 'active',
    annual_fee: { amount: 95, currency: 'USD' },
    ...extra,
  };
}

function makeClient(fetchImpl: jest.Mock, extra: Record<string, unknown> = {}) {
  return createOpenCardClient({
    baseUrl: BASE,
    fetch: fetchImpl as unknown as typeof fetch,
    sleep: async () => {},
    ...extra,
  });
}

async function expectCode(promise: Promise<unknown>, code: string, message?: RegExp) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(PerksCoreError);
  expect((error as PerksCoreError).code).toBe(code);
  if (message) expect((error as PerksCoreError).message).toMatch(message);
}

describe('createOpenCardClient', () => {
  it('sends only X-Client-Name, with the exact search URL and no other identifying headers', async () => {
    const fetchImpl = jest.fn(async () => json({ total: 1, data: [card('us-a')] }));
    const hits = await makeClient(fetchImpl).search('sapphire preferred');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/v1/search?q=sapphire%20preferred`);
    const headers = Object.fromEntries(Object.entries(init.headers as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    expect(headers).toEqual({ accept: 'application/json', 'x-client-name': 'perks-reminder' });
    expect(hits).toEqual([
      { id: 'us-a', name: 'Card us-a', issuer: 'Example Bank', country: 'us', status: 'active', annualFee: 95 },
    ]);
  });

  it('percent-encodes spaces, ampersands, and unicode, and adds the country filter', async () => {
    const fetchImpl = jest.fn(async () => json({ data: [] }));
    await makeClient(fetchImpl).search('chase & café', { country: 'ca' });
    expect((fetchImpl.mock.calls[0] as unknown[])[0]).toBe(`${BASE}/v1/search?q=chase%20%26%20caf%C3%A9&country=ca`);
  });

  it('rejects empty, whitespace-only, and oversized queries before any request', async () => {
    const fetchImpl = jest.fn();
    const client = makeClient(fetchImpl);
    await expectCode(client.search(''), PerksErrorCode.VALIDATION_ERROR);
    await expectCode(client.search('   '), PerksErrorCode.VALIDATION_ERROR);
    await expectCode(client.search('x'.repeat(101)), PerksErrorCode.VALIDATION_ERROR);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('serves repeat identical requests from the cache until the TTL expires', async () => {
    let clock = 1_000;
    const fetchImpl = jest.fn(async () => json({ data: [card('us-a')] }));
    const client = makeClient(fetchImpl, { now: () => clock, cacheTtlMs: 5 * 60_000 });
    await client.search('sapphire');
    await client.search('sapphire');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await client.search('amex');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    clock += 5 * 60_000 + 1;
    await client.search('sapphire');
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('turns a 429 into a rate-limit error with the retry delay and does not retry', async () => {
    const fetchImpl = jest.fn(async () => json({ error: 'rate_limit_exceeded' }, { status: 429, headers: { 'Retry-After': '42' } }));
    await expectCode(makeClient(fetchImpl).search('sapphire'), PerksErrorCode.RATE_LIMITED, /42/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries a 5xx once, then succeeds or reports the service as unavailable', async () => {
    const flaky = jest.fn().mockResolvedValueOnce(json({}, { status: 503 })).mockResolvedValueOnce(json({ data: [card('us-a')] }));
    expect(await makeClient(flaky).search('sapphire')).toHaveLength(1);
    expect(flaky).toHaveBeenCalledTimes(2);

    const down = jest.fn(async () => json({}, { status: 500 }));
    await expectCode(makeClient(down).search('amex'), PerksErrorCode.EXTERNAL_SERVICE_ERROR, /unavailable/i);
    expect(down).toHaveBeenCalledTimes(2);
  });

  it('reports a timeout and a network failure as external-service errors', async () => {
    const hanging = jest.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        })
    );
    await expectCode(makeClient(hanging, { timeoutMs: 20 }).search('sapphire'), PerksErrorCode.EXTERNAL_SERVICE_ERROR, /timed out/i);

    const offline = jest.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await expectCode(makeClient(offline).search('amex'), PerksErrorCode.EXTERNAL_SERVICE_ERROR, /reach/i);
  });

  it('times out a response whose body stalls after the headers', async () => {
    const stalled = jest.fn(async (_url: string, init: RequestInit) => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: () =>
        new Promise<string>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        }),
    }));
    await expectCode(makeClient(stalled, { timeoutMs: 30 }).search('sapphire'), PerksErrorCode.EXTERNAL_SERVICE_ERROR, /timed out/i);
  });

  it('rejects malformed JSON and unexpected response shapes', async () => {
    const notJson = jest.fn(async () => new Response('<html>oops</html>', { status: 200 }));
    await expectCode(makeClient(notJson).search('sapphire'), PerksErrorCode.EXTERNAL_SERVICE_ERROR, /unexpected/i);
    const wrongShape = jest.fn(async () => json({ data: 'nope' }));
    await expectCode(makeClient(wrongShape).search('amex'), PerksErrorCode.EXTERNAL_SERVICE_ERROR, /unexpected/i);
  });

  it('getCard validates the id, maps 404 to NOT_FOUND, and unwraps a data envelope', async () => {
    const fetchImpl = jest.fn(async (url: string) =>
      url.endsWith('/us-missing') ? json({ error: 'not_found' }, { status: 404 }) : json({ data: card('us-ok') })
    );
    const client = makeClient(fetchImpl);
    for (const bad of ['../etc/passwd', 'us/ok', 'us-ok?x=1', 'US-OK', '', ' us-ok']) {
      await expectCode(client.getCard(bad), PerksErrorCode.VALIDATION_ERROR);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    await expectCode(client.getCard('us-missing'), PerksErrorCode.NOT_FOUND);
    expect(((await client.getCard('us-ok')) as { id: string }).id).toBe('us-ok');
    expect((fetchImpl.mock.calls[0] as unknown[])[0]).toBe(`${BASE}/v1/cards/us-missing`);
  });

  it('reads the base URL from PERKS_OPENCARD_BASE_URL, strips a trailing slash, and rejects non-http URLs', () => {
    const fetchImpl = jest.fn(async () => json({ data: [] }));
    const fromEnv = createOpenCardClient({ env: { PERKS_OPENCARD_BASE_URL: 'https://self.example.com/' }, fetch: fetchImpl as unknown as typeof fetch });
    expect(fromEnv.baseUrl).toBe('https://self.example.com');
    expect(createOpenCardClient({ fetch: fetchImpl as unknown as typeof fetch }).baseUrl).toBe(DEFAULT_OPENCARD_BASE_URL);
    expect(() => createOpenCardClient({ baseUrl: 'file:///etc/passwd' })).toThrow(PerksCoreError);
    // imported records require https openCardUrl, so an http base URL would break every import
    expect(() => createOpenCardClient({ baseUrl: 'http://opencard.svc' })).toThrow(/https/);
    expect(() => createOpenCardClient({ baseUrl: 'javascript:alert(1)' })).toThrow(PerksCoreError);
  });
});
