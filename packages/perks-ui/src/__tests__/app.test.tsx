// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { describeWalletFee, formatFee, safeHttpsUrl } from "../api";

type Handler = (
  url: URL,
  init?: RequestInit,
) => { status?: number; body: unknown };

function mockFetch(handlers: Record<string, Handler>) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({
      method,
      path: url.pathname + url.search,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const handler = handlers[`${method} ${url.pathname}`];
    if (!handler)
      return new Response(
        JSON.stringify({ error: { code: "NOT_FOUND", message: "nope" } }),
        { status: 404 },
      );
    const { status = 200, body } = handler(url, init);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

const hit = (over: Record<string, unknown> = {}) => ({
  id: "ca-example-gold",
  name: "Example Gold Card",
  issuer: "Example Bank",
  country: "ca",
  status: "active",
  annualFee: 250,
  alreadyInCatalog: null,
  alreadyImported: false,
  ...over,
});

const preview = {
  revision: 7,
  wouldChange: "created",
  alreadyImported: false,
  card: {
    id: "card:oc:ca-example-gold",
    cardCatalogKey: "card:oc:ca-example-gold",
    name: "Example Gold Card",
    issuer: "Example Bank",
    country: "ca",
    currency: "CAD",
    annualFee: 250,
    sourceUrl: "https://bank.example.com/gold",
    openCardUrl:
      "https://opencard.example.workers.dev/v1/cards/ca-example-gold",
    sources: ["https://bank.example.com/terms", "javascript:alert(1)"],
    provenance: { lastVerified: "2026-10-22" },
    benefits: [],
    notes: [],
  },
  trackedBenefits: [
    {
      catalogKey: "benefit:oc:ca-example-gold:travel",
      description: "$100 annual travel credit",
      maxAmount: 100,
      frequency: "YEARLY",
    },
  ],
  skipped: [
    {
      id: "nexus",
      title: "NEXUS credit",
      reason: "No clear recurring cadence found.",
    },
  ],
};

const imported = (over: Record<string, unknown> = {}) => ({
  id: "card:oc:ca-example-gold",
  cardCatalogKey: "card:oc:ca-example-gold",
  name: "Example Gold Card",
  issuer: "Example Bank",
  currency: "CAD",
  annualFee: 250,
  sourceUrl: "https://bank.example.com/gold",
  openCardUrl: "https://opencard.example.workers.dev/v1/cards/ca-example-gold",
  provenance: { lastVerified: "2026-10-22" },
  trackedCount: 1,
  skippedCount: 1,
  ...over,
});

beforeEach(() => {
  vi.stubGlobal("alert", vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

async function search(user: ReturnType<typeof userEvent.setup>, text = "gold") {
  await user.type(screen.getByLabelText(/search cards/i), text);
  await user.click(screen.getByRole("button", { name: /^search$/i }));
}

describe("helpers", () => {
  it('formats fees: null is "Fee varies", never $0; zero stays $0', () => {
    expect(formatFee(null, "USD")).toBe("Fee varies");
    expect(formatFee(0, "USD")).toBe("$0");
    expect(formatFee(95, "USD")).toBe("$95");
    expect(formatFee(250, "CAD")).toBe("CA$250");
    expect(formatFee(1936.95, "USD")).toBe("$1,936.95");
    expect(formatFee(12000, "CAD")).toBe("CA$12,000");
    expect(formatFee(1.5, "USD")).toBe("$1.50");
  });
  it("only returns https URLs", () => {
    expect(safeHttpsUrl("https://a.example/x")).toBe("https://a.example/x");
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,x",
      "http://a.example",
      "//a.example",
      "",
      null,
      undefined,
    ]) {
      expect(safeHttpsUrl(bad as string)).toBeNull();
    }
  });
});

describe("App", () => {
  it('shows results with In catalog and Imported badges, and "Fee varies" for unknown fees', async () => {
    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/opencard/search": () => ({
        body: {
          results: [
            hit(),
            hit({
              id: "us-chase-sapphire-preferred",
              name: "Chase Sapphire Preferred® Card",
              issuer: "Chase",
              country: "us",
              alreadyInCatalog: "card:csp",
              annualFee: 95,
            }),
            hit({
              id: "ca-done",
              name: "Already Imported Card",
              alreadyImported: true,
            }),
            hit({
              id: "us-nofee",
              name: "No Published Fee Card",
              annualFee: null,
              country: "us",
            }),
          ],
        },
      }),
    });
    const user = userEvent.setup();
    render(<App />);
    await userEvent.click(screen.getByRole("tab", { name: /add a card/i }));
    await search(user);
    expect(await screen.findByText("Example Gold Card")).toBeInTheDocument();
    expect(screen.getByText("In catalog")).toBeInTheDocument();
    expect(screen.getByText("Imported")).toBeInTheDocument();
    const noFee = screen.getByText("No Published Fee Card").closest("article")!;
    expect(within(noFee).getByText("Fee varies")).toBeInTheDocument();
    expect(within(noFee).queryByText(/\$0/)).toBeNull();
    const catalogCard = screen
      .getByText("Chase Sapphire Preferred® Card")
      .closest("article")!;
    expect(
      within(catalogCard).queryByRole("button", { name: /preview/i }),
    ).toBeNull();
  });

  it("renders hostile card names as text, never as markup", async () => {
    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/opencard/search": () => ({
        body: {
          results: [
            hit({
              name: "<img src=x onerror=alert(1)>",
              issuer: "<b>Evil</b>",
            }),
          ],
        },
      }),
    });
    const user = userEvent.setup();
    const { container } = render(<App />);
    await userEvent.click(screen.getByRole("tab", { name: /add a card/i }));
    await search(user);
    expect(
      await screen.findByText("<img src=x onerror=alert(1)>"),
    ).toBeInTheDocument();
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(alert).not.toHaveBeenCalled();
  });

  it("previews, then imports with the expected body and refreshes the Imported list", async () => {
    let importedCards: unknown[] = [];
    const calls = mockFetch({
      "GET /api/imported": () => ({ body: { cards: importedCards } }),
      "GET /api/opencard/search": () => ({ body: { results: [hit()] } }),
      "GET /api/opencard/preview": () => ({ body: preview }),
      "POST /api/opencard/import": () => {
        importedCards = [imported()];
        return {
          body: {
            change: "created",
            card: preview.card,
            trackedBenefits: preview.trackedBenefits,
            skipped: preview.skipped,
            auditId: "aud_1",
            revision: 2,
          },
        };
      },
    });
    const user = userEvent.setup();
    render(<App />);
    await userEvent.click(screen.getByRole("tab", { name: /add a card/i }));
    await search(user);
    await user.click(
      await screen.findByRole("button", { name: /preview example gold card/i }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("CA$250")).toBeInTheDocument();
    expect(
      within(dialog).getByText("$100 annual travel credit"),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("NEXUS credit")).toBeInTheDocument();
    expect(
      within(dialog).getByText(/No clear recurring cadence found/),
    ).toBeInTheDocument();
    const issuerLink = within(dialog).getByRole("link", {
      name: /bank\.example\.com\/gold/i,
    });
    expect(issuerLink).toHaveAttribute("href", "https://bank.example.com/gold");
    expect(
      within(dialog)
        .getAllByRole("link")
        .every((a) => a.getAttribute("href")!.startsWith("https://")),
    ).toBe(true);
    expect(within(dialog).queryByText(/javascript:/)).toBeNull();

    await user.click(within(dialog).getByText(/wallet details/i));
    await user.type(within(dialog).getByLabelText(/nickname/i), "Travel");
    await user.type(within(dialog).getByLabelText(/last 4/i), "1234");
    await user.type(within(dialog).getByLabelText(/opened/i), "2026-03");
    await user.click(within(dialog).getByLabelText(/add to my wallet/i));
    await user.click(within(dialog).getByRole("button", { name: /^import$/i }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body).toEqual({
      openCardId: "ca-example-gold",
      addToWallet: true,
      nickname: "Travel",
      lastFourDigits: "1234",
      openedDate: "2026-03-01",
      expectedRevision: 7,
    });
    const list = await screen.findByRole("region", { name: /imported cards/i });
    expect(
      await within(list).findByText("Example Gold Card"),
    ).toBeInTheDocument();
    expect(within(list).getByText("CA$250")).toBeInTheDocument();
    expect(
      within(list).getByRole("link", { name: /bank\.example\.com\/gold/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/aud_1/);
  });

  it("shows readable messages for 409, 502, and 429", async () => {
    const make = (status: number, code: string, message: string) =>
      mockFetch({
        "GET /api/imported": () => ({ body: { cards: [] } }),
        "GET /api/opencard/search": () => ({ body: { results: [hit()] } }),
        "GET /api/opencard/preview": () => ({ body: preview }),
        "POST /api/opencard/import": () => ({
          status,
          body: { error: { code, message } },
        }),
      });

    for (const [status, code, message, expected] of [
      [
        409,
        "CONFLICT_REVISION",
        "The ledger changed (revision 3, expected 2).",
        /ledger changed.*retry/i,
      ],
      [
        502,
        "EXTERNAL_SERVICE_ERROR",
        "OpenCard is unavailable (HTTP 503); try again later.",
        /OpenCard is unavailable/i,
      ],
      [
        429,
        "RATE_LIMITED",
        "OpenCard rate limit reached; retry in 42s.",
        /rate limit.*42s/i,
      ],
      [
        409,
        "ALREADY_IN_CATALOG",
        'ALREADY_IN_CATALOG: "X" is already in the curated catalog as card:csp; add it with add_cards instead.',
        /already in the catalog.*card:csp/i,
      ],
    ] as const) {
      make(status, code, message);
      const user = userEvent.setup();
      const { unmount } = render(<App />);
      await userEvent.click(screen.getByRole("tab", { name: /add a card/i }));
      await search(user);
      await user.click(
        await screen.findByRole("button", {
          name: /preview example gold card/i,
        }),
      );
      const dialog = await screen.findByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", { name: /^import$/i }),
      );
      expect(await within(dialog).findByRole("alert")).toHaveTextContent(
        expected,
      );
      unmount();
    }
  });

  it("explains an empty search and a failed search", async () => {
    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/opencard/search": (url) =>
        url.searchParams.get("q") === "zzz"
          ? { body: { results: [] } }
          : {
              status: 502,
              body: {
                error: {
                  code: "EXTERNAL_SERVICE_ERROR",
                  message:
                    "OpenCard is unavailable (HTTP 500); try again later.",
                },
              },
            },
    });
    const user = userEvent.setup();
    render(<App />);
    await userEvent.click(screen.getByRole("tab", { name: /add a card/i }));
    await search(user, "zzz");
    expect(
      await screen.findByText(/no matching us or canadian cards/i),
    ).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/search cards/i));
    await search(user, "gold");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /OpenCard is unavailable/,
    );
  });

  it("closes the preview with Escape and keeps the footer attribution", async () => {
    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/opencard/search": () => ({ body: { results: [hit()] } }),
      "GET /api/opencard/preview": () => ({ body: preview }),
    });
    const user = userEvent.setup();
    render(<App />);
    await userEvent.click(screen.getByRole("tab", { name: /add a card/i }));
    expect(screen.getByRole("contentinfo")).toHaveTextContent(/CC BY 4\.0/);
    expect(screen.getByRole("contentinfo")).toHaveTextContent(/modified/i);
    await search(user);
    await user.click(
      await screen.findByRole("button", { name: /preview example gold card/i }),
    );
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

