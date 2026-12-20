// TEEP repo check: syntax, referenced files, privacy.
// Personal patterns come from the PRIVACY_PATTERNS secret (one per line), never from this file.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = process.cwd();
let failed = 0;
const fail = msg => { failed++; console.log('::error::' + msg); };
const ok = msg => console.log('OK  ' + msg);

const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const exists = f => fs.existsSync(path.join(root, f));

// ---------- 1. Syntax ----------
const html = read('index.html');
const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
scripts.forEach((code, i) => {
  try { new vm.Script(code, { filename: `index.html <script #${i + 1}>` }); ok(`index.html script #${i + 1} syntax`); }
  catch (e) { fail(`index.html script #${i + 1}: ${e.message}`); }
});
if (exists('sw.js')) {
  try { new vm.Script(read('sw.js'), { filename: 'sw.js' }); ok('sw.js syntax'); }
  catch (e) { fail(`sw.js: ${e.message}`); }
}

// ---------- 2. Referenced files ----------
const isLocal = u => u && !/^(https?:|data:|mailto:|#|\/\/)/.test(u);
const clean = u => u.replace(/^\.\//, '').split(/[?#]/)[0];
const refs = new Set();

for (const m of html.matchAll(/<(?:link|script|img)\b[^>]*\b(?:href|src)="([^"]+)"/g)) if (isLocal(m[1])) refs.add(clean(m[1]));
const swReg = html.match(/serviceWorker\.register\('([^']+)'/);
if (swReg) refs.add(clean(swReg[1]));

let manifest;
try { manifest = JSON.parse(read('manifest.webmanifest')); ok('manifest.webmanifest is valid JSON'); }
catch (e) { fail(`manifest.webmanifest: ${e.message}`); }
if (manifest) for (const ic of manifest.icons || []) if (isLocal(ic.src)) refs.add(clean(ic.src));

if (exists('sw.js')) {
  const core = read('sw.js').match(/const CORE\s*=\s*\[([\s\S]*?)\]/);
  if (core) for (const m of core[1].matchAll(/'([^']+)'/g)) { const f = clean(m[1]); if (f) refs.add(f); }
}

for (const m of read('README.md').matchAll(/(?:!\[[^\]]*\]\(([^)\s]+)\)|<img[^>]*src="([^"]+)")/g)) {
  const u = m[1] || m[2];
  if (isLocal(u)) refs.add(clean(u));
}

for (const f of [...refs].sort()) exists(f) ? ok(`exists: ${f}`) : fail(`missing file referenced: ${f}`);

// ---------- 3. Privacy ----------
const TEXT = /\.(html|js|json|webmanifest|md|svg|txt|css|yml|yaml)$/i;
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (TEXT.test(e.name)) out.push(path.relative(root, p).split(path.sep).join('/'));
  }
  return out;
}
const files = walk(root);

// 3a. Generic secrets (skip .github, which holds these patterns as text)
const GENERIC = [
  ['email address', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g],
  ['Anthropic/OpenAI key', /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/g],
  ['AWS key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['Bearer token', /Bearer\s+[A-Za-z0-9._-]{20,}/g],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g]
];
for (const f of files.filter(f => !f.startsWith('.github/'))) {
  const t = read(f);
  for (const [name, re] of GENERIC) {
    // the three public contact addresses of the site are meant to be seen
    const hits = (t.match(re) || []).filter(h => !/^(support|accessibility|privacy)@teepapp\.com$/.test(h));
    if (hits.length) fail(`${f}: looks like a ${name} (${hits.length} match${hits.length > 1 ? 'es' : ''})`);
  }
}
ok(`generic secret scan: ${files.length} text files`);

// 3b. Personal data (from secret). Matches are reported without printing the value.
const raw = process.env.PRIVACY_PATTERNS || '';
const patterns = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
if (!patterns.length) {
  if (process.env.CI && process.env.GITHUB_ACTOR === 'dependabot[bot]') console.log('SKIP personal scan (Dependabot run: no secrets, and it only changes action versions)');
  else if (process.env.CI) fail('PRIVACY_PATTERNS secret is missing or empty');
  else console.log('SKIP personal scan (PRIVACY_PATTERNS not set)');
} else {
  const authorOf = h => (h.match(/<meta name="author" content="([^"]*)"/) || [, ''])[1];
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const LETTER = 'A-Za-z\\u0590-\\u05FF';
  patterns.forEach((p, i) => {
    // Word patterns must stand alone (a name does not hit a longer username); others match anywhere.
    const word = new RegExp(`^[${LETTER}\\s]+$`).test(p);
    const re = new RegExp(word ? `(?<![${LETTER}])${esc(p)}(?![${LETTER}])` : esc(p), 'g');
    for (const f of files) {
      // The portfolio pages (Hebrew and English) and the privacy page may show the owner's name: a pattern that sits inside its
      // <meta name="author"> is allowed in those three files only. Everything else still fails.
      if (['case-study.html', 'case-study-en.html', 'privacy.html'].includes(f) && authorOf(read(f)).includes(p)) continue;
      const n = (read(f).match(re) || []).length;
      if (n) fail(`${f}: contains personal pattern #${i + 1} (${n}x)`);
    }
  });
  ok(`personal scan: ${patterns.length} patterns`);
}

console.log(failed ? `\n${failed} problem(s) found` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
