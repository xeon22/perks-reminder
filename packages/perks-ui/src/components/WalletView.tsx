// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { BenefitRow } from "./BenefitRow";
import {
  describeWalletFee,
  formatFee,
  isCountedBenefit,
  type Currency,
  type Wallet,
  type UsageAction,
  type WalletBenefit,
  type WalletCard,
} from "../api";

const money = (amount: number, currency: Currency) =>
  formatFee(Math.round(amount * 100) / 100, currency);

/** Slots of one counted perk share a description, so number them: "Lounge visits (2 of 6)". */
function benefitLabel(
  b: WalletBenefit,
  siblings: WalletBenefit[],
): string | undefined {
  if (!isCountedBenefit(b)) return undefined;
  const same = siblings
    .filter((s) => s.description === b.description && isCountedBenefit(s))
    .sort((x, y) => (x.occurrenceIndex ?? 0) - (y.occurrenceIndex ?? 0));
  if (same.length < 2) return undefined;
  return `${b.description} (${same.findIndex((s) => s.id === b.id) + 1} of ${same.length})`;
}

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
      <section aria-label="Totals by currency" className="totals">
        {currencies.map((currency) => {
          const t = wallet.totalsByCurrency[currency];
          const available = t.claimed + t.remaining;
          const percent =
            available > 0 ? Math.round((t.claimed / available) * 100) : 0;
          const net = Math.round(t.netRoi * 100) / 100;
          const netText =
            net < 0
              ? `−${money(-net, currency)}`
              : net > 0
                ? `+${money(net, currency)}`
                : money(0, currency);
          return (
            <section
              className="summary"
              key={currency}
              aria-label={`${currency} totals`}
            >
              <header className="summary__head">
                <span className="summary__currency">{currency}</span>
                <span className="summary__label">Remaining to claim</span>
              </header>
              <p className="summary__amount">{money(t.remaining, currency)}</p>
              <div
                className="meter"
                role="progressbar"
                aria-label="Claimed so far"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-valuetext={`${percent}% claimed`}
              >
                <span
                  className="meter__fill"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <p className="summary__hint">{percent}% claimed this year</p>
              <dl className="stats">
                <div className="stat">
                  <dt>Claimed</dt>
                  <dd className="stat__value stat__value--positive">
                    {money(t.claimed, currency)}
                  </dd>
                </div>
                <div className="stat">
                  <dt>Fees</dt>
                  <dd className="stat__value">
                    {money(t.annualFees, currency)}
                  </dd>
                </div>
                <div className="stat">
                  <dt>Net</dt>
                  <dd
                    className={`stat__value ${
                      net < 0
                        ? "stat__value--negative"
                        : net > 0
                          ? "stat__value--positive"
                          : ""
                    }`}
                  >
                    {netText}
                  </dd>
                </div>
              </dl>
            </section>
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
                {(card.supplementaryCard || card.annualFeeWaived) && (
                  <ul className="chips" aria-label="Card options">
                    {card.annualFeeWaived && (
                      <li className="chip chip--ok">Fee waived</li>
                    )}
                    {card.supplementaryCard && (
                      <li className="chip chip--info">Supplementary card</li>
                    )}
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
                      label={benefitLabel(b, benefits)}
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