const fullImported = imported({
  country: "ca",
  benefits: [
    {
      catalogKey: "benefit:oc:ca-example-gold:travel",
      description: "$100 annual travel credit",
      category: "credit",
      maxAmount: 100,
      frequency: "YEARLY",
    },
  ],
  notes: [
    {
      id: "nexus",
      title: "NEXUS credit",
      category: "credit",
      description: "Reimbursed once every four years.",
    },
  ],
  sources: ["https://bank.example.com/terms", "javascript:alert(1)"],
  openCardUrl: "https://opencard.example.workers.dev/v1/cards/ca-example-gold",
  provenance: {
    lastVerified: "2026-10-22",
    attribution: "OpenCard DB",
    license: "CC-BY-4.0",
  },
});

const wallet = {
  isEmpty: false,
  totals: {
    claimedUsd: 20,
    remainingUsd: 180,
    annualFeesUsd: 95,
    netRoiUsd: -75,
  },
  totalsByCurrency: {
    USD: { claimed: 20, remaining: 180, annualFees: 95, netRoi: -75 },
    CAD: { claimed: 0, remaining: 100, annualFees: 250, netRoi: -250 },
  },
  cards: [
    {
      id: "w1",
      cardCatalogKey: "card:csp",
      name: "Chase Sapphire Preferred",
      displayName: "Sapphire (Mark)",
      issuer: "Chase",
      nickname: null,
      lastFourDigits: "1234",
      openedDate: "2025-01-01",
      annualFeeAmount: 95,
      annualFeeKnown: true,
      currency: "USD",
      annualFeeDueDate: "2027-01-01",
    },
    {
      id: "w2",
      cardCatalogKey: "card:oc:ca-example-gold",
      name: "Example Gold Card",
      displayName: "Example Gold Card",
      issuer: "Example Bank",
      nickname: null,
      lastFourDigits: null,
      openedDate: null,
      annualFeeAmount: 0,
      annualFeeKnown: false,
      currency: "CAD",
      annualFeeDueDate: null,
    },
  ],
  benefitStatuses: [
    {
      id: "s1",
      creditCardId: "w1",
      description: "$50 hotel credit",
      category: "credit",
      frequency: "YEARLY",
      maxAmount: 50,
      usedAmount: 20,
      remainingAmount: 30,
      isCompleted: false,
      cycleEndDate: "2026-12-31",
      daysUntilCycleEnd: 4,
    },
    {
      id: "s2",
      creditCardId: "w2",
      description: "$100 annual travel credit",
      category: "credit",
      frequency: "YEARLY",
      maxAmount: 100,
      usedAmount: 0,
      remainingAmount: 100,
      isCompleted: false,
      cycleEndDate: "2027-03-01",
      daysUntilCycleEnd: 60,
    },
  ],
};

