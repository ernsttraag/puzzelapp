import * as CFG from './config.js';
import { initScan, openScan, isScanning } from './scan.js';
const firebaseConfig = CFG.firebaseConfig, SCAN_URL = (CFG.scanUrl || '').replace(/\/+$/, '');
import { initializeApp, getAuth, signInAnonymously, onAuthStateChanged, GoogleAuthProvider, linkWithPopup, signInWithPopup, signInWithCredential, signOut, sendSignInLinkToEmail, isSignInWithEmailLink, signInWithEmailLink, EmailAuthProvider, linkWithCredential, getFirestore, doc, collection, getDoc, setDoc, updateDoc, deleteDoc, onSnapshot, query, where, serverTimestamp, deleteField } from './vendor/firebase.js';

const $ = s => document.querySelector(s);
const LS = 'puzzelapp.v1';
const store = { get() { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) { return {}; } }, set(v) { try { localStorage.setItem(LS, JSON.stringify(v)); } catch (e) {} } };
const local = Object.assign({ name: '', cur: null }, store.get());
if (local.nameSet === undefined) { local.nameSet = !!local.name && local.name !== 'Puzzelaar'; store.set(local); } // oudere versies kenden dit veld niet
const COLORS = ['#e53935', '#8e24aa', '#1e88e5', '#00897b', '#f4511e', '#6d4c41', '#3949ab', '#c0ca33'];

const DEMO_GRID = ["....#....", ".#.#.#.#.", ".........", ".#.#.#.#.", "....#....", ".#.#.#.#.", ".........", ".#.#.#.#.", "....#...."];
const DEMO_A = ["Rivier stroomt door een rijk land", "Vrucht die je in een boom laat hangen", "Verwarde reiziger zoekt rust in het oosten", "Water bij de dijk is geen zee", "Kort gezegd: een koe in de wei", "Ingewikkelde oplossing voor wie niet raden kan", "Begin elk nieuw jaar opnieuw", "Schip zonder kapitein vaart toch"];
const DEMO_D = ["Puzzelaar die alles omgekeerd ziet", "Hij staat aan het hoofd van de klas", "Klein dier verstopt in het kasteel", "Een deel van de rok", "Wie zoekt die vindt, aldus de detective", "Laatste woord van de dag"];

let app, auth, db, uid = null;
let groups = [], groupsReady = false;
const spaces = {}; // groepscode -> {list, ready, un}
let P = null, slots = [], cur = { r: 0, c: 0 }, dir = 'a', edit = false, popFor = null, ro = false;
let VIEW = 'boot', GROUP = null, backTo = '#menu';
let others = [];

/* ---------- puzzellogica ---------- */
const rows = g => g.length, cols = g => g[0].length;
const blk = (g, r, c) => r < 0 || c < 0 || r >= g.length || c >= g[0].length || g[r][c] === '#';
function computeSlots(g) {
  const out = []; let n = 0;
  for (let r = 0; r < rows(g); r++) for (let c = 0; c < cols(g); c++) {
    if (blk(g, r, c)) continue;
    const sa = blk(g, r, c - 1) && !blk(g, r, c + 1), sd = blk(g, r - 1, c) && !blk(g, r + 1, c);
    if (sa || sd) n++;
    if (sa) { const cells = []; for (let k = c; !blk(g, r, k); k++) cells.push([r, k]); out.push({ dir: 'a', r, c, num: String(n), cells }); }
    if (sd) { const cells = []; for (let k = r; !blk(g, k, c); k++) cells.push([k, c]); out.push({ dir: 'd', r, c, num: String(n), cells }); }
  }
  return out;
}
/* Zweedse puzzel: de omschrijvingen staan in vakjes van het rooster; elke omschrijving wijst naar het vakje waar het antwoord begint */
const isZw = p => !!p && p.type === 'zw';
/* Codekraker: elk wit vakje heeft een cijfer; hetzelfde cijfer is overal dezelfde letter */
const isCd = p => !!p && p.type === 'cd';
/* Filippine: elk antwoord op een eigen regel; gelijke cijfers zijn gelijke letters; de gekleurde balk geeft de oplossing.
   fw = regels: { n: nummer, s: aantal lege vakjes ervoor, t: cijfer per vakje (0 = geen), b: vakjes in de balk } */
const isFi = p => !!p && p.type === 'fi';
const isNum = p => isCd(p) || isFi(p);
/* Met p.W (breedte) lopen de antwoorden achter elkaar door over de regels, met een zwart nummervakje ervoor;
   p.so = regels van het oplossingsdiagram eronder: { t: cijfer per vakje, -1 = zwart } */
