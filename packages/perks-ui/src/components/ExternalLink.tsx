// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { safeHttpsUrl } from "../api";

export function ExternalLink({ url }: { url: string | null | undefined }) {
  const safe = safeHttpsUrl(url);
  if (!safe) return null;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer nofollow">
      {safe.replace(/^https:\/\//, "")}
    </a>
  );
}
