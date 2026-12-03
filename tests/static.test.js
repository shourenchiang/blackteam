'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readIndex, readApp, readFrontendSource, extractInlineScripts } = require('./helpers');

const html = readIndex();
const app = readApp();
const src = readFrontendSource();

test('index.html has no inline scripts (moved to js/ for CSP script-src \'self\')', () => {
  assert.deepEqual(extractInlineScripts(html), []);
});

test('no admin password stored or compared in the frontend', () => {
  assert.ok(!src.includes('adminPassword'), 'frontend must not mention adminPassword');
  assert.ok(!src.includes('state.adminPassword'), 'no state.adminPassword');
  assert.ok(!/changeAdminPassword|newAdminPasswordInput|adminPasswordInput/.test(src), 'old password UI must be gone');
  // No comparison of an input value against something password-like.
  assert.ok(!/===?\s*state\.\w*pass/i.test(src), 'no browser-side comparison against state.*pass*');
  assert.ok(!/\bpass(word|wd|code)?\s*[:=]\s*['"`][^'"`\s]+['"`]/i.test(src), 'no password literal assignment');
  // DEFAULT_STATE must not carry any password-ish key.
  const m = app.match(/const DEFAULT_STATE = \{([\s\S]*?)\n\};/);
  assert.ok(m, 'DEFAULT_STATE found');
  assert.ok(!/pass/i.test(m[1]), 'DEFAULT_STATE has no password key');
});

test('admin auth uses Supabase Auth and the admin check', () => {
  assert.ok(app.includes('auth.signInWithPassword'), 'signInWithPassword used');
  assert.ok(app.includes('auth.signOut'), 'signOut used');
  assert.ok(app.includes('onAuthStateChange'), 'session restored via onAuthStateChange');
  assert.ok(app.includes("rpc('is_blackteam_admin')"), 'admin check via is_blackteam_admin RPC');
});

test('in-app SQL helper no longer hands out an allow-all policy', () => {
  assert.ok(!/using\s*\(\s*true\s*\)\s*with\s+check\s*\(\s*true\s*\)/i.test(src));
});

test('pushStateToSupabase is gated on isAdmin', () => {
  const fn = app.match(/async function pushStateToSupabase\(\) \{([\s\S]*?)\n\}/);
  assert.ok(fn, 'pushStateToSupabase found');
  assert.match(fn[1], /!isAdmin/);
});