const fiPos = p => { let k = 0; return p.fw.map(w => { const s = k; k += w.t.length + 1; return s; }); };
function fiDerive(p) {
  if (p.W) {
    const W = p.W, rowsG = []; p.num = {}; p.bar = []; let line = '';
    for (const w of p.fw) { line += '#' + '.'.repeat(w.t.length); }
    for (let i = 0; i < line.length; i += W) rowsG.push(line.slice(i, i + W).padEnd(W, '#'));
    const ps = fiPos(p); p.fw.forEach((w, j) => w.t.forEach((n, i) => { const k = ps[j] + 1 + i; if (n) p.num[(k / W | 0) + ',' + k % W] = n; }));
    p.top = rowsG.length;
    if (p.so && p.so.length) { rowsG.push('#'.repeat(W)); p.so.forEach((o, j) => { rowsG.push(Array.from({ length: W }, (_, c) => (o.t[c] == null || o.t[c] < 0) ? '#' : '.').join('')); o.t.forEach((n, c) => { if (n >= 0) { const k = (p.top + 1 + j) + ',' + c; p.bar.push(k); if (n) p.num[k] = n; } }); }); }
    p.grid = rowsG; return p;
  }
  const C = Math.max(3, ...p.fw.map(w => 1 + w.s + w.t.length)); p.num = {}; p.bar = [];
  p.grid = p.fw.map((w, r) => { w.t.forEach((n, i) => { if (n) p.num[r + ',' + (1 + w.s + i)] = n; }); w.b.forEach(i => p.bar.push(r + ',' + (1 + w.s + i))); return ('#'.repeat(1 + w.s) + '.'.repeat(w.t.length)).padEnd(C, '#'); });
  return p;
}
const fiSlots = p => {
  if (!p.W) return fiRows(p);
  const W = p.W, ps = fiPos(p), xy = k => [k / W | 0, k % W];
  const out = p.fw.map((w, j) => { const cells = w.t.map((_, i) => xy(ps[j] + 1 + i)); return { dir: 'a', r: cells[0][0], c: cells[0][1], num: String(w.n), cells, lab: xy(ps[j]) + '' }; });
  let cur = null; (p.so || []).forEach((o, j) => { for (let c = 0; c < W; c++) { if (!(o.t[c] >= 0)) { cur = null; continue; } if (!cur) { cur = { dir: 'a', r: p.top + 1 + j, c, num: 'opl' + (out.length + 1), cells: [], sol: true }; out.push(cur); } cur.cells.push([p.top + 1 + j, c]); } });
  return out;
};
const fiAt = (r, c) => { // vakje -> [lijst met cijfers, plaats, regel]
  if (!P.W) return [P.fw[r].t, c - 1 - P.fw[r].s, P.fw[r]];
  if (r > P.top) return [P.so[r - P.top - 1].t, c, null];
  const k = r * P.W + c, ps = fiPos(P); let j = ps.length - 1; while (j > 0 && ps[j] > k) j--; return [P.fw[j].t, k - ps[j] - 1, P.fw[j]];
};
const fiRows = p => p.fw.map((w, r) => ({ dir: 'a', r, c: 1 + w.s, num: String(w.n), cells: w.t.map((_, i) => [r, 1 + w.s + i]) }));
function wordEnds(t, len) { // plaatsen waar een woord eindigt, bijv. (4,11,6) -> 3 en 14
  const m = String(t).match(/\(([\d\s,.\-–/]+)\)[\s.]*$/), out = new Set(); if (!m || enumLen(t) !== len) return out;
  let k = 0; for (const x of m[1].match(/\d+/g)) { k += +x; if (k < len) out.add(k - 1); } return out;
}
const cdNum = (r, c) => (P.num || {})[r + ',' + c] || 0;
function cdGivenCells(p) { const out = {}; for (const [k, n] of Object.entries(p.num || {})) if (p.given && p.given[n]) out[k.replace(',', '_')] = p.given[n]; return out; }
function zwCl(zw) { const cl = { a: {}, d: {} }; zw.forEach((z, i) => { cl[z.d][String(i + 1)] = z.t; }); return cl; }
function zwSlots(p) {
  return p.zw.map((z, i) => {
    const cells = []; let r = z.sr, c = z.sc;
    while (!blk(p.grid, r, c)) { cells.push([r, c]); if (z.d === 'a') c++; else r++; }
    return { dir: z.d, r: z.sr, c: z.sc, num: String(i + 1), cells, zr: z.r, zc: z.c };
  }).filter(s => s.cells.length);
}
const buildSlots = p => isZw(p) ? zwSlots(p) : isFi(p) ? fiSlots(p) : computeSlots(p.grid);
function zwArrow(s) {
  const dr = s.r - s.zr, dc = s.c - s.zc;
  if (dr === 0 && dc === 1) return s.dir === 'a' ? '→' : '↴';
  if (dr === 1 && dc === 0) return s.dir === 'd' ? '↓' : '↳';
  return s.dir === 'a' ? '→' : '↓';
}
const slotName = s => s.sol ? 'Oplossing' : isFi(P) ? 'Nummer ' + s.num : (isZw(P) || isCd(P)) ? (s.dir === 'a' ? 'Horizontaal' : 'Verticaal') : s.num + (s.dir === 'a' ? ' horizontaal' : ' verticaal');
const pdoc = p => ({ title: p.title, grid: p.grid, cl: p.cl, ...(isZw(p) ? { type: 'zw', zw: p.zw, sol: p.sol || {} } : {}), ...(isCd(p) ? { type: 'cd', num: p.num, given: p.given || {} } : {}), ...(isFi(p) ? { type: 'fi', fw: p.fw, given: p.given || {}, W: p.W || 0, so: p.so || [] } : {}) });
const clueOf = s => isCd(P) ? s.cells.map(([r, c]) => fill(r, c) || cdNum(r, c)).join(' · ') : (P.cl[s.dir] || {})[s.num] || '';
function enumLen(t) { const m = String(t).match(/\(([\d\s,.\-–/]+)\)[\s.]*$/); if (!m) return 0; return (m[1].match(/\d+/g) || []).reduce((a, b) => a + +b, 0); }
const bad = s => { const L = enumLen(clueOf(s)); return L > 0 && L !== s.cells.length; };
function looseClues() { const out = []; for (const d of ['a', 'd']) { const have = new Set(slots.filter(s => s.dir === d).map(s => s.num)); for (const n in P.cl[d] || {}) if (!have.has(n) && P.cl[d][n]) out.push({ dir: d, num: n, text: P.cl[d][n] }); } return out.sort((x, y) => x.num - y.num); }
const slotAt = (r, c, d) => slots.find(s => s.dir === d && s.cells.some(([a, b]) => a === r && b === c));
const startsAt = (r, c) => slots.filter(s => s.r === r && s.c === c);
const fill = (r, c) => P.fills[r + ',' + c] || (isNum(P) && (P.given || {})[cdNum(r, c)]) || '';
function demo() {
  const p = { id: 'demo', title: 'Voorbeeldpuzzel', demo: true, grid: DEMO_GRID.slice(), cl: { a: {}, d: {} }, fills: {} };
  let ia = 0, id = 0; for (const s of computeSlots(p.grid)) { const t = s.dir === 'a' ? DEMO_A[ia++] : DEMO_D[id++]; p.cl[s.dir][s.num] = (t || '') + ' (' + s.cells.length + ')'; }
  return p;
}
function cleanPuzzle(d) {
  const grid = Array.isArray(d.grid) ? d.grid.map(String).filter(x => /^[#.]+$/.test(x)) : [];
  if (!grid.length) return null; const C = Math.max(...grid.map(x => x.length));
  const cl = { a: {}, d: {} }; for (const k of ['a', 'd']) for (const [n, t] of Object.entries((d.cl && d.cl[k]) || {})) cl[k][String(n)] = String(t);
  const out = { title: String(d.title || 'Puzzel').slice(0, 100), grid: grid.map(x => x.padEnd(C, '#')), cl };
  if (d.type === 'zw' && Array.isArray(d.zw)) {
    out.type = 'zw';
    out.zw = d.zw.slice(0, 800).map(z => ({ r: +z.r | 0, c: +z.c | 0, t: String(z.t || ''), d: z.d === 'd' ? 'd' : 'a', sr: +z.sr | 0, sc: +z.sc | 0 }));
    out.sol = {}; for (const [k, v] of Object.entries(d.sol || {})) if (/^\d+,\d+$/.test(k) && +v > 0) out.sol[k] = +v | 0;
    out.cl = zwCl(out.zw);
  }
  if (d.type === 'cd' && d.num && typeof d.num === 'object') {
    out.type = 'cd'; out.cl = { a: {}, d: {} }; out.num = {}; out.given = {};
    for (const [k, v] of Object.entries(d.num)) if (/^\d+,\d+$/.test(k) && +v > 0 && +v < 100) out.num[k] = +v | 0;
    for (const [n, v] of Object.entries(d.given || {})) if (+n > 0 && /^[A-Z]$/.test(String(v).toUpperCase())) out.given[+n] = String(v).toUpperCase();
  }
  if (d.type === 'fi' && Array.isArray(d.fw) && d.fw.length) {
    out.type = 'fi'; out.cl.d = {}; out.given = {};
    out.fw = d.fw.slice(0, 100).map(w => { const t = (Array.isArray(w.t) ? w.t : []).slice(0, 60).map(n => +n > 0 && +n < 100 ? +n | 0 : 0); return { n: +w.n | 0, s: Math.min(60, Math.max(0, +w.s | 0)), t: t.length ? t : [0], b: (Array.isArray(w.b) ? w.b : []).map(i => +i | 0).filter(i => i >= 0 && i < t.length) }; });
    for (const [n, v] of Object.entries(d.given || {})) if (+n > 0 && /^[A-Z]$/.test(String(v).toUpperCase())) out.given[+n] = String(v).toUpperCase();
    if (+d.W >= 3 && +d.W <= 60) { out.W = +d.W | 0; out.so = (Array.isArray(d.so) ? d.so : []).slice(0, 12).map(o => ({ t: (Array.isArray(o.t) ? o.t : []).slice(0, out.W).map(n => +n < 0 ? -1 : +n > 0 && +n < 100 ? +n | 0 : 0) })); }
    fiDerive(out);
  }
  return out;
}

/* ---------- opslag ---------- */
const gref = code => doc(db, 'groups', code);
const pref = (code, id) => doc(db, 'groups', code, 'puzzles', id);
const fref = (code, id) => doc(db, 'groups', code, 'fills', id);
const groupName = code => { const g = groups.find(x => x.code === code); return g ? g.name : 'Groep'; };
let metaT = null, metaDirty = false;
function metaChanged() {
  if (P.demo) return;
  metaDirty = true; clearTimeout(metaT); const code = P.group, id = P.id, body = pdoc(P);
  metaT = setTimeout(async () => { try { await updateDoc(pref(code, id), body); } catch (e) { writeFailed(e); } metaDirty = false; }, 700);
}
function setCell(r, c, v) { // codekraker: zet de letter in alle vakjes met hetzelfde cijfer
  const n = isNum(P) ? cdNum(r, c) : 0;
  if (!(n && (P.given || {})[n])) logCell(r, c);
  if (!n) { if (!isCd(P)) setFill(r + ',' + c, v); return; }
  if ( (P.given || {})[n]) return;
  const upd = {};
  for (const [k, m] of Object.entries(P.num)) if (m === n) { if (v) P.fills[k] = v; else delete P.fills[k]; upd[k.replace(',', '_')] = v || deleteField(); }
  if (!P.demo) setDoc(fref(P.group, P.id), { cells: upd }, { merge: true }).catch(writeFailed);
}
const locked = (r, c) => isNum(P) && !!(P.given || {})[cdNum(r, c)];
function setFill(k, v) {
  if (v) P.fills[k] = v; else delete P.fills[k];
  if (P.demo) return;
  setDoc(fref(P.group, P.id), { cells: { [k.replace(',', '_')]: v || deleteField() } }, { merge: true }).catch(writeFailed);
}
function writeFailed(e) { console.warn(e); ro = true; note(''); renderAll(); }
function note(t) { const el = $('#ro'); if (ro) t = 'Opslaan lukt niet. Ben je nog lid van deze groep? Controleer je internetverbinding.'; el.textContent = t; el.hidden = !t; }
let unFills = null;
function watchFills() {
  if (unFills) unFills(); unFills = null;
  if (!P || P.demo) return;
  const id = P.id, code = P.group;
  unFills = onSnapshot(fref(code, id), snap => {
    if (!P || P.id !== id) return;
    const data = snap.exists() ? snap.data() : {}, remote = data.cells || {};
    const f = {}; for (const k in remote) if (remote[k]) f[k.replace('_', ',')] = String(remote[k]).slice(0, 2);
    P.fills = f; P.sug = cleanSug(data.sug); P.log = cleanLog(data.log);
    if (!$('#mLog').hidden) renderLog();
    if (VIEW === 'puzzle') { renderGrid(); renderClues(); renderBar(); renderProg(); }
    if (!$('#mSug').hidden) renderSug();
  }, e => { console.warn(e); note('De invulling kon niet geladen worden.'); });
}

/* ---------- aanwezigheid: wie puzzelt mee ---------- */
let unPres = null, presTimer = null, lastPres = '';
function watchPresence() {
  if (unPres) unPres(); unPres = null; others = [];
  if (!P || P.demo) return;
  const code = P.group, id = P.id;
  unPres = onSnapshot(query(collection(db, 'groups', code, 'presence'), where('pz', '==', id)), sn => {
    const now = Date.now();
    others = sn.docs.filter(d => d.id !== uid).map(d => ({ id: d.id, ...d.data() })).filter(p => p.t && now - p.t.toMillis() < 90000);
    if (VIEW === 'puzzle') { renderGrid(); renderWho(); }
  }, () => {});
}
function sendPresence(force) {
  if (!uid) return;
  const on = VIEW === 'puzzle' && P && !P.demo;
  const target = on ? P.group : (lastPres && JSON.parse(lastPres).g);
  if (!target) return;
  const pr = { g: target, pz: on ? P.id : null, r: on ? cur.r : null, c: on ? cur.c : null, name: local.name };
  const s = JSON.stringify(pr); if (s === lastPres && !force) return; lastPres = on ? s : '';
  setDoc(doc(db, 'groups', target, 'presence', uid), { pz: pr.pz, r: pr.r, c: pr.c, name: pr.name, t: serverTimestamp() }).catch(() => {});
}
setInterval(() => { if (VIEW === 'puzzle' && P && !P.demo && document.visibilityState === 'visible') sendPresence(true); }, 30000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sendPresence(true); });
function colorOf(id) { let h = 0; for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; }
function paintOthers() {
  const g = $('#grid');
  for (const p of others) { const el = g.querySelector('[data-r="' + (+p.r) + '"][data-c="' + (+p.c) + '"]'); if (el) el.style.boxShadow = 'inset 0 0 0 3px ' + colorOf(p.id); }
}
function renderWho() {
  const box = $('#who'); if (!others.length || VIEW !== 'puzzle') { box.hidden = true; return; }
  box.textContent = ''; const lab = document.createElement('b'); lab.textContent = 'Puzzelt mee:'; box.appendChild(lab);
  for (const p of others) { const s = document.createElement('span'); s.style.setProperty('--pc', colorOf(p.id)); const g = P && groups.find(x => x.code === P.group); s.textContent = String((g && g.names && g.names[p.id]) || p.name || 'Iemand').slice(0, 30); box.appendChild(s); }
  box.hidden = false;
}

/* ---------- schermen ---------- */
const puzzleHash = p => p.demo ? '#voorbeeld' : '#g-' + p.group + '-' + p.id;
function go(h) { if (location.hash !== h) location.hash = h; else route(); }
function setHead(t, s) { $('#title').textContent = t; $('#sub').textContent = s; }
function show(v, arg) {
  const prev = VIEW; VIEW = v; GROUP = v === 'group' ? arg : null;
  const map = { boot: '#vBoot', name: '#vName', home: '#vHome', list: '#vList', groups: '#vGroups', group: '#vGroup', puzzle: '#vPuzzle' };
  for (const k in map) $(map[k]).hidden = k !== v;
  $('#bEdit').hidden = v !== 'puzzle';
  const back = $('#bBack'); back.hidden = ['home', 'boot', 'name'].includes(v);
  if (v === 'home') { setHead('Puzzelapp', 'Samen puzzelen'); renderHome(); backTo = '#menu'; }
  if (v === 'name') { const first = !local.name || !uid; setHead('Puzzelapp', first ? 'Welkom' : 'Naam wijzigen'); $('#nameIn').value = local.name || ''; $('#loginBox').hidden = !first || !isAnon(); $('#nameH').textContent = first ? 'Welkom bij de Puzzelapp' : 'Hoe heet je?'; $('#nameP').textContent = first ? 'Log in met Google of je e-mailadres om op al je apparaten verder te puzzelen, of begin zonder account.' : 'Je medespelers zien deze naam als je samen puzzelt.'; $('#bName').textContent = 'Opslaan'; $('#bName').className = 'btn pri'; $('#nameForm').hidden = first && isAnon(); }
  if (v === 'list') { setHead('Mijn puzzels', 'Alle puzzels uit je groepen'); back.dataset.to = '#menu'; $('#backTxt').textContent = 'Menu'; renderList(); backTo = '#puzzels'; }
  if (v === 'groups') { setHead('Mijn groepen', ''); back.dataset.to = '#menu'; $('#backTxt').textContent = 'Menu'; renderGroups(); backTo = '#menu'; }
  if (v === 'group') { setHead(groupName(arg), 'Groep'); back.dataset.to = '#groepen'; $('#backTxt').textContent = 'Groepen'; renderGroup(); backTo = '#g-' + arg; }
  if (v === 'puzzle') { if (!wide()) zoom = isFi(P) ? Math.min(3, Math.max(1, Math.round(cols(P.grid) / 6.5) / 2)) : 1; requestAnimationFrame(() => { applyZoom(zoom); barHeight(); centerCell(); }); back.dataset.to = backTo; $('#backTxt').textContent = backTo === '#menu' ? 'Menu' : backTo === '#puzzels' ? 'Puzzels' : 'Groep'; $('#title').textContent = P.title || 'Puzzel'; renderAll(); }
  $('#mInv').hidden = true;
  if (v !== 'puzzle') { setKbd(false); inkOn = false; sugKbd = false; $('#mSug').hidden = true; $('#mLog').hidden = true; flushLog(); }
  if (prev === 'puzzle' || v === 'puzzle') sendPresence();
  scrollTo(0, 0);
}
$('#bBack').onclick = () => go($('#bBack').dataset.to || '#menu');

function allPuzzles() {
  const out = [];
  for (const g of groups) { const sp = spaces[g.code]; if (sp) for (const p of sp.list) out.push(p); }
  return out.sort((a, b) => (b.created || 0) - (a.created || 0));
}
const spacesReady = () => groupsReady && groups.every(g => spaces[g.code] && spaces[g.code].ready);
function renderHome() {
  const all = allPuzzles();
  $('#nPuz').textContent = spacesReady() ? all.length : '…';
  $('#nGrp').textContent = groupsReady ? groups.length : '…';
  renderAccount();
  $('#hello').textContent = 'Hoi ' + local.name + '! Vul puzzels in op je telefoon en puzzel live mee met je groep.';
  const r = $('#bResume'), last = local.cur && all.find(p => p.group + '/' + p.id === local.cur);
  if (last) { r.hidden = false; r.textContent = ''; const t = document.createElement('span'); t.textContent = 'Verder puzzelen: ' + last.title; const s = document.createElement('small'); s.textContent = groupName(last.group); r.append(t, s); r.onclick = () => { backTo = '#menu'; go(puzzleHash(last)); }; }
  else r.hidden = true;
}
const dateTxt = t => new Date(t || Date.now()).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' });
function puzRow(p, from, actions) {
  const li = document.createElement('li'), o = document.createElement('button'), sm = document.createElement('small');
  o.className = 'open'; o.type = 'button'; o.textContent = p.title;
  if (isComplete(p)) { const ok = document.createElement('span'); ok.className = 'ok'; ok.title = 'Volledig ingevuld'; ok.setAttribute('aria-label', 'Volledig ingevuld'); ok.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg>'; o.appendChild(ok); }
  if (from !== 'group') { const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = groupName(p.group); sm.appendChild(tag); }
  sm.appendChild(document.createTextNode(dateTxt(p.created) + ' · ' + p.grid.length + '×' + p.grid[0].length)); o.appendChild(sm);
  o.onclick = () => { backTo = from === 'group' ? '#g-' + p.group : '#puzzels'; go(puzzleHash(p)); };
  li.appendChild(o);
  for (const [t, f] of actions || []) { const b = document.createElement('button'); b.type = 'button'; if (ICONS[t]) { b.className = 'btn ico'; b.innerHTML = ICONS[t]; b.title = t; b.setAttribute('aria-label', t); } else { b.className = 'btn'; b.textContent = t; } b.onclick = () => f(b); li.appendChild(b); }
  return li;
}
const ICONS={"Verplaats": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3 7h6l2 2h10v10H3z\"/><path d=\"M11 14h6m-2-2 2 2-2 2\"/></svg>", "Verwijder": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13\"/></svg>", "Delen": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M12 15V3m-4 4 4-4 4 4M5 13v7h14v-7\"/></svg>"};
function twoTap(b, label, f) { if (!b.dataset.sure) { const h = b.innerHTML; b.dataset.sure = 1; b.textContent = 'Zeker?'; setTimeout(() => { delete b.dataset.sure; b.innerHTML = h; }, 3000); return; } f(); }
function renderList() {
  const box = $('#listBox'); box.textContent = '';
  const all = allPuzzles();
  const h = document.createElement('h3'); h.textContent = all.length ? all.length + ' puzzel' + (all.length > 1 ? 's' : '') : (spacesReady() ? 'Nog geen puzzels' : 'Laden…'); box.appendChild(h);
  if (!all.length && spacesReady()) {
    const n = document.createElement('p'); n.className = 'note'; n.textContent = groups.length ? 'Scan een puzzel met je camera, of bekijk de voorbeeldpuzzel.' : 'Maak eerst een groep of word lid van een groep via Mijn groepen. Je kunt ook de voorbeeldpuzzel bekijken.'; box.appendChild(n);
    const b = document.createElement('button'); b.className = 'btn'; b.type = 'button'; b.textContent = 'Voorbeeldpuzzel openen'; b.onclick = () => { backTo = '#puzzels'; go('#voorbeeld'); }; box.appendChild(b);
  }
  const ul = document.createElement('ul'); ul.className = 'lst';
  for (const p of all) ul.appendChild(puzRow(p, 'list', [['Verplaats', () => pickMove(p, '#listBox')], ['Verwijder', b => twoTap(b, 'Verwijder', () => removePuzzle(p))]]));
  box.appendChild(ul);
}
function chooser(boxSel, text, opts, f) {
  const box = $(boxSel), old = box.querySelector('.invite.pick'); if (old) old.remove();
  const w = document.createElement('div'); w.className = 'invite pick';
  const t = document.createElement('p'); t.textContent = text; w.appendChild(t);
  const row = document.createElement('div'); row.className = 'row';
  for (const [label, v] of opts) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = label; b.onclick = async () => { for (const x of row.children) x.disabled = true; t.textContent = 'Bezig…'; await f(v); w.remove(); }; row.appendChild(b); }
  const x = document.createElement('button'); x.type = 'button'; x.className = 'btn'; x.textContent = 'Annuleren'; x.onclick = () => w.remove(); row.appendChild(x);
  w.appendChild(row); box.prepend(w); scrollTo(0, 0);
}
function pickMove(p, boxSel) {
  const o = groups.filter(g => g.code !== p.group).map(g => [g.name, g.code]);
  chooser(boxSel, o.length ? 'Naar welke groep wil je "' + p.title + '" verplaatsen? De invulling gaat mee.' : 'Er is geen andere groep. Maak er een via Mijn groepen.', o, code => movePuzzle(p, code));
}
function renderGroups() {
  const box = $('#groupsBox'); box.textContent = '';
  const ul = document.createElement('ul'); ul.className = 'lst';
  if (!groupsReady) { const li = document.createElement('li'); li.textContent = 'Laden…'; ul.appendChild(li); }
  for (const g of groups) {
    const sp = spaces[g.code], li = document.createElement('li'), o = document.createElement('button'), s = document.createElement('small');
    o.className = 'open'; o.type = 'button'; o.textContent = g.name;
    s.textContent = g.members.length + ' ' + (g.members.length === 1 ? 'lid' : 'leden') + ' · ' + (sp && sp.ready ? sp.list.length + ' puzzel' + (sp.list.length === 1 ? '' : 's') : '…');
    o.appendChild(s); o.onclick = () => go('#g-' + g.code); li.appendChild(o); ul.appendChild(li);
  }
  if (groupsReady && !groups.length) { const n = document.createElement('p'); n.className = 'note'; n.textContent = 'Je bent nog geen lid van een groep. Maak er een of word lid met een code die je hebt gekregen.'; box.appendChild(n); }
  box.appendChild(ul);
}
function renderGroup() {
  const code = GROUP, box = $('#groupBox'), g = groups.find(x => x.code === code); box.textContent = '';
  if (!g) return;
  setHead(g.name, 'Groep');
  const sp = spaces[code];
  const top = document.createElement('div'); top.className = 'row'; top.style.marginTop = '0';
  const ns = document.createElement('button'); ns.type = 'button'; ns.className = 'btn pri'; ns.textContent = 'Puzzel toevoegen aan deze groep'; ns.onclick = () => openAdd(code); top.appendChild(ns);
  if (g.by === uid) { const rn = document.createElement('button'); rn.type = 'button'; rn.className = 'btn'; rn.textContent = 'Naam wijzigen'; rn.onclick = () => renameGroupForm(g, top); top.appendChild(rn); }
  box.appendChild(top);
  const info = document.createElement('p'); info.className = 'note';
  const names = g.members.map(m => (g.names && g.names[m]) || 'Iemand');
  info.textContent = g.members.length + ' van ' + MAX_MEMBERS + ' leden: ' + names.join(', ') + '.' + (g.members.length >= MAX_MEMBERS ? ' De groep is vol.' : '');
  box.appendChild(info);
  const h = document.createElement('h3'); h.textContent = 'Puzzels'; box.appendChild(h);
  const ul = document.createElement('ul'); ul.className = 'lst';
  if (!sp || !sp.ready) { const li = document.createElement('li'); li.textContent = 'Laden…'; ul.appendChild(li); }
  else if (!sp.list.length) { const li = document.createElement('li'); li.textContent = 'Nog geen puzzels in deze groep.'; ul.appendChild(li); }
  if (sp) for (const p of sp.list.slice().sort((a, b) => (b.created || 0) - (a.created || 0))) ul.appendChild(puzRow(p, 'group', [['Verplaats', () => pickMove(p, '#groupBox')], ['Verwijder', b => twoTap(b, 'Verwijder', () => removePuzzle(p))]]));
  box.appendChild(ul);
  const h2 = document.createElement('h3'); h2.textContent = 'Uitnodigen'; box.appendChild(h2);
  const inv = document.createElement('div'); inv.className = 'invite';
  const t = document.createElement('p'); t.textContent = 'Stuur een uitnodiging per e-mail: daarin staat een link waarmee de ander meteen lid kan worden. Of deel de link of deze groepscode zelf. Met de code word je lid via Mijn groepen → Lid worden met code.';
  const c = document.createElement('div'); c.className = 'code'; c.textContent = code;
  const row = document.createElement('div'); row.className = 'row';
  const cp = document.createElement('button'); cp.type = 'button'; cp.className = 'btn pri'; cp.textContent = 'Kopieer code';
  cp.onclick = () => copy(cp, code, 'Kopieer code');
  const cl = document.createElement('button'); cl.type = 'button'; cl.className = 'btn'; cl.textContent = 'Kopieer link';
  cl.onclick = () => copy(cl, location.origin + location.pathname + '#g-' + code, 'Kopieer link');
  const lv = document.createElement('button'); lv.type = 'button'; lv.className = 'btn'; lv.textContent = 'Groep verlaten'; lv.onclick = () => twoTap(lv, 'Groep verlaten', () => leaveGroup(code));
  const ml = document.createElement('button'); ml.type = 'button'; ml.className = 'btn pri'; ml.textContent = 'Uitnodigen per e-mail'; ml.disabled = g.members.length >= MAX_MEMBERS; ml.onclick = () => openInvite(g);
  cp.className = 'btn'; row.append(ml, cp, cl, lv); inv.append(t, c, row); box.appendChild(inv);
}
/* uitnodigen per e-mail: de app zet het bericht klaar in het mailprogramma van de gebruiker. Het adres wordt nergens opgeslagen of naar onze server gestuurd. */
let invG = null;
function openInvite(g) {
  invG = g; const free = MAX_MEMBERS - g.members.length;
  $('#invH').textContent = 'Uitnodigen voor ' + g.name; $('#invIn').value = ''; $('#invInfo').textContent = '';
  $('#invNote').textContent = 'Er ' + (free === 1 ? 'is nog 1 plek' : 'zijn nog ' + free + ' plekken') + ' vrij.' + (free > 1 ? ' Meer adressen? Zet er een komma tussen.' : '') + ' De uitnodiging gaat vanaf je eigen e-mailadres; de Puzzelapp bewaart het ingevulde adres niet.';
  $('#bInvGmail').hidden = !matchMedia('(hover:hover) and (pointer:fine)').matches;
  $('#mInv').hidden = false; setTimeout(() => $('#invIn').focus(), 50);
}
function inviteMail(gmail) {
  const info = $('#invInfo'), g = invG, free = MAX_MEMBERS - g.members.length;
  const to = [...new Set($('#invIn').value.split(/[\s,;]+/).filter(Boolean))], wrong = to.find(x => !/^[^\s@<>?&]+@[^\s@<>?&]+\.[^\s@<>?&]+$/.test(x));
  if (!to.length || wrong) { info.textContent = wrong ? 'Dit e-mailadres klopt niet: ' + wrong : 'Vul een e-mailadres in.'; $('#invIn').focus(); return; }
  if (to.length > free) { info.textContent = 'Er ' + (free === 1 ? 'is nog maar 1 plek' : 'zijn nog maar ' + free + ' plekken') + ' vrij in deze groep.'; return; }
  const E = encodeURIComponent, su = 'Puzzel je mee in "' + g.name + '"?';
  const body = ['Hoi,', '', local.name + ' nodigt je uit om samen te puzzelen in de Puzzelapp, in de groep "' + g.name + '".', '', 'Open deze link om lid te worden:', location.origin + location.pathname + '#g-' + g.code, '', 'Werkt de link niet? Kies in de app Mijn groepen, dan Lid worden met code, en vul in: ' + g.code, '', 'Meedoen is gratis en kan ook zonder account.'].join('\r\n');
  const adr = to.map(x => E(x).replace(/%40/g, '@')).join(','), many = to.length > 1; // meer adressen: in bcc, zodat ze elkaars adres niet zien
  if (gmail) window.open('https://mail.google.com/mail/?view=cm&fs=1&' + (many ? 'bcc=' : 'to=') + adr + '&su=' + E(su) + '&body=' + E(body), '_blank', 'noopener');
  else location.href = 'mailto:' + (many ? '?bcc=' + adr + '&' : adr + '?') + 'subject=' + E(su) + '&body=' + E(body);
  info.textContent = 'De uitnodiging staat klaar in je e-mail. Druk daar zelf nog op verzenden.' + (gmail ? '' : ' Gebeurt er niets? ' + ($('#bInvGmail').hidden ? 'Kopieer dan de link op de groepspagina.' : 'Kies dan Open in Gmail.'));
}
$('#bInvMail').onclick = () => inviteMail(false);
$('#bInvGmail').onclick = () => inviteMail(true);
$('#invIn').onkeydown = e => { if (e.key === 'Enter') inviteMail(false); };
$('#bInvClose').onclick = () => { $('#mInv').hidden = true; };
function renameGroupForm(g, top) {
  const f = document.createElement('div'); f.className = 'form'; f.style.marginTop = '12px';
  const l = document.createElement('label'); l.textContent = 'Nieuwe naam van de groep'; const i = document.createElement('input'); i.className = 'txt'; i.maxLength = 60; i.value = g.name; l.appendChild(i);
  const ok = document.createElement('button'); ok.type = 'button'; ok.className = 'btn pri'; ok.textContent = 'Opslaan';
  const no = document.createElement('button'); no.type = 'button'; no.className = 'btn'; no.textContent = 'Annuleren'; no.onclick = () => renderGroup();
  const msg = document.createElement('p'); msg.className = 'note'; msg.style.flexBasis = '100%';
  const run = async () => {
    const v = i.value.trim().slice(0, 60); if (!v || v === g.name) { renderGroup(); return; }
    ok.disabled = true;
    try { await updateDoc(gref(g.code), { name: v }); g.name = v; renderGroup(); }
    catch (e) { console.warn(e); msg.textContent = 'Naam wijzigen lukte niet.'; ok.disabled = false; }
  };
  ok.onclick = run; i.onkeydown = e => { if (e.key === 'Enter') run(); if (e.key === 'Escape') renderGroup(); };
  f.append(l, ok, no, msg); top.after(f); top.hidden = true; i.focus(); i.select();
}
async function copy(btn, text, label) { try { await navigator.clipboard.writeText(text); btn.textContent = 'Gekopieerd'; } catch (e) { btn.textContent = 'Kopiëren lukte niet'; } setTimeout(() => btn.textContent = label, 2500); }
function form(box, label, ph, ok, f) {
  box.textContent = ''; box.className = 'form';
  const l = document.createElement('label'); l.textContent = label; const i = document.createElement('input'); i.className = 'txt'; i.placeholder = ph; i.maxLength = 60; l.appendChild(i);
  const b = document.createElement('button'); b.type = 'button'; b.className = 'btn pri'; b.textContent = ok;
  const run = async () => { if (!i.value.trim()) return; b.disabled = true; await f(i.value); b.disabled = false; }; b.onclick = run; i.onkeydown = e => { if (e.key === 'Enter') run(); };
  box.append(l, b); i.focus();
}
function flash(t) { const f = $('#gForm'); let n = f.querySelector('.note'); if (!n) { n = document.createElement('p'); n.className = 'note'; n.style.flexBasis = '100%'; f.appendChild(n); } n.textContent = t; }
$('#bNewG').onclick = () => form($('#gForm'), 'Naam van de groep', 'Bijv. Familie of Puzzelclub', 'Maken', async v => { try { const code = await createGroup(v); $('#gForm').textContent = ''; go('#g-' + code); } catch (e) { console.warn(e); flash('Groep maken lukte niet.'); } });
$('#bJoinG').onclick = () => form($('#gForm'), 'Groepscode', 'Bijv. k7m2xp', 'Lid worden', async v => { const code = v.trim().toLowerCase().replace(/[^a-z0-9]/g, ''); const name = isCode(code) ? await groupInfo(code) : null; if (!name) { flash('Geen groep gevonden met die code.'); return; } try { await joinGroup(code); $('#gForm').textContent = ''; go('#g-' + code); } catch (e) { console.warn(e); flash(e.code === 'vol' ? FULL_MSG : 'Lid worden lukte niet.'); } });
$('#tPuz').onclick = () => go('#puzzels'); $('#tGrp').onclick = () => go('#groepen');
$('#tAdd').onclick = () => openAdd(null); $('#bAddL').onclick = () => openAdd(null);
$('#bRename').onclick = () => go('#naam');

/* ---------- groepen ---------- */
// nieuwe groepscodes hebben 6 tekens (ruim 1 miljard mogelijkheden); eerder verstuurde codes van 10 tekens blijven geldig
const isCode = c => /^(?:[a-z0-9]{6}|[a-z0-9]{10})$/.test(c);
function newCode() { const a = 'abcdefghijkmnpqrstuvwxyz23456789'; let s = ''; for (const x of crypto.getRandomValues(new Uint8Array(6))) s += a[x % a.length]; return s; }
async function createGroup(name) {
  let code = newCode(); for (let i = 0; i < 5 && (await getDoc(gref(code))).exists(); i++) code = newCode(); // bestaat de code al, dan een andere
  name = String(name).trim().slice(0, 60) || 'Mijn groep';
  await setDoc(gref(code), { name, by: uid, created: Date.now(), members: [uid], names: { [uid]: local.name } });
  return code;
}
const MAX_MEMBERS = 5; // kleine groepen: samen met familie of vrienden puzzelen
async function groupInfo(code) { try { const s = await getDoc(gref(code)); return s.exists() ? String(s.data().name || 'Groep') : null; } catch (e) { return null; } }
async function groupFull(code) { try { const s = await getDoc(gref(code)); const m = s.exists() && Array.isArray(s.data().members) ? s.data().members : []; return !m.includes(uid) && m.length >= MAX_MEMBERS; } catch (e) { return false; } }
const FULL_MSG = 'Deze groep is vol: een groep heeft maximaal ' + MAX_MEMBERS + ' leden.';
async function joinGroup(code) {
  const s = await getDoc(gref(code)); if (!s.exists()) throw new Error('bestaat niet');
  const d = s.data(); const members = Array.isArray(d.members) ? d.members.slice() : [];
  if (!members.includes(uid)) { if (members.length >= MAX_MEMBERS) { const e = new Error('vol'); e.code = 'vol'; throw e; } members.push(uid); }
  await updateDoc(gref(code), { members, names: { ...(d.names || {}), [uid]: local.name } });
}
async function leaveGroup(code) {
  try {
    const s = await getDoc(gref(code)); const d = s.data();
    const names = { ...(d.names || {}) }; delete names[uid];
    await updateDoc(gref(code), { members: d.members.filter(m => m !== uid), names });
    try { await deleteDoc(doc(db, 'groups', code, 'presence', uid)); } catch (e) {}
  } catch (e) { console.warn(e); }
  go('#groepen');
}
async function syncMyName() { // naam in al je groepen bijwerken
  if (!local.nameSet) return;
  for (const g of groups) if (g.names && g.names[uid] !== local.name) {
    try { await updateDoc(gref(g.code), { members: g.members, names: { ...g.names, [uid]: local.name } }); } catch (e) {}
  }
}
async function askJoin(code) {
  const m = $('#mJoin'), t = $('#joinTxt'); m.hidden = false; t.textContent = 'Uitnodiging ophalen…'; $('#bJoinYes').hidden = true;
  $('#bJoinNo').onclick = () => { m.hidden = true; go('#menu'); };
  const name = await groupInfo(code);
  if (!name) { t.textContent = 'Deze uitnodiging hoort bij een groep die niet (meer) bestaat.'; return; }
  if (await groupFull(code)) { t.textContent = 'Je bent uitgenodigd voor de groep "' + name + '", maar die is vol: een groep heeft maximaal ' + MAX_MEMBERS + ' leden.'; return; }
  $('#bJoinYes').hidden = false; t.textContent = 'Je bent uitgenodigd voor de groep "' + name + '". Lid worden?';
  $('#bJoinYes').onclick = async () => { $('#bJoinYes').disabled = true; try { await joinGroup(code); m.hidden = true; waiting = true; } catch (e) { t.textContent = e.code === 'vol' ? FULL_MSG : 'Lid worden lukte niet.'; } $('#bJoinYes').disabled = false; };
}
let unGroups = null;
function resetUser() {
  if (unGroups) unGroups(); unGroups = null;
  for (const k of Object.keys(spaces)) { spaces[k].un(); delete spaces[k]; }
  if (unFills) unFills(); unFills = null; if (unPres) unPres(); unPres = null;
  groups = []; groupsReady = false; P = null; others = []; lastPres = '';
}
function watchGroups() {
  unGroups = onSnapshot(query(collection(db, 'groups'), where('members', 'array-contains', uid)), sn => {
    groups = sn.docs.map(d => { const x = d.data(); return { code: d.id, name: String(x.name || 'Groep').slice(0, 60), members: Array.isArray(x.members) ? x.members : [], names: x.names || {}, by: x.by || '' }; }).sort((a, b) => a.name.localeCompare(b.name));
    if (!local.nameSet) { // naam die je op een ander apparaat koos, overnemen
      const n = groups.map(g => g.names && g.names[uid]).find(x => typeof x === 'string' && x && x !== 'Puzzelaar' && x !== local.name);
      if (n) { local.name = n.slice(0, 30); store.set(local); if (VIEW === 'home') renderAccount(); }
    } else syncMyName();
    for (const g of groups) watchSpace(g.code);
    for (const k of Object.keys(spaces)) if (!groups.some(g => g.code === k)) { spaces[k].un(); delete spaces[k]; }
    groupsReady = true; refresh();
  }, e => { console.warn(e); groupsReady = true; boot(e.code === 'permission-denied' ? 'De database weigert de toegang (permission-denied). Zijn de regels uit firestore.rules geplakt bij Firestore → Rules en gepubliceerd?' : e.code === 'not-found' || /database|not.?found/i.test(e.message || '') ? 'Er is nog geen Firestore-database gevonden (' + (e.code || '') + '). Maak hem aan via Firestore Database → Create database.' : 'De groepen konden niet geladen worden (' + (e.code || 'onbekend') + ': ' + (e.message || '') + ').'); });
}
function watchSpace(code) {
  if (spaces[code]) return; const sp = spaces[code] = { list: [], ready: false, un: null, fills: {} };
  sp.un = onSnapshot(collection(db, 'groups', code, 'puzzles'), snap => {
    sp.list = snap.docs.map(d => { const c = cleanPuzzle(d.data()); return c && { ...c, id: d.id, group: code, created: +d.data().created || 0 }; }).filter(Boolean);
    sp.ready = true;
    if (P && !P.demo && P.group === code) {
      const d = sp.list.find(x => x.id === P.id);
      if (d && !metaDirty && !edit) { if (JSON.stringify([d.grid, d.cl, d.title, d.zw || null, d.sol || null, d.num || null, d.given || null, d.fw || null, d.W || 0, d.so || []]) !== JSON.stringify([P.grid, P.cl, P.title, P.zw || null, P.sol || null, P.num || null, P.given || null, P.fw || null, P.W || 0, P.so || []])) { P.grid = d.grid; P.cl = d.cl; P.title = d.title; if (isZw(d)) { P.type = 'zw'; P.zw = d.zw; P.sol = d.sol; } if (isCd(d)) { P.type = 'cd'; P.num = d.num; P.given = d.given; } if (isFi(d)) { P.type = 'fi'; P.fw = d.fw; P.W = d.W; P.so = d.so; P.top = d.top; P.num = d.num; P.bar = d.bar; P.given = d.given; } load(P, true); } }
      else if (!d && VIEW === 'puzzle') go(backTo || '#menu');
    }
    refresh();
  }, () => { sp.ready = true; refresh(); });
  // invulling van alle puzzels in deze groep, voor het vinkje in de lijsten
  const unF = onSnapshot(collection(db, 'groups', code, 'fills'), sn => {
    sp.fills = {}; for (const d of sn.docs) sp.fills[d.id] = d.data().cells || {};
    if (VIEW === 'list' || VIEW === 'group') refresh();
  }, () => {});
  const unP = sp.un; sp.un = () => { unP(); unF(); };
}
function isComplete(p) {
  const sp = spaces[p.group], cells = sp && sp.fills[p.id]; if (!cells) return false;
  let any = false;
  for (let r = 0; r < p.grid.length; r++) for (let c = 0; c < p.grid[r].length; c++) if (p.grid[r][c] !== '#') { any = true; if (!cells[r + '_' + c]) return false; }
  return any;
}
function refresh() { if (VIEW === 'home') renderHome(); else if (VIEW === 'list') renderList(); else if (VIEW === 'groups') renderGroups(); else if (VIEW === 'group') renderGroup(); if (waiting) route(); }

/* ---------- puzzels toevoegen, verplaatsen, verwijderen ---------- */
async function decodePuzzle(text) {
  text = String(text).trim();
  let json;
  if (/^PUZZEL1:/i.test(text)) {
    const b64 = text.slice(8).replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const ds = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
    json = await new Response(ds).text();
  } else json = text;
  const p = cleanPuzzle(JSON.parse(json));
  if (!p) throw new Error('geen rooster');
  return p;
}
let addTarget = null;
function openAdd(code) {
  addTarget = code; $('#mAdd').hidden = false; $('#addName').value = ''; $('#addInfo').textContent = '';
  const box = $('#addGroups'); box.textContent = '';
  const list = code ? groups.filter(g => g.code === code) : groups;
  if (!list.length) { $('#addInfo').textContent = 'Je hebt nog geen groep. Maak er eerst een via Mijn groepen.'; return; }
  for (const g of list) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn pri'; b.textContent = code ? 'Leeg rooster maken' : 'Maken in ' + g.name; b.onclick = () => addEmpty(g.code, b); box.appendChild(b); }
}
$('#bAddClose').onclick = () => { $('#mAdd').hidden = true; };
async function addEmpty(code, btn) {
  const r = Math.max(3, Math.min(40, +$('#nR').value || 13)), c = Math.max(3, Math.min(40, +$('#nC').value || 13));
  const p = { title: $('#addName').value.trim().slice(0, 100) || 'Eigen rooster', grid: Array.from({ length: r }, () => '.'.repeat(c)), cl: { a: {}, d: {} } };
  btn.disabled = true; $('#addInfo').textContent = 'Maken…';
  try { await addPuzzle(p, code); $('#mAdd').hidden = true; } catch (e) { console.warn(e); $('#addInfo').textContent = 'Maken lukte niet.'; }
  btn.disabled = false;
}
async function addPuzzle(p, code, stay) {
  const id = 'p' + Date.now();
  await setDoc(pref(code, id), { ...pdoc(p), created: Date.now(), by: uid });
  await setDoc(fref(code, id), { cells: isNum(p) ? cdGivenCells(p) : {} });
  const full = { ...p, id, group: code, created: Date.now(), fills: isNum(p) ? Object.fromEntries(Object.entries(cdGivenCells(p)).map(([k, v]) => [k.replace('_', ','), v])) : {} };
  if (!stay) openAdded(full);
  return full;
}
function openAdded(full) { backTo = '#g-' + full.group; load(full); go(puzzleHash(full)); }
async function movePuzzle(p, code) {
  try {
    const fs = await getDoc(fref(p.group, p.id)); const old = fs.exists() ? fs.data() : {};
    await setDoc(pref(code, p.id), { ...pdoc(p), created: p.created || Date.now(), by: uid });
    await setDoc(fref(code, p.id), { ...old, cells: old.cells || {} }); // ook suggesties en logboek gaan mee
    const from = p.group;
    if (P && P.id === p.id && P.group === from) { P.group = code; watchFills(); watchPresence(); if (VIEW === 'puzzle') history.replaceState(null, '', puzzleHash(P)); }
    await deleteDoc(pref(from, p.id)); await deleteDoc(fref(from, p.id));
  } catch (e) { console.warn(e); alert2('Verplaatsen lukte niet.'); }
}
async function removePuzzle(p) { try { await deleteDoc(pref(p.group, p.id)); await deleteDoc(fref(p.group, p.id)); } catch (e) { alert2('Verwijderen lukte niet.'); } }
function alert2(t) { const m = $('#homeMsg'); m.textContent = t; m.hidden = false; go('#menu'); setTimeout(() => { m.hidden = true; }, 6000); }

/* ---------- puzzel tonen ---------- */
function load(p, keepCursor) {
  const same = P && P.id === p.id && P.group === p.group; if (!same) flushLog(); else if (P !== p) { p.log = p.log || P.log; if (lgWord && lgWord.p === P) lgWord.p = p; if (lgEdit && lgEdit.p === P) lgEdit.p = p; } P = p; if (!P.fills) P.fills = {}; slots = buildSlots(P);
  if (!(same && keepCursor && !blk(P.grid, cur.r, cur.c))) { const f = slots[0]; cur = f ? { r: f.r, c: f.c } : { r: 0, c: 0 }; dir = f ? f.dir : 'a'; popFor = null; }
  if (!same) { edit = false; ro = false; watchFills(); watchPresence(); if (!P.demo) { local.cur = P.group + '/' + P.id; store.set(local); } }
  if (VIEW === 'puzzle') { $('#title').textContent = P.title; renderAll(); }
  note('');
}
function openPuzzle(p) { if (!P || P.id !== p.id || P.group !== p.group) load({ ...p, fills: {} }); show('puzzle'); }
function subtitle() {
  if (P.demo) return 'Voorbeeldpuzzel';
  if (isCd(P)) return groupName(P.group) + ' · Codekraker · ' + P.grid.length + ' × ' + P.grid[0].length;
  if (isZw(P)) return groupName(P.group) + ' · Zweedse puzzel · ' + P.grid.length + ' × ' + P.grid[0].length + ' · ' + slots.length + ' omschrijvingen';
  const tot = Object.values(P.cl.a).filter(Boolean).length + Object.values(P.cl.d).filter(Boolean).length;
  const ok = slots.filter(s => clueOf(s) && !bad(s)).length;
  if (isFi(P)) return groupName(P.group) + ' · Filippine · ' + ok + ' van ' + tot + ' omschrijvingen passen';
  return groupName(P.group) + ' · ' + P.grid.length + ' × ' + P.grid[0].length + (tot ? ' · ' + ok + ' van ' + tot + ' omschrijvingen passen' : '');
}
const esc = s => String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
function renderGrid() {
  const g = P.grid, el = $('#grid'); el.style.setProperty('--c', cols(g));
  const nums = {}, wrong = new Set();
  const sg = new Set();
  const zw = isZw(P), cd = isNum(P), fi = isFi(P), zc = {}, lab = {}, we = new Set(), br = new Set(fi ? P.bar : []);
  el.classList.toggle('fi', fi); el.classList.toggle('rb', fi && !!P.W); if (fi) for (const s of slots) { if (s.sol) continue; lab[s.lab || s.r + ',' + (s.c - 1)] = s.num; const e = wordEnds(clueOf(s), s.cells.length); s.cells.forEach((x, i) => { if (e.has(i)) we.add(x + ''); }); }
  for (const s of slots) { const k = s.r + ',' + s.c; if (!zw && !cd && !nums[k]) nums[k] = s.num; if (edit && bad(s)) for (const x of s.cells) wrong.add(x + ''); if (!edit && sugList(s).length) sg.add(k); if (zw) (zc[s.zr + ',' + s.zc] = zc[s.zr + ',' + s.zc] || []).push(s); }
  const act = edit ? null : slotAt(cur.r, cur.c, dir), inw = new Set(act ? act.cells.map(x => x + '') : []);
  const sol = (zw && P.sol) || {};
  let h = '';
  for (let r = 0; r < rows(g); r++) for (let c = 0; c < cols(g); c++) {
    const k = r + ',' + c, b = g[r][c] === '#'; let cl = 'cell';
    if (b && zc[k]) { h += '<div class="cell zc" data-r="' + r + '" data-c="' + c + '" role="gridcell">' + zc[k].map(s => '<div' + (s === act ? ' class="on"' : '') + '>' + esc(clueOf(s)) + '<em>' + zwArrow(s) + '</em></div>').join('') + '</div>'; continue; }
    if (!b && (sol[k] || br.has(k))) cl += ' so';
    if (we.has(k)) cl += ' we';
    if (cd && !b) { nums[k] = cdNum(r, c) || ''; if (locked(r, c)) cl += ' gv'; }
    if (b) cl += ' k' + (fi && P.W && r !== P.top ? ' kb' : ''); else if (edit) { if (wrong.has(k)) cl += ' x'; } else if (r === cur.r && c === cur.c) cl += ' a'; else if (inw.has(k)) cl += ' w';
    if (sg.has(k)) cl += ' sg';
    if (!b && fill(r, c).length > 1) cl += ' ij';
    h += '<div class="' + cl + '" data-r="' + r + '" data-c="' + c + '" role="gridcell">' + (b ? lab[k] || '' : (nums[k] ? '<i>' + nums[k] + '</i>' : '') + (fill(r, c).length > 1 ? '<span class="dg">' + esc(fill(r, c)) + '</span>' : esc(fill(r, c))) + (sol[k] ? '<b class="sn">' + sol[k] + '</b>' : '')) + '</div>';
  }
  el.innerHTML = h; paintOthers(); renderSol(); syncInk();
}
function renderSol() {
  const bx = $('#solbar'); if (!bx) return;
  if (isCd(P)) {
    const max = Math.max(0, ...Object.values(P.num || {})), map = {}, used = {};
    for (const [k, n] of Object.entries(P.num || {})) { const v = P.fills[k] || (P.given || {})[n]; if (v) map[n] = v; }
    for (const v of Object.values(map)) used[v] = (used[v] || 0) + 1;
    const an = cdNum(cur.r, cur.c);
    let h = '<div class="ctab">';
    for (let n = 1; n <= max; n++) h += '<span data-n="' + n + '" class="' + ((P.given || {})[n] ? 'gv' : '') + (n === an ? ' on' : '') + (map[n] && used[map[n]] > 1 ? ' dup' : '') + '"><i>' + n + '</i>' + esc(map[n] || '') + '</span>';
    h += '</div><div class="abc">' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(ch => '<span' + (used[ch] ? ' class="x"' : '') + '>' + ch + '</span>').join('') + '</div>';
    bx.innerHTML = h; bx.hidden = false; return;
  }
  if (isFi(P) && P.W) { bx.hidden = true; bx.textContent = ''; return; } // het oplossingsdiagram staat al onder de puzzel
  if (isFi(P)) { // letters uit de balk: per kolom van boven naar beneden, of bij een schuine balk per regel
    const cells = P.bar.map(k => k.split(',').map(Number)), cs = [...new Set(cells.map(x => x[1]))].sort((a, b) => a - b), up = cs.length <= 3;
    const line = l => l.map(([r, c]) => '<span data-r="' + r + '" data-c="' + c + '">' + esc(fill(r, c)) + '</span>').join('');
    bx.hidden = !cells.length; if (!cells.length) { bx.textContent = ''; return; }
    bx.innerHTML = '<b>Oplossing</b>' + (up ? cs.map(c => '<div class="fil">' + line(cells.filter(x => x[1] === c).sort((a, b) => a[0] - b[0])) + '</div>').join('') : '<div class="fil">' + line(cells.sort((a, b) => a[0] - b[0] || a[1] - b[1])) + '</div>'); return;
  }
  const list = isZw(P) && P.sol ? Object.entries(P.sol).sort((a, b) => a[1] - b[1]) : [];
  bx.hidden = !list.length; if (!list.length) { bx.textContent = ''; return; }
  bx.innerHTML = '<b>Oplossing</b>' + list.map(([k, n]) => { const [r, c] = k.split(',').map(Number); return '<span data-r="' + r + '" data-c="' + c + '"><i>' + n + '</i>' + esc(fill(r, c)) + '</span>'; }).join('');
}
function renderClues() {
  const box = $('#clues'); box.innerHTML = '';
  const noList = (isZw(P) || isCd(P)) && !edit; // Zweedse puzzel: omschrijvingen staan al in het rooster en in de balk
  if (box.hidden !== noList) { box.hidden = noList; box.parentElement.classList.toggle('nolist', noList); requestAnimationFrame(() => applyZoom(zoom)); } if (noList) return;
  const act = edit ? null : slotAt(cur.r, cur.c, dir);
  if (edit && !P.demo) {
    const h = document.createElement('h2'); h.textContent = 'Naam van de puzzel'; box.appendChild(h);
    const i = document.createElement('input'); i.className = 'txt'; i.maxLength = 100; i.value = P.title;
    i.oninput = () => { P.title = i.value.trim().slice(0, 100) || 'Puzzel'; $('#title').textContent = P.title; logEdit('t'); metaChanged(); };
    box.appendChild(i);
  }
  if (isCd(P)) return; // codekraker heeft geen omschrijvingen
  for (const [d, name] of isFi(P) ? [['a', 'Omschrijvingen']] : [['a', 'Horizontaal'], ['d', 'Verticaal']]) {
    const h = document.createElement('h2'); h.textContent = name; box.appendChild(h);
    const ul = document.createElement('ul'); ul.className = 'cl';
    for (const s of slots.filter(x => x.dir === d && !x.sol)) {
      const li = document.createElement('li');
      const b = document.createElement('b'); b.textContent = isZw(P) ? zwArrow(s) : s.num; li.appendChild(b);
      if (edit) {
        const ta = document.createElement('textarea'); ta.value = clueOf(s); ta.placeholder = 'Omschrijving';
        ta.oninput = () => { P.cl[d][s.num] = ta.value; if (isZw(P)) P.zw[+s.num - 1].t = ta.value; logEdit('c', s); metaChanged(); }; li.appendChild(ta);
        if (isFi(P)) { const rw = document.createElement('div'); rw.className = 'fied'; rw.append(s.cells.length + ' vakjes'); for (const [tx, d2] of [['− vakje', -1], ['+ vakje', 1]]) { const bt = document.createElement('button'); bt.type = 'button'; bt.className = 'btn'; bt.textContent = tx; bt.disabled = d2 < 0 && s.cells.length < 2; bt.onclick = () => fiLen(s.num, d2); rw.appendChild(bt); } li.appendChild(rw); }
      } else {
        const sp = document.createElement('span'), t = clueOf(s);
        if (t) sp.textContent = t; else { const e = document.createElement('em'); e.textContent = '(geen omschrijving)'; sp.appendChild(e); }
        li.appendChild(sp);
        if (s.cells.every(([r, c]) => fill(r, c))) li.classList.add('done');
        if (act === s) li.classList.add('cur');
        const n = sugList(s).length; if (n) { const t = document.createElement('button'); t.type = 'button'; t.className = 'sgc'; t.textContent = n + (n === 1 ? ' suggestie' : ' suggesties'); t.onclick = e => { e.stopPropagation(); cur = { r: s.r, c: s.c }; dir = s.dir; renderAll(); openSug(s); }; li.appendChild(t); }
        li.onclick = () => { cur = { r: s.r, c: s.c }; dir = s.dir; popFor = s.r + ',' + s.c; renderAll(); sendPresence(); goToWord(); };
      }
      if (bad(s)) { const w = document.createElement('small'); w.textContent = 'Rooster heeft hier ' + s.cells.length + ' vakjes, omschrijving vraagt ' + enumLen(clueOf(s)); li.appendChild(w); }
      ul.appendChild(li);
    }
    box.appendChild(ul);
  }
  const lo = looseClues();
  if (lo.length) {
    const h = document.createElement('h2'); h.textContent = 'Niet in het rooster gevonden (' + lo.length + ')'; box.appendChild(h);
    const n = document.createElement('p'); n.className = 'n'; n.textContent = 'Voor deze nummers is geen beginvakje in het rooster. Herstel het rooster via Bewerken: de nummering past zich vanzelf aan.'; box.appendChild(n);
    const ul = document.createElement('ul'); ul.className = 'cl';
    for (const c of lo) { const li = document.createElement('li'), b = document.createElement('b'), sp = document.createElement('span'); b.textContent = c.num + (isFi(P) ? '' : c.dir === 'a' ? 'H' : 'V'); sp.textContent = c.text; li.append(b, sp); ul.appendChild(li); }
    box.appendChild(ul);
  }
  const c = box.querySelector('li.cur'); if (c && matchMedia('(min-width:860px)').matches) c.scrollIntoView({ block: 'nearest' });
}
function renderBar() {
  const bar = $('#bar'), bt = $('#barTxt'); bar.className = 'bar'; bt.textContent = '';
  if (edit) {
    bar.classList.add('edit'); $('#bSug').hidden = true;
    const n = slots.filter(bad).length, lo = looseClues().length;
    if (isZw(P)) { bt.textContent = 'Bewerkmodus: pas de omschrijvingen aan in de lijst. Bij een Zweedse puzzel blijven de vakjes zoals ze gescand zijn.'; return; }
    if (isCd(P)) { bt.textContent = 'Bewerkmodus: je kunt de naam aanpassen, de puzzel verplaatsen of verwijderen. Klopt een cijfer niet? Tik op het vakje om het te veranderen.'; return; }
    if (isFi(P)) { bt.textContent = 'Bewerkmodus: tik op een vakje om het cijfer te veranderen. In de lijst pas je de omschrijvingen en het aantal vakjes aan.'; return; }
    bt.textContent = 'Bewerkmodus: tik op vakjes om ze zwart of wit te maken. ' + (n || lo ? 'Rood = lengte klopt niet met de omschrijving (' + n + ' woorden' + (lo ? ', ' + lo + ' nummers ontbreken' : '') + ').' : 'Alle omschrijvingen passen.'); return;
  }
  const s = slotAt(cur.r, cur.c, dir);
  if (!s) bt.textContent = 'Tik op een vakje om te beginnen.';
  else { const b = document.createElement('b'); b.textContent = slotName(s); const t = document.createElement('span'); t.textContent = clueOf(s) || (s.sol ? 'Vult zich vanzelf in met de letters uit de puzzel.' : '(geen omschrijving)'); bt.append(b, t); }
  $('#bType').disabled = ro; requestAnimationFrame(barHeight);
  const sb = $('#bSug'); sb.hidden = !s; if (s) { const n = sugList(s).length; sb.textContent = n ? 'Suggesties (' + n + ')' : 'Suggestie'; sb.classList.toggle('has', !!n); }
}
function renderPop() { $('#pop').hidden = true; } // de omschrijving staat al in de balk bovenaan
function renderProg() {
  let tot = 0, f = 0; for (let r = 0; r < rows(P.grid); r++) for (let c = 0; c < cols(P.grid); c++) if (P.grid[r][c] !== '#') { tot++; if (fill(r, c)) f++; }
  $('#prog').textContent = f + ' van ' + tot + ' vakjes ingevuld';
  $('#sub').textContent = subtitle();
  $('#bEdit').classList.toggle('on', edit); $('#bEdit').textContent = edit ? 'Klaar met bewerken' : 'Bewerken'; $('#bEdit').disabled = ro && !edit;
  const cb = $('#bClear'); if (!cb.dataset.sure) cb.textContent = edit ? 'Hele puzzel wissen' : 'Woord wissen';
  cb.disabled = ro || (!edit && !slotAt(cur.r, cur.c, dir));
}
function renderAll() { if (VIEW !== 'puzzle') return; renderGrid(); renderClues(); renderBar(); renderPop(); renderProg(); renderWho(); }

/* ---------- invullen ---------- */
/* eigen toetsenbord: het toetsenbord van de telefoon komt niet tevoorschijn */
let kbdOpen = false;
const typing = () => kbdOpen;
const KBD_ROWS = [[...'QWERTYUIOP'], [...'ASDFGHJKL', 'IJ'], ['↔', ...'ZXCVBNM', '⌫']];
(function buildKbd() {
  const box = $('#kbd');
  for (const row of KBD_ROWS) {
    const r = document.createElement('div');
    for (const ch of row) {
      const b = document.createElement('button'); b.type = 'button'; b.dataset.k = ch; b.textContent = ch;
      if (ch === '↔') { b.className = 'w'; b.setAttribute('aria-label', 'Richting wisselen'); }
      if (ch === '⌫') { b.className = 'w'; b.setAttribute('aria-label', 'Wissen'); }
      if (ch === 'IJ') { b.className = 'ij'; b.setAttribute('aria-label', 'IJ in één vakje'); }
      r.appendChild(b);
    }
    box.appendChild(r);
  }
  box.addEventListener('pointerdown', e => e.preventDefault());
  box.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return; const k = b.dataset.k;
    if (k === '⌫') del();
    else if (k === '↔') { const o = dir === 'a' ? 'd' : 'a'; if (slotAt(cur.r, cur.c, o)) { dir = o; popFor = null; renderAll(); sendPresence(); } }
    else put(k);
    keepVisible();
  });
})();
function setKbd(on) {
  kbdOpen = !!on && !edit && !ro && VIEW === 'puzzle';
  if (kbdOpen && inkOn) setInk(false);
  const k = $('#kbd'); k.hidden = !kbdOpen; document.body.classList.toggle('kbo', kbdOpen);
  if (kbdOpen) { document.documentElement.style.setProperty('--kbh', k.offsetHeight + 'px'); keepVisible(); }
  else document.documentElement.style.removeProperty('--kbh');
  typeBtn();
}
function keepVisible() { if (!kbdOpen) return; requestAnimationFrame(() => { const el = $('#grid .cell.a'); if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }); }
/* ---------- zoomen op het rooster (los van de pagina) ---------- */
const ZMIN = 1, ZMAX = 4, zmax = () => P && P.grid ? Math.max(ZMAX, Math.min(8, cols(P.grid) / 7)) : ZMAX; // brede puzzels mogen verder inzoomen
let zoom = Math.min(ZMAX, Math.max(ZMIN, +local.zoom || 1));
const zvp = $('#zvp'), wrapEl = $('#wrap');
const wide = () => matchMedia('(min-width:860px)').matches;
function baseWidth() {
  if (wide() && P && P.grid) { // laptop/tv: rooster zo groot als de ruimte toelaat, in hoogte én breedte
    const w = zvp.clientWidth - 4, h = zvp.clientHeight - 4, ratio = cols(P.grid) / P.grid.length;
    const base = Math.max(200, Math.floor(Math.min(w, (h - 6) * ratio + 6)));
    return { avail: w, base };
  }
  const main = zvp.parentElement, cs = getComputedStyle(main); const avail = main.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); return { avail, base: Math.min(avail, innerHeight * 0.8) };
}
function headerHeight() { const h = document.querySelector('header'); if (h) document.documentElement.style.setProperty('--hh', h.offsetHeight + 'px'); }
function applyZoom(z, cx, cy) {
  headerHeight();
  z = Math.min(zmax(), Math.max(ZMIN, z));
  const { avail, base } = baseWidth(), old = zoom, r = zvp.getBoundingClientRect();
  const ox = cx == null ? r.width / 2 : cx - r.left, oy = cy == null ? r.height / 2 : cy - r.top;
  const px = zvp.scrollLeft + ox, py = zvp.scrollTop + oy;
  zoom = z;
  if (z <= 1.001) { zoom = 1; zvp.classList.remove('zoomed'); zvp.style.width = ''; wrapEl.style.width = wide() ? base + 'px' : ''; }
  else { zvp.classList.add('zoomed'); wrapEl.style.width = Math.round(base * z) + 'px'; zvp.style.width = Math.round(Math.min(avail, base * z)) + 'px'; const k = zoom / old; zvp.scrollLeft = px * k - ox; zvp.scrollTop = py * k - oy; }
  $('#zLbl').textContent = Math.round(zoom * 100) + '%'; $('#bZoomOut').disabled = zoom <= 1; $('#bZoomIn').disabled = zoom >= zmax(); $('#bZoomFit').hidden = zoom <= 1;
  local.zoom = zoom; store.set(local); renderPop();
}
function centerCell(smooth) {
  const el = $('#grid .cell.a'); if (!el || zoom <= 1) return;
  zvp.scrollTo({ left: el.offsetLeft - zvp.clientWidth / 2 + el.offsetWidth / 2, top: el.offsetTop - zvp.clientHeight / 2 + el.offsetHeight / 2, behavior: smooth ? 'smooth' : 'auto' });
}
function goToWord() { // na een tik op een omschrijving: naar het woord in het rooster
  requestAnimationFrame(() => {
    if (!matchMedia('(min-width:860px)').matches) { const top = zvp.getBoundingClientRect().top + scrollY - $('#bar').offsetHeight - 70; if (zvp.getBoundingClientRect().top < $('#bar').offsetHeight || zvp.getBoundingClientRect().top > innerHeight * 0.5) scrollTo({ top: Math.max(0, top), behavior: 'smooth' }); }
    centerCell(true); if (kbdOpen) keepVisible();
  });
}
$('#bZoomIn').onclick = () => { applyZoom(zoom + 0.5); centerCell(); };
$('#bZoomOut').onclick = () => { applyZoom(zoom - 0.5); centerCell(); };
$('#bZoomFit').onclick = () => applyZoom(1);
// knijpen met twee vingers op het rooster
let pinch = null, pinchedAt = 0;
const tdist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
zvp.addEventListener('touchstart', e => { if (e.touches.length === 2) pinch = { d: tdist(e.touches), z: zoom }; }, { passive: true });
zvp.addEventListener('touchmove', e => { if (pinch && e.touches.length === 2) { e.preventDefault(); const t = e.touches; applyZoom(pinch.z * tdist(t) / pinch.d, (t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2); pinchedAt = Date.now(); } }, { passive: false });
zvp.addEventListener('touchend', e => { if (e.touches.length < 2) pinch = null; });
// laptop: ingezoomd rooster verschuiven door te slepen met de muis
let drag = null;
zvp.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse' || e.button !== 0 || zoom <= 1) return; drag = { x: e.clientX, y: e.clientY, l: zvp.scrollLeft, t: zvp.scrollTop, moved: false, id: e.pointerId }; });
addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 5) return;
  if (!drag.moved) { drag.moved = true; zvp.classList.add('dragging'); }
  zvp.scrollLeft = drag.l - dx; zvp.scrollTop = drag.t - dy; e.preventDefault();
});
addEventListener('pointerup', e => { if (!drag) return; if (drag.moved) pinchedAt = Date.now(); drag = null; zvp.classList.remove('dragging'); });
// laptop: Ctrl + scrollen of knijpen op het touchpad
zvp.addEventListener('wheel', e => { if (!e.ctrlKey) return; e.preventDefault(); applyZoom(zoom * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY); }, { passive: false });
addEventListener('resize', () => { if (VIEW === 'puzzle') applyZoom(zoom); });
function barHeight() { const m = !matchMedia('(min-width:860px)').matches; document.documentElement.style.setProperty('--barh', m ? ($('#bar').offsetHeight + 8) + 'px' : '0px'); }
const focusKb = keepVisible;
$('#grid').addEventListener('click', e => {
  if (Date.now() - pinchedAt < 400) return;
  const el = e.target.closest('.cell'); if (!el) return;
  const r = +el.dataset.r, c = +el.dataset.c;
  if (edit && isNum(P)) { if (P.grid[r][c] !== '#') editNum(r, c); return; }
  if (edit && isZw(P)) return;
  if (isFi(P) && P.grid[r][c] === '#') { const w = slots.find(s => s.lab ? s.lab === r + ',' + c : !P.W && s.r === r && s.c - 1 === c); if (w) { cur = { r: w.r, c: w.c }; dir = 'a'; lastI = null; renderAll(); sendPresence(); if (typing()) focusKb(); return; } }
  if (P.grid[r][c] === '#' && isZw(P)) { // tik op een omschrijvingsvakje: kies die omschrijving (bij twee: om en om)
    const here = slots.filter(s => s.zr === r && s.zc === c);
    if (here.length) { const a = slotAt(cur.r, cur.c, dir), i = here.indexOf(a), s = here[(i + 1) % here.length]; cur = { r: s.r, c: s.c }; dir = s.dir; popFor = null; renderAll(); sendPresence(); if (typing()) focusKb(); return; }
  }
  if (edit) {
    const row = P.grid[r].split(''); row[c] = row[c] === '#' ? '.' : '#'; P.grid[r] = row.join('');
    if (row[c] === '#' && fill(r, c)) setFill(r + ',' + c, ''); slots = buildSlots(P); logEdit('g'); metaChanged(); renderAll(); return;
  }
  if (P.grid[r][c] === '#') { popFor = null; renderPop(); return; }
  selectCell(r, c);
});
function editNum(r, c) { // bewerken: cijfer in een vakje van een codekraker of filippine
  const k = r + ',' + c, fi = isFi(P), old = cdNum(r, c), inBar = fi && P.bar.includes(k);
  const v = prompt(fi && P.W ? 'Cijfer in dit vakje (leeg = geen cijfer)' : fi ? 'Cijfer in dit vakje (leeg = geen cijfer). Zet er een * achter als het vakje in de gekleurde balk ligt.' : 'Cijfer in dit vakje', (old || '') + (inBar && !P.W ? '*' : '')); if (v === null) return;
  const m = v.trim().match(/^(\d{0,2})\s*(\*?)$/), n = m ? +m[1] : 0; if (!m || (!fi && !n)) return;
  if (fi) { const [t, i, w] = fiAt(r, c); t[i] = n; if (!P.W) { w.b = w.b.filter(x => x !== i); if (m[2]) w.b.push(i); } fiDerive(P); } else P.num[k] = n;
  if (n !== old) { const same = n && Object.keys(P.num).find(q => q !== k && P.num[q] === n && P.fills[q]); if (same) setFill(k, P.fills[same]); else if (n && old && P.fills[k]) setFill(k, ''); }
  slots = buildSlots(P); logEdit('g'); metaChanged(); renderAll();
}
function fiLen(num, d) { // bewerken: vakje erbij of eraf aan het eind van een antwoord; letters schuiven mee als de rest opschuift
  const w = P.fw.find(x => String(x.n) === num), i = w.t.length - 1; if (d < 0 && i < 1) return;
  const old = slots.map(s => s.cells.map(([r, c]) => P.fills[r + ',' + c] || '')), was = { ...P.fills };
  if (d > 0) w.t.push(0); else { w.t.pop(); w.b = w.b.filter(x => x !== i); }
  fiDerive(P); slots = buildSlots(P); const want = {};
  slots.forEach((s, a) => s.cells.forEach(([r, c], b) => { if ((old[a] || [])[b]) want[r + ',' + c] = old[a][b]; }));
  for (const k of new Set([...Object.keys(was), ...Object.keys(want)])) if ((was[k] || '') !== (want[k] || '')) setFill(k, want[k] || '');
  if (P.grid[cur.r] == null || P.grid[cur.r][cur.c] !== '.') cur = { r: slots[0].r, c: slots[0].c };
  logEdit('g'); metaChanged(); const y = scrollY; renderAll(); scrollTo(0, y);
}
function selectCell(r, c) {
  lastI = null;
  if (r === cur.r && c === cur.c) { const o = dir === 'a' ? 'd' : 'a'; if (slotAt(r, c, o)) dir = o; }
  else {
    cur = { r, c }; if (!slotAt(r, c, dir)) { const o = dir === 'a' ? 'd' : 'a'; if (slotAt(r, c, o)) dir = o; }
    const st = startsAt(r, c); if (st.length && !st.some(s => s.dir === dir)) dir = st[0].dir;
  }
  popFor = r + ',' + c; renderAll(); sendPresence(); if (typing()) focusKb();
}

