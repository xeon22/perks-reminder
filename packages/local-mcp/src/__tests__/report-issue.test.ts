/** @jest-environment node */
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PerksErrorCode } from '@perks-reminder/core';
import { runCli } from '../cli-runner.js';
import { startStdioMcpServer } from '../mcp-stdio.js';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'perks-report-issue-'));
}

describe('Local CLI & stdio MCP report_issue channel', () => {
  let tmpDir: string;
  let homeDir: string;
  let ledgerPath: string;

  beforeEach(() => {
    tmpDir = makeTempDir();
    homeDir = path.join(tmpDir, 'home');
    fs.mkdirSync(homeDir, { recursive: true });
    ledgerPath = path.join(tmpDir, 'ledger.json');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function reportIssue(
    args: string[],
    extra: Partial<Parameters<typeof runCli>[1]> = {}
  ): Promise<{ code: number; stdout: string; stderr: string; opened: string[] }> {
    let stdout = '';
    let stderr = '';
    const opened: string[] = [];
    const code = await runCli(['report-issue', ...args], {
      env: {},
      homeDir,
      openBrowser: (url: string) => {
        opened.push(url);
        return true;
      },
      writeStdout: (s) => {
        stdout += s;
      },
      writeStderr: (s) => {
        stderr += s;
      },
      ...extra,
    });
    return { code, stdout, stderr, opened };
  }

  it('prints a prefilled GitHub issue link without any network call or login', async () => {
    const fetchSpy = jest.fn();
    const res = await reportIssue(
      [
        '--category', 'missing_perk',
        '--title', 'Add new Hilton resort credit',
        '--description', 'Official issuer terms now include a $50 quarterly Hilton credit.',
        '--card-slug', 'amex-surpass',
        '--context', 'cli-test',
        '--no-open',
        '--json',
      ],
      { fetchImpl: fetchSpy as unknown as typeof fetch }
    );
    expect(res.code).toBe(0);
    expect(res.stderr).toBe('');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(res.opened).toEqual([]);
    const out = JSON.parse(res.stdout);
    expect(out).toMatchObject({ repo: 'xeon22/perks-reminder', truncated: false });
    const params = new URL(out.url).searchParams;
    expect(params.get('title')).toBe('Add new Hilton resort credit');
    expect(params.get('labels')).toBe('catalog');
    expect(params.get('body')).toContain('amex-surpass');
  });

  it('opens the link in the browser by default and honors PERKS_ISSUE_REPO', async () => {
    const res = await reportIssue(
      ['--category', 'bug', '--title', 'Wrong cycle reset date', '--description', 'The Saks credit shows a yearly cycle instead of semi-annual.'],
      { env: { PERKS_ISSUE_REPO: 'me/fork' } }
    );
    expect(res.code).toBe(0);
    expect(res.opened).toHaveLength(1);
    expect(res.opened[0]).toContain('https://github.com/me/fork/issues/new?');
    expect(res.stdout).toContain(res.opened[0]);
  });

  it('rejects PII before building or opening any link', async () => {
    const res = await reportIssue(
      ['--category', 'bug', '--title', 'Card number leak test', '--description', 'Card 4111-1111-1111-1111 failed to match.', '--json']
    );
    expect(res.code).toBe(1);
    expect(res.opened).toEqual([]);
    expect(JSON.parse(res.stderr).error.code).toBe(PerksErrorCode.VALIDATION_ERROR);
  });

  it('serves report_issue from startStdioMcpServer as a link and honors PERKS_ISSUE_REPO', async () => {
    const started = await startStdioMcpServer({
      ledgerPath,
      homeDir,
      env: { PERKS_ISSUE_REPO: 'me/fork' },
      stdin: new PassThrough(),
      stdout: new PassThrough(),
    });

    await started.transport.close();
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'local-mcp-test', version: '1.0.0' });
    await Promise.all([started.server.connect(st), client.connect(ct)]);

    try {
      const res = await client.callTool({
        name: 'report_issue',
        arguments: {
          category: 'wrong_benefit',
          title: 'Uber Cash amount mismatch',
          description: 'December Amex Platinum Uber Cash should be $35 instead of $15.',
        },
      });
      expect(res.isError).toBeFalsy();
      const parsed = JSON.parse((res.content as Array<{ text: string }>)[0].text);
      expect(parsed.url).toContain('https://github.com/me/fork/issues/new?');
      expect(parsed.issueId).toBeUndefined();
    } finally {
      await client.close();
      await started.close();
    }
  });
});
