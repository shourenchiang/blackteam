'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, makeFakeSupabase, flush } = require('./helpers');

const STORAGE_KEY = 'blackteam_github_v1_data';
const LEGACY_KEY = 'admin' + 'Password';
const FUTURE_YEAR = new Date().getFullYear() + 2;
const VOL = { id: 'vol_a', name: '測試義工', services: ['sat_night', 'sun_am', 'sun_pm'], roles: [] };

function futureSat() {
  // first Saturday of March, two years ahead (deadline far in the future)
  const d = new Date(FUTURE_YEAR, 2, 1);
  while (d.getDay() !== 6) d.setDate(d.getDate() + 1);
  return `${FUTURE_YEAR}-03-${String(d.getDate()).padStart(2, '0')}`;
}

function seedState(extra = {}) {
  return { [STORAGE_KEY]: JSON.stringify({ volunteers: [VOL], ...extra }) };
}

const writesTo = (client, table) => client.calls.filter(c => c.table === table && c.kind !== 'select');

test('legacy password key in cached state is stripped on load', async () => {
  const client = makeFakeSupabase();
  const app = bootApp({ supabase: client, localStorageSeed: seedState({ [LEGACY_KEY]: 'x' }) });
  await flush();
  assert.equal(app.evalIn(`Object.prototype.hasOwnProperty.call(state, '${LEGACY_KEY}')`), false);
  assert.ok(!app.store.get(STORAGE_KEY).includes(LEGACY_KEY));
});

test('anonymous visitor never pushes state; blackout becomes a pending request', async () => {
  const client = makeFakeSupabase({ isAdmin: false });
  const app = bootApp({ supabase: client, localStorageSeed: seedState() });
  await flush();
  assert.equal(app.evalIn('isAdmin'), false);

  const iso = futureSat();
  const slotKey = `sat_night_${iso}`;
  app.evalIn(`currentYear = ${FUTURE_YEAR}; currentMonth = 3;`);
  app.document.getElementById('blackoutVolunteerSelect').value = VOL.id;
  app.evalIn(`toggleBlackout('${slotKey}')`);
  await flush();

  assert.equal(writesTo(client, 'blackteam_store').length, 0, 'no write to blackteam_store');
  const ins = writesTo(client, 'blackteam_requests');
  assert.equal(ins.length, 1);
  assert.equal(ins[0].kind, 'insert');
  assert.deepEqual(
    { t: ins[0].row.request_type, v: ins[0].row.volunteer_id, s: ins[0].row.slot_key, a: ins[0].row.action },
    { t: 'blackout', v: VOL.id, s: slotKey, a: 'add' }
  );
  assert.ok(!('status' in ins[0].row), 'client does not set status');
  // Shared state unchanged, local pending marker shown
  assert.equal(app.evalIn(`JSON.stringify(state.blackouts)`), '{}');
  assert.match(app.document.getElementById('blackoutGridContainer').innerHTML, /待管理者確認/);
  assert.ok(app.toasts.some(t => t.includes('待管理者確認')));

  // Explicit saveState as anon still must not push
  app.evalIn('saveState()');
  await flush();
  assert.equal(writesTo(client, 'blackteam_store').length, 0);
});

test('blackout request is refused after the deadline', async () => {
  const client = makeFakeSupabase();
  const app = bootApp({ supabase: client, localStorageSeed: seedState() });
  await flush();
  app.evalIn(`currentYear = 2000; currentMonth = 1;`);
  app.document.getElementById('blackoutVolunteerSelect').value = VOL.id;
  app.evalIn(`toggleBlackout('sat_night_2000-01-01')`);
  await flush();
  assert.equal(writesTo(client, 'blackteam_requests').length, 0);
  assert.ok(app.toasts.some(t => t.includes('截止')));
});

test('anonymous support claim becomes a request', async () => {
  const client = makeFakeSupabase();
  const app = bootApp({ supabase: client, localStorageSeed: seedState() });
  await flush();
  const slotKey = `sun_am_${FUTURE_YEAR}-03-07`;
  app.evalIn(`currentYear = ${FUTURE_YEAR}; currentMonth = 3;`);
  app.document.getElementById('supportVolunteerSelect').value = VOL.id;
  app.evalIn(`toggleVolunteerSupport('${slotKey}', '控場')`);
  await flush();
  const ins = writesTo(client, 'blackteam_requests');
  assert.equal(ins.length, 1);
  assert.equal(ins[0].row.request_type, 'support');
  assert.equal(ins[0].row.slot_key, `${slotKey}|控場`);
  assert.equal(ins[0].row.action, 'claim');
  assert.equal(writesTo(client, 'blackteam_store').length, 0);
});