/* ---------- schrijven met een pen ----------
   Over elk wit vakje ligt een onzichtbaar tekstveld. De iPad (Krabbel) of Samsung (S Pen) zet handschrift daarin zelf om in letters.
   Deze laag wordt niet bij elke render opnieuw gemaakt: dat zou het schrijven onderbreken. */
let inkOn = false, inkKey = '', inkFocusAt = 0;
const inkBox = $('#ink'), inkT = new Map(), INK_WAIT = 550;
const inkAble = () => !!local.pen || (navigator.maxTouchPoints > 0 && Math.min(screen.width, screen.height) >= 600);
const inkAt = (r, c) => inkBox.querySelector('input[data-r="' + r + '"][data-c="' + c + '"]');
function setInk(on) {
  inkOn = !!on && !edit && !ro && VIEW === 'puzzle';
  if (inkOn) { if (kbdOpen) setKbd(false); if (!slotAt(cur.r, cur.c, dir) && slots[0]) { cur = { r: slots[0].r, c: slots[0].c }; dir = slots[0].dir; } }
  else if (inkBox.contains(document.activeElement)) document.activeElement.blur();
  renderAll(); requestAnimationFrame(() => applyZoom(zoom));
}
function syncInk() {
  if (inkOn && (edit || ro)) inkOn = false;
  $('#bInk').hidden = edit || ro || !inkAble(); $('#bInk').textContent = inkOn ? 'Klaar' : 'Schrijven';
  $('#inkbar').hidden = inkBox.hidden = !inkOn;
  const key = inkOn ? P.id + '|' + P.grid.join('/') : '';
  if (key === inkKey) return;
  inkKey = key; inkT.forEach(clearTimeout); inkT.clear(); inkBox.textContent = ''; if (!inkOn) return;
  inkBox.style.setProperty('--c', cols(P.grid));
  for (let r = 0; r < rows(P.grid); r++) for (let c = 0; c < cols(P.grid); c++) {
    if (P.grid[r][c] === '#') { inkBox.appendChild(document.createElement('span')); continue; }
    const i = document.createElement('input'); i.type = 'text'; i.dataset.r = r; i.dataset.c = c; i.tabIndex = -1; i.spellcheck = false;
    for (const [a, v] of [['autocomplete', 'off'], ['autocorrect', 'off'], ['autocapitalize', 'characters'], ['aria-label', 'Vakje rij ' + (r + 1) + ', kolom ' + (c + 1)]]) i.setAttribute(a, v);
    inkBox.appendChild(i);
  }
}
function inkUnits(t) { // herkende tekst naar letters; cijfers die op een letter lijken zijn bijna altijd die letter
  const like = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 6: 'G', 8: 'B', '|': 'I', '!': 'I' };
  return sugUnits(String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[012568|!]/g, x => like[x]));
}
function commitInk(i) {
  clearTimeout(inkT.get(i)); inkT.delete(i);
  const u = inkUnits(i.value); i.value = '';
  if (!u.length || !inkOn || !i.isConnected) return;
  const r = +i.dataset.r, c = +i.dataset.c, here = document.activeElement === i;
  if (!slotAt(r, c, dir)) { const o = dir === 'a' ? 'd' : 'a'; if (slotAt(r, c, o)) dir = o; }
  if (u.length === 1 && joinIJ(u[0], r, c)) { popFor = null; renderAll(); sendPresence(); return; }
  const s = slotAt(r, c, dir), cells = s ? s.cells : [[r, c]], at = Math.max(0, cells.findIndex(([a, b]) => a === r && b === c));
  u.slice(0, cells.length - at).forEach((ch, n) => { const [a, b] = cells[at + n]; if (!locked(a, b)) setCell(a, b, ch); });
  // schrijft iemand intussen al in een ander vakje, dan blijft dat het actieve vakje
  if (here || !inkBox.contains(document.activeElement)) {
    const nx = cells[Math.min(at + u.length, cells.length - 1)]; cur = { r: nx[0], c: nx[1] };
    const e = cells[Math.min(at + u.length, cells.length) - 1]; noteI(e[0], e[1], u[u.length - 1]);
    if (here) { const el = inkAt(cur.r, cur.c); if (el && el !== i) el.focus({ preventScroll: true }); if (el && zoom > 1) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }
  popFor = null; renderAll(); sendPresence();
}
inkBox.addEventListener('input', e => { const i = e.target; clearTimeout(inkT.get(i)); inkT.set(i, setTimeout(() => commitInk(i), INK_WAIT)); });
inkBox.addEventListener('focusout', e => { if (inkT.has(e.target)) commitInk(e.target); });
inkBox.addEventListener('focusin', e => {
  const r = +e.target.dataset.r, c = +e.target.dataset.c; if (r === cur.r && c === cur.c) return;
  inkFocusAt = Date.now(); cur = { r, c }; if (!slotAt(r, c, dir)) { const o = dir === 'a' ? 'd' : 'a'; if (slotAt(r, c, o)) dir = o; }
  renderAll(); sendPresence();
});
inkBox.addEventListener('click', e => { if (e.target.dataset.r && Date.now() - inkFocusAt > 700 && Date.now() - pinchedAt > 400) selectCell(+e.target.dataset.r, +e.target.dataset.c); });
inkBox.addEventListener('keydown', e => { if (e.isComposing || e.key === 'Unidentified' || e.key === 'Process') return; e.stopPropagation(); handleKey(e); });
// vinger en muis kiezen alleen een vakje: geen tekstveld openen, want dan verschijnt het toetsenbord van het apparaat
let penAt = 0, tap = null;
addEventListener('pointerdown', e => { if (e.pointerType !== 'pen') return; penAt = Date.now(); if (!local.pen) { local.pen = true; store.set(local); if (VIEW === 'puzzle' && P) syncInk(); } }, true);
inkBox.addEventListener('mousedown', e => { if (Date.now() - penAt > 1000) e.preventDefault(); });
inkBox.addEventListener('touchstart', e => {
  const t = e.changedTouches[0], pen = t.touchType ? t.touchType === 'stylus' : Date.now() - penAt < 1000;
  tap = pen || e.touches.length > 1 ? null : { x: t.clientX, y: t.clientY, el: e.target };
}, { passive: true });
inkBox.addEventListener('touchend', e => {
  const t = e.changedTouches[0], q = tap; tap = null; if (!q) return;
  if (e.cancelable) e.preventDefault();
  if (Math.hypot(t.clientX - q.x, t.clientY - q.y) < 10 && Date.now() - pinchedAt > 400) selectCell(+q.el.dataset.r, +q.el.dataset.c);
}, { passive: false });
$('#bInk').onclick = () => setInk(!inkOn);
$('#bInkDel').onclick = () => { inkT.forEach((_, i) => commitInk(i)); del(); };
$('#solbar').addEventListener('click', e => {
  const cn = e.target.closest('span[data-n]');
  if (cn) { const n = +cn.dataset.n, hit = Object.entries(P.num || {}).find(([, m]) => m === n); if (!hit) return; const [r, c] = hit[0].split(',').map(Number); cur = { r, c }; if (!slotAt(r, c, dir)) { const o = dir === 'a' ? 'd' : 'a'; if (slotAt(r, c, o)) dir = o; } renderAll(); sendPresence(); centerCell(true); if (typing()) focusKb(); return; }
  const sp = e.target.closest('span[data-r]'); if (!sp) return; const r = +sp.dataset.r, c = +sp.dataset.c;
  cur = { r, c }; if (!slotAt(r, c, dir)) { const o = dir === 'a' ? 'd' : 'a'; if (slotAt(r, c, o)) dir = o; }
  popFor = null; renderAll(); sendPresence(); centerCell(true); if (typing()) focusKb();
});
$('#bType').onclick = () => { if (kbdOpen) setKbd(false); else { if (!slotAt(cur.r, cur.c, dir) && slots[0]) { cur = { r: slots[0].r, c: slots[0].c }; dir = slots[0].dir; renderAll(); } setKbd(true); } };
const typeBtn = () => { $('#bType').textContent = typing() ? 'Klaar' : 'Invullen'; };
document.addEventListener('click', e => { if (!popFor) return; const t = e.target; if (t.closest('#grid') || t.closest('#pop') || t.closest('.cl li') || t.closest('#bType')) return; popFor = null; renderPop(); });
document.addEventListener('keydown', e => { if (VIEW !== 'puzzle' || edit || /^(INPUT|TEXTAREA|BUTTON)$/.test(e.target.tagName) || document.querySelector('.modal:not([hidden])')) return; handleKey(e); });
function step(d) { const s = slotAt(cur.r, cur.c, dir); if (!s) return; const i = s.cells.findIndex(([a, b]) => a === cur.r && b === cur.c), j = i + d; if (j >= 0 && j < s.cells.length) cur = { r: s.cells[j][0], c: s.cells[j][1] }; }
function nextSlot(d) { lastI = null; const i = slots.indexOf(slotAt(cur.r, cur.c, dir)); const s = slots[(i + d + slots.length) % slots.length]; if (s) { cur = { r: s.r, c: s.c }; dir = s.dir; popFor = s.r + ',' + s.c; } }
/* I en daarna J wordt samen één IJ in het vakje van de I. Ook in het laatste vakje van een woord: daar blijft de cursor staan en maakt de J er alsnog IJ van.
   lastI onthoudt waar net een I is getypt; kiest iemand intussen zelf een ander vakje, dan telt dat niet meer. */
let lastI = null;
function noteI(r, c, ch) { lastI = ch === 'I' && !locked(r, c) ? { id: P.id, r, c, dir, nr: cur.r, nc: cur.c } : null; }
function joinIJ(ch, r, c) { // true: deze J is bij de vorige I gezet
  const q = lastI; lastI = null;
  if (ch !== 'J' || !q || q.id !== P.id || q.dir !== dir || q.nr !== r || q.nc !== c || fill(q.r, q.c) !== 'I') return false;
  setCell(q.r, q.c, 'IJ'); return true;
}
addEventListener('pointerdown', e => { if (e.pointerType !== 'pen' && !e.target.closest('#kbd')) lastI = null; }, true);
function put(ch) { if (ro || P.grid[cur.r][cur.c] === '#') return; const { r, c } = cur; if (!joinIJ(ch, r, c)) { if (!locked(r, c)) setCell(r, c, ch); step(1); noteI(r, c, ch); } popFor = null; renderAll(); sendPresence(); }
function del() { if (ro) return; lastI = null; const k = cur.r + ',' + cur.c; if (P.fills[k] && !locked(cur.r, cur.c)) setCell(cur.r, cur.c, ''); else { step(-1); if (fill(cur.r, cur.c) && !locked(cur.r, cur.c)) setCell(cur.r, cur.c, ''); } popFor = null; renderAll(); sendPresence(); }
function move(dr, dc) {
  lastI = null;
  let r = cur.r + dr, c = cur.c + dc, ok = false; while (r >= 0 && c >= 0 && r < rows(P.grid) && c < cols(P.grid)) { if (P.grid[r][c] !== '#') { cur = { r, c }; ok = true; break; } r += dr; c += dc; } if (!ok) return;
  const want = dc ? 'a' : 'd'; if (slotAt(cur.r, cur.c, want)) dir = want; popFor = startsAt(cur.r, cur.c).length ? cur.r + ',' + cur.c : null; renderAll(); sendPresence(); keepVisible();
}
function handleKey(e) {
  const k = e.key;
  if (k === 'Backspace' || k === 'Delete') { e.preventDefault(); del(); focusKb(); return; }
  if (k === 'ArrowLeft') { e.preventDefault(); move(0, -1); } else if (k === 'ArrowRight') { e.preventDefault(); move(0, 1); }
  else if (k === 'ArrowUp') { e.preventDefault(); move(-1, 0); } else if (k === 'ArrowDown') { e.preventDefault(); move(1, 0); }
  else if (k === 'Tab') { e.preventDefault(); nextSlot(e.shiftKey ? -1 : 1); renderAll(); sendPresence(); }
  else if (k === 'Enter' || k === ' ') { e.preventDefault(); const o = dir === 'a' ? 'd' : 'a'; if (slotAt(cur.r, cur.c, o)) { dir = o; renderAll(); sendPresence(); } }
  else if (((k === 'Y' || k === 'y') && e.shiftKey || k === 'Ĳ' || k === 'ĳ') && !e.ctrlKey && !e.metaKey) { e.preventDefault(); put('IJ'); focusKb(); }
  else if (/^[a-zA-Z]$/.test(k) && !e.ctrlKey && !e.metaKey) { e.preventDefault(); put(k.toUpperCase()); focusKb(); }
}
$('#bEdit').onclick = () => { edit = !edit; popFor = null; if (!edit) { const s = slots[0]; if (!slotAt(cur.r, cur.c, dir) && s) { cur = { r: s.r, c: s.c }; dir = s.dir; } } else setKbd(false); renderAll(); };
// Woord wissen: alleen de letters van het geselecteerde woord. In Bewerken: de hele puzzel (met bevestiging).
$('#bClear').onclick = async function () {
  if (ro) return;
  if (!edit) {
    const sl = slotAt(cur.r, cur.c, dir); if (!sl) return;
    for (const [r, c] of sl.cells) if (fill(r, c) && !locked(r, c)) setCell(r, c, '');
    cur = { r: sl.r, c: sl.c }; renderAll(); sendPresence(); return;
  }
  if (!this.dataset.sure) { this.dataset.sure = 1; this.textContent = 'Zeker? Alles wordt gewist'; setTimeout(() => { delete this.dataset.sure; renderProg(); }, 3000); return; }
  delete this.dataset.sure;
  lgWord = null; addLog(P, { k: 'x' });
  const keep = isNum(P) ? cdGivenCells(P) : {};
  P.fills = Object.fromEntries(Object.entries(keep).map(([k, v]) => [k.replace('_', ','), v])); if (!P.demo) { try { await updateDoc(fref(P.group, P.id), { cells: keep }); } catch (e) { try { await setDoc(fref(P.group, P.id), { cells: keep }, { merge: true }); } catch (e2) { writeFailed(e2); } } }
  renderAll();
};
addEventListener('resize', () => { if (VIEW === 'puzzle') renderPop(); });

/* ---------- suggesties: twijfelwoorden per omschrijving ---------- */
const slotKey = s => s.dir + s.num;
function cleanSug(raw) {
  const out = {};
  for (const [k, v] of Object.entries(raw || {})) {
    if (!/^[ad]\d{1,3}$/.test(k) || !v || typeof v !== 'object') continue;
    for (const [id, x] of Object.entries(v)) {
      if (!x || typeof x !== 'object' || typeof x.text !== 'string') continue;
      (out[k] = out[k] || {})[id] = { text: x.text.slice(0, 40), name: String(x.name || 'Iemand').slice(0, 30), by: String(x.by || ''), t: +x.t || 0 };
    }
  }
  return out;
}
function sugList(s) { return Object.entries((P && P.sug && P.sug[slotKey(s)]) || {}).map(([id, x]) => ({ id, ...x })).sort((a, b) => a.t - b.t); }
let sugSlot = null;
let sugKbd = false;
function closeSug() { $('#mSug').hidden = true; if (sugKbd) { sugKbd = false; setKbd(true); } }
function openSug(s) { sugAsking = false; sugSlot = { dir: s.dir, num: s.num }; if ($('#mSug').hidden) sugKbd = kbdOpen; setKbd(false); popFor = null; renderPop(); $('#mSug').hidden = false; $('#sugIn').value = ''; renderSug(); }
function curSugSlot() { return sugSlot && slots.find(x => x.dir === sugSlot.dir && x.num === sugSlot.num); }
function sugUnits(text) { // letters per vakje; in Nederlandse puzzels is IJ altijd één letter
  return String(text).toUpperCase().replace(/Ĳ/g, 'IJ').replace(/[^A-Z]/g, '').match(/IJ|[A-Z]/g) || [];
}
function renderSug() {
  if (sugAsking) return;
  const s = curSugSlot(); if (!s) { closeSug(); return; }
  $('#sugH').textContent = s.sol ? 'Suggesties voor de oplossing' : isFi(P) ? 'Suggesties voor nummer ' + s.num : isZw(P) ? 'Suggesties voor “' + (clueOf(s) || slotName(s)).slice(0, 60) + '”' : 'Suggesties voor ' + s.num + (s.dir === 'a' ? ' horizontaal' : ' verticaal');
  $('#sugClue').textContent = (clueOf(s) || '(geen omschrijving)') + ' · ' + s.cells.length + ' letters';
  $('#sugIn').maxLength = Math.max(s.cells.length + 6, 12); $('#sugIn').placeholder = s.cells.length + ' letters';
  const ul = $('#sugList'); ul.textContent = '';
  const list = sugList(s);
  if (!list.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'Nog geen suggesties. Twijfel je over een antwoord? Zet het hier neer, dan kunnen anderen meedenken.'; ul.appendChild(li); }
  for (const x of list) {
    const li = document.createElement('li'), w = document.createElement('div'), t = document.createElement('b'), m = document.createElement('small');
    t.textContent = x.text.toUpperCase(); { const u = sugUnits(x.text); if (u.includes('IJ')) t.textContent = u.join('·'); } m.textContent = x.name + ' · ' + new Date(x.t).toLocaleString('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const letters = sugUnits(x.text);
    if (letters.length !== s.cells.length) { const n = document.createElement('small'); n.className = 'warn'; n.textContent = letters.length + ' letters, het woord heeft ' + s.cells.length + ' vakjes'; m.append(' · ', n); }
    w.append(t, m); li.appendChild(w);
    const use = document.createElement('button'); use.type = 'button'; use.className = 'btn pri suse'; use.textContent = 'Invullen'; use.title = 'Deze suggestie in het rooster zetten'; use.disabled = ro || letters.length !== s.cells.length;
    use.onclick = () => { s.cells.forEach(([r, c], i) => { if (!locked(r, c)) setCell(r, c, letters[i]); }); cur = { r: s.r, c: s.c }; dir = s.dir; renderAll(); askClearSug(s, x.text.toUpperCase()); };
    const del = document.createElement('button'); del.type = 'button'; del.className = 'btn ico'; del.innerHTML = ICONS.Verwijder; del.title = 'Verwijder'; del.setAttribute('aria-label', 'Suggestie verwijderen'); del.disabled = ro;
    del.onclick = () => twoTap(del, 'Verwijder', () => saveSug(s, x.id, null));
    li.append(use, del); ul.appendChild(li);
  }
}
let sugAsking = false;
function askClearSug(s, word) { // na invullen: alle suggesties van dit woord opruimen?
  sugAsking = true;
  const ul = $('#sugList'); ul.textContent = '';
  const li = document.createElement('li'); li.className = 'ask';
  const t = document.createElement('div'); t.textContent = word + ' is ingevuld. Wil je alle suggesties voor dit woord verwijderen?';
  const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'btn pri'; yes.textContent = 'Ja, verwijderen';
  yes.onclick = () => { sugAsking = false; clearSug(s); closeSug(); };
  const no = document.createElement('button'); no.type = 'button'; no.className = 'btn'; no.textContent = 'Nee, laten staan';
  no.onclick = () => { sugAsking = false; closeSug(); };
  const row = document.createElement('div'); row.className = 'row'; row.style.marginTop = '8px'; row.append(yes, no);
  li.append(t, row); ul.appendChild(li);
}
function clearSug(s) {
  const k = slotKey(s); if (P.sug && P.sug[k]) addLog(P, { k: 'sd', ...slotRef(s) }); if (P.sug) delete P.sug[k];
  renderGrid(); renderClues(); renderBar();
  if (P.demo) return;
  setDoc(fref(P.group, P.id), { sug: { [k]: deleteField() } }, { merge: true }).catch(writeFailed);
}
function saveSug(s, id, val) {
  const k = slotKey(s);
  P.sug = P.sug || {}; P.sug[k] = { ...(P.sug[k] || {}) };
  flushLog(); { const t = val || P.sug[k][id]; if (t) addLog(P, { k: val ? 's' : 'sd', ...slotRef(s), b: String(t.text).toUpperCase() }); }
  if (val) P.sug[k][id] = val; else delete P.sug[k][id];
  renderSug(); renderGrid(); renderClues(); renderBar();
  if (P.demo) return;
  setDoc(fref(P.group, P.id), { sug: { [k]: { [id]: val || deleteField() } } }, { merge: true }).catch(writeFailed);
}
function addSug() {
  const s = curSugSlot(), txt = $('#sugIn').value.trim().replace(/\s+/g, ' ').slice(0, 40); if (!s || !txt || ro) return;
  saveSug(s, (uid || 'demo') + '_' + Date.now(), { text: txt, name: local.name || 'Iemand', by: uid || '', t: Date.now() });
  $('#sugIn').value = '';
}
$('#bSugAdd').onclick = addSug;
$('#sugIn').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); addSug(); } };
$('#bSugClose').onclick = () => { sugAsking = false; closeSug(); };
$('#bSug').onclick = () => { const s = slotAt(cur.r, cur.c, dir); if (s) openSug(s); };

