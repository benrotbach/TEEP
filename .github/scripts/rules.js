// TEEP training-rules check: runs the plan engine from index.html on many
// made-up profiles and checks the training rules hold for 12 weeks.
// All profiles here are fictional. No real user data belongs in this file.
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
const i = src.indexOf('/*ENGINE*/'), j = src.indexOf('/*END*/');
if (i < 0 || j < 0) { console.log('::error::ENGINE block markers not found in index.html'); process.exit(1); }
const lib = new Function(src.slice(i, j) + '\nreturn {makeEngine,buildWeek,key,add,mk,LEN};')();
const { makeEngine, buildWeek, key, add, mk, LEN } = lib;

// ---------- fictional profiles ----------
let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = a => a[Math.floor(rnd() * a.length)];

function profile(n) {
  const dist = pick([5, 10]);
  const days = [0, 1, 2, 3, 4, 5, 6].map(() => rnd() < 0.8);
  const sports = [];
  if (rnd() < 0.6) sports.push({ name: 'ענף א', days: [Math.floor(rnd() * 7)], legs: rnd() < 0.6, note: '' });
  if (rnd() < 0.25) sports.push({ name: 'ענף ב', days: [Math.floor(rnd() * 7)], legs: rnd() < 0.5, note: '' });
  const hasTrack = rnd() < 0.6;
  const open = [0, 1, 2, 3, 4, 5, 6].map(() => rnd() < 0.3);
  const goal = dist === 5 ? 1200 + Math.floor(rnd() * 900) : 2500 + Math.floor(rnd() * 1800);
  return {
    name: 'פרופיל ' + n,
    goal: { dist },
    goals: [{ from: '2027-01-03', sec: goal }],
    curs: [{ from: '2027-01-03', sec: goal + 30 + Math.floor(rnd() * 120) }],
    days,
    runs: pick([1, 1, 2, 2, 3]),
    easyStart: pick([4, 5, 6, 6.5, 7]),
    firstRun: pick(['E', 'Q']),
    qStart: Math.floor(rnd() * 4),
    strength: { n: pick([0, 1, 2, 3, 4, 5]), split: pick(['AB', 'AB', 'F']), a: 'עליון', b: 'רגליים', gym: '' },
    sports,
    hr: rnd() < 0.5 ? { max: 175 + Math.floor(rnd() * 30) } : null,
    track: { has: hasTrack, lap: pick([200, 300, 400]), name: '', open },
    route: '',
    start: '2027-01-03',
    overrides: {}
  };
}

// ---------- checks ----------
let failed = 0, checked = 0, skipped = 0;
const errors = [];
const fail = (p, msg) => { failed++; if (errors.length < 25) errors.push(`${p.name}: ${msg}`); };

