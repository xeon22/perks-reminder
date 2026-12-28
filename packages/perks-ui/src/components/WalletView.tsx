// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { BenefitRow } from "./BenefitRow";
import {
  describeWalletFee,
  formatFee,
  type Currency,
  type Wallet,
  type UsageAction,
  type WalletBenefit,
  type WalletCard,
} from "../api";

const money = (amount: number, currency: Currency) =>
  formatFee(Math.round(amount * 100) / 100, currency);

export function WalletView({
  wallet,
  onOpen,
  onRecord,
}: {
  wallet: Wallet;
  onOpen: (card: WalletCard) => void;
  onRecord: (
    benefit: WalletBenefit,
    action: UsageAction,
    amount?: number,
  ) => Promise<boolean>;
}) {
  if (wallet.isEmpty || wallet.cards.length === 0) {
    return (
      <p className="hint">
        Your wallet is empty. Use the Add a card tab to find a card and add it
        to your wallet.
      </p>
    );
  }
  const currencies = (["USD", "CAD"] as const).filter((c) =>
    wallet.cards.some((card) => card.currency === c),
  );
  return (
    <section aria-label="My wallet">
      <section aria-label="Totals by currency" className="grid grid--cards">
        {currencies.map((currency) => {
          const t = wallet.totalsByCurrency[currency];
          return (
            <div className="card" key={currency}>
              <div className="card__body">
                <h3 className="card__title">{currency}</h3>
                <p>Remaining {money(t.remaining, currency)}</p>
                <p className="muted">
                  Claimed {money(t.claimed, currency)} · Fees{" "}
                  {money(t.annualFees, currency)} · Net{" "}
                  {money(t.netRoi, currency)}
                </p>
              </div>
            </div>
          );
        })}
      </section>

      <div className="grid grid--cards">
        {wallet.cards.map((card) => {
          const benefits = wallet.benefitStatuses.filter(
            (b) => b.creditCardId === card.id,
          );
          return (
            <article className="card" key={card.id}>
              <div className="card__body">
                <h3 className="card__title">{card.displayName}</h3>
                <p className="card__meta">
                  {card.issuer} · {card.currency}
                  {card.lastFourDigits ? ` · •••• ${card.lastFourDigits}` : ""}
                </p>
                {card.supplementaryCard && (
                  <ul className="chips" aria-label="Card options">
                    <li className="chip chip--info">Supplementary card</li>
                  </ul>
                )}
                <p className="card__fee">{describeWalletFee(card).total}</p>
                {describeWalletFee(card).breakdown && (
                  <p className="muted">{describeWalletFee(card).breakdown}</p>
                )}
                <ul className="list">
                  {benefits.map((b) => (
                    <BenefitRow
                      key={b.id}
                      benefit={b}
                      currency={card.currency}
                      onRecord={onRecord}
                    />
                  ))}
                </ul>
                <button
                  type="button"
                  className="btn"
                  aria-label={`Details for ${card.displayName}`}
                  onClick={() => onOpen(card)}
                >
                  Details
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
