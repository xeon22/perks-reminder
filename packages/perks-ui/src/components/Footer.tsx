// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
export function Footer() {
  return (
    <footer className="footer">
      <p>
        Card data from{" "}
        <a
          href="https://github.com/thedavidweng/opencard-db"
          target="_blank"
          rel="noopener noreferrer"
        >
          OpenCard DB
        </a>
        , licensed{" "}
        <a
          href="https://creativecommons.org/licenses/by/4.0/"
          target="_blank"
          rel="noopener noreferrer"
        >
          CC BY 4.0
        </a>
        . Modified: fields are mapped to Perks Reminder terms and recurring
        statement credits are parsed from benefit text; everything else is kept
        as notes. Verify details with the issuer.
      </p>
    </footer>
  );
}
