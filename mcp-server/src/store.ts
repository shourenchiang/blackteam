import { promises as fs } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { normalizeState, sanitize, type AppState, type VolunteerRequest } from './domain.js';
import { log } from './log.js';

// Same table / row names as js/app.js and supabase/migrations/*_secure_rls.sql
export const STATE_TABLE = 'blackteam_store';
export const STATE_ROW_ID = 'main';
export const REQUESTS_TABLE = 'blackteam_requests';
const REQUEST_COLUMNS = 'id, created_at, request_type, volunteer_id, slot_key, action, note, status';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Mutator = (state: AppState) => string; // returns '' on success or an error message
export type WriteResult = { ok: true } | { ok: false; error: string };

export interface Store {
  readonly mode: 'fixture' | 'supabase';
  /** Signed in as a Supabase Auth user listed in blackteam_admins (fixture: always true, local data). */
  readonly isAdmin: boolean;
  /** Whether this store is able to persist changes at all. */
  readonly canWrite: boolean;
  readState(): Promise<AppState>;
  /** Reads the latest state, applies the mutator and writes the whole state back. */
  updateState(mutate: Mutator): Promise<WriteResult>;
  listPendingRequests(): Promise<VolunteerRequest[]>;
  getRequest(id: string): Promise<VolunteerRequest | null>;
  /** Moves a *pending* request to approved/rejected. Returns false if nothing was updated. */
  setRequestStatus(id: string, status: 'approved' | 'rejected'): Promise<boolean>;
  close(): Promise<void>;
}

function cleanRequests(rows: unknown): VolunteerRequest[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter(
    (r): r is VolunteerRequest =>
      !!r && typeof r === 'object' && UUID_RE.test(String((r as VolunteerRequest).id))
  );
}

// ---------------------------------------------------------------------------
// Fixture store: a local JSON file. Either a bare state object, or
// { "payload": <state>, "requests": [<blackteam_requests rows>] }.
// ---------------------------------------------------------------------------
export class FixtureStore implements Store {
  readonly mode = 'fixture' as const;
  readonly isAdmin = true;
  constructor(private readonly file: string, readonly canWrite: boolean) {}

  private async load(): Promise<{ wrapped: boolean; payload: unknown; requests: unknown[]; raw: Record<string, unknown> }> {
    const text = await fs.readFile(this.file, 'utf8');
    const raw = JSON.parse(text.replace(/^﻿/, '')) as Record<string, unknown>;
    if (raw && typeof raw === 'object' && raw.payload && typeof raw.payload === 'object') {
      return { wrapped: true, payload: raw.payload, requests: Array.isArray(raw.requests) ? raw.requests : [], raw };
    }
    return { wrapped: false, payload: raw, requests: [], raw };
  }

  private async save(doc: unknown): Promise<void> {
    if (!this.canWrite) throw new Error('fixture is read-only');
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    await fs.rename(tmp, this.file);
  }

  async readState(): Promise<AppState> {
    return normalizeState((await this.load()).payload);
  }

  async updateState(mutate: Mutator): Promise<WriteResult> {
    if (!this.canWrite) return { ok: false, error: '範例資料（fixture）模式預設不允許寫入' };
    const doc = await this.load();
    const state = normalizeState(doc.payload);
    const err = mutate(state);
    if (err) return { ok: false, error: err };
    const payload = sanitize(state);
    await this.save(doc.wrapped ? { ...doc.raw, payload } : payload);
    return { ok: true };
  }

  async listPendingRequests(): Promise<VolunteerRequest[]> {
    return cleanRequests((await this.load()).requests).filter(r => (r.status ?? 'pending') === 'pending');
  }

  async getRequest(id: string): Promise<VolunteerRequest | null> {
    return cleanRequests((await this.load()).requests).find(r => r.id === id) ?? null;
  }

  async setRequestStatus(id: string, status: 'approved' | 'rejected'): Promise<boolean> {
    if (!this.canWrite) return false;
    const doc = await this.load();
    if (!doc.wrapped) return false;
    const row = doc.requests.find(r => r && typeof r === 'object' && (r as VolunteerRequest).id === id) as
      | (VolunteerRequest & { reviewed_at?: string })
      | undefined;
    if (!row || (row.status ?? 'pending') !== 'pending') return false;
    row.status = status;
    row.reviewed_at = new Date().toISOString();
    await this.save({ ...doc.raw, requests: doc.requests });
    return true;
  }

  async close(): Promise<void> {}
}

