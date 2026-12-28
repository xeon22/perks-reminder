// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { formatFee, safeHttpsUrl, type ImportedCardSummary } from "../api";
import { CardImageWell } from "./CardImageWell";

export function ImportedList({
  cards,
  onOpen,
  onAdd,
  onRefresh,
}: {
  cards: ImportedCardSummary[];
  onOpen: (card: ImportedCardSummary) => void;
  onAdd: (card: ImportedCardSummary) => void;
  onRefresh: (card: ImportedCardSummary) => void;
}) {
  return (
    <section aria-labelledby="imported-heading">
      <h2 id="imported-heading">Imported cards</h2>
      {cards.length === 0 ? (
        <p className="hint">
          Nothing imported yet. Search above to bring in a card that is not in
          the catalog.
        </p>
      ) : (
        <div className="grid grid--cards">
          {cards.map((card) => {
            const source = safeHttpsUrl(card.sourceUrl);
            return (
              <article className="card" key={card.id}>
                <CardImageWell imageUrl={card.imageUrl} issuer={card.issuer} />
                <div className="card__body">
                  <h3 className="card__title">{card.name}</h3>
                  <p className="card__meta">
                    {card.issuer} · {card.currency} · verified{" "}
                    {card.provenance.lastVerified}
                  </p>
                  <p className="card__fee">
                    {formatFee(card.annualFee, card.currency)}
                  </p>
                  <p className="muted">
                    {card.trackedCount ?? 0} tracked · {card.skippedCount ?? 0}{" "}
                    notes
                  </p>
                  <button
                    type="button"
                    className="btn btn--primary"
                    aria-label={`Add ${card.name} to my wallet`}
                    onClick={() => onAdd(card)}
                  >
                    Add to wallet
                  </button>
                  <button
                    type="button"
                    className="btn"
                    aria-label={`Details for ${card.name}`}
                    onClick={() => onOpen(card)}
                  >
                    Details
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    aria-label={`Refresh ${card.name} from OpenCard`}
                    onClick={() => onRefresh(card)}
                  >
                    Refresh
                  </button>
                  {source && (
                    <a
                      href={source}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                    >
                      {source.replace(/^https:\/\//, "")}
                    </a>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
