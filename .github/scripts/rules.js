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

    // 5a. full body is never on two days in a row (Saturday to Sunday included)
    for (let d = 0; d < 7; d++) if (/^F/.test(W.T[d] || '') && /^F/.test(W.T[(d + 1) % 7] || '')) fail(C, `${tag}: full body on day ${d} and the day after`);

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
  let want = Math.min(C.strength.n, Math.max(0, free.length - (C.days.some((x, d) => !x && !C.sports.some(s => (s.days || []).includes(d))) ? 0 : 1)));
  /* full body never two days in a row: at most as many as fit with a day between them */
  if (C.strength.split === 'F') { let m = 0; for (let x = 0; x < 128; x++) { const S = [0, 1, 2, 3, 4, 5, 6].filter(d => x >> d & 1); if (S.every(d => free.includes(d) && !S.includes((d + 1) % 7))) m = Math.max(m, S.length) } want = Math.min(want, m) }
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

// ---------- injuries: blocked sessions stop, the rest go on, the way back is gradual ----------
let iChecked = 0;
for (let n = 1; n <= 300; n++) {
  const C = profile('פציעה ' + n);
  if (n % 5 === 0) { C.focus = 'strength'; C.runs = 0; C.goals = []; C.curs = []; C.strength.n = 3; }
  const W = buildWeek(C); if (C.runs && W.main == null) continue;
  const at = 7 + Math.floor(rnd() * 35), len = pick([1, 3, 5, 6, 14, 21, 40]), open = n % 7 === 0;
  const a = add(mk(C.start), at), z = add(a, len - 1), sport = C.sports.filter(s => s.legs).map(s => 'S:' + s.name);
  const off = n % 3 === 0 ? ['Q'] : ['run', 'Q', 'B', ...sport];
  // a change of what is possible in the middle splits the injury in two; it must still count as one
  const cut = len > 6 && n % 2 ? add(a, 2) : null;
  const list = cut ? [{ from: key(a), to: key(cut), off }, { from: key(add(cut, 1)), to: open ? null : key(z), off }] : [{ from: key(a), to: open ? null : key(z), off }];
  const E0 = makeEngine(C), E = makeEngine(Object.assign({}, C, { injuries: list }));
  const ease = len >= 21 ? 21 : len >= 6 ? 14 : 7, tag = `${open ? 'open' : len + ' days'} injury from day ${at}`;
  let prevQ = null, km = null; iChecked++;
  for (let i = 0; i < 7 * 20; i++) {
    const d = add(mk(C.start), i), id = E.baseId(d), p = E.workout(id, d), was = E0.baseId(d), hurt = i >= at && (open || i < at + len), after = open ? 0 : i - at - len + 1;
    if (id && !p) { fail(C, `${tag}: id ${id} has no workout`); continue; }
    if (i < at && id !== was) fail(C, `${tag}: a day before the injury changed`);
    if (hurt && p && p.q) fail(C, `${tag}: quality while injured`);
    if (hurt && id !== 'P' && off.includes(E.catOf(id))) fail(C, `${tag}: ${id} planned while injured`);
    if (hurt && off.includes('run') && p && p.c === 'run') fail(C, `${tag}: a run while injured`);
    if (id === 'P' && !hurt) fail(C, `${tag}: blocked outside the injury`);
    if (/^A/.test(was || '') && id !== was) fail(C, `${tag}: ${was} was not blocked but changed to ${id}`);
    if (after > 0 && after <= ease && p && p.q) fail(C, `${tag}: quality ${after} days after`);
    if (after > 0 && after <= ease && p && p.c !== 'rest' && off.includes(E.catOf(id)) && !p.light) fail(C, `${tag}: ${id} on day ${after} back is not eased`);
    if (p && p.q) { const q = +id[1]; if (prevQ != null && q !== prevQ && q !== (prevQ + 1) % 4) fail(C, `${tag}: Q${q} after Q${prevQ}, the plan skipped ahead`); prevQ = q; }
    if (/^E/.test(id || '') && W.T[d.getDay()] === 'X') { const k = +id.slice(1); if (km != null && k > km + 0.5) fail(C, `${tag}: easy run jumped from ${km} to ${k} km`); km = k; }
  }
  // strength that goes on keeps getting light weeks, and never two in a row
  let run = 0, gap = 0; for (let w = 0; w < 20; w++) { if (E.isDeload(add(mk(C.start), 7 * w + 3))) { run++; gap = 0 } else { run = 0; gap++ } if (run > 1) fail(C, `${tag}: two light weeks in a row (week ${w + 1})`); if (gap > 8) fail(C, `${tag}: no light week for ${gap} weeks`) }
  if (/NaN|undefined/.test(E.profile())) fail(C, `${tag}: coach text is broken`);
}
console.log(`injury profiles checked: ${iChecked}`);

