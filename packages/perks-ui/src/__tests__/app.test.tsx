// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { formatFee, safeHttpsUrl } from '../api';

type Handler = (url: URL, init?: RequestInit) => { status?: number; body: unknown };

function mockFetch(handlers: Record<string, Handler>) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({ method, path: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const handler = handlers[`${method} ${url.pathname}`];
    if (!handler) return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'nope' } }), { status: 404 });
    const { status = 200, body } = handler(url, init);
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

const hit = (over: Record<string, unknown> = {}) => ({
  id: 'ca-example-gold',
  name: 'Example Gold Card',
  issuer: 'Example Bank',
  country: 'ca',
  status: 'active',
  annualFee: 250,
  alreadyInCatalog: null,
  alreadyImported: false,
  ...over,
});

const preview = {
  revision: 7,
  wouldChange: 'created',
  alreadyImported: false,
  card: {
    id: 'card:oc:ca-example-gold',
    cardCatalogKey: 'card:oc:ca-example-gold',
    name: 'Example Gold Card',
    issuer: 'Example Bank',
    country: 'ca',
    currency: 'CAD',
    annualFee: 250,
    sourceUrl: 'https://bank.example.com/gold',
    openCardUrl: 'https://opencard.example.workers.dev/v1/cards/ca-example-gold',
    sources: ['https://bank.example.com/terms', 'javascript:alert(1)'],
    provenance: { lastVerified: '2026-10-22' },
    benefits: [],
    notes: [],
  },
  trackedBenefits: [{ catalogKey: 'benefit:oc:ca-example-gold:travel', description: '$100 annual travel credit', maxAmount: 100, frequency: 'YEARLY' }],
  skipped: [{ id: 'nexus', title: 'NEXUS credit', reason: 'No clear recurring cadence found.' }],
};

const imported = (over: Record<string, unknown> = {}) => ({
  id: 'card:oc:ca-example-gold',
  cardCatalogKey: 'card:oc:ca-example-gold',
  name: 'Example Gold Card',
  issuer: 'Example Bank',
  currency: 'CAD',
  annualFee: 250,
  sourceUrl: 'https://bank.example.com/gold',
  openCardUrl: 'https://opencard.example.workers.dev/v1/cards/ca-example-gold',
  provenance: { lastVerified: '2026-10-22' },
  trackedCount: 1,
  skippedCount: 1,
  ...over,
});