/* ---------- logboek: wie heeft wat gedaan ---------- */
/* Staat bij de invulling (fills-document) als log: { id: { u: speler, n: naam, k: soort, d+w+r+c: het woord, l: naam van het woord, a/b: letters vóór en na } }.
   Letters worden per woord verzameld: pas als je het woord verlaat of even stopt, komt er één regel bij. */
const LOG_MAX = 100, LOG_JOIN = 10 * 60000;
const logTime = id => parseInt(id.split('_')[0], 36) || 0;
function cleanLog(raw) {
  const s = (x, n) => String(x == null ? '' : x).slice(0, n), out = {};
  for (const [id, x] of Object.entries(raw || {})) if (x && typeof x === 'object' && typeof x.k === 'string') out[id] = { u: s(x.u, 60), n: s(x.n || 'Iemand', 30), k: s(x.k, 3), w: s(x.w, 12), l: s(x.l, 70), r: +x.r | 0, c: +x.c | 0, d: x.d === 'd' ? 'd' : 'a', a: s(x.a, 80), b: s(x.b, 80) };
  return out;
}
const logLabel = s => s.sol ? 'de oplossing' : isZw(P) && clueOf(s) ? '“' + clueOf(s).slice(0, 60) + '”' : isCd(P) ? 'rij ' + (s.r + 1) + ', kolom ' + (s.c + 1) + (s.dir === 'a' ? ' horizontaal' : ' verticaal') : isFi(P) ? 'nummer ' + s.num : slotName(s);
const wordNow = (p, s) => s.cells.map(([r, c]) => { const v = p.fills[r + ',' + c]; return !v ? '.' : v === 'IJ' ? 'Ĳ' : v[0]; }).join('');
const slotRef = s => s ? { w: slotKey(s), l: logLabel(s), r: s.r, c: s.c, d: s.dir } : {};
function addLog(p, x) {
  const ids = Object.keys(p.log || {}).sort(), last = ids[ids.length - 1], prev = last && p.log[last], u = uid || 'demo';
  let id = Date.now().toString(36) + '_' + u.slice(0, 8), e = { u, n: local.name || 'Iemand', w: '', l: '', r: 0, c: 0, d: 'a', a: '', b: '', ...x };
  const upd = {}; p.log = p.log || {};
  // meteen verder met hetzelfde woord: de vorige regel bijwerken in plaats van een nieuwe maken
  if (prev && prev.u === u && prev.k === e.k && prev.w === e.w && !/^s/.test(e.k) && Date.now() - logTime(last) < LOG_JOIN) { id = last; if (e.k === 'w') e.a = prev.a; }
  if (e.k === 'w' && e.a === e.b) { if (id !== last) return; delete p.log[id]; upd[id] = deleteField(); }
  else { p.log[id] = e; upd[id] = e; }
  for (const old of Object.keys(p.log).sort().slice(0, -LOG_MAX)) { delete p.log[old]; upd[old] = deleteField(); }
  if (!$('#mLog').hidden) renderLog();
  if (!p.demo) setDoc(fref(p.group, p.id), { log: upd }, { merge: true }).catch(e => console.warn('logboek', e));
}
let lgWord = null, lgEdit = null, lgT = null;
function logSoon() { clearTimeout(lgT); lgT = setTimeout(flushLog, 6000); }
function flushLog() {
  clearTimeout(lgT); const w = lgWord, x = lgEdit; lgWord = lgEdit = null;
  if (w) { const b = wordNow(w.p, w.s); if (b !== w.a) addLog(w.p, { k: 'w', ...w.ref, a: w.a, b }); }
  if (x) addLog(x.p, { k: x.k, ...x.ref });
}
function logCell(r, c) { // aanroepen vlak vóór een letter verandert
  const own = slotAt(cur.r, cur.c, dir), s = own && own.cells.some(([a, b]) => a === r && b === c) ? own : slotAt(r, c, dir) || slotAt(r, c, dir === 'a' ? 'd' : 'a'); if (!s) return;
  if (!lgWord || lgWord.p !== P || lgWord.ref.w !== slotKey(s)) { flushLog(); lgWord = { p: P, s, ref: slotRef(s), a: wordNow(P, s) }; }
  logSoon();
}
function logEdit(k, s) { const ref = slotRef(s); if (!lgEdit || lgEdit.p !== P || lgEdit.k !== k || lgEdit.ref.w !== ref.w) { flushLog(); lgEdit = { p: P, k, ref }; } logSoon(); }
function logText(e) { // [tekst, letters]
  const show = t => t.replace(/Ĳ/g, 'IJ'), empty = t => /^\.*$/.test(t);
  switch (e.k) {
    case 'w': return empty(e.b) ? ['wiste ' + e.l, show(e.a)] : e.a.length !== e.b.length || [...e.a].every((x, i) => x === '.' || x === e.b[i]) ? ['vulde ' + e.l + ' in', show(e.b)] : ['veranderde ' + e.l, show(e.a) + ' → ' + show(e.b)];
    case 's': return ['gaf een suggestie bij ' + e.l, e.b];
    case 'sd': return ['verwijderde ' + (e.b ? 'een suggestie' : 'de suggesties') + ' bij ' + e.l, e.b];
    case 'c': return ['paste de omschrijving van ' + e.l + ' aan', ''];
    case 't': return ['veranderde de naam van de puzzel', ''];
    case 'g': return ['paste het rooster aan', ''];
    case 'x': return ['wiste de hele puzzel', ''];
  }
  return null;
}
function renderLog() {
  const ul = $('#logList'); ul.textContent = ''; const list = Object.entries(P.log || {}).sort((a, b) => a[0] < b[0] ? 1 : -1);
  for (const [, e] of list) {
    const t = logText(e); if (!t) continue;
    const li = document.createElement('li'), row = document.createElement(e.w ? 'button' : 'div'), n = document.createElement('b'), tx = document.createElement('span');
    if (e.w) row.type = 'button'; n.textContent = e.n; tx.append(n, ' ' + t[0] + (t[1] ? ':' : '')); row.appendChild(tx);
    if (t[1]) { const w = document.createElement('span'); w.className = 'lw'; w.textContent = t[1]; row.appendChild(w); }
    if (e.w) row.onclick = () => { // naar dit woord in de puzzel
      const s = slots.find(s => s.dir === e.d && s.r === e.r && s.c === e.c) || slots.find(s => slotKey(s) === e.w); $('#mLog').hidden = true; if (!s) return;
      cur = { r: s.r, c: s.c }; dir = s.dir; popFor = null; renderAll(); sendPresence(); goToWord();
    };
    li.appendChild(row); ul.appendChild(li);
  }
  if (!ul.children.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'Nog niets te zien. Vanaf nu staat hier wie wat heeft ingevuld of veranderd.'; ul.appendChild(li); }
}
$('#bLog').onclick = () => { setKbd(false); flushLog(); $('#mLog').hidden = false; renderLog(); $('#mLog .sheet').scrollTop = 0; $('#logList').scrollTop = 0; };
$('#bLogClose').onclick = () => { $('#mLog').hidden = true; };
$('#mLog').onclick = e => { if (e.target === e.currentTarget) $('#mLog').hidden = true; };
addEventListener('pagehide', flushLog); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushLog(); });

