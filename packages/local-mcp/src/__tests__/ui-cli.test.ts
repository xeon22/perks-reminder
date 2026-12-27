/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { type OpenCardPort } from '@perks-reminder/core';
import { runCli } from '../cli-runner.js';
import type { StartedUiServer } from '../ui/server.js';

const port: OpenCardPort = {
  baseUrl: 'https://opencard.example.workers.dev',
  search: async () => [],
  getCard: async () => ({}),
};

function get(url: URL, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port: url.port, path: url.pathname + url.search, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      })
      .on('error', reject);
  });
}

describe('perks-reminder ui', () => {
  let tmpDir: string;
  let homeDir: string;
  let uiDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perks-ui-cli-'));
    homeDir = path.join(tmpDir, 'home');
    uiDir = path.join(tmpDir, 'ui');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(uiDir);
    fs.writeFileSync(path.join(uiDir, 'index.html'), '<title>ui</title>');
  });

  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  async function exec(
    argv: string[],
    extra: { env?: Record<string, string>; onReady?: (server: StartedUiServer) => Promise<void>; opened?: string[] } = {}
  ) {
    let stdout = '';
    let stderr = '';
    const code = await runCli(argv, {
      env: extra.env ?? {},
      homeDir,
      cacheDir: path.join(homeDir, '.perks-reminder'),
      cwd: tmpDir,
      openCard: port,
      uiDir,
      openBrowser: (url) => void extra.opened?.push(url),
      waitForUiShutdown: extra.onReady ?? (async () => {}),
      writeStdout: (c) => void (stdout += c),
      writeStderr: (c) => void (stderr += c),
    });
    return { code, stdout, stderr };
  }

  it('starts on loopback, prints and opens the tokenized URL, and serves /healthz', async () => {
    const opened: string[] = [];
    let healthz = 0;
    let unauth = 0;
    const result = await exec(['ui', '--ledger', path.join(tmpDir, 'l.json')], {
      opened,
      onReady: async (server) => {
        const url = new URL(server.url);
        healthz = (await get(new URL(`http://127.0.0.1:${url.port}/healthz`))).status;
        unauth = (await get(new URL(`http://127.0.0.1:${url.port}/api/imported`))).status;
      },
    });
    expect(result.code).toBe(0);
    expect(healthz).toBe(200);
    expect(unauth).toBe(401);
    const printed = result.stdout.match(/http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f]+/)?.[0];
    expect(printed).toBeDefined();
    expect(opened).toEqual([printed]);
  });

  it('--no-open does not launch a browser', async () => {
    const opened: string[] = [];
    const result = await exec(['ui', '--no-open', '--ledger', path.join(tmpDir, 'l.json')], { opened });
    expect(result.code).toBe(0);
    expect(opened).toEqual([]);
  });

  it('refuses a non-loopback host without --trust-proxy-auth, and without allowed hosts', async () => {
    const noTrust = await exec(['ui', '--host', '0.0.0.0', '--no-open', '--ledger', path.join(tmpDir, 'l.json')]);
    expect(noTrust.code).not.toBe(0);
    expect(noTrust.stderr).toMatch(/--trust-proxy-auth/);
    const noHosts = await exec(['ui', '--host', '0.0.0.0', '--trust-proxy-auth', '--no-open', '--ledger', path.join(tmpDir, 'l.json')]);
    expect(noHosts.code).not.toBe(0);
    expect(noHosts.stderr).toMatch(/PERKS_UI_ALLOWED_HOSTS/);
  });

  it('reads PERKS_UI_ALLOWED_HOSTS and PERKS_UI_TOKEN for a proxied deployment', async () => {
    let status = 0;
    let missing = 0;
    const result = await exec(['ui', '--host', '0.0.0.0', '--port', '0', '--trust-proxy-auth', '--no-open', '--ledger', path.join(tmpDir, 'l.json')], {
      env: { PERKS_UI_ALLOWED_HOSTS: 'perks.example, other.example', PERKS_UI_TOKEN: 'shared-secret' },
      onReady: async (server) => {
        const base = `http://127.0.0.1:${server.port}`;
        status = (await get(new URL(`${base}/api/imported`), { Host: 'perks.example', 'X-Perks-Token': 'shared-secret' })).status;
        missing = (await get(new URL(`${base}/api/imported`), { Host: 'perks.example' })).status;
      },
    });
    expect(result.code).toBe(0);
    expect(status).toBe(200);
    expect(missing).toBe(401);
    expect(result.stdout).toContain('perks.example');
    expect(result.stdout).not.toContain('shared-secret');
  });

  it('rejects an invalid --port', async () => {
    const result = await exec(['ui', '--port', 'abc', '--no-open', '--ledger', path.join(tmpDir, 'l.json')]);
    expect(result.code).not.toBe(0);
    const high = await exec(['ui', '--port', '70000', '--no-open', '--ledger', path.join(tmpDir, 'l.json')]);
    expect(high.code).not.toBe(0);
  });

  it('is listed in help', async () => {
    expect((await exec(['--help'])).stdout).toMatch(/\n\s+ui \[--port N\]/);
  });
});
