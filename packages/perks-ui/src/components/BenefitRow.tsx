// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { useState } from "react";
import {
  formatFee,
  type UsageAction,
  type WalletBenefit,
  type Currency,
} from "../api";

const money = (amount: number, currency: Currency) =>
  formatFee(Math.round(amount * 100) / 100, currency);

export function BenefitRow({
  benefit,
  currency,
  onRecord,
}: {
  benefit: WalletBenefit;
  currency: Currency;
  onRecord: (
    benefit: WalletBenefit,
    action: UsageAction,
    amount?: number,
  ) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(String(benefit.remainingAmount));
  const [busy, setBusy] = useState(false);

  const run = async (action: UsageAction, value?: number) => {
    setBusy(true);
    const ok = await onRecord(benefit, action, value);
    setBusy(false);
    if (ok) {
      setOpen(false);
    }
  };

  const status = benefit.isNotUsable
    ? "not usable"
    : benefit.isCompleted
      ? "used"
      : `${money(benefit.remainingAmount, currency)} left`;
  const parsed = Number(amount);
  const validAmount = amount !== "" && Number.isFinite(parsed) && parsed > 0;

  return (
    <li>
      <div className="benefit">
        <span>{benefit.description}</span>
        <span className="muted">{status}</span>
        <button
          type="button"
          className="btn btn--ghost"
          aria-expanded={open}
          aria-label={`Claim ${benefit.description}`}
          onClick={() => {
            if (!open) setAmount(String(benefit.remainingAmount));
            setOpen((v) => !v);
          }}
        >
          Claim
        </button>
      </div>
      {open && (
        <div className="benefit__panel">
          <label className="field">
            <span>Amount used ({currency})</span>
            <input
              type="number"
              min="0"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <div className="row">
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || !validAmount}
              onClick={() => run("add", parsed)}
            >
              Add amount
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => run("complete")}
            >
              Mark fully used
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => run("reset")}
            >
              Reset
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => run("not-usable")}
            >
              Not usable
            </button>
          </div>
        </div>
      )}
    </li>
  );
}
