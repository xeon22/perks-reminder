// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { useState, type FormEvent } from "react";

export type CountryFilter = "" | "us" | "ca";

export function SearchBox({
  busy,
  onSearch,
}: {
  busy: boolean;
  onSearch: (query: string, country: CountryFilter) => void;
}) {
  const [query, setQuery] = useState("");
  const [country, setCountry] = useState<CountryFilter>("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (trimmed) onSearch(trimmed, country);
  };

  return (
    <form className="search" onSubmit={submit} role="search">
      <label className="field field--grow">
        <span>Search cards</span>
        <input
          type="search"
          value={query}
          maxLength={100}
          placeholder="e.g. Amex Gold Rewards, Aeroplan, Costco"
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <label className="field">
        <span>Country</span>
        <select
          value={country}
          onChange={(e) => setCountry(e.target.value as CountryFilter)}
        >
          <option value="">US and Canada</option>
          <option value="us">United States</option>
          <option value="ca">Canada</option>
        </select>
      </label>
      <button
        type="submit"
        className="btn btn--primary"
        disabled={busy || !query.trim()}
      >
        Search
      </button>
    </form>
  );
}