describe("My wallet and card details", () => {
  const setup = () =>
    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [fullImported] } }),
      "GET /api/wallet": () => ({ body: wallet }),
    });

  it("opens on My wallet with cards, per-currency totals, and benefits", async () => {
    setup();
    render(<App />);
    expect(await screen.findByText("Sapphire (Mark)")).toBeInTheDocument();
    expect(screen.getByText(/•••• 1234/)).toBeInTheDocument();
    const totals = screen.getByRole("region", { name: /totals by currency/i });
    expect(within(totals).getByText(/\$180/)).toBeInTheDocument();
    expect(within(totals).getByText(/CA\$100/)).toBeInTheDocument();
    expect(screen.getByText("$50 hotel credit")).toBeInTheDocument();
    expect(screen.getAllByText(/Fee varies/).length).toBeGreaterThan(0);
  });

  it("shows the imported card details from the wallet, with notes and only https sources", async () => {
    setup();
    const user = userEvent.setup();
    render(<App />);
    await user.click(
      await screen.findByRole("button", {
        name: /details for example gold card/i,
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: /example gold card/i,
    });
    expect(
      within(dialog).getAllByText("$100 annual travel credit"),
    ).toHaveLength(2); // wallet usage + imported definition
    expect(within(dialog).getByText("NEXUS credit")).toBeInTheDocument();
    expect(
      within(dialog).getByText(/reimbursed once every four years/i),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/2026-10-22/)).toBeInTheDocument();
    expect(
      within(dialog).getByRole("link", { name: /bank\.example\.com\/terms/ }),
    ).toHaveAttribute("href", "https://bank.example.com/terms");
    expect(dialog.innerHTML).not.toContain("javascript:");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the same details from the imported list on the Add a card tab", async () => {
    setup();
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("tab", { name: /add a card/i }));
    await user.click(
      await screen.findByRole("button", {
        name: /details for example gold card/i,
      }),
    );
    expect(
      await screen.findByRole("dialog", { name: /example gold card/i }),
    ).toBeInTheDocument();
  });

  it("shows wallet details for a curated card without an imported record", async () => {
    setup();
    const user = userEvent.setup();
    render(<App />);
    await user.click(
      await screen.findByRole("button", {
        name: /details for sapphire \(mark\)/i,
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: /sapphire/i });
    expect(within(dialog).getByText("$50 hotel credit")).toBeInTheDocument();
    expect(within(dialog).queryByText(/opencard/i)).not.toBeInTheDocument();
  });

  it("explains an empty wallet and points to Add a card", async () => {
    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/wallet": () => ({
        body: { ...wallet, isEmpty: true, cards: [], benefitStatuses: [] },
      }),
    });
    render(<App />);
    expect(
      await screen.findByText(/your wallet is empty/i),
    ).toBeInTheDocument();
  });
});

