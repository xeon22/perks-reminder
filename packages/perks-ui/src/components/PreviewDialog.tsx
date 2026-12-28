// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  describeError,
  formatFee,
  importCard,
  previewCard,
  safeHttpsUrl,
  type ImportInput,
  type ImportResult,
  type Preview,
} from "../api";
import { CardImageWell } from "./CardImageWell";
import { ExternalLink } from "./ExternalLink";

export function PreviewDialog({
  openCardId,
  onClose,
  onImported,
}: {
  openCardId: string;
  onClose: () => void;
  onImported: (result: ImportResult) => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [addToWallet, setAddToWallet] = useState(false);
  const [nickname, setNickname] = useState("");
  const [last4, setLast4] = useState("");
  const [opened, setOpened] = useState("");
  const [supplementary, setSupplementary] = useState(false);
  const [waived, setWaived] = useState(false);
  const [supplementaryFee, setSupplementaryFee] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let live = true;
    previewCard(openCardId).then(
      (value) => live && setPreview(value),
      (e) => live && setError(describeError(e)),
    );
    return () => {
      live = false;
    };
  }, [openCardId]);

  useEffect(() => {
    headingRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const input: ImportInput = {
      openCardId,
      ...(preview ? { expectedRevision: preview.revision } : {}),
    };
    if (addToWallet) {
      input.addToWallet = true;
      if (nickname.trim()) input.nickname = nickname.trim();
      if (last4.trim()) input.lastFourDigits = last4.trim();
      if (waived) input.annualFeeWaived = true;
      if (supplementary) input.supplementaryCard = true;
      if (supplementary && supplementaryFee !== "")
        input.supplementaryCardFee = Number(supplementaryFee);
      if (/^\d{4}-\d{2}$/.test(opened)) input.openedDate = `${opened}-01`;
    }
    try {
      onImported(await importCard(input));
    } catch (e) {
      setError(describeError(e));
      setSaving(false);
    }
  };

  const card = preview?.card;
  return (
    <div
      className="overlay"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="preview-title"
      >
        <header className="dialog__head">
          {card && (
            <CardImageWell imageUrl={card.imageUrl} issuer={card.issuer} />
          )}
          <div>
            <h2 id="preview-title" tabIndex={-1} ref={headingRef}>
              {card ? card.name : "Loading card…"}
            </h2>
            {card && (
              <p className="card__meta">
                {card.issuer} · {card.currency} · verified{" "}
                {card.provenance.lastVerified}
              </p>
            )}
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

        {error && (
          <p role="alert" className="alert">
            {error}
          </p>
        )}

        {preview && card && (
          <form onSubmit={submit}>
            <dl className="facts">
              <dt>Annual fee</dt>
              <dd>{formatFee(card.annualFee, card.currency)}</dd>
              <dt>Issuer page</dt>
              <dd>
                {safeHttpsUrl(card.sourceUrl) ? (
                  <ExternalLink url={card.sourceUrl} />
                ) : (
                  "Not published"
                )}
              </dd>
              <dt>OpenCard record</dt>
              <dd>
                <ExternalLink url={card.openCardUrl} />
              </dd>
            </dl>

            <h3>Tracked credits ({preview.trackedBenefits.length})</h3>
            {preview.trackedBenefits.length === 0 ? (
              <p className="hint">
                Nothing here has a single clear amount and schedule, so nothing
                will be tracked automatically.
              </p>
            ) : (
              <ul className="list">
                {preview.trackedBenefits.map((b) => (
                  <li key={b.catalogKey}>
                    <span>{b.description}</span>
                    <span className="muted">
                      {formatFee(b.maxAmount, card.currency)}{" "}
                      {b.frequency.toLowerCase()}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <details>
              <summary>Kept as notes ({preview.skipped.length})</summary>
              <ul className="list">
                {preview.skipped.map((s) => (
                  <li key={s.id}>
                    <span>{s.title}</span>
                    <span className="muted">{s.reason}</span>
                  </li>
                ))}
              </ul>
            </details>

            {(card.sources ?? []).filter((url) => safeHttpsUrl(url)).length >
              0 && (
              <details>
                <summary>Sources</summary>
                <ul className="list">
                  {(card.sources ?? []).map((url) => (
                    <li key={url}>
                      <ExternalLink url={url} />
                    </li>
                  ))}
                </ul>
              </details>
            )}

            <label className="check">
              <input
                type="checkbox"
                checked={addToWallet}
                onChange={(e) => setAddToWallet(e.target.checked)}
              />
              <span>Add to my wallet</span>
            </label>
            <details>
              <summary>Wallet details (optional)</summary>
              <div className="grid">
                <label className="field">
                  <span>Nickname</span>
                  <input
                    value={nickname}
                    maxLength={80}
                    onChange={(e) => setNickname(e.target.value)}
                  />
                </label>
                <label className="field">
                  <span>Last 4 (or 5) digits</span>
                  <input
                    value={last4}
                    inputMode="numeric"
                    maxLength={5}
                    onChange={(e) =>
                      setLast4(e.target.value.replace(/\D/g, ""))
                    }
                  />
                </label>
                <label className="field">
                  <span>Opened (month and year)</span>
                  <input
                    type="month"
                    value={opened}
                    onChange={(e) => setOpened(e.target.value)}
                  />
                </label>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={waived}
                  onChange={(e) => setWaived(e.target.checked)}
                />
                <span>Annual fee is waived</span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={supplementary}
                  onChange={(e) => setSupplementary(e.target.checked)}
                />
                <span>A supplementary card is enabled</span>
              </label>
              {supplementary && (
                <label className="field">
                  <span>
                    Supplementary card annual fee ({preview?.card.currency})
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={supplementaryFee}
                    onChange={(e) => setSupplementaryFee(e.target.value)}
                  />
                </label>
              )}
              <p className="hint">
                Saved only when "Add to my wallet" is checked.
              </p>
            </details>

            <div className="dialog__foot">
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn--primary"
                disabled={saving}
              >
                Import
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
