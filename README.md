# BLACK TEAM 影視團隊服事排班系統

單一靜態網頁（`index.html` + `js/` + `assets/` + `vendor/`），部署在 GitHub Pages，資料存放於 Supabase（`blackteam_store` 資料表的 `main` 這一列）。

- 安全性設定與資料庫遷移：請見 [SECURITY_MIGRATION.md](SECURITY_MIGRATION.md) 與 `supabase/migrations/`。
- 開發檢查：`npm ci && npm test`（只檢查網站本身，不包含 `mcp-server/`）。

## MCP 伺服器（`mcp-server/`）

`mcp-server/` 是給 Claude Code、Codex 等 AI 工具使用的 MCP（Model Context Protocol）伺服器，可以查詢服事表、個人班表、劃休、義工名單與服事規範。**預設唯讀**；寫入功能（核准／退回申請、設定排班）必須由管理者明確開啟並以 Supabase 管理者帳號登入。

它是獨立的 Node.js 專案，不會影響網站本身。安裝與設定方式請見 [mcp-server/README.md](mcp-server/README.md)。
