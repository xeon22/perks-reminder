// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { useCallback, useEffect, useState } from "react";
import {
  describeError,
  getWallet,
  listImported,
  searchCards,
  recordBenefitUsage,
  trackBenefit,
  type TrackBenefitInput,
  updateWalletCard,
  type UsageAction,
  type WalletBenefit,
  type ImportResult,
  type ImportedCardSummary,
  type SearchResult,
  type Wallet,
  type WalletCard,
} from "./api";
import { AddToWalletDialog } from "./components/AddToWalletDialog";
import { CardDetailDialog } from "./components/CardDetailDialog";
import { WalletView } from "./components/WalletView";
import { Footer } from "./components/Footer";
import { ImportedList } from "./components/ImportedList";
import { PreviewDialog } from "./components/PreviewDialog";
import { ResultCard } from "./components/ResultCard";
import { SearchBox, type CountryFilter } from "./components/SearchBox";

export default function App() {
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [lastQuery, setLastQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [imported, setImported] = useState<ImportedCardSummary[]>([]);
  const [tab, setTab] = useState<"wallet" | "add">("wallet");
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [adding, setAdding] = useState<ImportedCardSummary | null>(null);
  const [detail, setDetail] = useState<{
    imported?: ImportedCardSummary;
    walletCard?: WalletCard;
  } | null>(null);

  const refreshWallet = useCallback(async () => {
    try {
      setWallet(await getWallet());
    } catch (e) {
      setError(describeError(e));
    }
  }, []);

  const refreshImported = useCallback(async () => {
    try {
      setImported((await listImported()).cards);
    } catch (e) {
      setError(describeError(e));
    }
  }, []);

  useEffect(() => {
    void refreshImported();
    void refreshWallet();
  }, [refreshImported, refreshWallet]);

  const onSearch = async (query: string, country: CountryFilter) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await searchCards(query, country || undefined);
      setResults(response.results);
      setLastQuery(query);
    } catch (e) {
      setResults(null);
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const onImported = async (result: ImportResult) => {
    setPreviewId(null);
    setNotice(
      `${result.change === "unchanged" ? "Already up to date" : result.change === "updated" ? "Updated" : "Imported"}: ${result.card.name}.${result.auditId ? ` Undo with "perks-reminder undo ${result.auditId}" (audit ${result.auditId}).` : ""}`,
    );
    setResults(
      (current) =>
        current?.map((r) =>
          r.id === result.card.id.replace("card:oc:", "")
            ? { ...r, alreadyImported: true }
            : r,
        ) ?? null,
    );
    await Promise.all([refreshImported(), refreshWallet()]);
  };

  const closePreview = useCallback(() => setPreviewId(null), []);
  const onAdded = async (card: ImportedCardSummary, auditId: string) => {
    setAdding(null);
    setNotice(
      `Added ${card.name} to your wallet. Undo with "perks-reminder undo ${auditId}".`,
    );
    await refreshWallet();
  };
  const startAdd = (card: ImportedCardSummary) => setAdding(card);
  const closeAdd = useCallback(() => setAdding(null), []);
  const onRecord = async (
    benefit: WalletBenefit,
    action: UsageAction,
    amount?: number,
  ): Promise<boolean> => {
    setError(null);
    try {
      const result = await recordBenefitUsage(benefit.id, action, amount);
      setNotice(
        `Recorded: ${benefit.description}. Undo with "perks-reminder undo ${result.auditId}".`,
      );
      await refreshWallet();
      return true;
    } catch (e) {
      setError(describeError(e));
      return false;
    }
  };
  const onTrackBenefit = async (input: TrackBenefitInput): Promise<boolean> => {
    setError(null);
    try {
      const result = await trackBenefit(input);
      setNotice(
        `Now tracking: ${input.description}. Undo with "perks-reminder undo ${result.auditId}".`,
      );
      await refreshWallet();
      return true;
    } catch (e) {
      setError(describeError(e));
      return false;
    }
  };
  const closeDetail = useCallback(() => setDetail(null), []);
  const openWalletCard = (card: WalletCard) =>
    setDetail({
      walletCard: card,
      imported: imported.find((i) => i.cardCatalogKey === card.cardCatalogKey),
    });

  return (
    <div className="page">
      <header className="masthead">
        <h1>Perks Reminder</h1>
        <p className="muted">
          Track your card credits, and import cards that are not in the catalog
          from OpenCard DB.
        </p>
        <div role="tablist" aria-label="Sections" className="tabs">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "wallet"}
            className="tab"
            onClick={() => setTab("wallet")}
          >
            My wallet
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "add"}
            className="tab"
            onClick={() => setTab("add")}
          >
            Add a card
          </button>
        </div>
      </header>

      <main>
        {error && tab === "wallet" && (
          <p role="alert" className="alert">
            {error}
          </p>
        )}
        {tab === "wallet" && notice && (
          <p role="status" className="notice">
            {notice}
          </p>
        )}
        {tab === "wallet" &&
          (wallet ? (
            <WalletView
              wallet={wallet}
              onOpen={openWalletCard}
              onRecord={onRecord}
            />
          ) : (
            !error && <p className="hint">Loading your wallet…</p>
          ))}
        {tab === "add" && (
          <>
            <SearchBox busy={busy} onSearch={onSearch} />
            {error && (
              <p role="alert" className="alert">
                {error}
              </p>
            )}
            {notice && (
              <p role="status" className="notice">
                {notice}
              </p>
            )}

            {results && results.length === 0 && (
              <p className="hint">
                No matching US or Canadian cards found. Try the issuer name or
                part of the card name.
              </p>
            )}
            {results && results.length > 0 && (
              <section aria-label="Search results" className="grid grid--cards">
                {results.map((result) => (
                  <ResultCard
                    key={result.id}
                    result={result}
                    query={lastQuery}
                    onPreview={setPreviewId}
                    onAdd={(openCardId) => {
                      const card = imported.find(
                        (c) => c.cardCatalogKey === `card:oc:${openCardId}`,
                      );
                      if (card) startAdd(card);
                    }}
                  />
                ))}
              </section>
            )}

            <ImportedList
              cards={imported}
              onOpen={(card) => setDetail({ imported: card })}
              onAdd={startAdd}
              onRefresh={(card) =>
                setPreviewId(card.cardCatalogKey.replace(/^card:oc:/, ""))
              }
            />
          </>
        )}
      </main>

      {previewId && (
        <PreviewDialog
          openCardId={previewId}
          onClose={closePreview}
          onImported={onImported}
        />
      )}
      {adding && (
        <AddToWalletDialog card={adding} onClose={closeAdd} onAdded={onAdded} />
      )}
      {detail && (
        <CardDetailDialog
          imported={detail.imported}
          walletCard={
            detail.walletCard
              ? (wallet?.cards.find((c) => c.id === detail.walletCard!.id) ??
                detail.walletCard)
              : undefined
          }
          onToggleSupplementary={async (next) => {
            if (!detail.walletCard) return;
            try {
              await updateWalletCard(detail.walletCard.id, {
                supplementaryCard: next,
              });
              await refreshWallet();
            } catch (e) {
              setError(describeError(e));
            }
          }}
          onToggleFeeWaived={async (next) => {
            if (!detail.walletCard) return;
            try {
              await updateWalletCard(detail.walletCard.id, {
                annualFeeWaived: next,
              });
              await refreshWallet();
            } catch (e) {
              setError(describeError(e));
            }
          }}
          onSaveSupplementaryFee={async (fee) => {
            if (!detail.walletCard) return;
            try {
              await updateWalletCard(detail.walletCard.id, {
                supplementaryCardFee: fee,
              });
              await refreshWallet();
            } catch (e) {
              setError(describeError(e));
            }
          }}
          benefits={
            detail.walletCard
              ? (wallet?.benefitStatuses ?? []).filter(
                  (b) => b.creditCardId === detail.walletCard!.id,
                )
              : []
          }
          onTrackBenefit={onTrackBenefit}
          onClose={closeDetail}
        />
      )}
      <Footer />
    </div>
  );
}
