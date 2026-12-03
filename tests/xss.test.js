'use strict';
/*
 * Stored-XSS regression: seed the shared state with hostile values in every field that is rendered,
 * render all views (visitor + admin), then parse the generated HTML and check every tag/attribute.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, makeFakeSupabase, flush } = require('./helpers');

const STORAGE_KEY = 'blackteam_github_v1_data';
const Y = new Date().getFullYear() + 2;
const MK = `${Y}-03`;
function firstSat() {
  const d = new Date(Y, 2, 1);
  while (d.getDay() !== 6) d.setDate(d.getDate() + 1);
  return `${MK}-${String(d.getDate()).padStart(2, '0')}`;
}
const SAT = firstSat();
const SUN = `${MK}-${String(Number(SAT.slice(-2)) + 1).padStart(2, '0')}`;

const EVIL_ID = `vol_x'); alert(1); ("\` <b>`;
const EVIL_EV_ID = `sp_'); alert(2);// "><img src=x onerror=alert(2)>`;
const EVIL = n => `"><img src=x onerror=alert(${n})><script>alert(${n})</script>'`;

const VOL = { id: EVIL_ID, name: EVIL(1), services: ['sat_night', 'sun_am', 'sun_pm'], roles: ['控場', EVIL('role')] };
const STATE = {
  rules: EVIL('rules'),
  volunteers: [VOL],
  serviceLeaders: { sat_night: EVIL('leader'), sun_am: '', sun_pm: '' },
  serviceTimes: { sat_night: { start: '19:00"><b>x</b>', end: '21:00' } },
  deadlineRules: { sat_night: { enabled: true, monthOffset: -1, day: '30"><img src=x onerror=alert(9)>', hour: EVIL('hour'), minute: 59 } },
  speakers: { [`sat_night_${SAT}`]: EVIL('speaker') },
  schedules: {
    [MK]: {
      [`sat_night_${SAT}`]: { '控場': { volId: EVIL_ID, isSupport: false }, [EVIL('rolekey')]: { volId: EVIL_ID, isSupport: false } },
      [`sun_am_${SUN}`]: { '導播': { volId: EVIL_ID, isSupport: true } }
    }
  },
  songs: {
    [`weekend_${SUN}`]: [
      { title: EVIL('song'), url: 'javascript:alert(1)' },
      { title: 'data', url: 'data:text/html,<script>alert(1)</script>' },
      { title: 'plain http', url: 'http://youtu.be/x' },
      { title: 'ok', url: 'https://youtu.be/ok' }
    ]
  },
  specialEvents: {
    [MK]: [{ id: EVIL_EV_ID, title: EVIL('evtitle'), date: SAT, timeNote: EVIL('note'), leader: EVIL('evleader'), slots: [{ role: EVIL('slotrole'), volId: EVIL_ID, isSupport: true }] }]
  }
};

const ALLOWED_TAGS = new Set(['div', 'span', 'button', 'select', 'option', 'input', 'a', 'td', 'th', 'tr', 'table', 'thead', 'tbody', 'section', 'svg', 'path', 'label', '!--']);

function decodeAttr(v) {
  return v.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#96;/g, '`').replace(/&#61;/g, '=')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** Very small tag/attribute tokenizer – sufficient because escaped text never contains a raw '<'. */
