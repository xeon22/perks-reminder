// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { useState } from "react";
import type { Currency, TrackBenefitInput, TrackFrequency } from "../api";

export interface TrackSeed {
  name: string;
  category?: string;
}

export function TrackBenefitForm({
  cardId,
  currency,
  seed,
  onSubmit,
  onCancel,
}: {
  cardId: string;
  currency: Currency;
  seed: TrackSeed;
  onSubmit: (input: TrackBenefitInput) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(seed.name);
  const [kind, setKind] = useState<"visits" | "credit">("visits");
  const [count, setCount] = useState("1");
  const [amount, setAmount] = useState("");
  const [frequency, setFrequency] = useState<TrackFrequency>("YEARLY");
  const [busy, setBusy] = useState(false);

  const countValue = Number(count);
  const amountValue = Number(amount);
  const valid =
    name.trim() !== "" &&
    (kind === "visits"
      ? Number.isInteger(countValue) && countValue >= 1 && countValue <= 12
      : amount !== "" && Number.isFinite(amountValue) && amountValue > 0);

  const submit = async () => {
    setBusy(true);
    const base = {
      cardId,
      description: name.trim(),
      frequency,
      ...(seed.category ? { category: seed.category } : {}),
    };
    const ok = await onSubmit(
      kind === "visits"
        ? { ...base, kind, count: countValue }
        : { ...base, kind, amount: amountValue },
    );
    setBusy(false);
    if (ok) onCancel();
  };

  return (
    <form
      className="trackform"
      aria-label="Track a benefit"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !busy) void submit();
      }}
    >
      <label className="field">
        <span>Name</span>
        <input
          value={name}
          maxLength={200}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="field">
        <span>Type</span>
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as "visits" | "credit")}
        >
          <option value="visits">Number of uses (lounge visits, passes)</option>
          <option value="credit">Dollar credit</option>
        </select>
      </label>
      {kind === "visits" ? (
        <label className="field">
          <span>Visits per cycle</span>
          <input
            type="number"
            min="1"
            max="12"
            step="1"
            value={count}
            onChange={(e) => setCount(e.target.value)}
          />
        </label>
      ) : (
        <label className="field">
          <span>Amount per cycle ({currency})</span>
          <input
            type="number"
            min="0"
            step="0.01"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
      )}
      <label className="field">
        <span>Resets</span>
        <select
          value={frequency}
          onChange={(e) => setFrequency(e.target.value as TrackFrequency)}
        >
          <option value="YEARLY">Every year</option>
          <option value="QUARTERLY">Every quarter</option>
          <option value="MONTHLY">Every month</option>
          <option value="WEEKLY">Every week</option>
        </select>
      </label>
      <div className="row">
        <button
          type="submit"
          className="btn btn--primary"
          disabled={!valid || busy}
        >
          Start tracking
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
