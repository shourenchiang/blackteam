import { promises as fs } from 'node:fs';
import path from 'node:path';

// Only these repo documents are readable. Nothing else (no index.html, js/, .env, ...).
const FIXED_DOCS = ['README.md', 'SECURITY_MIGRATION.md'];
const MIGRATIONS_DIR = 'supabase/migrations';
const MIGRATION_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}\.sql$/;
export const MAX_DOC_BYTES = 512 * 1024;

export class DocAccessError extends Error {}

/**
 * Validates a requested doc path against the allowlist. Returns the canonical relative path
 * (forward slashes) or throws. Rejects encoded/absolute/traversal/backslash paths outright.
 */
export function checkDocPath(requested: string): string {
  let p: string;
  try {
    p = decodeURIComponent(String(requested));
  } catch {
    throw new DocAccessError('文件路徑格式錯誤');
  }
  if (
    !p ||
    p.length > 200 ||
    /[\0\\:]/.test(p) ||
    p.startsWith('/') ||
    p.split('/').some(seg => seg === '' || seg === '.' || seg === '..')
  ) {
    throw new DocAccessError('不允許的文件路徑');
  }
  if (FIXED_DOCS.includes(p)) return p;
  const dir = path.posix.dirname(p);
  const base = path.posix.basename(p);
  if (dir === MIGRATIONS_DIR && MIGRATION_FILE_RE.test(base)) return p;
  throw new DocAccessError('此文件不在允許清單中（僅 README.md、SECURITY_MIGRATION.md、supabase/migrations/*.sql）');
}

async function isInside(root: string, target: string): Promise<boolean> {
  const realRoot = await fs.realpath(root);
  const realTarget = await fs.realpath(target);
  const rel = path.relative(realRoot, realTarget);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export async function readDoc(repoRoot: string, requested: string): Promise<string> {
  const rel = checkDocPath(requested);
  const abs = path.resolve(repoRoot, ...rel.split('/'));
  let stat;
  try {
    stat = await fs.lstat(abs);
  } catch {
    throw new DocAccessError(`找不到文件：${rel}`);
  }
  // No symlinks, regular files only, and must still resolve inside the repo.
  if (!stat.isFile() || stat.isSymbolicLink() || !(await isInside(repoRoot, abs))) {
    throw new DocAccessError('不允許的文件路徑');
  }
  if (stat.size > MAX_DOC_BYTES) throw new DocAccessError(`文件過大（上限 ${MAX_DOC_BYTES} bytes）`);
  return fs.readFile(abs, 'utf8');
}

/** Existing allowlisted docs, for resources/list. */
export async function listDocs(repoRoot: string): Promise<string[]> {
  const out: string[] = [];
  for (const f of FIXED_DOCS) {
    try {
      if ((await fs.lstat(path.join(repoRoot, f))).isFile()) out.push(f);
    } catch {
      /* missing */
    }
  }
  try {
    const entries = await fs.readdir(path.join(repoRoot, ...MIGRATIONS_DIR.split('/')), { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && MIGRATION_FILE_RE.test(e.name)) out.push(`${MIGRATIONS_DIR}/${e.name}`);
    }
  } catch {
    /* missing */
  }
  return out.sort();
}
