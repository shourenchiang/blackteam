'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const INDEX_PATH = path.join(ROOT, 'index.html');
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');
const APP_JS = path.join(ROOT, 'js', 'app.js');
const SECURITY_JS = path.join(ROOT, 'js', 'security.js');

function readIndex() {
  return fs.readFileSync(INDEX_PATH, 'utf8');
}

function readApp() {
  return fs.readFileSync(APP_JS, 'utf8');
}

/** index.html plus all first-party JS – used for "the frontend must (not) contain X" checks. */
function readFrontendSource() {
  const jsDir = path.join(ROOT, 'js');
  const js = fs.readdirSync(jsDir).filter(f => f.endsWith('.js')).map(f => fs.readFileSync(path.join(jsDir, f), 'utf8'));
  return [readIndex(), ...js].join('\n');
}

/** Local (same-origin) asset paths referenced by src= / href= in the html. */
function localAssetRefs(html) {
  const out = new Set();
  const re = /\b(?:src|href)="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) {
    const ref = m[1];
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref) || ref === '') continue;
    out.add(ref.split(/[?#]/)[0]);
  }
  return [...out];
}

/* ---------------- Tiny static file server (smoke + browser tests) ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function startStaticServer() {
  const http = require('node:http');
  const server = http.createServer((req, res) => {
    let rel;
    try {
      rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch (e) {
      res.writeHead(400).end();
      return;
    }
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(ROOT, rel));
    const blocked = !file.startsWith(ROOT + path.sep) || /[\\/](node_modules|\.git)([\\/]|$)/.test(file.slice(ROOT.length));
    if (blocked || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, origin: `http://127.0.0.1:${port}`, close: () => new Promise(r => server.close(r)) });
    });
  });
}

/** Returns [{ attrs, code }] for every <script> element without a src attribute. */
function extractInlineScripts(html) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    if (/\bsrc\s*=/.test(m[1])) continue;
    out.push({ attrs: m[1], code: m[2] });
  }
  return out;
}

function findSecureMigration() {
  const files = fs.readdirSync(MIGRATIONS_DIR).filter(f => /_secure_rls\.sql$/.test(f));
  if (files.length !== 1) throw new Error(`expected exactly one *_secure_rls.sql, found ${files.length}`);
  return { name: files[0], sql: fs.readFileSync(path.join(MIGRATIONS_DIR, files[0]), 'utf8') };
}

/* ---------------- Minimal browser sandbox for the app script ---------------- */

function makeElement(id) {
  const classes = new Set();
  return {
    id,
    value: '',
    innerHTML: '',
    textContent: '',
    className: '',
    checked: false,
    disabled: false,
    style: {},
    dataset: {},
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : !!force;
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains: c => classes.has(c)
    },
    children: [],
    focus() {},
    select() {},
    setSelectionRange() {},
    appendChild(child) { this.children.push(child); },
    removeChild() {},
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null
  };
}

/**
 * Fake supabase-js v2 client. `opts.isAdmin` controls the RPC answer,
 * `opts.signInOk` controls signInWithPassword, `opts.requests` seeds rows
 * returned from blackteam_requests selects.
 */
function makeFakeSupabase(opts = {}) {
  const calls = [];
  let authCb = null;
  const session = { user: { id: '11111111-1111-1111-1111-111111111111' }, access_token: 'x' };

  function builder(table) {
    const op = { table, kind: 'select', filters: [] };
    calls.push(op);
    const result = () => {
      if (op.kind === 'select' && table === 'blackteam_store') {
        return { data: opts.storePayload ? { payload: opts.storePayload } : null, error: opts.storePayload ? null : { code: 'PGRST116' } };
      }
      if (op.kind === 'select' && table === 'blackteam_requests') {
        return { data: opts.requests || [], error: null };
      }
      return { data: null, error: null };
    };
    const b = {
      select() { return b; },
      eq(col, val) { op.filters.push([col, val]); return b; },
      order() { return b; },
      limit() { return b; },
      single() { return b; },
      insert(row) { op.kind = 'insert'; op.row = row; return b; },
      update(row) { op.kind = 'update'; op.row = row; return b; },
      upsert(row) { op.kind = 'upsert'; op.row = row; return b; },
      delete() { op.kind = 'delete'; return b; },
      then(res, rej) { return Promise.resolve(result()).then(res, rej); }
    };
    return b;
  }

  const client = {
    calls,
    from: builder,
    rpc(name) {
      calls.push({ kind: 'rpc', name });
      return Promise.resolve({ data: name === 'is_blackteam_admin' ? !!opts.isAdmin : null, error: null });
    },
    channel() {
      const ch = { on() { return ch; }, subscribe() { return ch; } };
      return ch;
    },
    auth: {
      onAuthStateChange(cb) {
        authCb = cb;
        setTimeout(() => cb('INITIAL_SESSION', opts.initialSession ? session : null), 0);
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async signInWithPassword({ email, password }) {
        calls.push({ kind: 'signIn', email, hasPassword: !!password });
        if (opts.signInOk === false) return { data: { session: null }, error: { message: 'bad' } };
        setTimeout(() => authCb && authCb('SIGNED_IN', session), 0);
        return { data: { session, user: session.user }, error: null };
      },
      async signOut() {
        calls.push({ kind: 'signOut' });
        setTimeout(() => authCb && authCb('SIGNED_OUT', null), 0);
        return { error: null };
      }
    }
  };
  return client;
}

/** Boots js/security.js + js/app.js (as referenced by index.html) inside a vm context. */
function bootApp({ supabase, localStorageSeed = {}, confirmAnswer = true } = {}) {
  const html = readIndex();
  for (const src of ['js/security.js', 'js/app.js']) {
    if (!html.includes(`<script src="${src}"></script>`)) throw new Error(`index.html does not load ${src}`);
  }
  const securityCode = fs.readFileSync(SECURITY_JS, 'utf8');
  const appCode = readApp();

  const elements = new Map();
  const created = [];
  const docListeners = {};
  const store = new Map(Object.entries(localStorageSeed));
  const toasts = [];
  const body = makeElement('body');

  const document = {
    body,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    },
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: tag => {
      const el = makeElement(tag);
      created.push(el);
      return el;
    },
    execCommand() {},
    addEventListener(type, fn) {
      (docListeners[type] = docListeners[type] || []).push(fn);
    }
  };

  const fakeClient = supabase || makeFakeSupabase();
  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    Math,
    JSON,
    URL,
    document,
    navigator: { userAgent: 'node-test', clipboard: { writeText: () => Promise.resolve() } },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    confirm: () => confirmAnswer,
    alert: () => {},
    supabase: { createClient: () => fakeClient }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  // Capture toasts by wrapping the toast element's textContent writes.
  const toastEl = document.getElementById('toast');
  Object.defineProperty(toastEl, 'textContent', {
    get() { return toasts[toasts.length - 1] || ''; },
    set(v) { toasts.push(v); }
  });

  new vm.Script(securityCode, { filename: 'js/security.js' }).runInContext(ctx);
  new vm.Script(appCode, { filename: 'js/app.js' }).runInContext(ctx);
  const evalIn = code => new vm.Script(code).runInContext(ctx);
  return { ctx, evalIn, document, store, toasts, client: fakeClient, docListeners, elements, created };
}

const flush = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0));
};

module.exports = {
  ROOT,
  readIndex,
  readApp,
  readFrontendSource,
  localAssetRefs,
  startStaticServer,
  extractInlineScripts,
  findSecureMigration,
  makeFakeSupabase,
  bootApp,
  flush
};
