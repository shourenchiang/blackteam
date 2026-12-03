# BLACK TEAM MCP 伺服器

讓 Claude Code、Codex 等支援 MCP（Model Context Protocol）的 AI 工具，可以直接查詢 BLACK TEAM 服事排班資料，例如：

- 「12 月週六晚堂誰當導播？」
- 「小明這個月有哪些服事？」
- 「下個月哪些場次還有空缺？幫我預覽智慧排班。」
- 「列出待確認的劃休申請。」（管理者）

伺服器讀取的是網站同一份資料（Supabase `blackteam_store` 資料表的 `main` 這一列），**預設唯讀**，不會影響網站本身（`index.html`、`js/` 等完全沒有修改）。

- 使用官方 SDK `@modelcontextprotocol/sdk`、stdio 傳輸、TypeScript、zod 驗證輸入。
- stdout 只用於 MCP 協定，所有紀錄都輸出到 stderr。

---

## 安裝與建置

需要 Node.js 20 以上。

```bash
cd mcp-server
npm install
npm run build      # 產生 dist/index.js
npm test           # 建置並以範例資料測試（不會連線 Supabase）
```

## 環境變數

| 變數 | 說明 |
| --- | --- |
| `SUPABASE_URL` | Supabase 專案網址（必須是 `https://`）。 |
| `SUPABASE_ANON_KEY` | Supabase 公開金鑰（publishable / anon key）。 |
| `BLACKTEAM_FIXTURE` | 改用本機 JSON 檔（離線、測試用）。設定後會忽略 `SUPABASE_*`，完全不連線。 |
| `BLACKTEAM_MCP_ALLOW_WRITE` | 設為 `1` 才會考慮開啟寫入工具（還需要下列管理者登入）。 |
| `BLACKTEAM_ADMIN_EMAIL` / `BLACKTEAM_ADMIN_PASSWORD` | Supabase Auth 管理者帳號，用於讀取待確認申請與寫入。 |
| `BLACKTEAM_FIXTURE_WRITE` | 僅限測試：搭配 `BLACKTEAM_MCP_ALLOW_WRITE=1` 時，允許寫回 `BLACKTEAM_FIXTURE` 指定的檔案。 |
| `BLACKTEAM_MCP_MAX_OUTPUT_CHARS` | 單次輸出上限（預設 100000 字元，範圍 1000～1000000），超過會截斷。 |
| `BLACKTEAM_REPO_ROOT` | 文件資源的根目錄（預設為本資料夾的上一層，也就是 repo 根目錄）。 |

**公開金鑰哪裡找？** 伺服器內沒有寫死任何金鑰。可以直接使用網站已公開的值：`js/app.js` 開頭的 `EMBEDDED_SB_URL` 與 `EMBEDDED_SB_KEY`（也可在 Supabase 後台 **Project Settings → API Keys** 取得 publishable key）。這組金鑰本來就公開在網站上，權限由 RLS 控制：只能讀取服事表、新增「待確認」申請。

> ⚠️ **絕對不要**使用 `service_role` / secret key。這會繞過 RLS，讓 AI 工具擁有整個資料庫的完整權限。

`BLACKTEAM_FIXTURE` 的檔案格式可以是網站的整份資料 JSON，或是 `{ "payload": <整份資料>, "requests": [<申請資料>] }`（範例：`test/fixtures/state.json`）。

---

## 工具（Tools）

### 唯讀工具（預設提供）

| 工具 | 參數 | 說明 |
| --- | --- | --- |
| `get_month_schedule` | `year`, `month`, `service?` | 月服事表：各場次日期、崗位排班、講員、歌單、空缺崗位；未指定 `service` 時含特別聚會。 |
| `get_volunteer_schedule` | `volunteer`（姓名或 ID）, `year`, `month` | 個人當月服事（含支援、特別聚會）與劃休，相當於「與我有關」。 |
| `list_volunteers` | — | 義工 ID、姓名、崗位、可服事場次（**不含**任何聯絡資料）。 |
| `get_blackouts` | `year`, `month` | 各場次已劃休的義工與劃休截止時間。 |
| `get_rules` | — | 服事規範、場次時間、負責同工、崗位、截止規則。 |
| `list_pending_requests` | — | 待確認的劃休／支援申請。**需要管理者登入**，否則回傳錯誤。 |
| `preview_auto_schedule` | `year`, `month` | 模擬「智慧排班」，只填空缺、不寫入。網站在同分時會隨機挑人，預覽則依名單順序，實際結果可能不同。 |

場次代號：`sat_night`＝週六晚堂、`sun_am`＝週日上午堂、`sun_pm`＝週日下午堂。

### 寫入工具（預設**不提供**）

| 工具 | 說明 |
| --- | --- |
| `approve_request` | 核准申請：先更新班表，成功後才把申請標記為已核准（與網站流程相同）。 |
| `reject_request` | 退回申請，班表不變。 |
| `set_assignment` | 設定或清除某場次某崗位的排班（`volunteer: null` 代表清除）。 |

## 資源（Resources）

| URI | 內容 |
| --- | --- |
| `blackteam://state` | 整份資料 JSON。名稱像密碼、token、金鑰的欄位（任何層級）都會被移除。 |
| `blackteam://rules` | 服事規範與設定（同 `get_rules`）。 |
| `blackteam://docs/{path}` | 唯讀專案文件，**只限** `README.md`、`SECURITY_MIGRATION.md`、`supabase/migrations/*.sql`。 |

---

## 權限模型

