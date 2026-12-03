'use strict';
/*
 * Real-browser check under the production CSP, using playwright-core with a locally installed
 * Chromium-based browser (Edge or Chrome – no browser download). Skips if none can be launched.
 *
 * Network safety: every request is intercepted. Supabase REST calls are answered with a mock,
 * fonts are stubbed, and Chromium's host resolver maps every external host to "not found", so the
 * realtime websocket (which page.route cannot intercept) can never reach the live project.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startStaticServer } = require('./helpers');

let chromium = null;
try {
  ({ chromium } = require('playwright-core'));
} catch (e) { /* not installed */ }

const SB_HOST = 'gmyltkwhcxxdhhlcbwyj.supabase.co';
const YEAR = new Date().getFullYear();
const MONTH = new Date().getMonth() + 1;
const MK = `${YEAR}-${String(MONTH).padStart(2, '0')}`;

function firstWeekendIso() {
  const d = new Date(YEAR, MONTH - 1, 1);
  while (d.getDay() !== 6) d.setDate(d.getDate() + 1);
  const sat = `${MK}-${String(d.getDate()).padStart(2, '0')}`;
  d.setDate(d.getDate() + 1);
  const sun = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { sat, sun };
}
const { sat: SAT, sun: SUN } = firstWeekendIso();

const HOSTILE_ID = `v1'); window.__pwned=1; ('`;
const PAYLOAD = {
  volunteers: [
    { id: HOSTILE_ID, name: '<img src=x onerror="window.__pwned=1">小明', services: ['sat_night', 'sun_am', 'sun_pm'], roles: [] },
    { id: 'v2', name: '小華', services: ['sat_night', 'sun_am'], roles: [] }
  ],
  schedules: { [MK]: { [`sat_night_${SAT}`]: { '控場': { volId: HOSTILE_ID, isSupport: false }, '導播': { volId: 'v2', isSupport: true } } } },
  speakers: { [`sat_night_${SAT}`]: '"><svg onload="window.__pwned=1">' },
  songs: { [`weekend_${SUN}`]: [{ title: 'evil link', url: 'javascript:window.__pwned=1' }, { title: '恩典之路', url: 'https://youtu.be/abc' }] },
  specialEvents: { [MK]: [{ id: `sp'"><b>`, title: '<b>特別</b>', date: SAT, timeNote: '', leader: '', slots: [{ role: '<i>攝影</i>', volId: '', isSupport: false }] }] }
};

async function launch() {
  if (!chromium) return { reason: 'playwright-core not installed' };
  const args = [`--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`];
  const errors = [];
  for (const channel of ['msedge', 'chrome']) {
    try {
      return { browser: await chromium.launch({ channel, headless: true, args }), channel };
    } catch (e) {
      errors.push(`${channel}: ${String(e.message).split('\n')[0]}`);
    }
  }
  return { reason: `no local Edge/Chrome could be launched (${errors.join('; ')})` };
}

