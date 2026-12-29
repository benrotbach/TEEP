// TEEP security checks. Plain Node, no packages.
//   node .github/scripts/security.js            check the working tree
//   BASE_SHA=<sha> node ...                       also scan lines added since BASE_SHA
//   node .github/scripts/security.js --history   also scan every commit in git history for keys
// Exit code 1 when any CRITICAL or HIGH finding exists, so a red Check stops the release.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { makeSandbox, appScript } = require('./lib/sandbox');

const root = process.env.REPO_ROOT ? path.resolve(process.env.REPO_ROOT) : process.cwd();
const policy = JSON.parse(fs.readFileSync(path.join(root, '.github/security-policy.json'), 'utf8'));
const findings = [];
const add = (sev, id, msg) => findings.push({ sev, id, msg });
const ok = (id, msg) => console.log(`OK    ${id} ${msg}`);
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const exists = (f) => fs.existsSync(path.join(root, f));
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Payloads are built at run time so no attack string or fake key sits in the repo as a literal.
const MARK = 'XSS' + 'PROBE';
const PAYLOAD = (t) => `${t}"'><img src=x onerror="${MARK}()"><svg onload="${MARK}()">`;
const rawHtmlHit = (h) => h.includes('<img src=x onerror="' + MARK) || h.includes('<svg onload="' + MARK) || h.includes('onerror="' + MARK);

// ---------- file list ----------
const TEXT = /\.(html|js|mjs|cjs|json|webmanifest|md|svg|txt|css|yml|yaml)$/i;
function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (['.git', 'node_modules'].includes(e.name)) continue;
    const p = dir ? dir + '/' + e.name : e.name;
    if (e.isDirectory()) walk(p, out); else if (TEXT.test(e.name)) out.push(p);
  }
  return out;
}
const files = walk('');
const htmlFiles = files.filter((f) => /\.html$/i.test(f));