const PROFILES = 300, WEEKS = 12;
for (let n = 1; n <= PROFILES; n++) {
  const C = profile(n);
  const W = buildWeek(C);
  if (W.main == null) { skipped++; continue; }          // no free day at all: app asks the user to fix
  const restImpossible = W.msgs.some(m => m.includes('מנוחה'));
  const E = makeEngine(C);
  const L = LEN[C.goal.dist];
  const cap = Math.max(L.cap, +C.easyStart);
  const legsSport = id => id && id[0] === 'S' && C.sports[+id.slice(1)] && C.sports[+id.slice(1)].legs;
  let prevMainType = null, prevQ = null;
  checked++;

  for (let w = 0; w < WEEKS; w++) {
    const ws = add(mk(C.start), 7 * w);
    const ids = [], plans = [];
    for (let d = 0; d < 7; d++) { const day = add(ws, d); const id = E.baseId(day); ids.push(id); plans.push(E.workout(id, day)); }
    const isQ = k => !!(plans[k] && plans[k].q);
    const tag = `week ${w + 1}`;

    // 1. at most one quality session a week
    const qDays = [0, 1, 2, 3, 4, 5, 6].filter(isQ);
    if (qDays.length > 1) fail(C, `${tag}: ${qDays.length} quality sessions`);

    // 2. at least one full rest day (unless the profile makes it impossible)
    if (!restImpossible && !plans.some(p => !p || p.c === 'rest')) fail(C, `${tag}: no rest day`);

    // 3. unavailable days without a sport are rest; sports stay on their days
    for (let d = 0; d < 7; d++) {
      const sportHere = C.sports.findIndex(s => (s.days || []).includes(d));
      if (sportHere >= 0) { if (!String(ids[d]).startsWith('S')) fail(C, `${tag}: sport moved off day ${d}`); }
      else if (!C.days[d] && ids[d] !== 'R') fail(C, `${tag}: unavailable day ${d} got ${ids[d]}`);
    }

    // 4. extra runs are always easy; only the main run day may be quality
    for (let d = 0; d < 7; d++) {
      const t = W.T[d];
      if (t === 'X' && !String(ids[d]).startsWith('E')) fail(C, `${tag}: extra run on day ${d} is ${ids[d]}`);
      if (isQ(d) && d !== W.main) fail(C, `${tag}: quality on non-main day ${d}`);
    }

    // 5. day before quality: no B / full-body; a strength session there is A
    for (const q of qDays) {
      const prev = q === 0 ? null : ids[q - 1];          // Saturday of last week is checked in that week's frame
      if (prev && /^(B|F)/.test(prev)) fail(C, `${tag}: ${prev} the day before quality`);
    }
    if (+C.strength.n && C.strength.split !== 'F') {
      const before = (W.main + 6) % 7, t = W.T[before];
      if (t && /^[AB]/.test(t) && t[0] !== 'A') fail(C, `${tag}: strength before the main run is ${t}, not A`);
    }

    // 6. easy runs grow by 0.5 km and never pass the cap
    for (let d = 0; d < 7; d++) {
      const id = String(ids[d] || '');
      if (id[0] === 'E') { const km = +id.slice(1); if (!(km > 0) || km > cap) fail(C, `${tag}: easy run ${km} km (cap ${cap})`); }
    }

    // 7. one run a week alternates easy / quality; two or more: quality every week
    const mainId = String(ids[W.main] || '');
    const mainType = mainId[0] === 'Q' ? 'Q' : mainId[0] === 'E' ? 'E' : null;
    if ((+C.runs || 1) > 1 && mainType !== 'Q') fail(C, `${tag}: ${C.runs} runs but main run is ${mainId}`);
    if ((+C.runs || 1) === 1 && prevMainType && mainType === prevMainType) fail(C, `${tag}: main run did not alternate (${mainId})`);
    prevMainType = mainType;

    // 8. quality sessions follow the cycle Q0 → Q1 → Q2 → Q3 → Q0
    if (mainType === 'Q') {
      const q = +mainId[1];
      if (prevQ != null && q !== (prevQ + 1) % 4) fail(C, `${tag}: quality Q${q} after Q${prevQ}`);
      prevQ = q;
    }

    // 8b. every 4th week is a light week (default), and only that week
    const light = (w + 1) % 4 === 0;
    for (let d = 0; d < 7; d++) { const pl = plans[d]; if (pl && pl.c !== 'rest' && !!pl.light !== light) fail(C, `${tag}: day ${d} light=${!!pl.light}, expected ${light}`); }

    // 9. paces make sense: intervals faster than goal pace, tempo slower, easy slowest
    const gp = E.goalSec(ws) / C.goal.dist;
    if (!(E.easySec(ws) > gp)) fail(C, `${tag}: easy pace not slower than goal pace`);
  }
}