/* ---------- account ---------- */
const isAnon = () => !auth || !auth.currentUser || auth.currentUser.isAnonymous;
function renderAccount() {
  const u = auth && auth.currentUser;
  const mail = u && !u.isAnonymous ? (u.email || (u.providerData[0] && u.providerData[0].email) || '') : '';
  $('#acctTxt').textContent = isAnon()
    ? 'Je speelt als ' + local.name + ', zonder account. Je puzzels en groepen staan alleen op dit apparaat. Koppel een Google-account of e-mailadres om ook op andere apparaten verder te puzzelen.'
    : 'Je speelt als ' + local.name + ', ingelogd met ' + (u.providerData.some(x => x.providerId === 'google.com') ? 'Google' : 'e-mail') + (mail ? ' (' + mail + ')' : '') + '. Op elk apparaat waar je zo inlogt, zie je dezelfde puzzels en groepen.';
  $('#bLink').hidden = !isAnon(); $('#bLinkMail').hidden = !isAnon(); $('#bLogout').hidden = isAnon();
}
async function googleLogin(errEl) {
  errEl.textContent = '';
  const provider = new GoogleAuthProvider(); provider.setCustomParameters({ prompt: 'select_account' });
  const oldGroups = groups.map(g => g.code);
  try {
    if (auth.currentUser && auth.currentUser.isAnonymous) {
      try { await linkWithPopup(auth.currentUser, provider); afterGoogle(); return true; } // zelfde speler, nu met Google
      catch (e) {
        if (e.code !== 'auth/credential-already-in-use' && e.code !== 'auth/email-already-in-use') throw e;
        // Dit Google-account bestaat al: overstappen en de groepen van dit apparaat meenemen.
        const cred = GoogleAuthProvider.credentialFromError(e);
        for (const code of oldGroups) await leaveGroupQuiet(code);
        carryGroups = oldGroups;
        await signInWithCredential(auth, cred); return true;
      }
    }
    await signInWithPopup(auth, provider); return true;
  } catch (e) {
    console.warn(e);
    errEl.textContent = e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request' ? '' :
      e.code === 'auth/popup-blocked' ? 'Je browser blokkeerde het inlogvenster. Sta pop-ups toe voor deze site en probeer het opnieuw.' :
      e.code === 'auth/operation-not-allowed' ? 'Inloggen met Google staat nog niet aan in Firebase (Authentication → Sign-in method → Google).' :
      e.code === 'auth/unauthorized-domain' ? 'Dit domein staat niet bij de geautoriseerde domeinen in Firebase.' :
      'Inloggen met Google lukte niet (' + (e.code || 'onbekend') + ').';
    return false;
  }
}
function googleName() { const u = auth.currentUser; const n = (u && u.displayName) || ''; return n.split(' ')[0].slice(0, 30); }
function afterGoogle() { if (!local.name) { local.name = googleName() || 'Puzzelaar'; store.set(local); } syncMyName(); renderAccount(); }
let carryGroups = null;