describe("Add an imported card to the wallet", () => {
  it("adds from the Imported list using the stored record, then refreshes the wallet", async () => {
    let added = 0;
    const calls = mockFetch({
      "GET /api/imported": () => ({ body: { cards: [fullImported] } }),
      "GET /api/wallet": () => ({
        body: added
          ? wallet
          : { ...wallet, isEmpty: true, cards: [], benefitStatuses: [] },
      }),
      "POST /api/wallet/cards": () => {
        added += 1;
        return {
          body: {
            cards: [{ id: "w9", nickname: "Travel" }],
            auditId: "audit-9",
            revision: 3,
          },
        };
      },
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("tab", { name: /add a card/i }));
    await user.click(
      await screen.findByRole("button", {
        name: /add example gold card to my wallet/i,
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: /add example gold card/i,
    });
    await user.type(within(dialog).getByLabelText(/nickname/i), "Travel");
    await user.type(within(dialog).getByLabelText(/last 4/i), "1234");
    await user.click(
      within(dialog).getByRole("button", { name: /^add to wallet$/i }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    const post = calls.find(
      (c) => c.method === "POST" && c.path === "/api/wallet/cards",
    );
    expect(post?.body).toMatchObject({
      cardCatalogKey: "card:oc:ca-example-gold",
      nickname: "Travel",
      lastFourDigits: "1234",
    });
    expect(calls.some((c) => c.path.startsWith("/api/opencard"))).toBe(false);
    expect(screen.getByRole("status")).toHaveTextContent(
      /added example gold card to your wallet/i,
    );
    await user.click(screen.getByRole("tab", { name: /my wallet/i }));
    expect(await screen.findByText("Sapphire (Mark)")).toBeInTheDocument();
  });

  it("offers Add to wallet on an already-imported search result", async () => {
    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [fullImported] } }),
      "GET /api/wallet": () => ({
        body: { ...wallet, isEmpty: true, cards: [], benefitStatuses: [] },
      }),
      "GET /api/opencard/search": () => ({
        body: { results: [hit({ alreadyImported: true })] },
      }),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("tab", { name: /add a card/i }));
    await search(user);
    const results = await screen.findByRole("region", {
      name: /search results/i,
    });
    expect(
      within(results).getByRole("button", {
        name: /add example gold card to my wallet/i,
      }),
    ).toBeInTheDocument();
  });
});

describe("Full card details", () => {
  const rich = imported({
    network: "visa",
    benefits: [],
    notes: [
      {
        id: "trip",
        title: "Trip Cancellation Insurance",
        category: "insurance",
        description: "Covers prepaid trip costs.",
        conditions: "Must charge trip costs to the card.",
      },
      {
        id: "cdw",
        title: "Primary Rental CDW",
        category: "insurance",
        description: "Primary coverage on rentals.",
      },
      {
        id: "dash",
        title: "DashPass",
        category: "other",
        description: "Promotional subscription.",
      },
    ],
    details: {
      networkTier: "signature",
      rewards: {
        currencyLabel: "Ultimate Rewards points",
        baseRate: "1x on other purchases",
        categories: [
          { label: "Dining", rate: 3 },
          { label: "Travel through the portal", rate: 5 },
        ],
        redemptionNotes: "Points transfer to partners.",
      },
      signupBonus: "Earn 75,000 points after $5,000 in 3 months.",
      apr: "Purchase 19.24%–27.49% variable",
      fxFee: "0% — No foreign transaction fees.",
      firstYearFee: 0,
      feeWaiver: "Waived the first year.",
      travelPerks: ["Lounge access: priority pass"],
      upstreamNotes: "Refreshed from the issuer page.",
    },
  });

  it("groups insurance and other benefits with their conditions, and shows rewards, bonus, APR, and fees", async () => {
    const calls = mockFetch({
      "GET /api/imported": () => ({ body: { cards: [rich] } }),
      "GET /api/wallet": () => ({
        body: { ...wallet, isEmpty: true, cards: [], benefitStatuses: [] },
      }),
    });
    void calls;
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("tab", { name: /add a card/i }));
    await user.click(
      await screen.findByRole("button", {
        name: /details for example gold card/i,
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: /example gold card/i,
    });

    const insurance = within(dialog).getByRole("region", {
      name: /insurance/i,
    });
    expect(
      within(insurance).getByText("Trip Cancellation Insurance"),
    ).toBeInTheDocument();
    expect(
      within(insurance).getByText(/must charge trip costs to the card/i),
    ).toBeInTheDocument();
    expect(
      within(insurance).getByText("Primary Rental CDW"),
    ).toBeInTheDocument();
    expect(
      within(
        within(dialog).getByRole("region", { name: /other benefits/i }),
      ).getByText("DashPass"),
    ).toBeInTheDocument();

    const rewards = within(dialog).getByRole("region", { name: /rewards/i });
    expect(
      within(rewards).getByText(/Ultimate Rewards points/),
    ).toBeInTheDocument();
    expect(within(rewards).getByText(/Dining/)).toBeInTheDocument();
    expect(within(rewards).getByText(/3x/)).toBeInTheDocument();
    expect(within(dialog).getByText(/75,000 points/)).toBeInTheDocument();
    expect(within(dialog).getByText(/19\.24%/)).toBeInTheDocument();
    expect(
      within(dialog).getByText(/no foreign transaction fees/i),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/lounge access: priority pass/i),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/waived the first year/i),
    ).toBeInTheDocument();
  });

  it("offers a refresh that re-reads the card from OpenCard", async () => {
    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [rich] } }),
      "GET /api/wallet": () => ({
        body: { ...wallet, isEmpty: true, cards: [], benefitStatuses: [] },
      }),
      "GET /api/opencard/preview": () => ({ body: preview }),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("tab", { name: /add a card/i }));
    await user.click(
      await screen.findByRole("button", {
        name: /refresh example gold card from opencard/i,
      }),
    );
    expect(
      await screen.findByRole("dialog", { name: /example gold card/i }),
    ).toBeInTheDocument();
  });
});

