'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { ROOT, readIndex, readApp, bootApp } = require('./helpers');
const vendor = require('../scripts/vendor.js');

const html = readIndex();
const app = readApp();
const head = html.slice(0, html.indexOf('</head>'));

function cspDirectives() {
  const m = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html);
  assert.ok(m, 'CSP meta tag present');
  const map = {};
  for (const part of m[1].split(';').map(s => s.trim()).filter(Boolean)) {
    const [name, ...values] = part.split(/\s+/);
    map[name.toLowerCase()] = values;
  }
  return map;
}

function scriptTags(src) {
  const out = [];
  const re = /<script\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(src))) {
    const s = /\bsrc="([^"]*)"/.exec(m[1]);
    const i = /\bintegrity="([^"]*)"/.exec(m[1]);
    out.push({ attrs: m[1], src: s ? s[1] : null, integrity: i ? i[1] : null });
  }
  return out;
}

test('Tailwind Play CDN is gone; prebuilt CSS is linked', () => {
  assert.ok(!html.includes('cdn.tailwindcss.com'), 'no cdn.tailwindcss.com');
  assert.ok(!/tailwind\.config\s*=/.test(html), 'no inline tailwind.config');
  assert.match(head, /<link rel="stylesheet" href="assets\/tailwind\.css"/);
  const css = fs.readFileSync(path.join(ROOT, 'assets', 'tailwind.css'), 'utf8');
  assert.ok(css.length > 5000, 'built css is not empty');
  assert.ok(css.includes('.sticky-col') && css.includes('screenshot-mode'), 'custom styles included');
});

test('every external or vendor <script> has an integrity attribute; no third-party script hosts', () => {
  const tags = scriptTags(html);
  assert.ok(tags.length >= 4);
  for (const t of tags) {
    assert.ok(t.src, `inline <script> found: ${t.attrs}`);
    const external = /^(?:[a-z]+:)?\/\//i.test(t.src);
    assert.ok(!external, `external script ${t.src} – self-host it under vendor/`);
    if (external || t.src.startsWith('vendor/')) {
      assert.match(t.integrity || '', /^sha384-[A-Za-z0-9+/]{64}$/, `${t.src} needs a sha384 integrity attribute`);
    } else {
      assert.match(t.src, /^js\/[\w-]+\.js$/, `unexpected script ${t.src}`);
    }
  }
  assert.ok(tags.some(t => /^vendor\/supabase-js-\d+\.\d+\.\d+\.umd\.js$/.test(t.src)), 'supabase-js is exact-version pinned');
  assert.ok(tags.some(t => t.src === 'vendor/html2canvas-1.4.1.min.js'), 'html2canvas 1.4.1 self-hosted');
});

test('SRI hashes match the vendor files (and node_modules copies when installed)', () => {
  assert.deepEqual(vendor.check(), []);
  for (const t of vendor.vendorScriptTags(html)) {
    const buf = fs.readFileSync(path.join(ROOT, t.src));
    assert.equal(t.integrity, vendor.sri(buf), t.src);
  }
});

test('CSP meta is strict and comes before any script or stylesheet', () => {
  const metaIdx = head.search(/<meta\s+http-equiv="Content-Security-Policy"/i);
  const firstRes = head.search(/<script\b|<link\b[^>]*stylesheet/i);
  assert.ok(metaIdx > -1 && metaIdx < firstRes, 'CSP meta must precede scripts/styles');

  const d = cspDirectives();
  assert.deepEqual(d['default-src'], ["'self'"]);
  assert.deepEqual(d['script-src'], ["'self'"], "script-src must be exactly 'self' (no unsafe-inline / unsafe-eval)");
  assert.deepEqual(d['object-src'], ["'none'"]);
  assert.deepEqual(d['base-uri'], ["'self'"]);
  assert.deepEqual(d['form-action'], ["'self'"]);
  assert.deepEqual(d['font-src'], ['https://fonts.gstatic.com']);
  assert.ok(d['style-src'].includes("'self'") && d['style-src'].includes('https://fonts.googleapis.com'));
  for (const v of ["'self'", 'data:', 'blob:']) assert.ok(d['img-src'].includes(v), `img-src ${v}`);

  const sbUrl = /const EMBEDDED_SB_URL = '([^']+)'/.exec(app)[1];
  const host = new URL(sbUrl).host;
  assert.ok(d['connect-src'].includes(`https://${host}`), 'connect-src allows the Supabase REST/Auth origin');
  assert.ok(d['connect-src'].includes(`wss://${host}`), 'connect-src allows Supabase realtime websocket');
  assert.ok(d['connect-src'].includes('data:'), 'connect-src allows data: (fetch of exported image for sharing)');
  assert.ok(!Object.values(d).flat().some(v => v === '*' || v === "'unsafe-eval'"), 'no wildcards / unsafe-eval');
  assert.ok(!('frame-ancestors' in d), 'frame-ancestors is ignored in <meta>; handled by js/frame-guard.js');
  assert.match(head, /<script src="js\/frame-guard\.js"><\/script>/);
});

