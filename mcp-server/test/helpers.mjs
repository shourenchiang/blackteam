import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export const MCP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = path.resolve(MCP_DIR, '..');
export const SERVER_JS = path.join(MCP_DIR, 'dist', 'index.js');
export const FIXTURE = path.join(MCP_DIR, 'test', 'fixtures', 'state.json');

/**
 * Spawns the built server over stdio. The child gets a minimal environment (no
 * SUPABASE_* inherited), so tests can never reach the real Supabase project.
 */
export async function connect(env = {}) {
  const baseEnv = {};
  for (const k of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    if (process.env[k]) baseEnv[k] = process.env[k];
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_JS],
    cwd: MCP_DIR,
    env: { ...baseEnv, BLACKTEAM_FIXTURE: FIXTURE, SUPABASE_URL: '', SUPABASE_ANON_KEY: '', ...env },
    stderr: 'pipe'
  });
  let stderr = '';
  transport.stderr?.on('data', d => (stderr += d));
  const client = new Client({ name: 'blackteam-test', version: '0.0.0' });
  await client.connect(transport);
  return { client, stderr: () => stderr, close: () => client.close() };
}

/** Parses the JSON text of a tool result. */
export function parse(result) {
  const text = result.content?.[0]?.text;
  if (typeof text !== 'string') throw new Error('no text content');
  return JSON.parse(text);
}
