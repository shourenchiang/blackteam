// Exercises the Supabase code path with an in-process fake `fetch`: no network, no real project.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { SupabaseStore } from '../dist/store.js';
import { createBlackteamServer } from '../dist/server.js';
import { FIXTURE, REPO_ROOT, parse } from './helpers.mjs';

const FAKE_URL = 'https://fake-project.supabase.test';
const USER_ID = '99999999-9999-4999-8999-999999999999';
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const FAKE_JWT = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: USER_ID, role: 'authenticated', exp: 4102444800 })}.sig`;

function fakeSupabase({ admin = true, conflicts = 0 } = {}) {
  const fixture = JSON.parse(FIXTURE_TEXT);
  let payload = fixture.payload;
  let updatedAt = '2026-12-01T00:00:00.000000+00:00';
  const requests = fixture.requests.map(r => ({ ...r }));
  let conflictsLeft = conflicts;
  const calls = [];
  const reply = (status, body, headers = {}) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers }
    });

  async function fakeFetch(input, init = {}) {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const method = req.method;
    const text = method === 'GET' || method === 'HEAD' ? '' : await req.text();
    const body = text ? JSON.parse(text) : undefined;
    calls.push({ method, path: url.pathname, query: url.searchParams, body, headers: req.headers });
    assert.equal(url.origin, FAKE_URL, 'only the fake project may be contacted');

    if (url.pathname === '/auth/v1/token') {
      assert.equal(body.password, 'fake-test-password');
      return reply(200, {
        access_token: FAKE_JWT,
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: 4102444800,
        refresh_token: 'fake-refresh',
        user: { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'admin@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }
      });
    }
    if (url.pathname === '/auth/v1/logout') return reply(204);
    if (url.pathname === '/rest/v1/rpc/is_blackteam_admin') return reply(200, admin);

    if (url.pathname === '/rest/v1/blackteam_store') {
      assert.equal(url.searchParams.get('id'), 'eq.main');
      if (method === 'GET') return reply(200, { payload, updated_at: updatedAt });
      if (method === 'PATCH') {
        assert.equal(url.searchParams.get('updated_at'), `eq.${updatedAt}`, 'optimistic concurrency filter');
        if (conflictsLeft > 0) {
          conflictsLeft--;
          updatedAt = '2026-12-02T00:00:00.000000+00:00'; // someone else saved meanwhile
          return reply(200, []);
        }
        payload = body.payload;
        updatedAt = body.updated_at;
        return reply(200, [{ id: 'main' }]);
      }
    }
    if (url.pathname === '/rest/v1/blackteam_requests') {
      if (method === 'GET') {
        const id = url.searchParams.get('id');
        if (id) {
          const row = requests.find(r => `eq.${r.id}` === id) ?? null;
          return reply(200, row);
        }
        return reply(200, requests.filter(r => r.status === 'pending'));
      }
      if (method === 'PATCH') {
        const row = requests.find(r => `eq.${r.id}` === url.searchParams.get('id'));
        assert.equal(url.searchParams.get('status'), 'eq.pending');
        if (!row || row.status !== 'pending') return reply(200, []);
        Object.assign(row, body);
        return reply(200, [{ id: row.id }]);
      }
    }
    return reply(404, { message: `unexpected ${method} ${url.pathname}` });
  }
  return { fakeFetch, calls, state: () => payload, requests };
}

const FIXTURE_TEXT = await fs.readFile(FIXTURE, 'utf8');

async function connectInMemory(store, enableWriteTools) {
  const server = createBlackteamServer({ store, repoRoot: REPO_ROOT, maxOutputChars: 100000, enableWriteTools });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientT);
  return client;
}

describe('SupabaseStore (fake fetch)', () => {
  it('anonymous: reads state, refuses admin data and writes', async () => {
    const sb = fakeSupabase();
    const store = new SupabaseStore(FAKE_URL, 'fake-anon-key', sb.fakeFetch);
    assert.equal(store.isAdmin, false);
    const client = await connectInMemory(store, false);
    const sched = parse(await client.callTool({ name: 'get_month_schedule', arguments: { year: 2026, month: 12 } }));
    assert.equal(sched.services[0].slots[0].assignments.find(a => a.role === '導播').volunteerName, '小明');
    const pending = await client.callTool({ name: 'list_pending_requests', arguments: {} });
    assert.equal(pending.isError, true);
    assert.match(pending.content[0].text, /管理者登入/);
    assert.ok(!sb.calls.some(c => c.path === '/rest/v1/blackteam_requests'), 'no request-table access without admin');
    assert.deepEqual(await store.updateState(() => ''), { ok: false, error: '需要管理者登入才能寫入' });
    assert.ok(sb.calls.every(c => c.method === 'GET'));
    assert.equal(sb.calls[0].headers.get('apikey'), 'fake-anon-key');
    await client.close();
  });

  it('non-admin account is signed out and stays read-only', async () => {
    const sb = fakeSupabase({ admin: false });
    const store = new SupabaseStore(FAKE_URL, 'fake-anon-key', sb.fakeFetch);
    assert.equal(await store.signInAdmin('admin@example.test', 'fake-test-password'), false);
    assert.equal(store.isAdmin, false);
    assert.equal(store.canWrite, false);
    assert.ok(sb.calls.some(c => c.path === '/auth/v1/logout'));
  });

  it('admin: approve_request writes state with concurrency check, then marks approved', async () => {
    const sb = fakeSupabase({ conflicts: 1 });
    const store = new SupabaseStore(FAKE_URL, 'fake-anon-key', sb.fakeFetch);
    assert.equal(await store.signInAdmin('admin@example.test', 'fake-test-password'), true);
    const client = await connectInMemory(store, true);
    const tools = (await client.listTools()).tools.map(t => t.name);
    assert.ok(tools.includes('approve_request'));

    const pending = parse(await client.callTool({ name: 'list_pending_requests', arguments: {} }));
    assert.equal(pending.count, 2);

    const r = parse(await client.callTool({ name: 'approve_request', arguments: { requestId: '11111111-1111-4111-8111-111111111111' } }));
    assert.equal(r.result, '已核准並更新班表');
    assert.deepEqual(sb.state().blackouts['2026-12']['sun_am_2026-12-20'], ['vol_d']);
    assert.equal(sb.state().adminPassword, undefined, 'legacy secret key never written back');
    const patches = sb.calls.filter(c => c.method === 'PATCH' && c.path === '/rest/v1/blackteam_store');
    assert.equal(patches.length, 2, 'retried once after a concurrent change');
    assert.match(patches[1].headers.get('authorization'), /^Bearer /);
    assert.notEqual(patches[1].headers.get('authorization'), 'Bearer fake-anon-key', 'writes use the user session');
    const req = sb.requests.find(x => x.id === '11111111-1111-4111-8111-111111111111');
    assert.equal(req.status, 'approved');
    assert.equal(req.reviewed_by, USER_ID);
    // State write happens before the status update (same order as the website)
    const iState = sb.calls.indexOf(patches[1]);
    const iReq = sb.calls.findIndex(c => c.method === 'PATCH' && c.path === '/rest/v1/blackteam_requests');
    assert.ok(iState < iReq);

    const rej = parse(await client.callTool({ name: 'reject_request', arguments: { requestId: '22222222-2222-4222-8222-222222222222' } }));
    assert.equal(rej.result, '已退回申請');
    const again = await client.callTool({ name: 'reject_request', arguments: { requestId: '22222222-2222-4222-8222-222222222222' } });
    assert.equal(again.isError, true);

    await client.close();
    await store.close();
  });
});