describe("Version footer", () => {
  it("shows the running version, and stays quiet when it cannot be read", async () => {
    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/wallet": () => ({
        body: { ...wallet, isEmpty: true, cards: [], benefitStatuses: [] },
      }),
      "GET /api/version": () => ({ body: { version: "9.8.7" } }),
    });
    const { unmount } = render(<App />);
    expect(
      await screen.findByText(/Perks Reminder v9\.8\.7/),
    ).toBeInTheDocument();
    unmount();

    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/wallet": () => ({
        body: { ...wallet, isEmpty: true, cards: [], benefitStatuses: [] },
      }),
    });
    render(<App />);
    expect(
      await screen.findByText(/your wallet is empty/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Perks Reminder v/)).not.toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();
  });
});

describe("Supplementary card", () => {
  it("can be set when adding to the wallet, and is sent in the request", async () => {
    const calls = mockFetch({
      "GET /api/imported": () => ({ body: { cards: [fullImported] } }),
      "GET /api/wallet": () => ({
        body: { ...wallet, isEmpty: true, cards: [], benefitStatuses: [] },
      }),
      "POST /api/wallet/cards": () => ({
        body: {
          cards: [{ id: "w9", nickname: null }],
          auditId: "a1",
          revision: 4,
        },
      }),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("tab", { name: /add a card/i }));
    await user.click(
      await screen.findByRole("button", {
        name: /add example gold card to my wallet/i,
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: /add example gold card/i,
    });
    await user.click(
      within(dialog).getByLabelText(/supplementary card is enabled/i),
    );
    await user.click(
      within(dialog).getByRole("button", { name: /^add to wallet$/i }),
    );
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST")).toBe(true),
    );
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
      supplementaryCard: true,
    });
  });

  it("shows a badge on wallet cards and toggles from the card details", async () => {
    let flag = true;
    const calls = mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/wallet": () => ({
        body: {
          ...wallet,
          cards: wallet.cards.map((c) =>
            c.id === "w1"
              ? { ...c, supplementaryCard: flag }
              : { ...c, supplementaryCard: false },
          ),
        },
      }),
      "POST /api/wallet/cards/update": (_url, init) => {
        flag = JSON.parse(String(init?.body)).supplementaryCard;
        return { body: { card: { id: "w1" }, auditId: "a2", revision: 5 } };
      },
    });
    const user = userEvent.setup();
    render(<App />);
    const card = (await screen.findByText("Sapphire (Mark)")).closest(
      "article",
    ) as HTMLElement;
    expect(within(card).getByText(/supplementary card/i)).toBeInTheDocument();

    await user.click(
      within(card).getByRole("button", { name: /details for sapphire/i }),
    );
    const dialog = await screen.findByRole("dialog");
    const toggle = within(dialog).getByLabelText(
      /supplementary card is enabled/i,
    ) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await user.click(toggle);
    await waitFor(() =>
      expect(
        calls.find((c) => c.path === "/api/wallet/cards/update")?.body,
      ).toMatchObject({ cardId: "w1", supplementaryCard: false }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("dialog")).getByLabelText(
          /supplementary card is enabled/i,
        ),
      ).not.toBeChecked(),
    );
  });
});