1. **預設唯讀**：沒有設定任何寫入相關變數時，只會註冊唯讀工具。
2. **寫入工具只在以下條件全部成立時才會註冊**：
   - `BLACKTEAM_MCP_ALLOW_WRITE=1`，且
   - 以 `BLACKTEAM_ADMIN_EMAIL` / `BLACKTEAM_ADMIN_PASSWORD` 成功登入 Supabase Auth，且
   - 該帳號在 `blackteam_admins` 名單中（以 `is_blackteam_admin()` 檢查）。
   任一條件不成立就以唯讀模式啟動，原因會寫在 stderr。
3. **所有寫入都經過 Supabase**，使用登入者的 session（公開金鑰＋使用者 token），因此由資料庫的 RLS 決定能否寫入；伺服器本身沒有任何繞過權限的方式。
4. **避免覆蓋別人的修改**：網站是整份資料一起寫回，所以伺服器寫入時會比對 `updated_at`，若期間有人儲存過就重新讀取再套用（最多 3 次），不會直接蓋掉。
5. **範例資料（fixture）模式**不會連線，寫入工具預設不提供；只有同時設定 `BLACKTEAM_MCP_ALLOW_WRITE=1` 與 `BLACKTEAM_FIXTURE_WRITE=1`（測試用）才會寫回該 JSON 檔。
6. **其他限制**：所有輸入以 zod 驗證（年份、月份、場次、UUID、長度…）；輸出有大小上限；沒有任意檔案讀取或 SQL 執行的工具；文件資源採白名單並阻擋 `..`、絕對路徑、反斜線、編碼繞過與符號連結。

**建議**：替 MCP 另外建立一個專用的 Supabase 管理者帳號（步驟同 `SECURITY_MIGRATION.md` 第 2、3 節），需要時可單獨從 `blackteam_admins` 移除，不影響其他管理者。平常使用唯讀模式即可。

---

## 設定範例

以下 `/path/to/blackteam` 請換成實際的 repo 路徑（Windows 例如 `C:/Users/you/code/blackteam`），並先執行過 `npm run build`。

### Claude Code

用指令新增（唯讀）：

```bash
claude mcp add blackteam \
  -e SUPABASE_URL=https://<project>.supabase.co \
  -e SUPABASE_ANON_KEY=<publishable key> \
  -- node /path/to/blackteam/mcp-server/dist/index.js
```

加上 `--scope project` 會寫進 repo 根目錄的 `.mcp.json`，方便團隊共用。也可以直接建立 `.mcp.json`：

```json
{
  "mcpServers": {
    "blackteam": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/blackteam/mcp-server/dist/index.js"],
      "env": {
        "SUPABASE_URL": "${SUPABASE_URL}",
        "SUPABASE_ANON_KEY": "${SUPABASE_ANON_KEY}"
      }
    }
  }
}
```

`.mcp.json` 支援 `${變數}` 展開，值從啟動 Claude Code 的環境讀取。**管理者帳密不要寫進 `.mcp.json` 或提交到 Git**；需要寫入時，請在自己的環境變數設定，或只用 local scope（預設）新增：

```bash
claude mcp add blackteam-admin \
  -e SUPABASE_URL=https://<project>.supabase.co \
  -e SUPABASE_ANON_KEY=<publishable key> \
  -e BLACKTEAM_MCP_ALLOW_WRITE=1 \
  -e BLACKTEAM_ADMIN_EMAIL=<管理者 Email> \
  -e BLACKTEAM_ADMIN_PASSWORD=<管理者密碼> \
  -- node /path/to/blackteam/mcp-server/dist/index.js
```

離線試用（不連線）：

```bash
claude mcp add blackteam-demo \
  -e BLACKTEAM_FIXTURE=/path/to/blackteam/mcp-server/test/fixtures/state.json \
  -- node /path/to/blackteam/mcp-server/dist/index.js
```

新增後可用 `claude mcp list` 確認狀態，在對話中輸入 `/mcp` 查看工具。

### Codex

編輯 `~/.codex/config.toml`：

```toml
[mcp_servers.blackteam]
command = "node"
args = ["/path/to/blackteam/mcp-server/dist/index.js"]

[mcp_servers.blackteam.env]
SUPABASE_URL = "https://<project>.supabase.co"
SUPABASE_ANON_KEY = "<publishable key>"
# 需要寫入時才加上（請確認此檔案只有自己能讀取）：
# BLACKTEAM_MCP_ALLOW_WRITE = "1"
# BLACKTEAM_ADMIN_EMAIL = "<管理者 Email>"
# BLACKTEAM_ADMIN_PASSWORD = "<管理者密碼>"
```

也可以用指令新增：`codex mcp add blackteam --env SUPABASE_URL=... --env SUPABASE_ANON_KEY=... -- node /path/to/blackteam/mcp-server/dist/index.js`。

---

## 開發

- 原始碼：`src/`（`domain.ts` 為排班規則，與 `js/app.js` 的 `ROLES`、`SERVICE_ROLES`、`applyRequestToState`、`autoScheduleMonth` 對應；網站規則變更時請一併更新）。
- 測試：`test/`。`server.test.mjs` 以 SDK 的 `Client` + `StdioClientTransport` 啟動建置後的伺服器，對範例資料測試所有工具、資源與路徑穿越防護；`supabase-store.test.mjs` 以假的 `fetch` 測試 Supabase 讀寫流程。測試**不會**連線任何 Supabase 專案。
- 根目錄的 `npm test` 只測網站，不包含本資料夾。
