#!/usr/bin/env node
import { normalizeApiBaseUrl, parseMcpCliArgs, runMcpStdioServer } from './mcp-stdio.js';

async function main(): Promise<void> {
  const { elementKey } = parseMcpCliArgs(process.argv.slice(2));
  const apiUrl = normalizeApiBaseUrl(process.env['ELSYNC_API_URL']);
  const token = elementKey
    ? (process.env['ELSYNC_MCP_TOKEN']?.trim() ?? '')
    : process.env['ELSYNC_JOB_TOKEN']?.trim() || process.env['ELSYNC_MCP_TOKEN']?.trim() || '';

  await runMcpStdioServer({
    input: process.stdin,
    output: process.stdout,
    stderr: process.stderr,
    apiUrl,
    token,
    elementKey,
  });
}

main().catch((error: unknown) => {
  const msg = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[elsync-mcp] fatal: ${msg}\n`);
  process.exitCode = 1;
});