/* inloggen met een link per e-mail (werkt met elk e-mailadres: Outlook, Hotmail, Gmail, …) */
const MAIL_KEY = 'puzzelapp.mail';
function openMail() { $('#mMail').hidden = false; $('#mailInfo').textContent = ''; $('#mailIn').value = (() => { try { return localStorage.getItem(MAIL_KEY) || ''; } catch (e) { return ''; } })(); setTimeout(() => $('#mailIn').focus(), 50); }
$('#bMailClose').onclick = () => { $('#mMail').hidden = true; };
$('#mailIn').onkeydown = e => { if (e.key === 'Enter') $('#bMailSend').click(); };
$('#bMailSend').onclick = async () => {
  const mail = $('#mailIn').value.trim(), info = $('#mailInfo'), b = $('#bMailSend');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) { info.textContent = 'Vul een geldig e-mailadres in.'; return; }
  b.disabled = true; info.textContent = 'Versturen…';
  try {
    await sendSignInLinkToEmail(auth, mail, { url: location.origin + location.pathname, handleCodeInApp: true });
    try { localStorage.setItem(MAIL_KEY, mail); } catch (e) {}
    if (VIEW === 'name' && pendingHash) { local.next = pendingHash; store.set(local); } // uitnodiging onthouden tot na het inloggen
    if (VIEW === 'name') { const n = $('#nameIn').value.trim(); if (n) { local.name = n.slice(0, 30); local.nameSet = true; store.set(local); } }
    info.textContent = 'Verstuurd naar ' + mail + '. Open de e-mail op dit apparaat en tik op de link (kijk ook bij spam). Daarna ben je ingelogd.';
  } catch (e) {
    console.warn(e);
    info.textContent = e.code === 'auth/operation-not-allowed' ? 'Inloggen met e-mail staat nog niet aan in Firebase (Authentication → Sign-in method → E-mail/wachtwoord → E-maillink).'
      : e.code === 'auth/invalid-email' ? 'Dit e-mailadres klopt niet.'
      : e.code === 'auth/quota-exceeded' ? 'Er zijn vandaag te veel inlogmails verstuurd. Probeer het morgen opnieuw.'
      : 'Versturen lukte niet (' + (e.code || 'onbekend') + ').';
  }
  b.disabled = false;
};
let mailLink = null;
async function finishMail(user) {
  const href = mailLink; mailLink = null;
  for (let i = 0; user && i < 50 && !groupsReady; i++) await new Promise(r => setTimeout(r, 100)); // eerst de groepen van dit apparaat kennen
  history.replaceState(null, '', location.pathname + location.hash);
  let mail = ''; try { mail = localStorage.getItem(MAIL_KEY) || ''; } catch (e) {}
  if (!mail) mail = (prompt('Vul je e-mailadres in om het inloggen af te ronden') || '').trim();
  if (!mail) return;
  const show = t => { $('#mMail').hidden = false; $('#mailIn').value = mail; $('#mailInfo').textContent = t; };
  try {
    if (user && user.isAnonymous) {
      const oldGroups = groups.map(g => g.code);
      try { await linkWithCredential(user, EmailAuthProvider.credentialWithLink(mail, href)); afterMail(mail); return; }
      catch (e) {
        if (e.code !== 'auth/credential-already-in-use' && e.code !== 'auth/email-already-in-use' && e.code !== 'auth/provider-already-linked') throw e;
        for (const code of oldGroups) await leaveGroupQuiet(code);
        carryGroups = oldGroups;
      }
    }
    await signInWithEmailLink(auth, mail, href);
    if (!local.name) { local.name = mailName(mail); store.set(local); }
  } catch (e) {
    console.warn(e);
    show(e.code === 'auth/invalid-action-code' || e.code === 'auth/expired-action-code' ? 'Deze inloglink is al gebruikt of verlopen. Vraag hieronder een nieuwe aan.' : 'Inloggen met de link lukte niet (' + (e.code || 'onbekend') + ').');
  }
}
function mailName(mail) { const n = mail.split('@')[0].split(/[._-]/)[0]; return (n.charAt(0).toUpperCase() + n.slice(1)).slice(0, 30) || 'Puzzelaar'; }
function afterMail(mail) { if (!local.name) { local.name = mailName(mail); store.set(local); } syncMyName(); renderAccount(); if (VIEW === 'name' || VIEW === 'boot') { const h = pendingHash || '#menu'; pendingHash = null; go(h); } }
$('#bMail').onclick = openMail;
$('#bLinkMail').onclick = openMail;
async function leaveGroupQuiet(code) {
  try { const s = await getDoc(gref(code)); const d = s.data(); const names = { ...(d.names || {}) }; delete names[uid]; await updateDoc(gref(code), { members: d.members.filter(m => m !== uid), names }); } catch (e) {}
}
$('#bGoogle').onclick = async () => { const b = $('#bGoogle'); b.disabled = true; if (await googleLogin($('#loginErr'))) { const n = $('#nameIn').value.trim(); if (n) { local.name = n.slice(0, 30); local.nameSet = true; store.set(local); } if (!local.name) { local.name = googleName() || 'Puzzelaar'; store.set(local); } const h = pendingHash || '#menu'; pendingHash = null; go(h); } b.disabled = false; };
$('#bLink').onclick = async () => { const b = $('#bLink'); b.disabled = true; await googleLogin($('#acctErr')); b.disabled = false; renderAccount(); };
$('#bLogout').onclick = () => twoTap($('#bLogout'), 'Uitloggen', async () => { local.name = ''; local.nameSet = false; local.cur = null; store.set(local); await signOut(auth); go('#menu'); });

