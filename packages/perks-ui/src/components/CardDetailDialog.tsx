// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { Fragment, useEffect, useRef, useState } from "react";
import {
  describeWalletFee,
  formatFee,
  isCountedBenefit,
  safeHttpsUrl,
  type ImportedCardSummary,
  type WalletBenefit,
  type WalletCard,
  type TrackBenefitInput,
} from "../api";
import { CardImageWell } from "./CardImageWell";
import { ExternalLink } from "./ExternalLink";
import { TrackBenefitForm, type TrackSeed } from "./TrackBenefitForm";

const NOTE_LABELS: Record<string, string> = {
  insurance: "Insurance",
  credit: "Credits to verify",
  other: "Other benefits",
  lounge: "Lounge access",
  travel: "Travel benefits",
};

function countedGroups(benefits: WalletBenefit[]) {
  const groups = new Map<
    string,
    { description: string; total: number; used: number; resets: string }
  >();
  for (const b of benefits.filter(isCountedBenefit)) {
    const g = groups.get(b.description) ?? {
      description: b.description,
      total: 0,
      used: 0,
      resets: b.cycleEndDate,
    };
    g.total += 1;
    if (b.isCompleted) g.used += 1;
    groups.set(b.description, g);
  }
  return [...groups.values()];
}

function noteGroups(notes: NonNullable<ImportedCardSummary["notes"]>) {
  const groups = new Map<string, typeof notes>();
  for (const note of notes) {
    const label =
      NOTE_LABELS[note.category] ??
      `${note.category.charAt(0).toUpperCase()}${note.category.slice(1)} benefits`;
    groups.set(label, [...(groups.get(label) ?? []), note]);
  }
  return [...groups.entries()].map(([label, list]) => ({ label, notes: list }));
}

