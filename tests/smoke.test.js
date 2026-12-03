'use strict';
/* Serves the folder like GitHub Pages would and fetches index.html plus every local asset it references. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readIndex, localAssetRefs, startStaticServer } = require('./helpers');

test('static smoke: index.html and every referenced local asset return 200', async () => {
  const srv = await startStaticServer();
  try {
    const res = await fetch(`${srv.origin}/`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.equal(body, readIndex());

    const refs = localAssetRefs(body);
    for (const expected of ['assets/tailwind.css', 'js/security.js', 'js/app.js', 'js/frame-guard.js']) {
      assert.ok(refs.includes(expected), `index.html references ${expected}`);
    }
    assert.ok(refs.some(r => r.startsWith('vendor/supabase-js-')));
    assert.ok(refs.includes('vendor/html2canvas-1.4.1.min.js'));
    for (const ref of refs) {
      const r = await fetch(`${srv.origin}/${ref}`);
      assert.equal(r.status, 200, `${ref} → ${r.status}`);
      const len = (await r.arrayBuffer()).byteLength;
      assert.ok(len > 100, `${ref} is not empty`);
    }

    assert.equal((await fetch(`${srv.origin}/does-not-exist.js`)).status, 404, 'server sanity');
  } finally {
    await srv.close();
  }
});