// =====================================================================
// 1. KEY EXPOSURE
// =====================================================================
const KEYS = [
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['Anthropic/OpenAI key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Google OAuth secret', /\bGOCSPX-[A-Za-z0-9_-]{20,}/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['Stripe key', /\b[rs]k_(?:live|test)_[A-Za-z0-9]{20,}/],
  ['Supabase/JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['Bearer token', /Bearer\s+[A-Za-z0-9._~+/-]{24,}/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['assigned secret', /\b(?:api[_-]?key|client[_-]?secret|secret[_-]?key|access[_-]?token|refresh[_-]?token|password)\b["']?\s*[:=]\s*["'][A-Za-z0-9_./+=-]{16,}["']/i],
];
function entropy(s) { const m = {}; for (const c of s) m[c] = (m[c] || 0) + 1; let e = 0; for (const k in m) { const p = m[k] / s.length; e -= p * Math.log2(p); } return e; }
const ENTROPY_ALLOW = new Set(policy.entropyAllowSha256 || []);
function scanText(label, text) {
  let hits = 0;
  for (const [name, re] of KEYS) if (re.test(text)) { add('CRITICAL', 'KEY', `${label}: looks like a ${name}`); hits++; }
  for (const m of text.matchAll(/(?<![A-Za-z0-9_+/=-])[A-Za-z0-9_+/=-]{32,}(?![A-Za-z0-9_+/=-])/g)) {
    const t = m[0];
    if (/^(?:sha(?:256|384|512)-)/.test(text.slice(Math.max(0, m.index - 7), m.index + 7))) continue; // SRI hash
    if (/^[a-z-]+$/.test(t) || /^[A-Z_]+$/.test(t) || /^[0-9]+$/.test(t) || /^-+$|^=+$/.test(t)) continue;
    if (/^[0-9a-f]{40}$/.test(t)) continue; // git commit SHA (action pins)
    if ([...ENTROPY_ALLOW].some((h) => h.length >= 16 && sha(t).startsWith(h))) continue; // allowlist holds sha256 prefixes
    const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((r) => r.test(t)).length;
    if (classes >= 3 && entropy(t) >= 4.3) { add('HIGH', 'ENTROPY', `${label}: high-entropy string (sha256 ${sha(t).slice(0, 16)}…), add the first 16 hex chars of its sha256 to entropyAllowSha256 if it is public`); hits++; }
  }
  return hits;
}
let keyHits = 0;
for (const f of files) keyHits += scanText(f, read(f));
const baseKnown = (b) => { try { execFileSync('git', ['cat-file', '-e', b + '^{commit}'], { cwd: root, stdio: 'ignore' }); return true; } catch (e) { return false; } };
if (process.env.BASE_SHA && !/^0+$/.test(process.env.BASE_SHA) && !baseKnown(process.env.BASE_SHA)) {
  console.log('SKIP  KEY diff scan: base commit is not in this history (a rebased or force-pushed branch); every file was scanned above');
} else if (process.env.BASE_SHA && !/^0+$/.test(process.env.BASE_SHA)) {
  try {
    const diff = execFileSync('git', ['diff', '--unified=0', process.env.BASE_SHA + '...HEAD'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
    keyHits += scanText('diff since base', diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n'));
  } catch (e) { add('HIGH', 'KEY', 'could not read the diff against BASE_SHA: ' + e.message.split('\n')[0]); }
}
if (process.argv.includes('--history')) {
  const log = execFileSync('git', ['log', '-p', '--all', '--no-color'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 30 });
  keyHits += scanText('git history', log.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n'));
}
if (!keyHits) ok('KEY', `no keys or high-entropy strings in ${files.length} files`);

// =====================================================================
// 2. DEPENDENCIES AND SUPPLY CHAIN
// =====================================================================
const workflows = files.filter((f) => /^\.github\/workflows\/.+\.ya?ml$/.test(f));
for (const f of workflows) {
  const y = read(f);
  for (const m of y.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)) {
    const ref = m[1];
    if (ref.startsWith('./')) continue;
    if (/^docker:\/\//.test(ref)) { if (!/@sha256:[0-9a-f]{64}$/.test(ref)) add('HIGH', 'PIN', `${f}: docker action not pinned by digest: ${ref}`); continue; }
    if (!/@[0-9a-f]{40}$/.test(ref)) add('HIGH', 'PIN', `${f}: action not pinned to a full commit SHA: ${ref}`);
  }
  const top = y.match(/^permissions:\s*\n((?:[ \t]+.*\n?)*)/m) || y.match(/^permissions:\s*(\S+)/m);
  if (!top) add('HIGH', 'PERM', `${f}: no top-level permissions block (defaults may be write)`);
  if (/permissions:\s*write-all/.test(y) || /^\s+(?!contents|id-token|pages)[a-z-]+:\s*write\b/m.test(y)) add('HIGH', 'PERM', `${f}: grants a write permission beyond the allowlist`);
  if (/^\s+contents:\s*write\b/m.test(y)) add('HIGH', 'PERM', `${f}: contents: write`);
  if (/pull_request_target/.test(y)) add('HIGH', 'PERM', `${f}: pull_request_target runs fork code with secrets`);
  for (const m of y.matchAll(/^\s*run:\s*(.*)$/gm)) {
    const r = m[1];
    if (/\bnpx\s/.test(r) || /\bnpm\s+(i|install|add)\b/.test(r) || /\byarn\s+add\b/.test(r) || /\bpip\s+install\b(?!.*--require-hashes)/.test(r) || /(curl|wget)[^|]*\|\s*(ba|z)?sh/.test(r))
      add('HIGH', 'PIN', `${f}: downloads code at CI time without a lockfile or hash: ${r.trim().slice(0, 80)}`);
    if (/\$\{\{\s*secrets\./.test(r)) add('HIGH', 'KEY', `${f}: a secret is expanded inside a run line (can leak to logs); pass it through env:`);
  }
}
if (workflows.length) ok('PIN/PERM', `${workflows.length} workflow file(s) read`);
if (exists('package.json') && !exists('package-lock.json')) add('HIGH', 'PIN', 'package.json without package-lock.json');

for (const f of htmlFiles) {
  const h = read(f);
  for (const m of h.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?(https?:)?\/\/[^"'\s>]+[^>]*>/gi)) add('CRITICAL', 'CDN', `${f}: external script: ${m[0].slice(0, 100)}`);
  for (const m of h.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (/\bhref\s*=\s*["']?(https?:)?\/\//i.test(tag) && /\brel\s*=\s*["']?(stylesheet|preload|modulepreload)/i.test(tag) && !/\bintegrity\s*=/.test(tag)) add('HIGH', 'SRI', `${f}: external ${tag.slice(0, 90)} without integrity`);
  }
  if (/@import\s+(url\()?["']?(https?:)?\/\//i.test(h)) add('HIGH', 'CDN', `${f}: CSS @import from another host`);
  for (const bad of policy.forbiddenHosts) if (h.includes(bad)) add('HIGH', 'FONT', `${f}: request to ${bad} (fonts must stay self-hosted)`);
}
if (exists('sw.js')) {
  const core = (read('sw.js').match(/const CORE\s*=\s*\[([\s\S]*?)\]/) || [, ''])[1];
  for (const m of core.matchAll(/'([^']+)'/g)) if (!m[1].startsWith('./')) add('MEDIUM', 'SW', `sw.js caches a non-local asset: ${m[1]}`);
}
ok('CDN/SRI', `${htmlFiles.length} html files read`);

// =====================================================================
// 3. PERMISSIONS: db paths, capabilities, connector tools, outbound hosts, dangerous APIs
// =====================================================================
const app = read('index.html');
const appJs = appScript(app);
const dbRe = new RegExp(policy.dbPathPattern);
let dbCount = 0;
for (const m of appJs.matchAll(/\b(?:db|d)\.(doc|collection)\(([^)]*)\)/g)) {
  dbCount++;
  if (!dbRe.test(m[2].replace(/\s/g, ''))) add('CRITICAL', 'DB', `index.html: db.${m[1]}(${m[2]}) is outside the user's own data/users/<id>/ path`);
}
if (/\.collectionGroup\(|\bdb\.(query|batch|runTransaction)\(/.test(appJs)) add('HIGH', 'DB', 'index.html: db call that can reach many users\' documents');
if (!dbCount) add('HIGH', 'DB', 'index.html: no db.doc() call found, the path check did not run');
else ok('DB', `${dbCount} db path(s), all under data/users/<id>/`);

const caps = [...appJs.matchAll(/\.use\(\s*['"]([a-z]+)['"]\s*\)/g)].map((m) => m[1]);
for (const c of new Set(caps)) if (!policy.capabilities.includes(c)) add('HIGH', 'CAP', `index.html: new capability "${c}" is not in security-policy.json`);
ok('CAP', `capabilities used: ${[...new Set(caps)].join(', ')}`);
for (const m of appJs.matchAll(/\.(?:callTool|watchTool)\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]/g)) {
  const [srv, tool] = [m[1], m[2]];
  if (!(policy.mcp[srv] || []).includes(tool)) add('HIGH', 'MCP', `index.html: connector tool ${srv}.${tool} is not in security-policy.json`);
}
if (/\.(?:callTool|watchTool)\(\s*[^'"\s]/.test(appJs.replace(/callTool\(srv,tool,args,opt\)|watchTool\(srv,tool,args,[^)]*\)/g, ''))) add('MEDIUM', 'MCP', 'index.html: connector call with a computed server or tool name');
ok('MCP', 'connector tools checked');

for (const f of files.filter((f) => !f.startsWith('.github/') && /\.(html|js|mjs|json|webmanifest|css|svg)$/i.test(f))) {
  for (const m of read(f).matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)) if (!policy.hosts.includes(m[1].toLowerCase())) add('HIGH', 'HOST', `${f}: host not in allowlist: ${m[1]}`);
}
const DANGER = [['fetch(', /(?<![\w.])fetch\s*\(/], ['XMLHttpRequest', /XMLHttpRequest/], ['sendBeacon', /sendBeacon/], ['WebSocket', /new\s+WebSocket/], ['EventSource', /new\s+EventSource/],
  ['eval(', /(?<![\w.])eval\s*\(/], ['new Function', /new\s+Function\s*\(/], ['document.write', /document\.write/], ['dynamic import', /(?<![\w.])import\s*\(/], ['string setTimeout', /setTimeout\(\s*['"`]/]];
for (const f of htmlFiles) {
  const js = [...read(f).matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((x) => x[1]).join('\n');
  for (const [n, re] of DANGER) if (re.test(js)) add('HIGH', 'API', `${f}: uses ${n} (no network or code-from-string in the page)`);
  if (/target="_blank"(?![^>]*rel="[^"]*noopener)/.test(read(f))) add('LOW', 'LINK', `${f}: target=_blank without rel=noopener`);
}
if (!/http-equiv=["']Content-Security-Policy/i.test(app)) add('MEDIUM', 'CSP', 'index.html: no Content-Security-Policy meta tag');
ok('HOST/API', 'outbound hosts and dangerous APIs checked');

// =====================================================================
// 4. INPUT VALIDATION (runs the real app code in a fake browser)
// =====================================================================
const day = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const START = day(-50);
function evilSettings() {
  return { v: 1, name: PAYLOAD('name'), goal: { dist: 5 }, goals: [{ from: START, sec: 1500 }], curs: [{ from: START, sec: 1570 }], days: [true, true, true, true, true, true, true],
    runs: 2, easyStart: 5, firstRun: 'E', qStart: 2, strength: { n: 2, split: 'AB', goal: 'size', a: PAYLOAD('a'), b: PAYLOAD('b'), gym: PAYLOAD('gym') },
    sports: [{ name: PAYLOAD('sport'), days: [2, 4], legs: true, note: PAYLOAD('note'), code: 'MT' }], hr: { max: 188, zones: null },
    track: { has: true, lap: 400, name: PAYLOAD('track'), open: [false, false, false, false, false, false, true] }, route: PAYLOAD('route'), start: START, overrides: {} };
}
function evilState() {
  const lifts = {}; for (let i = 1; i < 30; i++) lifts[day(-i)] = [{ n: PAYLOAD('lift'), w: 40, r: 8, s: 3 }];
  return { done: {}, swaps: {}, tests: {}, morning: { [day(-1)]: { rhr: 50, sleep: 'good' } }, seen: {}, lifts, skip: {}, races: {},
    files: { f1: { id: 'f1', name: PAYLOAD('file'), sport_type: 'Run', start_local: day(-1) + 'T07:00:00', summary: { distance: 6, moving_time: 1900 }, perf: { has_heartrate: false, laps: [] } } } };
}
const evilActs = () => [...Array(12)].map((_, i) => ({ id: String(900 + i), name: PAYLOAD('act') + '\n'.repeat(3) + 'x'.repeat(500), sport_type: i % 2 ? 'Run' : PAYLOAD('type'),
  start_local: day(-i) + 'T06:30:00', summary: { distance: 6.2, moving_time: 1800, avg_pace_display: PAYLOAD('pace'), relative_effort: 30 } }));

function renderAllDays(sb) {
  sb.peek(`(()=>{if(!E)return;for(let i=-14;i<14;i++){sel=add(today,i);ws=wk0(sel);try{drawAll()}catch(e){}}})()`);
}
function sinkCheck(label, sb) {
  const bad = sb.sinks.filter((s) => rawHtmlHit(s.html));
  if (bad.length) add('CRITICAL', 'XSS', `${label}: untrusted text reached the page as HTML (${bad.length} sink writes, first via ${bad[0].via} on ${bad[0].el || '?'})`);
  else if (!sb.sinks.some((s) => s.html.includes(MARK))) add('HIGH', 'XSS', `${label}: the probe text never reached any sink, so this test proved nothing`);
  else ok('XSS', `${label}: ${sb.sinks.length} HTML writes, probe text always escaped`);
  if (sb.net.length) add('HIGH', 'NET', `${label}: network call attempted: ${sb.net[0]}`);
}

async function inputTests() {
  // 4a. own plan: poisoned localStorage
  {
    const sb = makeSandbox({ quiet: true, localStorage: { 'own_beta-ok': '{"v":4}', 'own_train-settings': JSON.stringify(evilSettings()), 'own_train-state': JSON.stringify(evilState()) } });
    sb.run(appJs); await sb.tick(); await sb.tick();
    renderAllDays(sb); sinkCheck('own plan, poisoned device data', sb);
  }
  // 4b. Claude artifact: poisoned db documents and Strava activity names
  {
    let sys = '';
    const docs = { settings: evilSettings(), state: evilState() };
    const db = { doc: (p) => ({ set: async () => {}, onSnapshot: (cb) => { cb({ exists: true, data: () => JSON.parse(JSON.stringify(docs[p.split('/').pop()])) }); return () => {}; } }) };
    const mcp = { watchTool: (s, t, a, cb) => { cb({ type: 'data', result: { payload: { activities: evilActs() }, cache: { storedAt: Date.now() } } }); return () => {}; },
      callTool: async (s, t) => (t === 'list_activities' ? { payload: { activities: evilActs() } } : { payload: { has_heartrate: true, average_heartrate: PAYLOAD('hr'), max_heartrate: 1, laps: [] } }) };
    const sample = async (s, o) => { sys = s; if (o && o.onText) o.onText({ text: PAYLOAD('coach') }); return { text: PAYLOAD('coach'), truncated: false }; };
    const claude = { use: async (n) => ({ db, user: { id: async () => 'u_test' }, mcp, sample, downloads: { save: async () => {} } })[n] || null };
    const sb = makeSandbox({ quiet: true, claude });
    sb.run(appJs); for (let i = 0; i < 6; i++) await sb.tick();
    renderAllDays(sb); sinkCheck('artifact, poisoned db and Strava names', sb);

    // coach: Strava names cut and marked as data; the answer is shown as text
    const ra = await sb.peek('recentActs')();
    const lim = policy.limits.coachActivityName;
    if (!Array.isArray(ra) || ra.some((a) => a.name.length > lim || /\n/.test(a.name))) add('HIGH', 'COACH', `Strava activity names sent to the coach are not cut to ${lim} characters on one line`);
    else ok('COACH', `activity names to the coach: max ${Math.max(...ra.map((a) => a.name.length))} chars, one line`);
    await sb.peek('ask')('q');
    if (!sys) add('HIGH', 'COACH', 'coach prompt was not built in the test');
    else {
      const at = sys.indexOf('[{"id"');
      const label = sys.slice(Math.max(0, at - 200), at);
      if (!/\u05e0\u05ea\u05d5\u05e0\u05d9\u05dd \u05d1\u05dc\u05d1\u05d3/.test(label)) add('HIGH', 'COACH', 'Strava activities in the coach prompt are not labelled as data only');
      else ok('COACH', 'Strava activities are labelled as data in the prompt');
      if (sys.includes('x'.repeat(lim + 1))) add('HIGH', 'COACH', 'an over-long activity name reached the coach prompt');
    }
    if (sb.sinks.some((s) => s.html.includes('coach') && rawHtmlHit(s.html))) add('CRITICAL', 'XSS', 'coach answer written as HTML');
    if (/\bout\.innerHTML\s*=/.test(appJs)) add('HIGH', 'XSS', 'coach output element is written with innerHTML');

    // health data stays out of device storage when a cloud copy exists
    sb.peek(`(()=>{S.morning={'${day(-1)}':{rhr:50,sleep:'ok'}};stRef=stRef||{set:async()=>{}}})()`);
    const ls = sb.peek('localState')();
    if (ls.morning && Object.keys(ls.morning).length) add('HIGH', 'PRIV', 'morning health data is written to device storage while a cloud copy exists');
    else ok('PRIV', 'morning data not kept on the device when cloud save exists');
  }
  // 4c. backup restore: hostile file
  {
    const sb = makeSandbox({ quiet: true });
    sb.run(appJs); await sb.tick();
    const readBackup = sb.peek('readBackup');
    const big = (n, f) => [...Array(n)].map(f);
    const st = evilState();
    st.lifts[day(-2)] = big(5000, () => ({ n: PAYLOAD('l'), w: 1e9, r: -5, s: 'x' }));
    st.swaps = { [day(1)]: '<img src=x>', '__proto__': 'A', 'constructor': 'B' };
    const hostile = JSON.stringify({ app: 'TEEP', kind: 'backup', v: 1, saved: PAYLOAD('saved'),
      settings: { ...evilSettings(), name: 'n'.repeat(100000), goals: big(5000, () => ({ from: START, sec: 1500 })), sports: big(500, () => ({ name: PAYLOAD('s'), days: [1, 99, -1, 'x'], note: 'y'.repeat(9999) })) },
      state: st }).replace('"swaps":{', '"swaps":{"__proto__":{"polluted":1},');
    const cases = [['not JSON', '{'], ['wrong app', '{"app":"X"}'], ['future version', '{"app":"TEEP","kind":"backup","v":99,"settings":{}}'], ['array', '[]'], ['hostile', hostile]];
    for (const [n, txt] of cases) {
      let r; try { r = readBackup(txt); } catch (e) { add('HIGH', 'BACKUP', `readBackup threw on "${n}": ${e.message}`); continue; }
      if (n !== 'hostile') { if (!r || !r.err) add('HIGH', 'BACKUP', `readBackup accepted "${n}"`); continue; }
      if (r.err) { add('HIGH', 'BACKUP', `readBackup refused a valid-but-hostile backup instead of cleaning it: ${r.err}`); continue; }
      const C = r.C, S = r.S;
      if (({}).polluted || Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted') || sb.run('({}).polluted')) add('CRITICAL', 'BACKUP', 'prototype pollution from backup');
      if (C.name.length > 60) add('HIGH', 'BACKUP', 'name not length-limited');
      if (C.goals.length > 400) add('HIGH', 'BACKUP', 'goals list not capped');
      if (C.sports.length > 20 || C.sports.some((s) => s.note.length > 80 || s.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6))) add('HIGH', 'BACKUP', 'sports not cleaned');
      if (Object.values(S.swaps).some((v) => /[<>]/.test(v))) add('HIGH', 'BACKUP', 'markup accepted as a plan id');
      const L = Object.values(S.lifts).flat();
      if (L.length > 5000 || L.some((e) => !(e.w >= 0 && e.w < 1000) || !(e.r >= 0))) add('HIGH', 'BACKUP', 'lift entries not range-checked');
      ok('BACKUP', `hostile backup cleaned (${r.lost} records dropped)`);
      // render what was restored
      sb.peek('(r)=>{C=r.C;S=r.S;E=makeEngine(C)}')(r); renderAllDays(sb); sinkCheck('restored hostile backup', sb);
    }
  }
  // 4c2. names that every JavaScript object already has ("constructor") once stopped the plan from being drawn after a restore
  {
    const own = Object.getOwnPropertyNames(Object.prototype); let bad = 0;
    for (const n of own) for (const where of ['log', 'plan']) {
      const sb = makeSandbox({ quiet: true }); sb.run(appJs); await sb.tick();
      const set = (v) => ({ n, w: 40, r: 8, s: 3, f: n, ...v });
      const strength = { n: 3, split: 'F', goal: 'size', v: { chest: 'constructor', constructor: 'm' }, tm: JSON.parse(`{"${n}":0}`), wu: JSON.parse(`{"${n}":2}`) };
      if (where === 'plan') { strength.my = { F: [n, 'row'] }; strength.ss = { F: [[n, 'row']] }; }
      const file = { app: 'TEEP', kind: 'backup', v: 1, saved: new Date().toISOString(),
        settings: { v: 1, focus: 'run', goal: { dist: 5 }, days: Array(7).fill(true), runs: 1, easyStart: 5, strength, start: day(-30) },
        state: { lifts: { [day(-14)]: [set()], [day(-7)]: [set()], [day(-3)]: [set()] } } };
      try {
        const r = sb.peek('readBackup')(JSON.stringify(file));
        if (r.err) throw new Error('refused: ' + r.err);
        if (r.C.strength.v) throw new Error('equipment that does not exist was accepted');
        sb.peek('(r)=>{C=r.C;S=r.S;E=makeEngine(C)}')(r); renderAllDays(sb);
        const f = sb.peek('(()=>{for(let i=0;i<14;i++){const d=add(today,i),p=planOf(d);if(p&&(p.c==="a"||p.c==="b")){const L=gymPlan(key(d),p)||[];if(L.some(e=>!(e.s>0)))return "bad sets"}}return ""})()');
        if (f) throw new Error(f);
      } catch (e) { bad++; add('HIGH', 'NAMES', `an exercise called "${n}" (${where}) breaks the app after a restore: ${e.message}`); }
    }
    if (!bad) ok('NAMES', `${own.length} built-in object names are safe as exercise names`);
  }
  // 4c3. a damaged or hostile workout file: impossible numbers never reach the log
  {
    const sb = makeSandbox({ quiet: true }); sb.run(appJs); await sb.tick();
    const rec = sb.peek('fileRec'), now = Math.round(Date.now() / 1000) - 86400, one = (o) => ({ sport: 'Run', pts: [], laps: [], start: now, timer: 1500, dist: 5000, ...o });
    if (!rec(one({}))) add('HIGH', 'FILE', 'an ordinary workout file is refused');
    const refuse = { 'endless distance': { dist: Infinity }, 'negative distance': { dist: -5 }, 'endless time': { timer: 1e308 }, 'time of 30 million years': { timer: 1e15 }, 'year 275000': { start: 8.6e12 }, 'year 1': { start: -62e9 }, 'no real date': { start: 1e300 } };
    let bad = 0;
    for (const [n, o] of Object.entries(refuse)) { let r; try { r = rec(one(o)); } catch (e) { r = null; } if (r) { bad++; add('HIGH', 'FILE', `workout file accepted with ${n}`); } }
    const r = rec(one({ avgHr: 1e9, maxHr: -4, laps: [{ elapsed_time: 1e308, distance: 1 }, { elapsed_time: 60, distance: Infinity, avg_hr: NaN }, { elapsed_time: 60, distance: 200, avg_hr: 150 }] }));
    if (!r || JSON.stringify(r) !== JSON.stringify(JSON.parse(JSON.stringify(r))) || r.perf.average_heartrate || r.perf.max_heartrate || r.perf.laps.length !== 2 || r.perf.laps[0].distance !== 0) { bad++; add('HIGH', 'FILE', 'pulse or laps of a workout file are not range-checked'); }
    if (!bad) ok('FILE', 'impossible time, distance, date and pulse in a workout file are refused');
  }
  // 4d. workout files: zip limits and decompression bomb
  {
    const sb = makeSandbox({ quiet: true });
    sb.run(appJs); await sb.tick();
    const unzip = sb.peek('unzip');
    const zlib = require('zlib');
    function zip(entries) {
      const parts = [], cd = []; let off = 0;
      for (const [name, data, raw] of entries) {
        const nb = Buffer.from(name), comp = raw ? data : zlib.deflateRawSync(data), m = raw ? 0 : 8;
        const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(m, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length >>> 0, 22); lh.writeUInt16LE(nb.length, 26);
        const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(m, 10); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length >>> 0, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
        parts.push(lh, nb, comp); cd.push(ch, nb); off += 30 + nb.length + comp.length;
      }
      const cdb = Buffer.concat(cd), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cdb.length, 12); end.writeUInt32LE(off, 16);
      const b = Buffer.concat([...parts, cdb, end]); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
    }
    const many = await unzip(zip([...Array(200)].map((_, i) => ['w' + i + '.gpx', Buffer.from('<gpx/>')])));
    if (many.length > policy.limits.zipEntries) add('HIGH', 'FILE', `zip: ${many.length} entries read, limit is ${policy.limits.zipEntries}`); else ok('FILE', `zip entries capped at ${many.length}`);
    const evilName = await unzip(zip([['../../' + PAYLOAD('n') + '.gpx', Buffer.from('<gpx/>')]]));
    if (evilName.length && /[<>]/.test(evilName[0].name) && /\.innerHTML[^;]*\bbad\.join|fileMsg\([^)]*\)[^;]*innerHTML/.test(appJs)) add('HIGH', 'FILE', 'file names from a zip reach innerHTML');
    const bombSize = 64 * 1024 * 1024;
    const bomb = zip([['bomb.fit', Buffer.alloc(bombSize)]]);
    const t0 = Date.now(); let got = 0;
    try { got = (await unzip(bomb)).reduce((n, e) => n + e.buf.byteLength, 0); } catch (e) { got = 0; }
    if (got > policy.limits.zipInflatedBytes) add('MEDIUM', 'FILE', `zip bomb: ${(bomb.byteLength / 1024) | 0} KB file inflated to ${(got / 1048576) | 0} MB with no cap (${Date.now() - t0} ms). Cap inflated size per file and in total.`);
    else ok('FILE', 'zip inflate size capped');
    if (!/size\s*>\s*40e6/.test(appJs)) add('MEDIUM', 'FILE', 'upload size limit (40 MB) not found');
    if (!/size\s*>\s*8e6/.test(appJs)) add('MEDIUM', 'FILE', 'backup size limit (8 MB) not found');
  }
  // 4e. calendar export escaping (regression: a lone \r once broke out of an ICS field)
  {
    const sb = makeSandbox({ quiet: true }); sb.run(appJs); await sb.tick();
    const icsEsc = sb.peek('icsEsc');
    const out = icsEsc('a\rb\nc\r\nd;e,f\\g');
    if (/[\r\n]/.test(out) || !out.includes('\\;') || !out.includes('\\,') || !out.includes('\\\\')) add('HIGH', 'ICS', `icsEsc leaves a raw line break or unescaped separator: ${JSON.stringify(out)}`);
    else ok('ICS', 'icsEsc escapes \\r, \\n, ; , and \\');
  }
  // 4f. the esc() helper itself
  {
    const sb = makeSandbox({ quiet: true }); sb.run(appJs);
    const e = sb.peek('esc')(`<>"'&`);
    if (e !== '&lt;&gt;&quot;&#39;&amp;') add('CRITICAL', 'XSS', 'esc() does not escape all of < > " \' &'); else ok('XSS', 'esc() escapes < > " \' &');
  }
}

process.on('unhandledRejection', (e) => add('HIGH', 'TEST', 'app code threw while under test: ' + String(e && e.message || e).slice(0, 120)));

(async () => {
  try { await inputTests(); } catch (e) { add('HIGH', 'TEST', 'input tests crashed: ' + (e.stack || e).toString().split('\n').slice(0, 3).join(' | ')); }
  const order = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
  findings.sort((a, b) => order[a.sev] - order[b.sev]);
  for (const f of findings) {
    const gh = f.sev === 'CRITICAL' || f.sev === 'HIGH' ? 'error' : 'warning';
    console.log(`::${gh}::${f.sev} ${f.id} ${f.msg}`);
  }
  const blocking = findings.filter((f) => f.sev === 'CRITICAL' || f.sev === 'HIGH').length;
  console.log(`\n${findings.length} finding(s), ${blocking} blocking`);
  process.exit(blocking ? 1 : 0);
})();