// ---------------------------------------------------------------------------
// Supabase store: same table/row as the website. Permissions are enforced by
// RLS (public read; writes and request review only for blackteam_admins).
// ---------------------------------------------------------------------------
export class SupabaseStore implements Store {
  readonly mode = 'supabase' as const;
  private client: SupabaseClient;
  private userId: string | null = null;
  private admin = false;

  /** `fetchImpl` is only for tests (offline fake); production uses the global fetch. */
  constructor(url: string, anonKey: string, fetchImpl?: typeof fetch) {
    this.client = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: !fetchImpl, detectSessionInUrl: false },
      ...(fetchImpl ? { global: { fetch: fetchImpl } } : {})
    });
  }

  get isAdmin(): boolean {
    return this.admin;
  }

  get canWrite(): boolean {
    return this.admin;
  }

  /** Signs in with Supabase Auth and checks public.is_blackteam_admin(). Never logs the password. */
  async signInAdmin(email: string, password: string): Promise<boolean> {
    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (error || !data?.session) {
      log('管理者登入失敗：', error?.message ?? 'no session');
      return false;
    }
    this.userId = data.session.user.id;
    const { data: isAdmin, error: rpcError } = await this.client.rpc('is_blackteam_admin');
    if (rpcError || isAdmin !== true) {
      log('此帳號沒有管理者權限（不在 blackteam_admins 名單中），以唯讀模式執行');
      await this.client.auth.signOut();
      this.userId = null;
      return false;
    }
    this.admin = true;
    return true;
  }

  private async fetchRow(): Promise<{ payload: unknown; updated_at: string | null }> {
    const { data, error } = await this.client
      .from(STATE_TABLE)
      .select('payload, updated_at')
      .eq('id', STATE_ROW_ID)
      .single();
    if (error) throw new Error(`讀取 ${STATE_TABLE} 失敗：${error.message}`);
    return data as { payload: unknown; updated_at: string | null };
  }

  async readState(): Promise<AppState> {
    return normalizeState((await this.fetchRow()).payload);
  }

  async updateState(mutate: Mutator): Promise<WriteResult> {
    if (!this.admin) return { ok: false, error: '需要管理者登入才能寫入' };
    // Optimistic concurrency: only overwrite the row if nobody saved in between
    // (the site writes the whole state, so a blind write could drop someone's edits).
    for (let attempt = 0; attempt < 3; attempt++) {
      const row = await this.fetchRow();
      const state = normalizeState(row.payload);
      const err = mutate(state);
      if (err) return { ok: false, error: err };
      const payload = sanitize(state);
      let q = this.client
        .from(STATE_TABLE)
        .update({ payload, updated_at: new Date().toISOString() })
        .eq('id', STATE_ROW_ID);
      q = row.updated_at === null ? q.is('updated_at', null) : q.eq('updated_at', row.updated_at);
      const { data, error } = await q.select('id');
      if (error) return { ok: false, error: `寫入失敗（RLS 或網路錯誤）：${error.message}` };
      if (Array.isArray(data) && data.length > 0) return { ok: true };
      log('state changed concurrently, retrying');
    }
    return { ok: false, error: '資料同時被其他人修改，請稍後再試' };
  }

  async listPendingRequests(): Promise<VolunteerRequest[]> {
    const { data, error } = await this.client
      .from(REQUESTS_TABLE)
      .select(REQUEST_COLUMNS)
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(200);
    if (error) throw new Error(`讀取待確認申請失敗：${error.message}`);
    return cleanRequests(data);
  }

  async getRequest(id: string): Promise<VolunteerRequest | null> {
    const { data, error } = await this.client.from(REQUESTS_TABLE).select(REQUEST_COLUMNS).eq('id', id).maybeSingle();
    if (error) throw new Error(`讀取申請失敗：${error.message}`);
    return cleanRequests(data ? [data] : [])[0] ?? null;
  }

  async setRequestStatus(id: string, status: 'approved' | 'rejected'): Promise<boolean> {
    const { data, error } = await this.client
      .from(REQUESTS_TABLE)
      .update({ status, reviewed_at: new Date().toISOString(), reviewed_by: this.userId })
      .eq('id', id)
      .eq('status', 'pending')
      .select('id');
    if (error) throw new Error(`更新申請狀態失敗：${error.message}`);
    return Array.isArray(data) && data.length > 0;
  }

  async close(): Promise<void> {
    try {
      this.client.auth.stopAutoRefresh();
      if (this.userId) await this.client.auth.signOut();
    } catch {
      /* ignore */
    }
  }
}
