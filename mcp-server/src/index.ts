#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { guardStdout, log } from './log.js';
import { createBlackteamServer } from './server.js';
import { FixtureStore, SupabaseStore, type Store } from './store.js';

async function main(): Promise<void> {
  guardStdout();
  const config = loadConfig();

  let store: Store;
  let enableWriteTools = false;

  if (config.mode === 'fixture') {
    // Fixture writes need BOTH flags; otherwise the fixture is strictly read-only.
    const writable = config.allowWrite && config.fixtureWrite;
    store = new FixtureStore(config.fixturePath, writable);
    enableWriteTools = writable;
    if (config.allowWrite && !config.fixtureWrite) {
      log('fixture 模式：未設定 BLACKTEAM_FIXTURE_WRITE=1，不提供寫入工具');
    }
    log(`fixture 模式：${config.fixturePath}`);
  } else {
    const sb = new SupabaseStore(config.supabaseUrl, config.supabaseAnonKey);
    store = sb;
    if (config.adminEmail && config.adminPassword) {
      const ok = await sb.signInAdmin(config.adminEmail, config.adminPassword);
      log(ok ? '已以管理者身分登入 Supabase' : '管理者登入失敗或無權限，以唯讀模式執行');
    }
    enableWriteTools = config.allowWrite && sb.isAdmin;
    if (config.allowWrite && !sb.isAdmin) {
      log('BLACKTEAM_MCP_ALLOW_WRITE=1 但沒有有效的管理者登入，不提供寫入工具');
    }
  }

  const server = createBlackteamServer({
    store,
    repoRoot: config.repoRoot,
    maxOutputChars: config.maxOutputChars,
    enableWriteTools
  });

  const transport = new StdioServerTransport();
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await store.close();
    await server.close().catch(() => {});
    process.exit(0);
  };
  transport.onclose = () => void shutdown();
  process.stdin.on('end', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await server.connect(transport);
}

main().catch(err => {
  log('啟動失敗：', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
