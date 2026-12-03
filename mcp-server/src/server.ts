import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  SERVICE_IDS,
  applyRequestToState,
  describeRequest,
  getBlackouts,
  getMonthSchedule,
  getRules,
  getVolunteerSchedule,
  previewAutoSchedule,
  publicVolunteer,
  resolveVolunteer,
  sanitize,
  setAssignment,
  type AppState
} from './domain.js';
import { listDocs, readDoc } from './docs.js';
import { log } from './log.js';
import type { Store } from './store.js';

export const SERVER_NAME = 'blackteam';
export const SERVER_VERSION = '0.1.0';
export const READ_TOOLS = [
  'get_month_schedule',
  'get_volunteer_schedule',
  'list_volunteers',
  'get_blackouts',
  'get_rules',
  'list_pending_requests',
  'preview_auto_schedule'
] as const;
export const WRITE_TOOLS = ['approve_request', 'reject_request', 'set_assignment'] as const;

export interface ServerOptions {
  store: Store;
  repoRoot: string;
  maxOutputChars: number;
  /** Register approve_request / reject_request / set_assignment. Decided by index.ts. */
  enableWriteTools: boolean;
}

// ----- input schemas (zod) -----
const year = z.number().int().min(2000).max(2100).describe('西元年，例如 2026');
const month = z.number().int().min(1).max(12).describe('月份 1-12');
const service = z.enum(SERVICE_IDS).describe('場次：sat_night=週六晚堂、sun_am=週日上午堂、sun_pm=週日下午堂');
const volunteerQuery = z.string().trim().min(1).max(100).describe('義工姓名或 ID（vol_...）');
const requestId = z.string().uuid().describe('blackteam_requests 的 id（UUID）');
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('聚會日期 YYYY-MM-DD');

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…[輸出已截斷：共 ${text.length} 字元，上限 ${max}。請縮小查詢範圍（例如指定 service）]`;
}

export function createBlackteamServer(opts: ServerOptions): McpServer {
  const { store, repoRoot, maxOutputChars } = opts;
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'BLACK TEAM 影視團隊服事排班資料（週六晚堂、週日上午堂、週日下午堂）。預設唯讀。' +
        '義工可用姓名或 ID 查詢；日期格式 YYYY-MM-DD。寫入工具只有在管理者明確開啟時才會出現。'
    }
  );

  const json = (value: unknown): CallToolResult => ({
    content: [{ type: 'text', text: truncate(JSON.stringify(value, null, 2), maxOutputChars) }]
  });
  const fail = (message: string, extra?: Record<string, unknown>): CallToolResult => ({
    isError: true,
    content: [{ type: 'text', text: truncate(JSON.stringify({ error: message, ...extra }, null, 2), maxOutputChars) }]
  });
  // Uniform error handling: log details to stderr, return a short message to the client.
  const run = <A>(name: string, fn: (args: A) => Promise<CallToolResult>) => async (args: A) => {
    try {
      return await fn(args);
    } catch (e) {
      log(`tool ${name} failed:`, e);
      return fail(e instanceof Error ? e.message : '發生未知錯誤');
    }
  };
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  // ------------------------------------------------------------------ read tools
  server.registerTool(
    'get_month_schedule',
    {
      title: '查詢月服事表',
      description: '取得指定月份的服事表：每場次日期、各崗位排班、講員、敬拜歌單，以及當月特別聚會（未指定 service 時）。',
      inputSchema: { year, month, service: service.optional() },
      annotations: readOnly
    },
    run('get_month_schedule', async ({ year, month, service }) =>
      json(getMonthSchedule(await store.readState(), year, month, service))
    )
  );

  server.registerTool(
    'get_volunteer_schedule',
    {
      title: '查詢個人服事',
      description: '依義工姓名或 ID 查詢該月所有服事（含支援、特別聚會）與劃休日期，相當於網站的「與我有關」。',
      inputSchema: { volunteer: volunteerQuery, year, month },
      annotations: readOnly
    },
    run('get_volunteer_schedule', async ({ volunteer, year, month }) => {
      const state = await store.readState();
      const r = resolveVolunteer(state, volunteer);
      if (!r.ok) return fail(r.error, r.candidates ? { candidates: r.candidates } : undefined);
      return json(getVolunteerSchedule(state, r.volunteer, year, month));
    })
  );

  server.registerTool(
    'list_volunteers',
    {
      title: '義工名單',
      description: '列出義工 ID、姓名、可擔任崗位與可服事場次（不含任何聯絡資料）。',
      inputSchema: {},
      annotations: readOnly
    },
    run('list_volunteers', async () => {
      const state = await store.readState();
      const volunteers = state.volunteers.filter(v => v && typeof v.id === 'string').map(publicVolunteer);
      return json({ count: volunteers.length, volunteers });
    })
  );

  server.registerTool(
    'get_blackouts',
    {
      title: '查詢劃休',
      description: '取得指定月份每一場次已登記劃休（無法服事）的義工，以及各場次劃休截止時間。',
      inputSchema: { year, month },
      annotations: readOnly
    },
    run('get_blackouts', async ({ year, month }) => json(getBlackouts(await store.readState(), year, month)))
  );

  server.registerTool(
    'get_rules',
    {
      title: '服事規範與設定',
      description: '取得團隊服事規範文字、各場次時間、負責同工、崗位清單與劃休截止規則。',
      inputSchema: {},
      annotations: readOnly
    },
    run('get_rules', async () => json(getRules(await store.readState())))
  );

  server.registerTool(
    'list_pending_requests',
    {
      title: '待確認申請（管理者）',
      description: '列出義工送出、待管理者確認的劃休／支援申請。需要以管理者帳號登入（Supabase Auth）。',
      inputSchema: {},
      annotations: readOnly
    },
    run('list_pending_requests', async () => {
      if (!store.isAdmin) {
        return fail('需要管理者登入：請設定 BLACKTEAM_ADMIN_EMAIL 與 BLACKTEAM_ADMIN_PASSWORD（帳號須在 blackteam_admins 名單中）');
      }
      const [state, requests] = await Promise.all([store.readState(), store.listPendingRequests()]);
      return json({
        count: requests.length,
        requests: requests.map(r => ({
          id: r.id,
          createdAt: r.created_at ?? null,
          type: r.request_type,
          action: r.action,
          volunteerId: r.volunteer_id,
          slotKey: r.slot_key,
          ...describeRequest(state, r)
        }))
      });
    })
  );

  server.registerTool(
    'preview_auto_schedule',
    {
      title: '智慧排班預覽',
      description: '模擬網站「智慧排班」：只填補空缺崗位、避開劃休與同場重複，依當月服事次數平均分配。僅預覽，不會寫入。',
      inputSchema: { year, month },
      annotations: readOnly
    },
    run('preview_auto_schedule', async ({ year, month }) =>
      json(previewAutoSchedule(await store.readState(), year, month))
    )
  );

  // ------------------------------------------------------------------ write tools
  if (opts.enableWriteTools) {
    const writeAnn = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
    const ensureWritable = (): CallToolResult | null =>
      store.canWrite && store.isAdmin ? null : fail('目前沒有寫入權限');

    server.registerTool(
      'approve_request',
      {
        title: '核准申請',
        description: '核准一筆待確認申請：先把劃休／支援寫入班表，成功後再把申請標記為已核准（與網站流程相同）。',
        inputSchema: { requestId },
        annotations: writeAnn
      },
      run('approve_request', async ({ requestId }) => {
        const denied = ensureWritable();
        if (denied) return denied;
        const req = await store.getRequest(requestId);
        if (!req) return fail('找不到此申請');
        if ((req.status ?? 'pending') !== 'pending') return fail(`此申請已處理（${req.status}）`);
        const res = await store.updateState(s => applyRequestToState(s, req));
        if (!res.ok) return fail(`無法核准：${res.error}（可選擇退回）`);
        const ok = await store.setRequestStatus(requestId, 'approved');
        log(`approve_request ${requestId}: state updated, status ${ok ? 'approved' : 'NOT updated'}`);
        const summary = describeRequest(await store.readState(), req);
        return ok
          ? json({ result: '已核准並更新班表', ...summary })
          : fail('班表已更新，但申請狀態更新失敗', summary);
      })
    );

    server.registerTool(
      'reject_request',
      {
        title: '退回申請',
        description: '退回一筆待確認申請（班表不變）。',
        inputSchema: { requestId },
        annotations: { ...writeAnn, destructiveHint: false }
      },
      run('reject_request', async ({ requestId }) => {
        const denied = ensureWritable();
        if (denied) return denied;
        const ok = await store.setRequestStatus(requestId, 'rejected');
        log(`reject_request ${requestId}: ${ok ? 'rejected' : 'not found / not pending'}`);
        return ok ? json({ result: '已退回申請', requestId }) : fail('找不到待確認的此申請（可能已處理）');
      })
    );

    server.registerTool(
      'set_assignment',
      {
        title: '設定排班',
        description:
          '設定或清除某場次某崗位的排班。volunteer 給姓名或 ID；給 null 代表清除該崗位。' +
          '同一場不可重複排同一人；若該義工已劃休會照常寫入但回傳警告。',
        inputSchema: {
          service,
          date: isoDate,
          role: z.string().trim().min(1).max(50).describe('崗位名稱，例如 導播、CAM1'),
          volunteer: volunteerQuery.nullable(),
          isSupport: z.boolean().default(false).describe('是否標示為支援')
        },
        annotations: writeAnn
      },
      run('set_assignment', async ({ service, date, role, volunteer, isSupport }) => {
        const denied = ensureWritable();
        if (denied) return denied;
        let volunteerId: string | null = null;
        let warning: string | undefined;
        if (volunteer !== null) {
          const current = await store.readState();
          const r = resolveVolunteer(current, volunteer);
          if (!r.ok) return fail(r.error, r.candidates ? { candidates: r.candidates } : undefined);
          volunteerId = r.volunteer.id;
          const mKey = date.slice(0, 7);
          if ((current.blackouts[mKey]?.[`${service}_${date}`] || []).includes(volunteerId)) {
            warning = `${r.volunteer.name} 已登記此場次劃休`;
          }
        }
        const res = await store.updateState((s: AppState) => setAssignment(s, { service, date, role, volunteerId, isSupport }));
        if (!res.ok) return fail(res.error);
        log(`set_assignment ${service}_${date} ${role} -> ${volunteerId ?? '(cleared)'}`);
        return json({ result: volunteerId ? '已更新排班' : '已清除該崗位', service, date, role, volunteerId, ...(warning ? { warning } : {}) });
      })
    );
  }

  // ------------------------------------------------------------------ resources
  server.registerResource(
    'state',
    'blackteam://state',
    {
      title: '完整資料（已去除敏感欄位）',
      description: '整份排班資料 JSON；任何名稱像密碼／token／金鑰的欄位都會被移除。',
      mimeType: 'application/json'
    },
    async uri => ({
      contents: [{ uri: uri.href, mimeType: 'application/json', text: truncate(JSON.stringify(sanitize(await store.readState()), null, 2), maxOutputChars) }]
    })
  );

  server.registerResource(
    'rules',
    'blackteam://rules',
    { title: '服事規範', description: '服事規範、場次時間、負責同工、崗位與劃休截止規則。', mimeType: 'application/json' },
    async uri => ({
      contents: [{ uri: uri.href, mimeType: 'application/json', text: truncate(JSON.stringify(getRules(await store.readState()), null, 2), maxOutputChars) }]
    })
  );

  server.registerResource(
    'docs',
    new ResourceTemplate('blackteam://docs/{+path}', {
      list: async () => ({
        resources: (await listDocs(repoRoot)).map(p => ({
          uri: `blackteam://docs/${p}`,
          name: p,
          mimeType: p.endsWith('.sql') ? 'application/sql' : 'text/markdown'
        }))
      })
    }),
    {
      title: '專案文件（唯讀）',
      description: '僅限 README.md、SECURITY_MIGRATION.md、supabase/migrations/*.sql。'
    },
    async (uri, variables) => {
      const p = Array.isArray(variables.path) ? variables.path.join('/') : String(variables.path ?? '');
      const text = await readDoc(repoRoot, p);
      return {
        contents: [{ uri: uri.href, mimeType: p.endsWith('.sql') ? 'application/sql' : 'text/markdown', text: truncate(text, maxOutputChars) }]
      };
    }
  );

  log(`server ready: mode=${store.mode}, admin=${store.isAdmin}, writeTools=${opts.enableWriteTools}`);
  return server;
}