test('no inline event handlers or javascript: URLs in markup or JS templates', () => {
  for (const [name, src] of [['index.html', html], ['js/app.js', app]]) {
    const handlers = src.match(/<[^>]*\son[a-z]+\s*=\s*["'][^>]*>/gi) || [];
    assert.deepEqual(handlers, [], `${name} has inline on* handlers`);
    assert.ok(!/javascript:/i.test(src.replace(/\/\/.*$/gm, '')), `${name} contains javascript:`);
  }
  assert.ok(!/\bonclick\b|\bonchange\b|\boninput\b|\bonkeydown\b/.test(html));
});

test('every data-action / data-change / data-input / data-enter name is in the delegation allow-list', () => {
  const instance = bootApp();
  const lists = {
    'data-action': [...instance.evalIn('Object.keys(CLICK_ACTIONS)'), ...instance.evalIn('Object.keys(ELEMENT_ACTIONS)')],
    'data-change': instance.evalIn('Object.keys(CHANGE_ACTIONS)'),
    'data-input': instance.evalIn('Object.keys(INPUT_ACTIONS)'),
    'data-enter': instance.evalIn('Object.keys(ENTER_ACTIONS)')
  };
  let seen = 0;
  for (const [attr, allowed] of Object.entries(lists)) {
    const re = new RegExp(`${attr}="([^"$]+)"`, 'g');
    for (const src of [html, app]) {
      let m;
      while ((m = re.exec(src))) {
        seen++;
        assert.ok(allowed.includes(m[1]), `${attr}="${m[1]}" has no handler`);
        assert.equal(instance.evalIn(`typeof ${m[1]}`), 'function');
      }
    }
  }
  assert.ok(seen > 60, `expected many delegated handlers, saw ${seen}`);
});

test('all JS files parse', () => {
  const files = [
    ...fs.readdirSync(path.join(ROOT, 'js')).map(f => path.join('js', f)),
    ...fs.readdirSync(path.join(ROOT, 'scripts')).map(f => path.join('scripts', f)),
    ...fs.readdirSync(path.join(ROOT, 'vendor')).map(f => path.join('vendor', f)),
    'tailwind.config.js'
  ].filter(f => f.endsWith('.js'));
  assert.ok(files.length >= 6);
  for (const f of files) {
    const code = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/^#!.*/, '');
    assert.doesNotThrow(() => new vm.Script(code, { filename: f }), `${f} must parse`);
  }
});

test('vendor/ and assets/tailwind.css are stored byte-for-byte by git (SRI-safe)', () => {
  const ga = fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8');
  assert.match(ga, /^vendor\/\*\* -text$/m);
  assert.match(ga, /^assets\/tailwind\.css -text$/m);
});

test('committed assets/tailwind.css is up to date with index.html and js/ (npm run build:css)', t => {
  const cli = path.join(ROOT, 'node_modules', 'tailwindcss', 'lib', 'cli.js');
  if (!fs.existsSync(cli)) return t.skip('tailwindcss not installed (run npm ci)');
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bt-css-')), 'tailwind.css');
  const r = spawnSync(process.execPath, [cli, '-c', 'tailwind.config.js', '-i', 'src/tailwind.input.css', '-o', out, '--minify'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(out, 'utf8'), fs.readFileSync(path.join(ROOT, 'assets', 'tailwind.css'), 'utf8'), 'run: npm run build:css');
});