function parseTags(html) {
  const tags = [];
  const tagRe = /<(!--|\/?[a-zA-Z][\w-]*)([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(html))) {
    if (m[1].startsWith('/')) continue;
    const attrs = {};
    const attrRe = /([^\s=/"'>]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    let a;
    while ((a = attrRe.exec(m[2]))) {
      const raw = a[3] !== undefined ? a[3] : a[4] !== undefined ? a[4] : a[5];
      attrs[a[1].toLowerCase()] = raw === undefined ? '' : decodeAttr(raw);
    }
    tags.push({ name: m[1].toLowerCase(), attrs, unquoted: /=\s*[^\s"'>]/.test(m[2].replace(/"[^"]*"|'[^']*'/g, '')) });
  }
  return tags;
}

function assertSafeHtml(html, where) {
  for (const t of parseTags(html)) {
    assert.ok(ALLOWED_TAGS.has(t.name), `${where}: unexpected <${t.name}> (injected markup?)`);
    for (const [k, v] of Object.entries(t.attrs)) {
      assert.ok(!k.startsWith('on'), `${where}: inline handler ${k}= on <${t.name}>`);
      if (k === 'href' || k === 'src' || k === 'action' || k === 'formaction') {
        assert.match(v, /^https:\/\//, `${where}: ${k}="${v}" is not https`);
      }
      if (k === 'data-args') {
        assert.ok(Array.isArray(JSON.parse(v)), `${where}: data-args must be a JSON array`);
      }
    }
  }
  assert.ok(!/<script/i.test(html), `${where}: raw <script>`);
}

function allRenderedHtml(app) {
  const out = [];
  for (const [id, el] of app.elements) if (el.innerHTML) out.push([`#${id}`, el.innerHTML]);
  app.created.forEach((el, i) => { if (el.innerHTML) out.push([`created[${i}]`, el.innerHTML]); });
  return out;
}

async function boot(opts) {
  const client = makeFakeSupabase(opts);
  const app = bootApp({ supabase: client, localStorageSeed: { [STORAGE_KEY]: JSON.stringify(STATE) } });
  await flush(10);
  app.evalIn(`currentYear = ${Y}; currentMonth = 3;`);
  for (const id of ['supportVolunteerSelect', 'blackoutVolunteerSelect', 'myScheduleSelect']) {
    app.document.getElementById(id).value = EVIL_ID;
  }
  app.evalIn('renderAll()');
  return { app, client };
}

/** Find an element in rendered html with the given data-action and return its decoded attributes. */
function findAction(html, action) {
  return parseTags(html).find(t => t.attrs['data-action'] === action) || null;
}

function clickVia(app, attrs) {
  const fakeEl = { disabled: false, value: '', getAttribute: k => (k in attrs ? attrs[k] : null) };
  for (const fn of app.docListeners.click || []) fn({ target: { closest: () => fakeEl } });
}

test('visitor view: hostile state renders as inert text, links only https', async () => {
  const { app } = await boot({ isAdmin: false });
  const rendered = allRenderedHtml(app);
  assert.ok(rendered.length > 5, 'views rendered');
  for (const [where, html] of rendered) assertSafeHtml(html, where);

  const schedule = app.document.getElementById('servicesContainer').innerHTML;
  assert.ok(schedule.includes('&lt;img src=x onerror=alert(1)&gt;'), 'volunteer name shown as text');
  assert.ok(schedule.includes('https://youtu.be/ok'), 'https song link kept');
  assert.ok(!/href="(?:javascript|data|http):/i.test(schedule), 'non-https song links are not rendered as links');
  assert.ok(schedule.includes('&lt;script&gt;alert(song)'), 'song title still visible as text');
  assert.ok(app.document.getElementById('rulesDisplay').textContent.includes('<script>'), 'rules use textContent');
});

test('visitor view: data-args carry hostile ids verbatim to the handler (no code execution)', async () => {
  const { app, client } = await boot({ isAdmin: false });
  const schedule = app.document.getElementById('servicesContainer').innerHTML;
  const btn = findAction(schedule, 'toggleSpecialSlotSupport');
  assert.ok(btn, 'special-event support toggle rendered');
  assert.deepEqual(JSON.parse(btn.attrs['data-args']), [EVIL_EV_ID, 0]);
  clickVia(app, btn.attrs);
  await flush();
  const ins = client.calls.filter(c => c.table === 'blackteam_requests' && c.kind === 'insert');
  assert.equal(ins.length, 1);
  assert.equal(ins[0].row.slot_key, `${EVIL_EV_ID}|0`);
  assert.equal(ins[0].row.volunteer_id, EVIL_ID);

  // unknown / prototype action names are ignored
  assert.doesNotThrow(() => clickVia(app, { 'data-action': 'constructor' }));
  assert.doesNotThrow(() => clickVia(app, { 'data-action': 'eval', 'data-args': '["alert(1)"]' }));
});

test('my schedule: calendar links are https-only and escaped', async () => {
  const { app } = await boot({ isAdmin: false });
  const html = app.document.getElementById('myScheduleResults').innerHTML;
  assertSafeHtml(html, '#myScheduleResults');
  const links = parseTags(html).filter(t => t.name === 'a');
  for (const a of links) assert.match(a.attrs.href, /^https:\/\/calendar\.google\.com\//);
  assert.ok(findAction(html, 'downloadSingleCalendarICS'), 'Apple calendar button present');
});

test('admin view: editors, dropdowns, special events and song modal are escaped', async () => {
  const { app } = await boot({ isAdmin: true, initialSession: true });
  assert.equal(app.evalIn('isAdmin'), true);
  app.evalIn(`openSongModal('weekend_${SUN}', ${JSON.stringify(EVIL('label'))})`);
  app.evalIn(`openSpecialEventModal(${JSON.stringify(EVIL_EV_ID)})`);
  app.evalIn('openLineReminderModal()');
  const rendered = allRenderedHtml(app);
  for (const [where, html] of rendered) assertSafeHtml(html, where);

  const schedule = app.document.getElementById('servicesContainer').innerHTML;
  const songBtn = findAction(schedule, 'openSongModal');
  assert.ok(songBtn, 'song edit button rendered');
  const edit = findAction(schedule, 'openSpecialEventModal');
  assert.deepEqual(JSON.parse(edit.attrs['data-args']), [EVIL_EV_ID]);
  const assign = parseTags(schedule).find(t => t.attrs['data-change'] === 'assignSlot');
  assert.ok(assign, 'admin assign dropdown rendered');
  const opt = parseTags(schedule).find(t => t.name === 'option' && t.attrs.value === EVIL_ID);
  assert.ok(opt, 'option value round-trips the hostile id exactly');

  const manage = app.document.getElementById('volunteerListContainer').innerHTML;
  assert.deepEqual(JSON.parse(findAction(manage, 'deleteVolunteer').attrs['data-args']), [EVIL_ID]);
  // Song editor rows keep the raw (unsafe) URL only as an input value, never as a link
  const songRows = app.created.map(e => e.innerHTML).join('\n');
  assert.ok(songRows.includes('value="javascript:alert(1)"'));
  assert.ok(!/<a\b/.test(songRows));
});

test('admin view: pending requests with hostile fields are escaped', async () => {
  const reqId = '44444444-4444-4444-8444-444444444444';
  const { app } = await boot({
    isAdmin: true,
    initialSession: true,
    requests: [{ id: reqId, request_type: 'support', volunteer_id: 'nobody', slot_key: `sun_am_${SUN}|${EVIL('req')}`, action: 'claim', note: EVIL('note'), status: 'pending', created_at: new Date().toISOString() }]
  });
  const html = app.document.getElementById('pendingRequestsContainer').innerHTML;
  assertSafeHtml(html, '#pendingRequestsContainer');
  assert.deepEqual(JSON.parse(findAction(html, 'approveRequest').attrs['data-args']), [reqId]);
});

test('custom Supabase config from localStorage is only honoured for the CSP-allowed project', async () => {
  const seed = url => ({ blackteam_supabase_cfg: JSON.stringify({ url, key: 'k' }) });
  let createdWith = null;
  const run = cfgSeed => {
    const app = bootApp({ supabase: makeFakeSupabase(), localStorageSeed: cfgSeed });
    return app.evalIn('JSON.stringify(getActiveSupabaseConfig())');
  };
  const embedded = JSON.parse(run({})).url;
  assert.match(embedded, /^https:\/\/[a-z0-9]+\.supabase\.co$/);
  createdWith = JSON.parse(run(seed('https://other-project.supabase.co')));
  assert.equal(createdWith.url, embedded, 'foreign project ignored (would be blocked by CSP connect-src)');
  assert.notEqual(createdWith.key, 'k');
  createdWith = JSON.parse(run(seed('javascript:alert(1)')));
  assert.equal(createdWith.url, embedded);
  createdWith = JSON.parse(run(seed(embedded)));
  assert.deepEqual(createdWith, { url: embedded, key: 'k' }, 'same project with another key is allowed');
});
