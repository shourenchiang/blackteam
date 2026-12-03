'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findSecureMigration } = require('./helpers');

const { sql: raw } = findSecureMigration();
// Strip SQL line comments so checklist text cannot satisfy / break checks.
const sql = raw.replace(/--[^\n]*/g, '');
const lower = sql.toLowerCase();

function policies() {
  const re = /create\s+policy\s+(\S+)\s+on\s+([\w.]+)\s+([\s\S]*?);/gi;
  const out = [];
  let m;
  while ((m = re.exec(sql))) {
    const body = m[3].toLowerCase();
    const cmd = (body.match(/\bfor\s+(select|insert|update|delete|all)\b/) || [, 'all'])[1];
    const rolesM = body.match(/\bto\s+([\w\s,]+?)\s+(using|with\s+check)\b/);
    const roles = rolesM ? rolesM[1].split(',').map(s => s.trim()) : ['public'];
    out.push({ name: m[1], table: m[2].toLowerCase().replace(/^public\./, ''), cmd, roles, body });
  }
  return out;
}

test('RLS is enabled on all three tables', () => {
  for (const t of ['blackteam_store', 'blackteam_admins', 'blackteam_requests']) {
    assert.match(lower, new RegExp(`alter\\s+table\\s+public\\.${t}\\s+enable\\s+row\\s+level\\s+security`), t);
  }
});

test('existing policies are dropped generically', () => {
  assert.match(lower, /from\s+pg_policies/);
  assert.match(lower, /drop\s+policy\s+if\s+exists\s+%i\s+on\s+%i\.%i/);
});

test('no anon (or public) write policy on the state table', () => {
  const ps = policies().filter(p => p.table === 'blackteam_store');
  assert.ok(ps.length >= 4);
  for (const p of ps) {
    if (p.cmd === 'select') continue;
    assert.ok(!p.roles.includes('anon') && !p.roles.includes('public'), `${p.name} must not target anon/public`);
    assert.match(p.body, /is_blackteam_admin\(\)/, `${p.name} must require admin`);
    assert.ok(!/(using|with\s+check)\s*\(\s*true\s*\)/.test(p.body), `${p.name} must not be allow-all`);
  }
  const sel = ps.find(p => p.cmd === 'select');
  assert.ok(sel && sel.roles.includes('anon'), 'schedule stays public-readable');
});

test('blackteam_admins: own-row select only, no write policies', () => {
  const ps = policies().filter(p => p.table === 'blackteam_admins');
  assert.deepEqual(ps.map(p => p.cmd), ['select']);
  assert.match(ps[0].body, /user_id\s*=\s*\(select\s+auth\.uid\(\)\)/);
  assert.ok(!/grant\s+[^;]*(insert|update|delete)[^;]*public\.blackteam_admins/i.test(sql));
});

test('blackteam_requests: anon may only insert pending; reads/updates/deletes admin-only', () => {
  const ps = policies().filter(p => p.table === 'blackteam_requests');
  for (const p of ps) {
    if (p.cmd === 'insert') {
      assert.match(p.body, /status\s*=\s*'pending'/);
    } else {
      assert.ok(!p.roles.includes('anon') && !p.roles.includes('public'), `${p.name} must not target anon`);
      assert.match(p.body, /is_blackteam_admin\(\)/);
    }
  }
  assert.ok(ps.some(p => p.cmd === 'insert'));
  assert.match(lower, /check\s*\(request_type\s+in\s*\(/);
  assert.match(lower, /char_length\(note\)\s*<=\s*500/);
});

test('is_blackteam_admin is security definer with fixed search_path', () => {
  assert.match(lower, /function\s+public\.is_blackteam_admin\(\)[\s\S]*?security\s+definer[\s\S]*?set\s+search_path\s*=\s*''/);
});

test('legacy password key is removed from stored JSON', () => {
  assert.match(sql, /payload\s*=\s*payload\s*-\s*'adminPassword'/);
});

test('no grant of write privileges on the state table to anon', () => {
  const grants = sql.match(/grant[^;]*on\s+table\s+public\.blackteam_store[^;]*;/gi) || [];
  for (const g of grants) {
    if (/\b(insert|update|delete|all)\b/i.test(g)) assert.ok(!/\banon\b/i.test(g), g);
  }
});
