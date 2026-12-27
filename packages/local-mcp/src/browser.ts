// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import { spawn } from 'node:child_process';

const UNSAFE_BROWSER_URL_PATTERN = /[\u0000-\u001f\u007f\s&|;<>^`"$\\!'%()]/;

/**
 * Validates that a URL is an http(s) URL free of control characters, whitespace,
 * embedded credentials, or shell metacharacters before launching a system browser
 * opener (`open` / `xdg-open` / `cmd /c start`).
 */
export function isSafeBrowserUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed !== rawUrl) return false;
  if (UNSAFE_BROWSER_URL_PATTERN.test(trimmed)) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  return true;
}

/**
 * Best-effort opens a validated http(s) URL in the user's default browser on macOS,
 * Windows, or Linux. Never throws; returns false if URL validation or launching fails.
 */
export function openUrlInBrowser(url: string, platform: NodeJS.Platform = process.platform): boolean {
  if (!isSafeBrowserUrl(url)) {
    return false;
  }
  try {
    let command: string;
    let args: string[];
    if (platform === 'darwin') {
      command = 'open';
      args = [url];
    } else if (platform === 'win32') {
      command = 'cmd';
      args = ['/c', 'start', '', url];
    } else {
      command = 'xdg-open';
      args = [url];
    }
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', () => {
      // Ignore launcher failures; the URL is always printed for manual opening.
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
