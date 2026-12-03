import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const DEFAULT_MAX_OUTPUT_CHARS = 100_000;

export type Config =
  | {
      mode: 'fixture';
      fixturePath: string;
      fixtureWrite: boolean;
      allowWrite: boolean;
      repoRoot: string;
      maxOutputChars: number;
    }
  | {
      mode: 'supabase';
      supabaseUrl: string;
      supabaseAnonKey: string;
      adminEmail?: string;
      adminPassword?: string;
      allowWrite: boolean;
      repoRoot: string;
      maxOutputChars: number;
    };

const flag = (v: string | undefined) => v === '1' || v === 'true';
const opt = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

/** mcp-server/dist/config.js -> repo root (two levels up). Override with BLACKTEAM_REPO_ROOT. */
function defaultRepoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const repoRoot = path.resolve(opt(env.BLACKTEAM_REPO_ROOT) ?? defaultRepoRoot());
  const maxOutputChars = z.coerce
    .number()
    .int()
    .min(1_000)
    .max(1_000_000)
    .catch(DEFAULT_MAX_OUTPUT_CHARS)
    .parse(opt(env.BLACKTEAM_MCP_MAX_OUTPUT_CHARS) ?? DEFAULT_MAX_OUTPUT_CHARS);
  const allowWrite = flag(env.BLACKTEAM_MCP_ALLOW_WRITE);

  const fixture = opt(env.BLACKTEAM_FIXTURE);
  if (fixture) {
    return {
      mode: 'fixture',
      fixturePath: path.resolve(fixture),
      fixtureWrite: flag(env.BLACKTEAM_FIXTURE_WRITE),
      allowWrite,
      repoRoot,
      maxOutputChars
    };
  }

  const url = opt(env.SUPABASE_URL);
  const key = opt(env.SUPABASE_ANON_KEY);
  if (!url || !key) {
    throw new Error('請設定 SUPABASE_URL 與 SUPABASE_ANON_KEY，或用 BLACKTEAM_FIXTURE 指定本機 JSON 檔');
  }
  const parsedUrl = z.string().url().safeParse(url);
  if (!parsedUrl.success || new URL(url).protocol !== 'https:') {
    throw new Error('SUPABASE_URL 必須是 https:// 網址');
  }
  return {
    mode: 'supabase',
    supabaseUrl: url,
    supabaseAnonKey: key,
    adminEmail: opt(env.BLACKTEAM_ADMIN_EMAIL),
    adminPassword: env.BLACKTEAM_ADMIN_PASSWORD || undefined,
    allowWrite,
    repoRoot,
    maxOutputChars
  };
}
