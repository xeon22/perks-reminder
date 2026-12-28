// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { safeHttpsUrl } from "../api";

export function CardImageWell({
  imageUrl,
  issuer,
}: {
  imageUrl?: string | null;
  issuer: string;
}) {
  const src = safeHttpsUrl(imageUrl);
  return (
    <div className="image-well" aria-hidden="true">
      {src ? (
        <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" />
      ) : (
        <span className="image-well__initial">
          {issuer.trim().charAt(0).toUpperCase() || "?"}
        </span>
      )}
    </div>
  );
}
