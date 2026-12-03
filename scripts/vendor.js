#!/usr/bin/env node
/*
 * Self-hosted third-party scripts with Subresource Integrity.
 *
 *   npm run vendor         copy the pinned dist files from node_modules into vendor/ and
 *                          rewrite the <script src="vendor/..." integrity="sha384-..."> tags in index.html
 *   npm run vendor:check   verify vendor files match node_modules (if installed) and the integrity attributes
 *
 * Versions are pinned (exact) in package.json devDependencies. To upgrade:
 *   npm install --save-dev --save-exact @supabase/supabase-js@X.Y.Z && npm run vendor
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const INDEX = path.join(ROOT, 'index.html');
const VENDOR_DIR = path.join(ROOT, 'vendor');

const VENDORS = [
  { pkg: '@supabase/supabase-js', dist: 'dist/umd/supabase.js', prefix: 'supabase-js-', suffix: '.umd.js' },
  { pkg: 'html2canvas', dist: 'dist/html2canvas.min.js', prefix: 'html2canvas-', suffix: '.min.js' }
];

function sri(buf) {
  return 'sha384-' + crypto.createHash('sha384').update(buf).digest('base64');
}

function pkgDir(pkg) {
  return path.join(ROOT, 'node_modules', ...pkg.split('/'));
}

function installedVersion(pkg) {
  const p = path.join(pkgDir(pkg), 'package.json');
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')).version : null;
}

function pinnedVersion(pkg) {
  const pj = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return (pj.devDependencies || {})[pkg] || null;
}

/** Returns [{ src, integrity, tag }] for every <script src="vendor/..."> in the html. */
function vendorScriptTags(html) {
  const out = [];
  const re = /<script\b[^>]*\bsrc="(vendor\/[^"]+)"[^>]*>/g;
  let m;
  while ((m = re.exec(html))) {
    const integ = /\bintegrity="([^"]*)"/.exec(m[0]);
    out.push({ src: m[1], integrity: integ ? integ[1] : null, tag: m[0] });
  }
  return out;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function update() {
  let html = fs.readFileSync(INDEX, 'utf8');
  fs.mkdirSync(VENDOR_DIR, { recursive: true });
  for (const v of VENDORS) {
    const version = installedVersion(v.pkg);
    if (!version) throw new Error(`${v.pkg} is not installed – run "npm ci" first`);
    if (pinnedVersion(v.pkg) !== version) {
      throw new Error(`${v.pkg}: installed ${version} but package.json pins ${pinnedVersion(v.pkg)} (use an exact version)`);
    }
    const file = `${v.prefix}${version}${v.suffix}`;
    const buf = fs.readFileSync(path.join(pkgDir(v.pkg), v.dist));
    // Remove older copies of the same library
    for (const f of fs.readdirSync(VENDOR_DIR)) {
      if (f.startsWith(v.prefix) && f.endsWith(v.suffix) && f !== file) fs.unlinkSync(path.join(VENDOR_DIR, f));
    }
    fs.writeFileSync(path.join(VENDOR_DIR, file), buf);
    const tagRe = new RegExp(`<script\\b[^>]*\\bsrc="vendor/${escapeRegExp(v.prefix)}[^"]*${escapeRegExp(v.suffix)}"[^>]*></script>`);
    const newTag = `<script src="vendor/${file}" integrity="${sri(buf)}"></script>`;
    if (!tagRe.test(html)) throw new Error(`index.html has no <script src="vendor/${v.prefix}…"> tag to update`);
    html = html.replace(tagRe, newTag);
    console.log(`vendor/${file}  ${sri(buf)}`);
  }
  fs.writeFileSync(INDEX, html);
  console.log('index.html integrity attributes updated.');
}

/** Returns a list of problems (empty = OK). */
function check() {
  const problems = [];
  const html = fs.readFileSync(INDEX, 'utf8');
  const tags = vendorScriptTags(html);
  for (const v of VENDORS) {
    const tag = tags.find(t => t.src.startsWith(`vendor/${v.prefix}`));
    if (!tag) { problems.push(`no <script> tag for ${v.pkg}`); continue; }
    const filePath = path.join(ROOT, tag.src);
    if (!fs.existsSync(filePath)) { problems.push(`${tag.src} is missing`); continue; }
    const buf = fs.readFileSync(filePath);
    if (tag.integrity !== sri(buf)) problems.push(`${tag.src}: integrity attribute does not match file (expected ${sri(buf)})`);
    const pinned = pinnedVersion(v.pkg);
    if (pinned && tag.src !== `vendor/${v.prefix}${pinned}${v.suffix}`) problems.push(`${tag.src}: does not match pinned ${v.pkg}@${pinned}`);
    const installed = installedVersion(v.pkg);
    if (installed) {
      const fresh = fs.readFileSync(path.join(pkgDir(v.pkg), v.dist));
      if (installed === pinned && !fresh.equals(buf)) problems.push(`${tag.src}: differs from node_modules/${v.pkg}/${v.dist}`);
    }
  }
  for (const t of tags) {
    if (!t.integrity || !/^sha(256|384|512)-[A-Za-z0-9+/=]+$/.test(t.integrity)) problems.push(`${t.src}: missing/invalid integrity`);
  }
  return problems;
}

module.exports = { VENDORS, sri, vendorScriptTags, check };

if (require.main === module) {
  if (process.argv.includes('--check')) {
    const problems = check();
    if (problems.length) {
      problems.forEach(p => console.error('✗ ' + p));
      process.exit(1);
    }
    console.log('✓ vendor files and SRI hashes OK');
  } else {
    update();
  }
}
