// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { addToWallet, describeError, type ImportedCardSummary } from "../api";

export function AddToWalletDialog({
  card,
  onClose,
  onAdded,
}: {
  card: ImportedCardSummary;
  onClose: () => void;
  onAdded: (card: ImportedCardSummary, auditId: string) => void;
}) {
  const [nickname, setNickname] = useState("");
  const [last4, setLast4] = useState("");
  const [opened, setOpened] = useState("");
  const [supplementary, setSupplementary] = useState(false);
  const [waived, setWaived] = useState(false);
  const [supplementaryFee, setSupplementaryFee] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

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
    try {
      const result = await addToWallet({
        cardCatalogKey: card.cardCatalogKey,
        ...(nickname.trim() ? { nickname: nickname.trim() } : {}),
        ...(last4 ? { lastFourDigits: last4 } : {}),
        ...(opened ? { openedDate: `${opened}-01` } : {}),
        ...(waived ? { annualFeeWaived: true } : {}),
        ...(supplementary ? { supplementaryCard: true } : {}),
        ...(supplementary && supplementaryFee !== ""
          ? { supplementaryCardFee: Number(supplementaryFee) }
          : {}),
      });
      onAdded(card, result.auditId);
    } catch (e) {
      setError(describeError(e));
      setSaving(false);
    }
  };

  return (
    <div
      className="overlay"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-title"
      >
        <h2 id="add-title" tabIndex={-1} ref={headingRef}>
          Add {card.name} to my wallet
        </h2>
        <p className="hint">
          Uses the details already imported; nothing is fetched from OpenCard.
          Add the card twice if you hold two copies.
        </p>
        {error && (
          <p role="alert" className="alert">
            {error}
          </p>
        )}
        <form onSubmit={submit}>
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
                onChange={(e) => setLast4(e.target.value.replace(/\D/g, ""))}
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
              <span>Supplementary card annual fee ({card.currency})</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={supplementaryFee}
                onChange={(e) => setSupplementaryFee(e.target.value)}
              />
            </label>
          )}
          <div className="dialog__foot">
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={saving}
            >
              Add to wallet
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