describe("Supplementary card fee", () => {
  it("sends the fee when adding with a supplementary card", async () => {
    const calls = mockFetch({
      "GET /api/imported": () => ({ body: { cards: [fullImported] } }),
      "GET /api/wallet": () => ({
        body: { ...wallet, isEmpty: true, cards: [], benefitStatuses: [] },
      }),
      "POST /api/wallet/cards": () => ({
        body: {
          cards: [{ id: "w9", nickname: null }],
          auditId: "a1",
          revision: 4,
        },
      }),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("tab", { name: /add a card/i }));
    await user.click(
      await screen.findByRole("button", {
        name: /add example gold card to my wallet/i,
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: /add example gold card/i,
    });
    expect(
      within(dialog).queryByLabelText(/supplementary card annual fee/i),
    ).not.toBeInTheDocument();
    await user.click(
      within(dialog).getByLabelText(/supplementary card is enabled/i),
    );
    await user.type(
      within(dialog).getByLabelText(/supplementary card annual fee/i),
      "120",
    );
    await user.click(
      within(dialog).getByRole("button", { name: /^add to wallet$/i }),
    );
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST")).toBe(true),
    );
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
      supplementaryCard: true,
      supplementaryCardFee: 120,
    });
  });

  it("shows the combined fee on the wallet card and saves a changed fee from the details", async () => {
    let fee = 195;
    const calls = mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/wallet": () => ({
        body: {
          ...wallet,
          cards: wallet.cards.map((c) =>
            c.id === "w1"
              ? {
                  ...c,
                  supplementaryCard: true,
                  supplementaryCardFee: fee,
                  totalAnnualFee: 95 + fee,
                }
              : {
                  ...c,
                  supplementaryCard: false,
                  supplementaryCardFee: 0,
                  totalAnnualFee: c.annualFeeAmount,
                },
          ),
        },
      }),
      "POST /api/wallet/cards/update": (_url, init) => {
        fee = JSON.parse(String(init?.body)).supplementaryCardFee ?? fee;
        return { body: { auditId: "a3", revision: 6 } };
      },
    });
    const user = userEvent.setup();
    render(<App />);
    const card = (await screen.findByText("Sapphire (Mark)")).closest(
      "article",
    ) as HTMLElement;
    expect(within(card).getByText("$290")).toBeInTheDocument();
    expect(
      within(card).getByText(/\$95 \+ \$195 supplementary/),
    ).toBeInTheDocument();

    await user.click(
      within(card).getByRole("button", { name: /details for sapphire/i }),
    );
    const dialog = await screen.findByRole("dialog");
    const input = within(dialog).getByLabelText(
      /supplementary card annual fee/i,
    );
    await user.clear(input);
    await user.type(input, "150");
    await user.click(within(dialog).getByRole("button", { name: /save fee/i }));
    await waitFor(() =>
      expect(
        calls.find(
          (c) =>
            c.path === "/api/wallet/cards/update" &&
            (c.body as any)?.supplementaryCardFee === 150,
        ),
      ).toBeTruthy(),
    );
    expect(
      await within(screen.getByRole("dialog")).findByText(/\$245/),
    ).toBeInTheDocument();
  });
});

describe("Claiming benefits from the wallet", () => {
  const setup = () => {
    let used = 20;
    const calls = mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/wallet": () => ({
        body: {
          ...wallet,
          benefitStatuses: wallet.benefitStatuses.map((b) =>
            b.id === "s1"
              ? {
                  ...b,
                  usedAmount: used,
                  remainingAmount: 50 - used,
                  isCompleted: used >= 50,
                }
              : b,
          ),
        },
      }),
      "POST /api/wallet/benefits/usage": (_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (body.action === "add") used += body.amount;
        if (body.action === "complete") used = 50;
        if (body.action === "reset") used = 0;
        return { body: { auditId: "audit-77", revision: 9 } };
      },
    });
    return calls;
  };

  it("adds an amount, marks a benefit fully used, and resets it, refreshing the wallet each time", async () => {
    const calls = setup();
    const user = userEvent.setup();
    render(<App />);
    const row = (await screen.findByText("$50 hotel credit")).closest(
      "li",
    ) as HTMLElement;
    expect(within(row).getByText(/\$30 left/)).toBeInTheDocument();

    await user.click(
      within(row).getByRole("button", { name: /claim .*hotel credit/i }),
    );
    const amount = within(row).getByLabelText(/amount used/i);
    await user.clear(amount);
    await user.type(amount, "10");
    await user.click(
      within(row).getByRole("button", { name: /^add amount$/i }),
    );
    await waitFor(() =>
      expect(
        calls.find((c) => c.path === "/api/wallet/benefits/usage")?.body,
      ).toMatchObject({ benefitStatusId: "s1", action: "add", amount: 10 }),
    );
    expect(await screen.findByText(/\$20 left/)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/audit-77/);

    const again = (await screen.findByText("$50 hotel credit")).closest(
      "li",
    ) as HTMLElement;
    await user.click(
      within(again).getByRole("button", { name: /claim .*hotel credit/i }),
    );
    await user.click(
      within(again).getByRole("button", { name: /mark fully used/i }),
    );
    expect(await screen.findByText(/^used$/)).toBeInTheDocument();

    const done = (await screen.findByText("$50 hotel credit")).closest(
      "li",
    ) as HTMLElement;
    await user.click(
      within(done).getByRole("button", { name: /claim .*hotel credit/i }),
    );
    await user.click(within(done).getByRole("button", { name: /^reset$/i }));
    expect(await screen.findByText(/\$50 left/)).toBeInTheDocument();
    expect(
      calls
        .filter((c) => c.path === "/api/wallet/benefits/usage")
        .map((c) => (c.body as any).action),
    ).toEqual(["add", "complete", "reset"]);
  });

  it("shows an error and keeps the controls when recording fails", async () => {
    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/wallet": () => ({ body: wallet }),
      "POST /api/wallet/benefits/usage": () => ({
        status: 404,
        body: {
          error: { code: "NOT_FOUND", message: "Benefit status not found." },
        },
      }),
    });
    const user = userEvent.setup();
    render(<App />);
    const row = (await screen.findByText("$50 hotel credit")).closest(
      "li",
    ) as HTMLElement;
    await user.click(
      within(row).getByRole("button", { name: /claim .*hotel credit/i }),
    );
    await user.click(
      within(row).getByRole("button", { name: /mark fully used/i }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(/not found/i);
  });
});