/* ---------- naam ---------- */
$('#bName').onclick = async () => {
  const v = $('#nameIn').value.trim().slice(0, 30); if (!v) return;
  local.name = v; local.nameSet = true; store.set(local); syncMyName(); const h = pendingHash || '#menu'; pendingHash = null; go(h);
};
$('#nameIn').onkeydown = e => { if (e.key === 'Enter') $('#bName').click(); };
$('#bGuest').onclick = () => { $('#mGuest').hidden = false; $('#guestIn').value = local.name || ''; $('#guestErr').textContent = ''; setTimeout(() => $('#guestIn').focus(), 50); };
$('#bGuestClose').onclick = () => { $('#mGuest').hidden = true; };
$('#bGuestGo').onclick = async () => {
  const v = $('#guestIn').value.trim().slice(0, 30); if (!v) { $('#guestIn').focus(); return; }
  if (!auth.currentUser) { // hier pas het anonieme account maken; daarna gaat onAuthStateChanged verder
    const b = $('#bGuestGo'), old = { name: local.name, nameSet: local.nameSet }; b.disabled = true; $('#guestErr').textContent = '';
    local.name = v; local.nameSet = true; store.set(local); if (location.hash === '#naam') history.replaceState(null, '', location.pathname + '#menu');
    try { await signInAnonymously(auth); $('#mGuest').hidden = true; }
    catch (e) { console.warn(e); Object.assign(local, old); store.set(local); $('#guestErr').textContent = 'Beginnen lukt nu niet. Controleer je internetverbinding en probeer het opnieuw. (' + (e.code || 'onbekend') + ')'; }
    b.disabled = false; return;
  }
  $('#mGuest').hidden = true; local.name = v; local.nameSet = true; store.set(local); syncMyName(); const h = pendingHash || '#menu'; pendingHash = null; go(h);
};
$('#guestIn').onkeydown = e => { if (e.key === 'Enter') $('#bGuestGo').click(); };

