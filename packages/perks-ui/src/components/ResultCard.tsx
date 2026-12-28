// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { formatFee, type SearchResult } from "../api";
import { CardImageWell } from "./CardImageWell";

function matchedFields(query: string, result: SearchResult): string[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const all = (text: string) =>
    tokens.some((token) => text.toLowerCase().includes(token));
  const fields: string[] = [];
  if (all(result.name)) fields.push("Name");
  if (all(result.issuer)) fields.push("Issuer");
  return fields;
}

export function ResultCard({
  result,
  query,
  onPreview,
  onAdd,
}: {
  result: SearchResult;
  query: string;
  onPreview: (id: string) => void;
  onAdd: (openCardId: string) => void;
}) {
  const currency = result.country === "ca" ? "CAD" : "USD";
  const unavailable = result.alreadyInCatalog !== null;
  return (
    <article className="card">
      <CardImageWell issuer={result.issuer} />
      <div className="card__body">
        <h3 className="card__title">{result.name}</h3>
        <p className="card__meta">
          {result.issuer} · {result.country.toUpperCase()} · {result.status}
        </p>
        <p className="card__fee">{formatFee(result.annualFee, currency)}</p>
        <ul className="chips" aria-label="Matched fields and status">
          {matchedFields(query, result).map((field) => (
            <li key={field} className="chip">
              {field}
            </li>
          ))}
          {result.alreadyInCatalog && (
            <li className="chip chip--info">In catalog</li>
          )}
          {result.alreadyImported && (
            <li className="chip chip--ok">Imported</li>
          )}
        </ul>
        {unavailable ? (
          <p className="hint">
            Already built in as {result.alreadyInCatalog}. Add it to your wallet
            with add_cards or the CLI.
          </p>
        ) : (
          <>
            {result.alreadyImported && (
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => onAdd(result.id)}
                aria-label={`Add ${result.name} to my wallet`}
              >
                Add to wallet
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => onPreview(result.id)}
              aria-label={`Preview ${result.name}`}
            >
              {result.alreadyImported
                ? "Preview or refresh"
                : "Preview and import"}
            </button>
          </>
        )}
      </div>
    </article>
  );
}