/** Rewards, sign-up bonus, rates and fees published for the card. Text only. */
function CardReference({ imported }: { imported: ImportedCardSummary }) {
  const d = imported.details;
  if (!d) return null;
  const rows: Array<[string, string]> = [];
  if (d.signupBonus) rows.push(["Sign-up bonus", d.signupBonus]);
  if (d.apr) rows.push(["APR", d.apr]);
  if (d.fxFee) rows.push(["Foreign transaction fee", d.fxFee]);
  if (d.firstYearFee !== undefined)
    rows.push(["First-year fee", formatFee(d.firstYearFee, imported.currency)]);
  if (d.feeWaiver) rows.push(["Fee waiver", d.feeWaiver]);
  if (d.creditRequired) rows.push(["Credit needed", d.creditRequired]);
  if (d.networkTier || imported.network)
    rows.push([
      "Network",
      [imported.network, d.networkTier].filter(Boolean).join(" "),
    ]);
  return (
    <>
      {d.rewards && (
        <section aria-label="Rewards">
          <h3>
            Rewards
            {d.rewards.currencyLabel ? ` (${d.rewards.currencyLabel})` : ""}
          </h3>
          <ul className="list">
            {d.rewards.categories.map((c) => (
              <li key={c.label}>
                <span>{c.label}</span>
                {c.rate !== undefined && (
                  <span className="muted">{c.rate}x</span>
                )}
              </li>
            ))}
            {d.rewards.baseRate && (
              <li>
                <span>{d.rewards.baseRate}</span>
              </li>
            )}
          </ul>
          {d.rewards.redemptionNotes && (
            <p className="muted">{d.rewards.redemptionNotes}</p>
          )}
        </section>
      )}
      {rows.length > 0 && (
        <dl className="facts">
          {rows.map(([label, value]) => (
            <Fragment key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {d.travelPerks && d.travelPerks.length > 0 && (
        <section aria-label="Travel perks">
          <h3>Travel perks</h3>
          <ul className="list">
            {d.travelPerks.map((perk) => (
              <li key={perk}>
                <span>{perk}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {d.upstreamNotes && <p className="muted">{d.upstreamNotes}</p>}
    </>
  );
}

/** Details for an imported card, a wallet card, or both. */
export function CardDetailDialog({
  imported,
  walletCard,
  benefits,
  onClose,
  onToggleSupplementary,
  onToggleFeeWaived,
  onSaveSupplementaryFee,
  onTrackBenefit,
}: {
  imported?: ImportedCardSummary;
  walletCard?: WalletCard;
  benefits: WalletBenefit[];
  onClose: () => void;
  onToggleSupplementary?: (next: boolean) => void;
  onToggleFeeWaived?: (next: boolean) => void;
  onSaveSupplementaryFee?: (fee: number) => void;
  onTrackBenefit?: (input: TrackBenefitInput) => Promise<boolean>;
}) {
  const [trackSeed, setTrackSeed] = useState<TrackSeed | null>(null);
  const [feeDraft, setFeeDraft] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const name = imported?.name ?? walletCard?.displayName ?? "Card";
  const currency = imported?.currency ?? walletCard?.currency ?? "USD";
  const sources = (imported?.sources ?? []).filter((url) => safeHttpsUrl(url));

  return (
    <div
      className="overlay"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="detail-title"
      >
        <header className="dialog__head">
          {imported && (
            <CardImageWell
              imageUrl={imported.imageUrl}
              issuer={imported.issuer}
            />
          )}
          <div style={{ flex: 1 }}>
            <h2 id="detail-title" tabIndex={-1} ref={headingRef}>
              {name}
            </h2>
            <p className="card__meta">
              {imported?.issuer ?? walletCard?.issuer} · {currency}
            </p>
          </div>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={onClose}
            aria-label="Close"
          >
            ✕
          </button>
        </header>

        <dl className="facts">
          <dt>Annual fee</dt>
          <dd>
            {walletCard
              ? describeWalletFee(walletCard).total
              : imported
                ? formatFee(imported.annualFee, imported.currency)
                : "Fee varies"}
            {walletCard && describeWalletFee(walletCard).breakdown && (
              <span className="muted">
                {" "}
                ({describeWalletFee(walletCard).breakdown})
              </span>
            )}
          </dd>
          {walletCard?.openedDate && (
            <>
              <dt>Opened</dt>
              <dd>{walletCard.openedDate}</dd>
            </>
          )}
          {walletCard?.annualFeeDueDate && (
            <>
              <dt>Next fee</dt>
              <dd>{walletCard.annualFeeDueDate}</dd>
            </>
          )}
          {imported && (
            <>
              <dt>Issuer page</dt>
              <dd>
                {safeHttpsUrl(imported.sourceUrl) ? (
                  <ExternalLink url={imported.sourceUrl} />
                ) : (
                  "Not published"
                )}
              </dd>
              <dt>OpenCard record</dt>
              <dd>
                <ExternalLink url={imported.openCardUrl} />
              </dd>
              <dt>Last verified</dt>
              <dd>{imported.provenance.lastVerified}</dd>
            </>
          )}
        </dl>

        {walletCard && onToggleFeeWaived && (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={walletCard.annualFeeWaived === true}
                onChange={(e) => onToggleFeeWaived(e.target.checked)}
              />
              <span>Annual fee is waived</span>
            </label>
            {imported?.details?.feeWaiver && (
              <p className="muted">
                Issuer terms: {imported.details.feeWaiver}
              </p>
            )}
          </>
        )}
        {walletCard && onToggleSupplementary && (
          <label className="check">
            <input
              type="checkbox"
              checked={walletCard.supplementaryCard === true}
              onChange={(e) => onToggleSupplementary(e.target.checked)}
            />
            <span>A supplementary card is enabled</span>
          </label>
        )}
        {walletCard?.supplementaryCard && onSaveSupplementaryFee && (
          <div className="field">
            <label htmlFor="supp-fee">
              Supplementary card annual fee ({walletCard.currency})
            </label>
            <div className="row">
              <input
                id="supp-fee"
                type="number"
                min="0"
                step="0.01"
                value={feeDraft ?? String(walletCard.supplementaryCardFee ?? 0)}
                onChange={(e) => setFeeDraft(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={
                  feeDraft === null || feeDraft === "" || Number(feeDraft) < 0
                }
                onClick={() => {
                  onSaveSupplementaryFee(Number(feeDraft));
                  setFeeDraft(null);
                }}
              >
                Save fee
              </button>
            </div>
          </div>
        )}

        {benefits.length > 0 && (
          <>
            <h3>In your wallet</h3>
            <ul className="list">
              {benefits
                .filter((b) => !isCountedBenefit(b))
                .map((b) => (
                  <li key={b.id}>
                    <span>{b.description}</span>
                    <span className="muted">
                      {formatFee(b.usedAmount, currency)} of{" "}
                      {formatFee(b.maxAmount, currency)} used · resets{" "}
                      {b.cycleEndDate}
                    </span>
                  </li>
                ))}
              {countedGroups(benefits).map((g) => (
                <li key={g.description}>
                  <span>{g.description}</span>
                  <span className="muted">
                    {g.used} of {g.total} used · resets {g.resets}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}

        {walletCard && onTrackBenefit && (
          <div className="trackbox">
            {trackSeed ? (
              <TrackBenefitForm
                cardId={walletCard.id}
                currency={currency}
                seed={trackSeed}
                onSubmit={onTrackBenefit}
                onCancel={() => setTrackSeed(null)}
              />
            ) : (
              <button
                type="button"
                className="btn"
                onClick={() => setTrackSeed({ name: "" })}
              >
                Add a benefit to track
              </button>
            )}
          </div>
        )}

        {imported && (
          <>
            <h3>Tracked credits ({imported.benefits?.length ?? 0})</h3>
            {(imported.benefits ?? []).length === 0 ? (
              <p className="hint">
                Nothing on this card has a single clear amount and schedule, so
                no credits are tracked.
              </p>
            ) : (
              <ul className="list">
                {(imported.benefits ?? []).map((b) => (
                  <li key={b.catalogKey}>
                    <span>{b.description}</span>
                    <span className="muted">
                      {formatFee(b.maxAmount, imported.currency)}{" "}
                      {b.frequency.toLowerCase()}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <CardReference imported={imported} />
            {noteGroups(imported.notes ?? []).map(({ label, notes }) => (
              <section key={label} aria-label={label}>
                <h3>
                  {label} ({notes.length})
                </h3>
                <ul className="list list--stack">
                  {notes.map((n) => (
                    <li key={n.id}>
                      <strong>{n.title}</strong>
                      {walletCard && onTrackBenefit && (
                        <button
                          type="button"
                          className="btn btn--ghost"
                          aria-label={`Track ${n.title}`}
                          onClick={() =>
                            setTrackSeed({
                              name: n.title,
                              category: n.category,
                            })
                          }
                        >
                          Track this
                        </button>
                      )}
                      {n.description && (
                        <span className="muted">{n.description}</span>
                      )}
                      {n.conditions && (
                        <span className="muted">
                          Conditions: {n.conditions}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))}

            {sources.length > 0 && (
              <>
                <h3>Sources</h3>
                <ul className="list">
                  {sources.map((url) => (
                    <li key={url}>
                      <ExternalLink url={url} />
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="muted">
              Data from OpenCard DB (
              {imported.provenance.license ?? "CC BY 4.0"}). Verify details with
              the issuer before relying on them.
            </p>
          </>
        )}

        <div className="dialog__foot">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
