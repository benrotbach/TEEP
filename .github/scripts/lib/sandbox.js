// Runs the app's inline script inside a Node vm with a fake browser (no network, no real DOM).
// Every HTML string the app writes (innerHTML, outerHTML, insertAdjacentHTML) is recorded in `sinks`,
// so tests can check that untrusted text never reaches the page as markup.
'use strict';
const vm = require('vm');

function makeSandbox(opts = {}) {
  const sinks = [];
  const net = [];
  const store = new Map(Object.entries(opts.localStorage || {}));
  const cache = new WeakMap();

  // A permissive element stub: any property is another stub, any call returns a stub.
  function stub(name) {
    const data = Object.create(null);
    const fn = function () {};
    const p = new Proxy(fn, {
      get(t, k) {
        if (k === Symbol.toPrimitive) return () => '';
        if (k === Symbol.iterator) return function* () {};
        if (k === 'then') return undefined; // never look like a Promise
        if (k === 'length') return 0;
        if (k === 'toString' || k === 'valueOf') return () => '';
        if (k in data) return data[k];
        if (k === 'hidden' || k === 'open' || k === 'checked' || k === 'disabled' || k === 'matches') return false;
        if (k === 'value' || k === 'textContent' || k === 'innerHTML' || k === 'id' || k === 'className') return '';
        if (k === 'files') return [];
        if (k === 'contains') return () => false;
        if (k === 'closest' || k === 'querySelector' || k === 'getElementById') return () => null;
        if (k === 'querySelectorAll' || k === 'getElementsByTagName') return () => [];
        if (k === 'insertAdjacentHTML') return (pos, html) => { sinks.push({ via: 'insertAdjacentHTML', html: String(html) }); };
        if (k === 'getBoundingClientRect') return () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 });
        const s = stub(name + '.' + String(k));
        data[k] = s;
        return s;
      },
      set(t, k, v) {
        if (k === 'innerHTML' || k === 'outerHTML') sinks.push({ via: k, html: String(v), el: name });
        data[k] = v;
        return true;
      },
      apply() { return stub(name + '()'); },
      construct() { return stub('new ' + name); },
    });
    return p;
  }

  const els = new Map();
  const byId = (id) => { if (!els.has(id)) els.set(id, stub('#' + id)); return els.get(id); };
  const document = stub('document');
  const docOver = {
    getElementById: byId,
    querySelector: (s) => (/^#[\w-]+$/.test(s) ? byId(s.slice(1)) : stub('qs:' + s)),
    querySelectorAll: () => [],
    createElement: (t) => stub('<' + t + '>'),
    addEventListener() {},
    title: '',
    body: stub('body'),
    documentElement: stub('html'),
  };
  const doc = new Proxy(document, { get: (t, k) => (k in docOver ? docOver[k] : t[k]), set: (t, k, v) => { docOver[k] = v; return true; } });

  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
  const block = (what) => function () { net.push(what + ' ' + [...arguments].map(String).join(' ').slice(0, 200)); throw new Error('network blocked in test: ' + what); };

  const ctx = {
    console: opts.quiet ? { log() {}, warn() {}, error() {}, info() {} } : console,
    document: doc,
    localStorage,
    location: { search: opts.search || '', pathname: '/', protocol: 'http:', hostname: 'test', href: 'http://test/' },
    navigator: { userAgent: 'node', platform: 'node', maxTouchPoints: 0, standalone: false },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {}, removeEventListener() {},
    setTimeout: (f, ms) => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    requestAnimationFrame: () => 0,
    history: { state: null, pushState() {}, replaceState() {}, back() {} },
    innerHeight: 800, innerWidth: 390,
    CSS: { escape: (s) => String(s).replace(/[^\w-]/g, '\\$&') },
    fetch: block('fetch'), XMLHttpRequest: block('XMLHttpRequest'), WebSocket: block('WebSocket'), EventSource: block('EventSource'),
    open: block('window.open'),
    URLSearchParams, TextDecoder, TextEncoder, DataView, Uint8Array, ArrayBuffer, Blob, Response, DecompressionStream,
    Intl, Date, Math, JSON, Promise, Map, Set, WeakMap, Symbol, Error, RegExp, Array, Object, String, Number, Boolean, isFinite, isNaN, parseInt, parseFloat,
    structuredClone,
    MutationObserver: function () { return { observe() {}, disconnect() {} }; },
    ResizeObserver: function () { return { observe() {}, disconnect() {} }; },
    IntersectionObserver: function () { return { observe() {}, disconnect() {} }; },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    scrollTo() {}, alert() {}, confirm: () => false, prompt: () => null,
    AbortController, Event: function () {}, CustomEvent: function () {}, Audio: function () { return { play: () => Promise.resolve() }; },
    AudioContext: undefined, Notification: undefined, crypto: globalThis.crypto,
    performance: { now: () => 0 },
    DOMParser: opts.DOMParser || function () { return { parseFromString: () => ({ getElementsByTagName: () => [{}] }) }; },
  };
  if (opts.claude) ctx.claude = opts.claude;
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  return { ctx, sinks, net, store, run: (code, file) => vm.runInContext(code, ctx, { filename: file || 'app', timeout: 20000 }),
    peek: (expr) => ctx.__peek(expr),
    tick: () => new Promise((r) => setImmediate(r)) };
}

function appScript(html) {
  const m = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((x) => x[1]);
  if (!m.length) throw new Error('no inline script');
  const code = m.sort((a, b) => b.length - a.length)[0];
  // The app wraps most of its code in one block. A direct eval placed inside that block lets tests reach
  // block-scoped helpers (esc, icsEsc, unzip ...) without changing how the app itself runs.
  const end = code.lastIndexOf('}');
  return code.slice(0, end) + ';globalThis.__peek=(s)=>eval(s);' + code.slice(end);
}

module.exports = { makeSandbox, appScript };
