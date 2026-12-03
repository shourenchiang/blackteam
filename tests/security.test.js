'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { escapeHtml, escapeAttr, safeHttpsUrl } = require('../js/security.js');

test('escapeHtml escapes the five HTML-significant characters', () => {
  assert.equal(escapeHtml(`<img src=x onerror="alert('1')">&`), '&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;');
  assert.equal(escapeHtml('守仁 / 組長'), '守仁 / 組長');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(0), '0');
  assert.equal(escapeHtml(false), 'false');
  // already-escaped input is escaped again (no entity pass-through)
  assert.equal(escapeHtml('&lt;'), '&amp;lt;');
});

test('escapeAttr also neutralises quotes, backticks and = for attribute context', () => {
  const out = escapeAttr(`"' onmouseover=alert(1) x=\`y\``);
  assert.ok(!/["'`=<>]/.test(out), out);
  assert.equal(escapeAttr(`["a","b'c"]`), '[&quot;a&quot;,&quot;b&#39;c&quot;]');
  assert.equal(escapeAttr(null), '');
});

test('escapeAttr output round-trips through an attribute value to the original string', () => {
  const nasty = `x'); alert(1); ('"<\/script>&amp;\``;
  const decoded = escapeAttr(nasty)
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#96;/g, '`').replace(/&#61;/g, '=')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  assert.equal(decoded, nasty);
});

test('safeHttpsUrl allows normal https links', () => {
  assert.equal(safeHttpsUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(safeHttpsUrl('https://youtu.be/abc'), 'https://youtu.be/abc');
  assert.equal(safeHttpsUrl('  https://youtu.be/abc  '), 'https://youtu.be/abc', 'outer whitespace trimmed');
  assert.equal(safeHttpsUrl('HTTPS://YouTu.be/abc'), 'https://youtu.be/abc', 'scheme/host case normalised');
  assert.match(safeHttpsUrl('https://calendar.google.com/calendar/render?action=TEMPLATE&text=%5BBLACK%5D'), /^https:\/\/calendar\.google\.com\//);
});

test('safeHttpsUrl rejects dangerous or non-https URLs', () => {
  const bad = [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' javascript:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    '\u0000javascript:alert(1)',
    'javascript&#58;alert(1)',
    'javascript&colon;alert(1)',
    'https&#58;//evil.example',
    '&#104;ttps://evil.example',
    'jav&#x09;ascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'DATA:text/html;base64,PHNjcmlwdD4=',
    'vbscript:msgbox(1)',
    'blob:https://example.com/uuid',
    'file:///etc/passwd',
    'http://youtu.be/abc',
    'HTTP://youtu.be/abc',
    '//evil.example/x',
    '/relative/path',
    'youtu.be/abc',
    'https:evil.example',
    'https:/evil.example',
    'https://',
    'https:// evil.example',
    'https://user:pw@evil.example/',
    'https://evil.example/\u2028x',
    '',
    '   ',
    null,
    undefined,
    42,
    { toString: () => 'https://ok.example' },
    'https://' + 'a'.repeat(3000) + '.example'
  ];
  for (const u of bad) {
    assert.equal(safeHttpsUrl(u), '', `should reject ${JSON.stringify(String(u)).slice(0, 60)}`);
  }
});

test('safeHttpsUrl output is still escaped before use in an attribute', () => {
  const u = safeHttpsUrl(`https://example.com/?q="><img/src=x>'`);
  assert.ok(u.startsWith('https://example.com/'));
  assert.ok(!/["<>]/.test(u), 'URL parser percent-encodes quotes and angle brackets in the query');
  assert.ok(!/['"<>`=]/.test(escapeAttr(u)));
});