describe("Wallet totals panel", () => {
  it("shows remaining as the headline, claimed progress, and signed net per currency", async () => {
    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/wallet": () => ({ body: wallet }),
    });
    render(<App />);
    const usd = (await screen.findByRole("region", {
      name: /usd totals/i,
    })) as HTMLElement;
    expect(within(usd).getByText(/remaining/i)).toBeInTheDocument();
    expect(within(usd).getByText("$180")).toBeInTheDocument();
    const bar = within(usd).getByRole("progressbar", { name: /claimed/i });
    expect(bar).toHaveAttribute("aria-valuenow", "10"); // 20 claimed of 200 available
    expect(within(usd).getByText("Net")).toBeInTheDocument();
    expect(within(usd).getByText("−$75")).toHaveClass("stat__value--negative");

    const cad = screen.getByRole("region", { name: /cad totals/i });
    expect(within(cad).getByText("CA$100")).toBeInTheDocument();
    expect(
      within(cad).getByRole("progressbar", { name: /claimed/i }),
    ).toHaveAttribute("aria-valuenow", "0");
  });

  it("marks a positive net and handles a currency with nothing to claim", async () => {
    mockFetch({
      "GET /api/imported": () => ({ body: { cards: [] } }),
      "GET /api/wallet": () => ({
        body: {
          ...wallet,
          totalsByCurrency: {
            USD: { claimed: 300, remaining: 0, annualFees: 95, netRoi: 205 },
            CAD: wallet.totalsByCurrency.CAD,
          },
        },
      }),
    });
    render(<App />);
    const usd = await screen.findByRole("region", { name: /usd totals/i });
    expect(within(usd).getByText("+$205")).toHaveClass("stat__value--positive");
    expect(
      within(usd).getByRole("progressbar", { name: /claimed/i }),
    ).toHaveAttribute("aria-valuenow", "100");
  });
});