test('signed-in non-admin is signed out and gets no admin rights', async () => {
  const client = makeFakeSupabase({ isAdmin: false });
  const app = bootApp({ supabase: client, localStorageSeed: seedState() });
  await flush();
  app.document.getElementById('adminEmailInput').value = 'someone@example.com';
  app.document.getElementById('adminSecretInput').value = 'irrelevant';
  await app.evalIn('submitAdminLogin()');
  await flush();
  assert.equal(app.evalIn('isAdmin'), false);
  assert.ok(client.calls.some(c => c.kind === 'signOut'));
  app.evalIn('saveState()');
  await flush();
  assert.equal(writesTo(client, 'blackteam_store').length, 0);
});

test('admin login enables push; pushed payload has no password key; approve applies request', async () => {
  const reqId = '22222222-2222-4222-8222-222222222222';
  const slotKey = `sat_night_${futureSat()}`;
  const client = makeFakeSupabase({
    isAdmin: true,
    requests: [{ id: reqId, created_at: new Date().toISOString(), request_type: 'blackout', volunteer_id: VOL.id, slot_key: slotKey, action: 'add', note: '<img src=x onerror=alert(1)>', status: 'pending' }]
  });
  const app = bootApp({ supabase: client, localStorageSeed: seedState() });
  await flush();
  app.document.getElementById('adminEmailInput').value = 'admin@example.com';
  app.document.getElementById('adminSecretInput').value = 'irrelevant';
  await app.evalIn('submitAdminLogin()');
  await flush();
  assert.equal(app.evalIn('isAdmin'), true);
  assert.equal(app.document.getElementById('adminSecretInput').value, '', 'password field cleared');

  // pending list loaded and rendered (escaped)
  const panel = app.document.getElementById('pendingRequestsContainer').innerHTML;
  assert.match(panel, /核准/);
  assert.ok(!panel.includes('<img'), 'request fields are escaped');

  app.evalIn(`state['${LEGACY_KEY}'] = 'should-not-be-pushed'; saveState();`);
  await flush();
  const ups = writesTo(client, 'blackteam_store').filter(c => c.kind === 'upsert');
  assert.equal(ups.length, 1);
  assert.equal(ups[0].row.id, 'main');
  assert.ok(!(LEGACY_KEY in ups[0].row.payload));

  await app.evalIn(`approveRequest('${reqId}')`);
  await flush();
  const monthKey = slotKey.slice(-10, -3);
  assert.deepEqual(JSON.parse(app.evalIn(`JSON.stringify(state.blackouts['${monthKey}']['${slotKey}'])`)), [VOL.id]);
  const upd = client.calls.filter(c => c.table === 'blackteam_requests' && c.kind === 'update');
  assert.equal(upd.length, 1);
  assert.equal(upd[0].row.status, 'approved');
  assert.deepEqual(upd[0].filters, [['id', reqId], ['status', 'pending']]);
  assert.equal(app.evalIn('pendingRequests.length'), 0);
});

test('admin reject only updates request status', async () => {
  const reqId = '33333333-3333-4333-8333-333333333333';
  const client = makeFakeSupabase({
    isAdmin: true,
    initialSession: true,
    requests: [{ id: reqId, request_type: 'support', volunteer_id: VOL.id, slot_key: `sun_am_${FUTURE_YEAR}-03-07|控場`, action: 'claim', status: 'pending' }]
  });
  const app = bootApp({ supabase: client, localStorageSeed: seedState() });
  await flush(10);
  assert.equal(app.evalIn('isAdmin'), true, 'session restored on load');
  const before = writesTo(client, 'blackteam_store').length;
  await app.evalIn(`rejectRequest('${reqId}')`);
  await flush();
  assert.equal(writesTo(client, 'blackteam_store').length, before);
  const upd = client.calls.filter(c => c.table === 'blackteam_requests' && c.kind === 'update');
  assert.equal(upd[0].row.status, 'rejected');
});

test('signing out drops admin rights', async () => {
  const client = makeFakeSupabase({ isAdmin: true, initialSession: true });
  const app = bootApp({ supabase: client, localStorageSeed: seedState() });
  await flush(10);
  assert.equal(app.evalIn('isAdmin'), true);
  await app.evalIn('openAdminModal()');
  await flush();
  assert.equal(app.evalIn('isAdmin'), false);
});