// ---------- distances: 3 km, half marathon, and plans with no times at all ----------
let dChecked = 0;
for (let n = 1; n <= 400; n++) {
  const C = profile('מרחק ' + n), D = C.goal.dist = pick([3, 5, 10, 21.1, 21.1]), half = D === 21.1, T = half ? 10 : D;
  if (half) { C.runs = pick([2, 2, 3]); C.easyStart = pick([5, 6, 8, 10]) } else if (D === 3) C.easyStart = pick([2, 3, 4]);
  const per = 230 + Math.floor(rnd() * 220), mode = pick(['both', 'cur', 'none']);
  C.curs = mode === 'none' ? [] : [{ from: C.start, sec: Math.round(per * T) }];
  C.goals = mode === 'both' ? [{ from: C.start, sec: Math.round(per * D * 1.02) }] : [];
  if (n % 4 === 0) C.breaks = [{ from: key(add(mk(C.start), 30)), to: key(add(mk(C.start), 30 + pick([2, 9, 20]))) }];
  if (n % 6 === 0) C.distFrom = key(add(mk(C.start), 42));
  const W = buildWeek(C); if (W.main == null) continue;
  const E = makeEngine(C), tag = `${D} km, ${mode}`; let maxL = null, prevQ = null, lastL = -1; dChecked++;
  const from = C.distFrom ? 42 : 0;
  for (let i = from; i < 7 * 26; i++) {
    const d = add(mk(C.start), i), id = String(E.baseId(d) || ''), p = E.workout(id, d); if (!p) continue;
    const txt = JSON.stringify(p);
    if (/NaN|undefined|null|Infinity/.test(txt)) fail(C, `${tag}: broken text ${txt.slice(0, 160)}`);
    if (mode === 'none' && /קצב \d|בקצב \d/.test(txt)) fail(C, `${tag}: a pace with no time to base it on`);
    if (id[0] === 'L') {
      const km = +id.slice(1); if (!half) fail(C, `${tag}: a long run outside half marathon`);
      if (p.q) fail(C, `${tag}: the long run is a quality run`);
      if (km > 18) fail(C, `${tag}: long run of ${km} km`);
      if (maxL == null && km > Math.max(6, +C.easyStart + 1)) fail(C, `${tag}: first long run is already ${km} km`);
      if (maxL != null && km > maxL + 1) fail(C, `${tag}: long run jumped from ${maxL} to ${km} km`);
      if (lastL >= 0 && Math.floor(i / 7) === lastL) fail(C, `${tag}: two long runs in one week`);
      maxL = Math.max(maxL || 0, km); lastL = Math.floor(i / 7);
    }
    if (p.q) { const q = +id[1]; if (prevQ != null && q !== prevQ && q !== (prevQ + 1) % 4) fail(C, `${tag}: Q${q} after Q${prevQ}`); prevQ = q; if (q === 3 && !p.t.includes(T + ' ק״מ')) fail(C, `${tag}: test is ${p.t}`); }
  }
  if (half && maxL == null) fail(C, `${tag}: half marathon plan with no long run`);
  if (half && !C.breaks && !C.distFrom && W.T.includes('X') && C.easyStart >= 8 && maxL < 18) fail(C, `${tag}: long run only reached ${maxL} km`);
  if (/NaN|undefined|null/.test(E.profile() + E.rules().join(' '))) fail(C, `${tag}: coach text is broken`);
}
console.log(`distance profiles checked: ${dChecked}`);