describe("Tracking counted perks and credits", () => {
  const withLounge = {
    ...fullImported,
    notes: [
      ...((fullImported as { notes?: object[] }).notes ?? []),
      {
        id: "lounge-access",
        title: "Visa Airport Companion: six lounge visits",
        category: "lounge",
        description: "Six complimentary visits per year.",
      },
    ],
  };

  it("tracks a note as a number of uses per year, then claims individual visits", async () => {
    let tracked = false;
    let used = 0;
    const slots = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `l${i}`,
        creditCardId: "w2",
        description: "Lounge visits",
        category: "lounge",
        frequency: "YEARLY",
        maxAmount: 0,
        usedAmount: 0,
        remainingAmount: 0,
        isCompleted: i < used,
        occurrenceIndex: i,
        cycleEndDate: "2027-03-01",
        daysUntilCycleEnd: 60,
      }));
    const calls = mockFetch({
      "GET /api/imported": () => ({ body: { cards: [withLounge] } }),
      "GET /api/wallet": () => ({
        body: {
          ...wallet,
          benefitStatuses: [
            ...wallet.benefitStatuses,
            ...(tracked ? slots(6) : []),
          ],
        },
      }),
      "POST /api/wallet/benefits/custom": () => {
        tracked = true;
        return { body: { auditId: "audit-90", revision: 11 } };
      },
      "POST /api/wallet/benefits/usage": () => {
        used += 1;
        return { body: { auditId: "audit-91", revision: 12 } };
      },
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(
      await screen.findByRole("button", {
        name: /details for example gold card/i,
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: /example gold card/i,
    });
    await user.click(
      within(dialog).getByRole("button", {
        name: /track .*six lounge visits/i,
      }),
    );

    const form = within(dialog).getByRole("form", { name: /track a benefit/i });
    expect(within(form).getByLabelText(/name/i)).toHaveValue(
      "Visa Airport Companion: six lounge visits",
    );
    await user.selectOptions(within(form).getByLabelText(/^type$/i), "visits");
    const count = within(form).getByLabelText(/visits per cycle/i);
    await user.clear(count);
    await user.type(count, "6");
    await user.selectOptions(within(form).getByLabelText(/resets/i), "YEARLY");
    await user.click(
      within(form).getByRole("button", { name: /start tracking/i }),
    );
    await waitFor(() =>
      expect(
        calls.find((c) => c.path === "/api/wallet/benefits/custom")?.body,
      ).toMatchObject({
        cardId: "w2",
        kind: "visits",
        count: 6,
        frequency: "YEARLY",
        category: "lounge",
        description: "Visa Airport Companion: six lounge visits",
      }),
    );
    await user.keyboard("{Escape}");

    const rows = await screen.findAllByText(/Visa Airport|Lounge visits/);
    expect(rows.length).toBeGreaterThan(0);
    const visit3 = screen.getByRole("button", {
      name: /claim lounge visits \(3 of 6\)/i,
    });
    expect(screen.getAllByText(/available/i).length).toBe(6);
    expect(screen.queryByText(/\$0 left/)).not.toBeInTheDocument();
    await user.click(visit3);
    expect(screen.queryByLabelText(/amount used/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^mark used$/i }));
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.path === "/api/wallet/benefits/usage" &&
            (c.body as any).action === "complete",
        ),
      ).toBe(true),
    );
    expect(await screen.findAllByText(/^used$/)).toHaveLength(1);
  });

  it("tracks a dollar credit from the same form", async () => {
    const calls = mockFetch({
      "GET /api/imported": () => ({ body: { cards: [withLounge] } }),
      "GET /api/wallet": () => ({ body: wallet }),
      "POST /api/wallet/benefits/custom": () => ({
        body: { auditId: "audit-92", revision: 13 },
      }),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(
      await screen.findByRole("button", {
        name: /details for example gold card/i,
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: /example gold card/i,
    });
    await user.click(
      within(dialog).getByRole("button", { name: /add a benefit to track/i }),
    );
    const form = within(dialog).getByRole("form", { name: /track a benefit/i });
    await user.type(within(form).getByLabelText(/name/i), "Dining credit");
    await user.selectOptions(within(form).getByLabelText(/^type$/i), "credit");
    await user.type(within(form).getByLabelText(/amount per cycle/i), "25");
    await user.selectOptions(within(form).getByLabelText(/resets/i), "MONTHLY");
    await user.click(
      within(form).getByRole("button", { name: /start tracking/i }),
    );
    await waitFor(() =>
      expect(
        calls.find((c) => c.path === "/api/wallet/benefits/custom")?.body,
      ).toMatchObject({
        cardId: "w2",
        kind: "credit",
        amount: 25,
        frequency: "MONTHLY",
        description: "Dining credit",
      }),
    );
  });
});

describe("Annual fee waiver", () => {
  it("describes a waived fee as $0 while keeping the list fee visible, including with a supplementary card", () => {
    const card = (extra: object) =>
      ({
        ...wallet.cards[0],
        annualFeeAmount: 150,
        annualFeeKnown: true,
        currency: "CAD",
        annualFeeWaived: true,
        ...extra,
      }) as Parameters<typeof describeWalletFee>[0];
    expect(describeWalletFee(card({ totalAnnualFee: 0 }))).toEqual({
      total: "CA$0",
      breakdown: "CA$150 annual fee waived",
    });
    expect(
      describeWalletFee(
        card({ supplementaryCard: true, supplementaryCardFee: 50, totalAnnualFee: 50 }),
      ),
    ).toEqual({ total: "CA$50", breakdown: "CA$150 waived + CA$50 supplementary" });
    expect(
      describeWalletFee(card({ annualFeeKnown: false, totalAnnualFee: 0 })),
    ).toEqual({ total: "CA$0", breakdown: "Annual fee waived" });
  });

  it("is set when adding to the wallet and sent in the request", async () => {
    const calls = mockFetch({
      "GET /api/imported": () => ({ body: { cards: [fullImported] } }),
      "GET /api/wallet": () => ({
        body: { ...wallet, isEmpty: true, cards: [], benefitStatuses: [] },
      }),
      "POST /api/wallet/cards": () => ({
        body: { cards: [{ id: "w9", nickname: null }], auditId: "a1", revision: 4 },
      }),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("tab", { name: /add a card/i }));
    await user.click(
      await screen.findByRole("button", { name: /add example gold card to my wallet/i }),
    );
    const dialog = await screen.findByRole("dialog", { name: /add example gold card/i });
    await user.click(within(dialog).getByLabelText(/annual fee is waived/i));
    await user.click(within(dialog).getByRole("button", { name: /^add to wallet$/i }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
      annualFeeWaived: true,
    });
  });

  it("shows a badge and the issuer's waiver terms, and toggles from the card details", async () => {
    let waived = false;
    const imported = {
      ...fullImported,
      details: { feeWaiver: "Waived with a $4,000 monthly direct deposit." },
    };
    const calls = mockFetch({
      "GET /api/imported": () => ({ body: { cards: [imported] } }),
      "GET /api/wallet": () => ({
        body: {
          ...wallet,
          cards: wallet.cards.map((c) =>
            c.id === "w2"
              ? { ...c, annualFeeAmount: 150, annualFeeKnown: true, annualFeeWaived: waived, totalAnnualFee: waived ? 0 : 150 }
              : c,
          ),
        },
      }),
      "POST /api/wallet/cards/update": (_url, init) => {
        waived = JSON.parse(String(init?.body)).annualFeeWaived;
        return { body: { card: { id: "w2" }, auditId: "a3", revision: 6 } };
      },
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: /details for example gold card/i }));
    const dialog = await screen.findByRole("dialog", { name: /example gold card/i });
    expect(within(dialog).getAllByText(/\$4,000 monthly direct deposit/).length).toBeGreaterThan(0);
    await user.click(within(dialog).getByLabelText(/annual fee is waived/i));
    await waitFor(() =>
      expect(calls.find((c) => c.path === "/api/wallet/cards/update")?.body).toEqual({
        cardId: "w2",
        annualFeeWaived: true,
      }),
    );
    await user.keyboard("{Escape}");
    expect(await screen.findByText("Fee waived")).toBeInTheDocument();
    expect(screen.getByText(/CA\$150 annual fee waived/)).toBeInTheDocument();
  });
});