beforeEach(() => {
  vi.stubGlobal('alert', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

async function search(user: ReturnType<typeof userEvent.setup>, text = 'gold') {
  await user.type(screen.getByLabelText(/search cards/i), text);
  await user.click(screen.getByRole('button', { name: /^search$/i }));
}

describe('helpers', () => {
  it('formats fees: null is "Fee varies", never $0; zero stays $0', () => {
    expect(formatFee(null, 'USD')).toBe('Fee varies');
    expect(formatFee(0, 'USD')).toBe('$0');
    expect(formatFee(95, 'USD')).toBe('$95');
    expect(formatFee(250, 'CAD')).toBe('CA$250');
  });
  it('only returns https URLs', () => {
    expect(safeHttpsUrl('https://a.example/x')).toBe('https://a.example/x');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://a.example', '//a.example', '', null, undefined]) {
      expect(safeHttpsUrl(bad as string)).toBeNull();
    }
  });
});

describe('App', () => {
  it('shows results with In catalog and Imported badges, and "Fee varies" for unknown fees', async () => {
    mockFetch({
      'GET /api/imported': () => ({ body: { cards: [] } }),
      'GET /api/opencard/search': () => ({
        body: {
          results: [
            hit(),
            hit({ id: 'us-chase-sapphire-preferred', name: 'Chase Sapphire Preferred® Card', issuer: 'Chase', country: 'us', alreadyInCatalog: 'card:csp', annualFee: 95 }),
            hit({ id: 'ca-done', name: 'Already Imported Card', alreadyImported: true }),
            hit({ id: 'us-nofee', name: 'No Published Fee Card', annualFee: null, country: 'us' }),
          ],
        },
      }),
    });
    const user = userEvent.setup();
    render(<App />);
    await search(user);
    expect(await screen.findByText('Example Gold Card')).toBeInTheDocument();
    expect(screen.getByText('In catalog')).toBeInTheDocument();
    expect(screen.getByText('Imported')).toBeInTheDocument();
    const noFee = screen.getByText('No Published Fee Card').closest('article')!;
    expect(within(noFee).getByText('Fee varies')).toBeInTheDocument();
    expect(within(noFee).queryByText(/\$0/)).toBeNull();
    const catalogCard = screen.getByText('Chase Sapphire Preferred® Card').closest('article')!;
    expect(within(catalogCard).queryByRole('button', { name: /preview/i })).toBeNull();
  });

  it('renders hostile card names as text, never as markup', async () => {
    mockFetch({
      'GET /api/imported': () => ({ body: { cards: [] } }),
      'GET /api/opencard/search': () => ({ body: { results: [hit({ name: '<img src=x onerror=alert(1)>', issuer: '<b>Evil</b>' })] } }),
    });
    const user = userEvent.setup();
    const { container } = render(<App />);
    await search(user);
    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(alert).not.toHaveBeenCalled();
  });

  it('previews, then imports with the expected body and refreshes the Imported list', async () => {
    let importedCards: unknown[] = [];
    const calls = mockFetch({
      'GET /api/imported': () => ({ body: { cards: importedCards } }),
      'GET /api/opencard/search': () => ({ body: { results: [hit()] } }),
      'GET /api/opencard/preview': () => ({ body: preview }),
      'POST /api/opencard/import': () => {
        importedCards = [imported()];
        return { body: { change: 'created', card: preview.card, trackedBenefits: preview.trackedBenefits, skipped: preview.skipped, auditId: 'aud_1', revision: 2 } };
      },
    });
    const user = userEvent.setup();
    render(<App />);
    await search(user);
    await user.click(await screen.findByRole('button', { name: /preview example gold card/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('CA$250')).toBeInTheDocument();
    expect(within(dialog).getByText('$100 annual travel credit')).toBeInTheDocument();
    expect(within(dialog).getByText('NEXUS credit')).toBeInTheDocument();
    expect(within(dialog).getByText(/No clear recurring cadence found/)).toBeInTheDocument();
    const issuerLink = within(dialog).getByRole('link', { name: /bank\.example\.com\/gold/i });
    expect(issuerLink).toHaveAttribute('href', 'https://bank.example.com/gold');
    expect(within(dialog).getAllByRole('link').every((a) => a.getAttribute('href')!.startsWith('https://'))).toBe(true);
    expect(within(dialog).queryByText(/javascript:/)).toBeNull();

    await user.click(within(dialog).getByText(/wallet details/i));
    await user.type(within(dialog).getByLabelText(/nickname/i), 'Travel');
    await user.type(within(dialog).getByLabelText(/last 4/i), '1234');
    await user.type(within(dialog).getByLabelText(/opened/i), '2026-03');
    await user.click(within(dialog).getByLabelText(/add to my wallet/i));
    await user.click(within(dialog).getByRole('button', { name: /^import$/i }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({
      openCardId: 'ca-example-gold',
      addToWallet: true,
      nickname: 'Travel',
      lastFourDigits: '1234',
      openedDate: '2026-03-01',
      expectedRevision: 7,
    });
    const list = await screen.findByRole('region', { name: /imported cards/i });
    expect(await within(list).findByText('Example Gold Card')).toBeInTheDocument();
    expect(within(list).getByText('CA$250')).toBeInTheDocument();
    expect(within(list).getByRole('link', { name: /bank\.example\.com\/gold/i })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/aud_1/);
  });

  it('shows readable messages for 409, 502, and 429', async () => {
    const make = (status: number, code: string, message: string) =>
      mockFetch({
        'GET /api/imported': () => ({ body: { cards: [] } }),
        'GET /api/opencard/search': () => ({ body: { results: [hit()] } }),
        'GET /api/opencard/preview': () => ({ body: preview }),
        'POST /api/opencard/import': () => ({ status, body: { error: { code, message } } }),
      });

    for (const [status, code, message, expected] of [
      [409, 'CONFLICT_REVISION', 'The ledger changed (revision 3, expected 2).', /ledger changed.*retry/i],
      [502, 'EXTERNAL_SERVICE_ERROR', 'OpenCard is unavailable (HTTP 503); try again later.', /OpenCard is unavailable/i],
      [429, 'RATE_LIMITED', 'OpenCard rate limit reached; retry in 42s.', /rate limit.*42s/i],
      [409, 'ALREADY_IN_CATALOG', 'ALREADY_IN_CATALOG: "X" is already in the curated catalog as card:csp; add it with add_cards instead.', /already in the catalog.*card:csp/i],
    ] as const) {
      make(status, code, message);
      const user = userEvent.setup();
      const { unmount } = render(<App />);
      await search(user);
      await user.click(await screen.findByRole('button', { name: /preview example gold card/i }));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: /^import$/i }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(expected);
      unmount();
    }
  });

  it('explains an empty search and a failed search', async () => {
    mockFetch({
      'GET /api/imported': () => ({ body: { cards: [] } }),
      'GET /api/opencard/search': (url) =>
        url.searchParams.get('q') === 'zzz'
          ? { body: { results: [] } }
          : { status: 502, body: { error: { code: 'EXTERNAL_SERVICE_ERROR', message: 'OpenCard is unavailable (HTTP 500); try again later.' } } },
    });
    const user = userEvent.setup();
    render(<App />);
    await search(user, 'zzz');
    expect(await screen.findByText(/no matching us or canadian cards/i)).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/search cards/i));
    await search(user, 'gold');
    expect(await screen.findByRole('alert')).toHaveTextContent(/OpenCard is unavailable/);
  });

  it('closes the preview with Escape and keeps the footer attribution', async () => {
    mockFetch({
      'GET /api/imported': () => ({ body: { cards: [] } }),
      'GET /api/opencard/search': () => ({ body: { results: [hit()] } }),
      'GET /api/opencard/preview': () => ({ body: preview }),
    });
    const user = userEvent.setup();
    render(<App />);
    expect(screen.getByRole('contentinfo')).toHaveTextContent(/CC BY 4\.0/);
    expect(screen.getByRole('contentinfo')).toHaveTextContent(/modified/i);
    await search(user);
    await user.click(await screen.findByRole('button', { name: /preview example gold card/i }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
