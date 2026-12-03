import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, SERVER_JS, connect, parse } from './helpers.mjs';

const READ_TOOLS = [
  'get_blackouts',
  'get_month_schedule',
  'get_rules',
  'get_volunteer_schedule',
  'list_pending_requests',
  'list_volunteers',
  'preview_auto_schedule'
];
const WRITE_TOOLS = ['approve_request', 'reject_request', 'set_assignment'];

describe('read-only server (fixture, default env)', () => {
  let s;
  before(async () => {
    s = await connect();
  });
  after(async () => {
    await s?.close();
  });

  it('lists exactly the read tools; write tools are absent', async () => {
    const { tools } = await s.client.listTools();
    const names = tools.map(t => t.name).sort();
    assert.deepEqual(names, READ_TOOLS);
    for (const w of WRITE_TOOLS) assert.ok(!names.includes(w), `${w} must not be registered`);
    for (const t of tools) assert.equal(t.annotations?.readOnlyHint, true, `${t.name} readOnlyHint`);
  });

  it('get_month_schedule returns slots, assignments, songs and special events', async () => {
    const data = parse(await s.client.callTool({ name: 'get_month_schedule', arguments: { year: 2026, month: 12 } }));
    assert.equal(data.month, '2026-12');
    assert.deepEqual(data.services.map(x => x.id), ['sat_night', 'sun_am', 'sun_pm']);
    const sat = data.services[0];
    assert.deepEqual(sat.slots.map(x => x.date), ['2026-12-05', '2026-12-12', '2026-12-19', '2026-12-26']);
    const first = sat.slots[0];
    assert.equal(first.speaker, '測試講員');
    assert.deepEqual(first.songs, [{ title: '測試詩歌', url: 'https://example.com/song' }]);
    const director = first.assignments.find(a => a.role === '導播');
    assert.deepEqual(director, { role: '導播', volunteerId: 'vol_a', volunteerName: '小明', isSupport: false });
    assert.equal(first.assignments.find(a => a.role === 'CAM2').isSupport, true);
    assert.ok(first.unfilledRoles.includes('控場'));
    const sunPm = data.services[2];
    assert.deepEqual(sunPm.roles, ['控場', '導播', 'CAM2', '靜態攝影', 'PPR']);
    assert.equal(data.specialEvents.length, 1);
    assert.equal(data.specialEvents[0].slots[0].volunteerName, '小明');
  });

  it('get_month_schedule filters by service', async () => {
    const data = parse(await s.client.callTool({ name: 'get_month_schedule', arguments: { year: 2026, month: 12, service: 'sun_pm' } }));
    assert.deepEqual(data.services.map(x => x.id), ['sun_pm']);
    assert.deepEqual(data.services[0].slots.map(x => x.date), ['2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27']);
  });

  it('get_volunteer_schedule works by name and by id', async () => {
    const byName = parse(await s.client.callTool({ name: 'get_volunteer_schedule', arguments: { volunteer: '小明', year: 2026, month: 12 } }));
    assert.equal(byName.volunteer.id, 'vol_a');
    assert.deepEqual(byName.assignments.map(a => `${a.date}/${a.role}`), ['2026-12-05/導播', '2026-12-24/導播']);
    assert.deepEqual(byName.blackouts, [{ date: '2026-12-13', service: 'sun_am', serviceName: '週日上午堂' }]);
    assert.equal(byName.volunteer.phone, undefined);

    const byId = parse(await s.client.callTool({ name: 'get_volunteer_schedule', arguments: { volunteer: 'vol_b', year: 2026, month: 12 } }));
    assert.equal(byId.volunteer.name, '小華');
    assert.equal(byId.assignments[0].isSupport, true);

    const ci = parse(await s.client.callTool({ name: 'get_volunteer_schedule', arguments: { volunteer: 'grace', year: 2026, month: 12 } }));
    assert.equal(ci.volunteer.id, 'vol_d');
  });

  it('get_volunteer_schedule reports unknown / ambiguous names as errors', async () => {
    const unknown = await s.client.callTool({ name: 'get_volunteer_schedule', arguments: { volunteer: '不存在', year: 2026, month: 12 } });
    assert.equal(unknown.isError, true);
    const amb = await s.client.callTool({ name: 'get_volunteer_schedule', arguments: { volunteer: '明', year: 2026, month: 12 } });
    assert.equal(amb.isError, true);
    assert.equal(parse(amb).candidates.length, 2);
  });

  it('list_volunteers exposes only id, name, roles, services (no contact data)', async () => {
    const data = parse(await s.client.callTool({ name: 'list_volunteers', arguments: {} }));
    assert.equal(data.count, 4);
    for (const v of data.volunteers) assert.deepEqual(Object.keys(v).sort(), ['id', 'name', 'roles', 'services']);
    assert.ok(!JSON.stringify(data).includes('0900'));
  });

  it('get_blackouts lists names per slot and the registration deadline', async () => {
    const data = parse(await s.client.callTool({ name: 'get_blackouts', arguments: { year: 2026, month: 12 } }));
    const sat = data.services.find(x => x.id === 'sat_night');
    assert.deepEqual(sat.slots.find(x => x.date === '2026-12-12').volunteers, [{ id: 'vol_b', name: '小華' }]);
    assert.equal(sat.registration.deadline, '2026-11-30 23:59');
    assert.equal(data.services.find(x => x.id === 'sun_pm').registration.enabled, false);
  });

  it('get_rules returns rules text, times and roles', async () => {
    const data = parse(await s.client.callTool({ name: 'get_rules', arguments: {} }));
    assert.match(data.rules, /40 分鐘/);
    assert.equal(data.services.length, 3);
    assert.equal(data.services[0].time.start, '19:00');
    assert.equal(data.services[0].leaders, '組長：測試甲');
  });

  it('list_pending_requests returns only pending requests with descriptions', async () => {
    const data = parse(await s.client.callTool({ name: 'list_pending_requests', arguments: {} }));
    assert.equal(data.count, 2);
    assert.equal(data.requests[0].who, 'Grace');
    assert.equal(data.requests[0].what, '劃休：12/20 週日上午堂');
    assert.equal(data.requests[1].what, '認領支援：12/13 週日下午堂 PPR');
  });

  it('preview_auto_schedule respects blackouts, roles and existing assignments, and does not write', async () => {
    const before = await fs.readFile(FIXTURE, 'utf8');
    const data = parse(await s.client.callTool({ name: 'preview_auto_schedule', arguments: { year: 2026, month: 12 } }));
    assert.ok(data.proposed.length > 0);
    // existing assignment kept
    assert.ok(!data.proposed.some(p => p.date === '2026-12-05' && p.service === 'sat_night' && p.role === '導播'));
    // blackout respected: vol_b blacked out on sat 12/12, vol_a on sun_am 12/13
    assert.ok(!data.proposed.some(p => p.date === '2026-12-12' && p.service === 'sat_night' && p.volunteerId === 'vol_b'));
    assert.ok(!data.proposed.some(p => p.date === '2026-12-13' && p.service === 'sun_am' && p.volunteerId === 'vol_a'));
    // role restriction: vol_a may only be 導播 / CAM1
    assert.ok(data.proposed.filter(p => p.volunteerId === 'vol_a').every(p => ['導播', 'CAM1'].includes(p.role)));
    // no duplicate person in the same service slot
    const seen = new Set();
    for (const p of data.proposed) {
      const k = `${p.service}_${p.date}_${p.volunteerId}`;
      assert.ok(!seen.has(k), `duplicate ${k}`);
      seen.add(k);
    }
    assert.ok(data.unfillable.length > 0);
    assert.equal(await fs.readFile(FIXTURE, 'utf8'), before);
  });

  it('rejects invalid input via zod schemas', async () => {
    for (const args of [
      { year: 2026, month: 13 },
      { year: 2026, month: 0 },
      { year: '2026', month: 1 },
      { year: 2026, month: 12, service: 'mon_am' }
    ]) {
      const r = await s.client.callTool({ name: 'get_month_schedule', arguments: args }).catch(e => ({ isError: true, thrown: e }));
      assert.equal(r.isError, true, JSON.stringify(args));
    }
    const long = await s.client
      .callTool({ name: 'get_volunteer_schedule', arguments: { volunteer: 'x'.repeat(101), year: 2026, month: 12 } })
      .catch(() => ({ isError: true }));
    assert.equal(long.isError, true);
  });

  it('resources: state is sanitized, rules readable, docs listed', async () => {
    const { resources } = await s.client.listResources();
    const uris = resources.map(r => r.uri);
    for (const u of [
      'blackteam://state',
      'blackteam://rules',
      'blackteam://docs/README.md',
      'blackteam://docs/SECURITY_MIGRATION.md',
      'blackteam://docs/supabase/migrations/20261203000000_secure_rls.sql'
    ]) {
      assert.ok(uris.includes(u), `missing resource ${u}`);
    }
    assert.ok(!uris.some(u => /index\.html|app\.js|package\.json/.test(u)));

    const state = await s.client.readResource({ uri: 'blackteam://state' });
    const text = state.contents[0].text;
    const parsed = JSON.parse(text);
    assert.equal(parsed.adminPassword, undefined);
    assert.doesNotMatch(text, /dummy-value-for-sanitize-test|dummy-nested-value/);
    assert.doesNotMatch(text, /"[^"]*(password|token)[^"]*"\s*:/i);
    assert.equal(parsed.integration.label, 'keep-me');
    assert.equal(parsed.volunteers.length, 4);

    const rules = JSON.parse((await s.client.readResource({ uri: 'blackteam://rules' })).contents[0].text);
    assert.match(rules.rules, /劃休/);
  });

  it('docs resources read allowlisted files', async () => {
    const readme = await s.client.readResource({ uri: 'blackteam://docs/README.md' });
    assert.match(readme.contents[0].text, /mcp-server/);
    const sql = await s.client.readResource({ uri: 'blackteam://docs/supabase/migrations/20261203000000_secure_rls.sql' });
    assert.match(sql.contents[0].text, /blackteam_store/);
    const sec = await s.client.readResource({ uri: 'blackteam://docs/SECURITY_MIGRATION.md' });
    assert.match(sec.contents[0].text, /RLS/);
  });

  it('docs resources reject path traversal and non-allowlisted files', async () => {
    const pkg = await fs.readFile(path.join(path.dirname(SERVER_JS), '..', '..', 'package.json'), 'utf8');
    for (const uri of [
      'blackteam://docs/..%2Fpackage.json',
      'blackteam://docs/..%2F..%2FWindows%2Fwin.ini',
      'blackteam://docs/supabase/migrations/..%2F..%2Fpackage.json',
      'blackteam://docs/supabase%2Fmigrations%2F..%2F..%2Findex.html',
      'blackteam://docs/%2E%2E/%2E%2E/etc/passwd',
      'blackteam://docs/..\\package.json',
      'blackteam://docs/supabase/migrations/..\\..\\package.json',
      'blackteam://docs/C:%5CWindows%5Cwin.ini',
      'blackteam://docs/%2Fetc%2Fpasswd',
      'blackteam://docs/index.html',
      'blackteam://docs/js/app.js',
      'blackteam://docs/package.json',
      'blackteam://docs/mcp-server/README.md',
      'blackteam://docs/supabase/migrations/notes.txt',
      'blackteam://docs/README.md%00.sql',
      'blackteam://docs/./README.md',
      'blackteam://other/README.md'
    ]) {
      let result;
      try {
        result = await s.client.readResource({ uri });
      } catch (e) {
        continue; // rejected: expected
      }
      // URL normalisation may turn a request into an allowlisted doc; it must never leak other files.
      const text = result.contents.map(c => c.text).join('');
      assert.ok(!text.includes(pkg.slice(0, 60)), `leaked package.json via ${uri}`);
      assert.ok(/^blackteam:\/\/docs\/(README\.md|SECURITY_MIGRATION\.md|supabase\/migrations\/[^/]+\.sql)$/.test(result.contents[0].uri), `unexpected read of ${uri} -> ${result.contents[0].uri}`);
    }
    await assert.rejects(() => s.client.readResource({ uri: 'blackteam://docs/..%2Fpackage.json' }));
    await assert.rejects(() => s.client.readResource({ uri: 'blackteam://docs/js/app.js' }));
  });

  it('logs go to stderr only (protocol still intact on stdout)', async () => {
    assert.match(s.stderr(), /\[blackteam-mcp\] .*mode=fixture/);
  });
});