test('browser: page renders under CSP with Supabase mocked; tabs, delegation, export work; no XSS', { timeout: 90000 }, async t => {
  const { browser, channel, reason } = await launch();
  if (!browser) return t.skip(reason);
  t.diagnostic(`browser channel: ${channel}`);
  const srv = await startStaticServer();
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const dialogs = [];
  const sbRequests = [];
  const escaped = [];
  const websockets = [];

  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => pageErrors.push(String(e)));
  page.on('dialog', d => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  page.on('websocket', ws => websockets.push(ws.url()));

  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => {
      window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });

  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === srv.origin) return route.continue();
    if (url.host === SB_HOST) {
      sbRequests.push(`${req.method()} ${url.pathname}${url.search}`);
      if (url.pathname === '/rest/v1/blackteam_store' && req.method() === 'GET') {
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ payload: PAYLOAD }) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '[]' });
    }
    if (url.host === 'fonts.googleapis.com') return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    escaped.push(req.url());
    return route.fulfill({ status: 404, body: '' });
  });

  try {
    await page.goto(`${srv.origin}/index.html`, { waitUntil: 'load' });
    // Wait until the mocked cloud state has been pulled and rendered.
    await page.waitForFunction(() => document.querySelector('#servicesContainer section') && document.body.innerText.includes('小華'), null, { timeout: 15000 });

    // Built Tailwind CSS applied
    const styles = await page.evaluate(() => ({
      bodyBg: getComputedStyle(document.body).backgroundColor,
      navPos: getComputedStyle(document.querySelector('nav')).position,
      blackoutHidden: getComputedStyle(document.getElementById('tab-blackout')).display
    }));
    assert.deepEqual(styles, { bodyBg: 'rgb(9, 9, 11)', navPos: 'fixed', blackoutHidden: 'none' });

    // Tabs via delegated click handlers
    for (const tab of ['blackout', 'my_schedule', 'manage', 'schedule']) {
      await page.click(`#nav-${tab}`);
      assert.equal(await page.isVisible(`#tab-${tab}`), true, `tab ${tab} visible`);
      for (const other of ['schedule', 'blackout', 'my_schedule', 'manage'].filter(x => x !== tab)) {
        assert.equal(await page.isVisible(`#tab-${other}`), false, `tab ${other} hidden when ${tab} active`);
      }
    }

    // change delegation: choose a volunteer in the blackout tab
    await page.click('#nav-blackout');
    await page.selectOption('#blackoutVolunteerSelect', 'v2');
    await page.waitForSelector('#blackoutGridContainer button');
    // change delegation: my schedule with the hostile id shows calendar actions
    await page.click('#nav-my_schedule');
    await page.selectOption('#myScheduleSelect', HOSTILE_ID);
    await page.waitForSelector('#myScheduleResults [data-action="downloadSingleCalendarICS"]');
    const gcal = await page.getAttribute('#myScheduleResults a', 'href');
    assert.match(gcal, /^https:\/\/calendar\.google\.com\//);
    await page.click('#nav-schedule');

    // Support claim identity + filter bar (dynamic data-action buttons)
    await page.selectOption('#supportVolunteerSelect', 'v2');
    await page.click('#flt-special');
    assert.ok(await page.isVisible('text=特別'), 'special event tab renders');
    await page.click('#flt-all');

    // Enter-key delegation in the admin login modal (no sign-in is attempted)
    await page.click('#adminLoginBtn');
    await page.waitForSelector('#adminModal:not(.hidden)');
    await page.fill('#adminEmailInput', 'x@example.com');
    await page.press('#adminEmailInput', 'Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'adminSecretInput');
    await page.press('#adminSecretInput', 'Enter');
    assert.match(await page.textContent('#adminLoginError'), /請輸入 Email 與密碼/);
    await page.click('#adminModal [data-action="closeAdminModal"]');

    // XSS: hostile data rendered as text only
    const xss = await page.evaluate(() => ({
      pwned: !!window.__pwned,
      injectedImgs: document.querySelectorAll('img[src="x"]').length,
      injectedSvgs: document.querySelectorAll('svg[onload]').length,
      jsLinks: [...document.querySelectorAll('a[href]')].filter(a => !/^https:/.test(a.href)).map(a => a.href),
      inlineHandlers: [...document.querySelectorAll('*')].flatMap(el => [...el.attributes].filter(a => /^on/i.test(a.name)).map(a => `${el.tagName}.${a.name}`)),
      songLinkOk: !!document.querySelector('a[href="https://youtu.be/abc"]')
    }));
    assert.deepEqual(xss, { pwned: false, injectedImgs: 0, injectedSvgs: 0, jsLinks: [], inlineHandlers: [], songLinkOk: true });
    assert.ok((await page.textContent('#servicesContainer')).includes('<img src=x onerror="window.__pwned=1">小明'), 'name shown literally');

    // html2canvas export under CSP (admin-only button; the function itself is global)
    await page.evaluate(() => exportScheduleImage('all'));
    await page.waitForSelector('#imagePreviewModal:not(.hidden)', { timeout: 20000 });
    const img = await page.evaluate(async () => {
      const src = document.getElementById('exportedPreviewImg').src;
      const blob = await (await fetch(src)).blob(); // same as "存到相簿" share path (connect-src data:)
      return { prefix: src.slice(0, 22), size: blob.size };
    });
    assert.equal(img.prefix, 'data:image/png;base64,');
    assert.ok(img.size > 10000, `exported image has content (${img.size} bytes)`);

    // Supabase realtime: websocket to the project is allowed by CSP (it then fails to resolve, by design)
    await page.waitForFunction(() => true, null, { timeout: 100 });
    for (let i = 0; i < 30 && !websockets.some(u => u.startsWith(`wss://${SB_HOST}/realtime/`)); i++) await page.waitForTimeout(100);
    assert.ok(websockets.some(u => u.startsWith(`wss://${SB_HOST}/realtime/`)), `realtime websocket attempted: ${websockets.join(', ')}`);

    const csp = await page.evaluate(() => window.__csp);
    assert.deepEqual(csp, [], 'no CSP violations');
    assert.deepEqual(pageErrors, [], 'no uncaught page errors');
    const unexpected = consoleErrors.filter(m => !m.includes(`WebSocket connection to 'wss://${SB_HOST}/realtime/`));
    assert.deepEqual(unexpected, [], 'no console errors (besides the intentionally unreachable realtime socket)');
    assert.deepEqual(dialogs, []);
    assert.deepEqual(escaped, [], 'no unexpected external requests');
    assert.ok(sbRequests.some(r => r.startsWith('GET /rest/v1/blackteam_store')), 'state pulled from (mocked) Supabase');
    assert.ok(!sbRequests.some(r => /^(POST|PATCH|PUT|DELETE) \/rest\/v1\/blackteam_store/.test(r)), 'visitor never writes the store');
  } finally {
    await context.close();
    await browser.close();
    await srv.close();
  }
});

test('browser: cross-origin framing is blocked by js/frame-guard.js', { timeout: 60000 }, async t => {
  const { browser, reason } = await launch();
  if (!browser) return t.skip(reason);
  const srv = await startStaticServer();
  // The "attacker" page is a second loopback server on another port, i.e. a different origin.
  // (A mocked public host would trip the browser's local-network-access check before the guard runs.)
  const http = require('node:http');
  const evil = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><iframe id="f" src="${srv.origin}/index.html" width="800" height="600"></iframe>`);
  });
  await new Promise(r => evil.listen(0, '127.0.0.1', r));
  const attacker = `http://127.0.0.1:${evil.address().port}/`;
  const context = await browser.newContext();
  const page = await context.newPage();
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === srv.origin || url.href === attacker) return route.continue();
    return route.fulfill({ status: 404, body: '' });
  });
  try {
    await page.goto(attacker, { waitUntil: 'load' }).catch(() => {});
    await page.waitForTimeout(1500);
    if (page.url().startsWith(srv.origin)) {
      t.diagnostic('frame guard navigated the top window to the app');
      return;
    }
    const frame = page.frames().find(f => f.url().startsWith(srv.origin));
    assert.ok(frame, 'app frame loaded');
    const display = await frame.evaluate(() => document.documentElement.style.display);
    assert.equal(display, 'none', 'framed app is hidden');
  } finally {
    await context.close();
    await browser.close();
    await srv.close();
    await new Promise(r => evil.close(r));
  }
});