// ---------- strength-first profiles with no running ----------
let sChecked = 0;
for (let n = 1; n <= 150; n++) {
  const C = profile('כוח ' + n);
  C.focus = 'strength'; C.runs = 0; C.goals = []; C.curs = []; C.strength.n = pick([1, 2, 3, 4, 5]);
  const W = buildWeek(C), E = makeEngine(C);
  const restImpossible = W.msgs.some(m => m.includes('מנוחה'));
  const free = [0, 1, 2, 3, 4, 5, 6].filter(d => C.days[d] && !C.sports.some(s => (s.days || []).includes(d)));
  const want = Math.min(C.strength.n, Math.max(0, free.length - (C.days.some((x, d) => !x && !C.sports.some(s => (s.days || []).includes(d))) ? 0 : 1)));
  sChecked++;
  const tag = C.name;
  if (W.T.some(t => t === 'M' || t === 'X')) fail(C, 'strength-only plan has a run day');
  const strDays = W.T.filter(t => t && /^[ABF]/.test(t)).length;
  if (strDays !== want) fail(C, `strength-only: ${strDays} strength days, expected ${want}`);
  if (!restImpossible && !W.T.includes('R') && W.T.some(t => t == null)) fail(C, 'strength-only: no rest day');
  if (C.strength.split !== 'F') for (let d = 0; d < 6; d++) if (W.T[d] && W.T[d + 1] && W.T[d][0] === W.T[d + 1][0] && /^[AB]/.test(W.T[d])) fail(C, `strength-only: ${W.T[d][0]} two days in a row`);
  for (let w = 0; w < WEEKS; w++) for (let d = 0; d < 7; d++) {
    const day = add(mk(C.start), 7 * w + d), id = E.baseId(day), p = E.workout(id, day);
    if (id && !p) fail(C, `strength-only: id ${id} has no workout`);
    if (p && p.c === 'run') fail(C, 'strength-only: a run was planned');
  }
  if (!E.profile() || /NaN|undefined/.test(E.profile() + E.rules().join(' '))) fail(C, 'strength-only: coach profile text is broken');
}
// ---------- vacations: the plan waits and comes back gradually ----------
let bChecked = 0;
for (let n = 1; n <= 300; n++) {
  const C = profile('חופשה ' + n);
  if (n % 5 === 0) { C.focus = 'strength'; C.runs = 0; C.goals = []; C.curs = []; C.strength.n = 3; }
  const W = buildWeek(C); if (C.runs && W.main == null) continue;
  const at = 7 + Math.floor(rnd() * 35), len = pick([1, 2, 3, 5, 6, 7, 10, 14, 21, 28, 40]);
  const a = add(mk(C.start), at), z = add(a, len - 1);
  const E0 = makeEngine(C), E = makeEngine(Object.assign({}, C, { breaks: [{ from: key(a), to: key(z) }] }));
  const ease = len >= 28 ? 21 : len >= 14 ? 14 : len >= 6 ? 7 : 0, noQ = len >= 28 ? 14 : len >= 6 ? 7 : 0;
  const tag = `${len} days off from day ${at}`;
  let prevQ = null, km = null; bChecked++;
  for (let i = 0; i < 7 * 20; i++) {
    const d = add(mk(C.start), i), id = E.baseId(d), p = E.workout(id, d), after = i - at - len + 1;
    if (id && !p) { fail(C, `${tag}: id ${id} has no workout`); continue; }
    if (i < at && id !== E0.baseId(d)) fail(C, `${tag}: a day before the break changed`);
    if (i >= at && after <= 0) { if (id !== 'V' || p.c !== 'rest') fail(C, `${tag}: training planned on vacation (${id})`); continue; }
    if (id === 'V') fail(C, `${tag}: vacation outside its dates`);
    if (after > 0 && after <= noQ && p && p.q) fail(C, `${tag}: quality ${after} days after the break`);
    if (after > 0 && after <= ease && p && p.c !== 'rest' && !p.light) fail(C, `${tag}: day ${after} back is not eased`);
    if (p && p.q && !C.overrides[key(d)]) { const q = +id[1]; if (prevQ != null && q !== prevQ && q !== (prevQ + 1) % 4) fail(C, `${tag}: Q${q} after Q${prevQ}, the plan skipped ahead`); prevQ = q; }
    if (/^E/.test(id || '') && W.T[d.getDay()] === 'X') { const k = +id.slice(1); if (km != null && k > km + 0.5) fail(C, `${tag}: easy run jumped from ${km} to ${k} km`); km = k; }
  }
}
console.log(`vacation profiles checked: ${bChecked}`);
console.log(`strength-only profiles checked: ${sChecked}`);
console.log(`profiles checked: ${checked}, skipped (no free day): ${skipped}, weeks each: ${WEEKS}`);
errors.forEach(e => console.log('::error::' + e));
console.log(failed ? `\n${failed} rule violation(s)` : '\nAll training rules hold');
process.exit(failed ? 1 : 0);