/* ---------- navigatie ---------- */
let waiting = false, pendingHash = null, authReady = false;
function route() {
  waiting = false; const h = location.hash.slice(1); let m;
  if (!uid) { waiting = true; if (authReady) { pendingHash = h && h !== 'naam' ? '#' + h : null; show('name'); } return; }
  if (!local.name || h === 'naam') { if (h !== 'naam' && h) pendingHash = '#' + h; return show('name'); }
  if (P && '#' + h === puzzleHash(P)) return show('puzzle');
  if (!h || h === 'menu') return show('home');
  if (h === 'puzzels') return show('list');
  if (h === 'groepen') return show('groups');
  if (h === 'voorbeeld') { load(demo()); return show('puzzle'); }
  if ((m = h.match(/^g-([a-z0-9]{6}|[a-z0-9]{10})(?:-([A-Za-z0-9]+))?$/))) {
    const code = m[1], pid = m[2];
    if (!groupsReady) { waiting = true; return show('home'); }
    if (!groups.some(g => g.code === code)) { show('home'); return askJoin(code); }
    $('#mJoin').hidden = true;
    if (!pid) return show('group', code);
    const sp = spaces[code], p = sp && sp.list.find(x => x.id === pid);
    if (p) { if (backTo === '#menu' && VIEW !== 'list') backTo = '#g-' + code; return openPuzzle(p); }
    if (!sp || !sp.ready) { waiting = true; return show('home'); }
    return show('group', code);
  }
  show('home');
}
addEventListener('hashchange', route);

/* ---------- opstarten ---------- */
function boot(msg) { $('#bootMsg').textContent = msg; for (const id of ['#vName', '#vHome', '#vList', '#vGroups', '#vGroup', '#vPuzzle']) $(id).hidden = true; $('#vBoot').hidden = false; }
if (/VUL-IN/.test(JSON.stringify(firebaseConfig))) boot('Deze app is nog niet gekoppeld aan Firebase. Vul config.js in (zie README).');
else {
  try {
    app = initializeApp(firebaseConfig); auth = getAuth(app); db = getFirestore(app);
    try { if (isSignInWithEmailLink(auth, location.href)) mailLink = location.href; } catch (e) {}
    onAuthStateChanged(auth, user => {
      authReady = true;
      if (!user) { if (uid) resetUser(); uid = null; route(); if (mailLink) finishMail(null); return; } // nog niemand: pas een (anoniem) account maken als iemand daarvoor kiest
      if (mailLink) finishMail(user);
      if (uid === user.uid) { renderAccount(); return; }
      resetUser(); uid = user.uid; watchGroups();
      if (!user.isAnonymous && !local.name) { local.name = googleName() || (user.email ? mailName(user.email) : 'Puzzelaar'); store.set(local); }
      if (local.next) { const n = local.next; delete local.next; store.set(local); if (/^#g-/.test(n) && location.hash.length < 2) history.replaceState(null, '', location.pathname + n); }
      if (carryGroups) { const list = carryGroups; carryGroups = null; (async () => { for (const c of list) { try { await joinGroup(c); } catch (e) {} } })(); }
      route();
    });
  } catch (e) { console.warn(e); boot('Firebase kon niet starten. Controleer config.js.'); }
}

/* ---------- scannen ---------- */
initScan({
  scanUrl: SCAN_URL, auth: () => auth, isAnon, groups: () => groups, addTarget: () => addTarget,
  local: () => local, saveLocal: () => store.set(local), computeSlots, enumLen,
  addPuzzle, openAdded, go, fiMake: (title, fw, cl, given, W, so) => fiDerive({ type: 'fi', title, fw, cl, given: given || {}, W: W || 0, so: so || [] }),
  showLogin: () => { go('#menu'); setTimeout(() => { const a = document.querySelector('.acct'); if (a) a.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 150); },
});

/* ---------- nieuwe versie ---------- */
// Een oude versie die nog openstaat of in het geheugen zit, kan nieuwe puzzels verkeerd tonen. Daarom: bij openen en terugkomen kijken of er iets nieuws is.
{
  const files = [location.pathname, 'app.js', 'scan.js', 'ribbon.js', 'config.js'];
  const read = mode => Promise.all(files.map(f => fetch(f, { cache: mode }).then(r => { if (!r.ok) throw new Error(f); return r.text(); }))).then(a => a.join('\n'));
  let mine = null, fresh = false, busy = false, last = 0;
  const idle = () => !edit && !metaDirty && !isScanning() && ![...document.querySelectorAll('.modal')].some(m => !m.hidden);
  const reload = () => { let t = 0; try { t = +sessionStorage.getItem('nieuw') || 0; if (Date.now() - t < 60000) return; sessionStorage.setItem('nieuw', Date.now()); } catch (e) { return; } location.reload(); };
  const check = async () => {
    if (busy || document.visibilityState !== 'visible') return;
    if (fresh) { if (idle()) reload(); return; }
    if (Date.now() - last < 30000) return; busy = true;
    try { if (mine === null) mine = await read('force-cache'); if (await read('no-cache') !== mine) { fresh = true; if (idle()) reload(); } last = Date.now(); } catch (e) {} // geen verbinding: later opnieuw
    busy = false;
  };
  check(); document.addEventListener('visibilitychange', () => setTimeout(check, 400));
}