describe('write gating', () => {
  it('ALLOW_WRITE alone does not enable write tools in fixture mode', async () => {
    const s = await connect({ BLACKTEAM_MCP_ALLOW_WRITE: '1' });
    try {
      const names = (await s.client.listTools()).tools.map(t => t.name);
      for (const w of WRITE_TOOLS) assert.ok(!names.includes(w));
    } finally {
      await s.close();
    }
  });

  it('FIXTURE_WRITE alone does not enable write tools', async () => {
    const s = await connect({ BLACKTEAM_FIXTURE_WRITE: '1' });
    try {
      const names = (await s.client.listTools()).tools.map(t => t.name);
      for (const w of WRITE_TOOLS) assert.ok(!names.includes(w));
    } finally {
      await s.close();
    }
  });
});

describe('write tools against a temporary fixture copy', () => {
  let s;
  let tmpDir;
  let file;
  const readFixture = async () => JSON.parse(await fs.readFile(file, 'utf8'));

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blackteam-mcp-'));
    file = path.join(tmpDir, 'state.json');
    await fs.copyFile(FIXTURE, file);
    s = await connect({ BLACKTEAM_FIXTURE: file, BLACKTEAM_MCP_ALLOW_WRITE: '1', BLACKTEAM_FIXTURE_WRITE: '1' });
  });
  after(async () => {
    await s?.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('registers write tools only with both flags', async () => {
    const names = (await s.client.listTools()).tools.map(t => t.name);
    for (const w of WRITE_TOOLS) assert.ok(names.includes(w));
  });

  it('set_assignment sets and clears a role and validates input', async () => {
    const ok = parse(await s.client.callTool({
      name: 'set_assignment',
      arguments: { service: 'sun_am', date: '2026-12-13', role: 'CAM1', volunteer: '小明' }
    }));
    assert.equal(ok.volunteerId, 'vol_a');
    assert.match(ok.warning, /劃休/); // vol_a is blacked out on that slot
    let doc = await readFixture();
    assert.deepEqual(doc.payload.schedules['2026-12']['sun_am_2026-12-13'].CAM1, { volId: 'vol_a', isSupport: false });
    assert.equal(doc.payload.adminPassword, undefined, 'secret keys are not written back');
    assert.equal(doc.requests.length, 3, 'wrapper preserved');

    const dup = await s.client.callTool({ name: 'set_assignment', arguments: { service: 'sun_am', date: '2026-12-13', role: '導播', volunteer: 'vol_a' } });
    assert.equal(dup.isError, true);
    const badRole = await s.client.callTool({ name: 'set_assignment', arguments: { service: 'sun_pm', date: '2026-12-13', role: 'CAM1', volunteer: 'vol_b' } });
    assert.equal(badRole.isError, true);
    const badDate = await s.client.callTool({ name: 'set_assignment', arguments: { service: 'sat_night', date: '2026-12-13', role: 'CAM1', volunteer: 'vol_b' } });
    assert.equal(badDate.isError, true);

    const cleared = parse(await s.client.callTool({ name: 'set_assignment', arguments: { service: 'sun_am', date: '2026-12-13', role: 'CAM1', volunteer: null } }));
    assert.equal(cleared.volunteerId, null);
    doc = await readFixture();
    assert.equal(doc.payload.schedules['2026-12']['sun_am_2026-12-13'].CAM1, undefined);
  });

  it('approve_request applies the request then marks it approved', async () => {
    const r = parse(await s.client.callTool({ name: 'approve_request', arguments: { requestId: '11111111-1111-4111-8111-111111111111' } }));
    assert.equal(r.result, '已核准並更新班表');
    const doc = await readFixture();
    assert.deepEqual(doc.payload.blackouts['2026-12']['sun_am_2026-12-20'], ['vol_d']);
    assert.equal(doc.requests[0].status, 'approved');
    const again = await s.client.callTool({ name: 'approve_request', arguments: { requestId: '11111111-1111-4111-8111-111111111111' } });
    assert.equal(again.isError, true);
    const pending = parse(await s.client.callTool({ name: 'list_pending_requests', arguments: {} }));
    assert.equal(pending.count, 1);
  });

  it('reject_request leaves the schedule unchanged', async () => {
    const before = (await readFixture()).payload;
    const r = parse(await s.client.callTool({ name: 'reject_request', arguments: { requestId: '22222222-2222-4222-8222-222222222222' } }));
    assert.equal(r.result, '已退回申請');
    const doc = await readFixture();
    assert.deepEqual(doc.payload, before);
    assert.equal(doc.requests[1].status, 'rejected');
    const bad = await s.client.callTool({ name: 'reject_request', arguments: { requestId: 'not-a-uuid' } }).catch(() => ({ isError: true }));
    assert.equal(bad.isError, true);
  });
});

describe('limits and configuration', () => {
  it('truncates oversized output', async () => {
    const s = await connect({ BLACKTEAM_MCP_MAX_OUTPUT_CHARS: '1000' });
    try {
      const r = await s.client.callTool({ name: 'get_month_schedule', arguments: { year: 2026, month: 12 } });
      const text = r.content[0].text;
      assert.ok(text.length < 1200);
      assert.match(text, /輸出已截斷/);
    } finally {
      await s.close();
    }
  });

  const runServer = env =>
    spawnSync(process.execPath, [SERVER_JS], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
      input: '',
      encoding: 'utf8',
      timeout: 15000
    });

  it('refuses to start without a data source', () => {
    const r = runServer({});
    assert.equal(r.status, 1);
    assert.match(r.stderr, /SUPABASE_URL/);
    assert.equal(r.stdout, '');
  });

  it('refuses a non-https SUPABASE_URL (before any network access)', () => {
    const r = runServer({ SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_ANON_KEY: 'x' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /https/);
  });
});