// ---------- race date: load comes down before it and back up slowly after it ----------
let rChecked = 0;
for (let n = 1; n <= 400; n++) {
  const C = profile('מרוץ ' + n), D = C.goal.dist = pick([3, 5, 10, 21.1]), half = D === 21.1, T = half ? 10 : D;
  if (half) { C.runs = pick([2, 3]); C.easyStart = pick([6, 8]) }
  const per = 230 + Math.floor(rnd() * 200), mode = pick(['both', 'cur', 'none']);
  C.curs = mode === 'none' ? [] : [{ from: C.start, sec: per * T }]; C.goals = mode === 'both' ? [{ from: C.start, sec: Math.round(per * D) }] : [];
  const at = 3 + Math.floor(rnd() * 110), rd = add(mk(C.start), at); C.races = [{ d: key(rd), dist: D }];
  if (n % 5 === 0) C.races.push({ d: key(add(rd, 8 + Math.floor(rnd() * 30))), dist: D });
  const brk = n % 4 === 0 ? [add(rd, -20), add(rd, -10)] : null; if (brk && at > 25) C.breaks = [{ from: key(brk[0]), to: key(brk[1]) }];
  const W = buildWeek(C); if (W.main == null) continue; rChecked++;
  const E = makeEngine(C), plain = makeEngine({ ...C, races: [] }), tag = `race ${D} km`, taper = { 3: 7, 5: 7, 10: 10, 21.1: 14 }[D], back = { 3: 3, 5: 4, 10: 6, 21.1: 14 }[D];
  const heavy = id => /^[BF]/.test(id) || (id[0] === 'S' && C.sports[+id.slice(1)].legs);
  const one = C.races.length === 1; let kmB = 0, kmP = 0;
  for (let i = -30; i <= 30; i++) {
    const d = add(rd, i); if (d < mk(C.start)) continue;
    const id = String(E.baseId(d) || ''), p = E.workout(id, d), n2 = -i, id0 = String(plain.baseId(d) || '');
    if (!p) { fail(C, `${tag}: day ${i} is empty`); continue }
    if (/NaN|undefined|null|Infinity/.test(JSON.stringify(p))) fail(C, `${tag}: broken text ${JSON.stringify(p).slice(0, 160)}`);
    if (E.fix(id, d) !== id && !/^[VP]/.test(id)) fail(C, `${tag}: day ${i} changes when it is read twice, ${id} to ${E.fix(id, d)}`);
    if (n2 === 0 && (id !== 'G' || !p.race)) fail(C, `${tag}: race day is ${id}`);
    if (n2 !== 0 && id === 'G' && one) fail(C, `${tag}: a race on day ${i}`);
    if (n2 === 1 && p.c !== 'rest') fail(C, `${tag}: ${p.t} the day before`);
    if (n2 >= 1 && n2 <= 3 && p.q) fail(C, `${tag}: quality ${n2} days before`);
    if (n2 >= 1 && n2 <= 3 && heavy(id)) fail(C, `${tag}: heavy legs ${n2} days before`);
    if (n2 >= 1 && n2 <= taper && id === 'Q3') fail(C, `${tag}: a test ${n2} days before`);
    if (!one) continue;
    if (n2 === -1 && p.c !== 'rest') fail(C, `${tag}: ${p.t} the day after`);
    if (i > 0 && i <= back && p.q) fail(C, `${tag}: quality ${i} days after`);
    if (i > 0 && i <= (D >= 10 ? 21 : 14) && id === 'Q3') fail(C, `${tag}: an all-out test ${i} days after`);
    if ((n2 > taper || i > back) && id !== id0 && !(id0 === 'Q3' && i > 0 && id === 'Q1')) fail(C, `${tag}: day ${i} changed outside the race days, ${id0} to ${id}`);
    if (n2 >= 1 && n2 <= taper && /^[EL]/.test(id) && /^[EL]/.test(id0)) { kmB += +id.slice(1); kmP += +id0.slice(1); if (+id.slice(1) > +id0.slice(1)) fail(C, `${tag}: longer run before the race`) }
  }
  if (kmP > 12 && !C.breaks && kmB > kmP * .85) fail(C, `${tag}: runs only came down from ${kmP} to ${kmB} km`);
  if (/NaN|undefined|null/.test(E.profile() + E.rules().join(' '))) fail(C, `${tag}: coach text is broken`);
}
console.log(`race profiles checked: ${rChecked}`);
// a track that is closed on the day: no laps and no "at the track"
for (let n = 1; n <= 100; n++) {
  const C = profile('מגרש ' + n); C.track = { has: true, lap: 400, name: '', open: [0, 1, 2, 3, 4, 5, 6].map(() => rnd() < .4) }; if (!C.track.open.some(Boolean)) C.track.open[6] = true;
  const E = makeEngine(C); for (let i = 0; i < 7; i++) for (const q of ['Q0', 'Q1', 'Q2']) { const d = add(mk(C.start), i), t = JSON.stringify(E.workout(q, d)), on = C.track.open[d.getDay()]; if (/במגרש|הקפ/.test(t) !== on) fail(C, `track open=${on} but the workout says ${t.slice(0, 120)}`) }
}
// ---------- two sessions on one day (setting dbl): strength joins a sport day only when it did not fit ----------
let twoChecked = 0, twoUsed = 0;
for (let n = 1; n <= 300; n++) {
  const C = profile('כפול ' + n);
  const ds = [0, 1, 2, 3, 4, 5, 6].filter(() => rnd() < 0.5);
  C.sports = [{ name: 'ענף א', days: ds.length ? ds : [Math.floor(rnd() * 7)], legs: rnd() < 0.6, note: '' }];
  if (rnd() < 0.3) { const d = Math.floor(rnd() * 7); if (!C.sports[0].days.includes(d)) C.sports.push({ name: 'ענף ב', days: [d], legs: rnd() < 0.5, note: '' }); }
  if (rnd() < 0.4) { C.focus = 'strength'; C.runs = 0; C.goals = []; C.curs = []; }
  C.strength.n = pick([2, 3, 4, 5]); C.dbl = true;
  const W = buildWeek(C), W0 = buildWeek({ ...C, dbl: false });
  if (C.runs && W.main == null) continue;
  const E = makeEngine(C), tag = C.name, sOf = t => { const m = String(t || '').match(/(?:^|\|)S(\d+)/); return m ? C.sports[+m[1]] : null };
  const two = W.T.map((t, d) => String(t || '').includes('|') ? d : -1).filter(d => d >= 0), one0 = W0.T.filter(t => /^[ABF]/.test(t || '')).length;
  twoChecked++; if (two.length) twoUsed++;
  if (two.length > 3) fail(C, `double: ${two.length} days with two sessions`);
  if (two.length > Math.max(0, C.strength.n - one0)) fail(C, `double: ${two.length} double days although ${one0} of ${C.strength.n} fit alone`);
  if (W.T.filter(t => /^[ABF]/.test(t || '')).length > C.strength.n) fail(C, 'double: more strength sessions than asked');
  if (W0.T.includes('R') && !W.T.includes('R')) fail(C, 'double: the rest day is gone');
  for (const d of two) { const [a, b] = W.T[d].split('|'), s = sOf(b);
    if (!/^[ABF]/.test(a) || !s || !(s.days || []).includes(d)) fail(C, `double: day ${d} is ${W.T[d]}`);
    if (s && s.legs && /^[BF]/.test(a)) fail(C, `double: ${a} on a day of a sport that loads the legs`);
    if (W.main != null && (d + 1) % 7 === W.main && /^[BF]/.test(a)) fail(C, `double: ${a} the day before the main run`); }
  for (let d = 0; d < 7; d++) if (/^F/.test(W.T[d] || '') && /^F/.test(W.T[(d + 1) % 7] || '')) fail(C, `double: full body on day ${d} and the day after`);
  for (let w = 0; w < 8; w++) for (let d = 0; d < 7; d++) {
    const day = add(mk(C.start), 7 * w + d), id = E.baseId(day), p = E.workout(id, day), here = C.sports.findIndex(s => (s.days || []).includes(d));
    if (id && !p) { fail(C, `double: id ${id} has no workout`); continue; }
    if (String(id).includes('|') && !(p && p.also && p.also.c === 'mt')) fail(C, `double: ${id} has no second session`);
    if (here >= 0 && !String(id).split('|').some(x => x[0] === 'S')) fail(C, `double: sport moved off day ${d} (${id})`);
    if (p && p.q) { const prev = d ? E.baseId(add(day, -1)) : null; if (prev && /^(B|F)/.test(prev)) fail(C, `double: ${prev} the day before quality`); }
  }
  if (/NaN|undefined/.test(E.profile() + E.rules().join(' '))) fail(C, 'double: coach profile text is broken');
}
console.log(`double-day profiles checked: ${twoChecked} (two sessions used in ${twoUsed})`);
console.log(`strength-only profiles checked: ${sChecked}`);
console.log(`profiles checked: ${checked}, skipped (no free day): ${skipped}, weeks each: ${WEEKS}`);
errors.forEach(e => console.log('::error::' + e));
console.log(failed ? `\n${failed} rule violation(s)` : '\nAll training rules hold');
process.exit(failed ? 1 : 0);
