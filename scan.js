// Puzzels scannen op de website: foto's → scan-server (Cloudflare Worker) → Claude leest rooster en omschrijvingen.
// De foto's blijven in het geheugen van de browser en worden na het lezen weggegooid; alleen de uitkomst wordt bewaard.
import { findGrid, strip, blacks } from './ribbon.js';
const $ = s => document.querySelector(s);
let A = null; // koppeling met app.js

export function initScan(api) {
  A = api;
  if (!A.scanUrl) { $('#bScanStart').hidden = true; $('#scanNote').hidden = true; }
  $('#bScanStart').onclick = () => { $('#mAdd').hidden = true; openScan(A.addTarget()); };
  offerResume();
}

/* ---------- verbinding met de scan-server ---------- */
const b64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
async function token() { return A.auth().currentUser.getIdToken(); }
async function status() {
  const r = await fetch(A.scanUrl + '/status', { headers: { Authorization: 'Bearer ' + await token() } });
  if (!r.ok) throw new Error('status ' + r.status);
  return r.json();
}
async function sample(prompt, { images = [], signal, onText } = {}) {
  const blocks = [];
  for (const im of images) blocks.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await b64(im) } });
  const msgs = typeof prompt === 'string' ? [{ role: 'user', content: prompt }] : prompt;
  const messages = msgs.map((m, i) => i === 0 ? { role: 'user', content: [...blocks, { type: 'text', text: m.content }] } : { role: m.role, content: m.content });
  const r = await fetch(A.scanUrl + '/scan', { method: 'POST', signal, headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' }, body: JSON.stringify({ messages, max_tokens: 16000 }) });
  if (!r.ok) { const j = await r.json().catch(() => ({})); const e = new Error(j.detail || j.error || ('HTTP ' + r.status)); e.code = j.error || ('http_' + r.status); e.info = j; throw e; }
  const rd = r.body.getReader(), dec = new TextDecoder();
  let buf = '', text = '', stop = null;
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const ev = buf.slice(0, i); buf = buf.slice(i + 2);
      const line = ev.split('\n').find(l => l.startsWith('data:')); if (!line) continue;
      let d; try { d = JSON.parse(line.slice(5)); } catch (e) { continue; }
      if (d.type === 'content_block_delta' && d.delta && d.delta.type === 'text_delta') { text += d.delta.text; if (onText) onText({ text }); }
      else if (d.type === 'message_delta' && d.delta) stop = d.delta.stop_reason || stop;
      else if (d.type === 'error') { const e = new Error((d.error && d.error.message) || 'fout'); e.code = d.error && d.error.type === 'overloaded_error' ? 'busy' : 'upstream'; throw e; }
    }
  }
  return { text, truncated: stop === 'max_tokens' };
}

/* ---------- foto's ---------- */
// Foto's blijven alleen in het geheugen zolang de scan ze nodig heeft; daarna maakt freePhotos alles leeg.
const photos = new Map(); let holdPhotos = false;
function freePhotos() {
  for (const [img, u] of photos) { img.onload = img.onerror = null; img.removeAttribute('src'); URL.revokeObjectURL(u); }
  photos.clear(); SC.grid = null; SC.clues = []; $('#scUI').textContent = ''; ui.btns([]); ui.hideFrame();
  for (const x of document.querySelectorAll('#mScan img')) x.removeAttribute('src');
  for (const c of document.querySelectorAll('#mScan canvas')) c.width = c.height = 0;
}
function loadImg(file) { return new Promise((res, rej) => { const img = new Image(), u = URL.createObjectURL(file); photos.set(img, u); img.onload = () => res(img); img.onerror = () => rej(new Error('Dit bestand kon niet als afbeelding worden geopend')); img.src = u; }); }
function crop(img, box, max, q, wantUrl) {
  return new Promise((res, rej) => {
    const b = box || { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
    const s = Math.min(1, max / Math.max(b.w, b.h)), cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(b.w * s)); cv.height = Math.max(1, Math.round(b.h * s));
    const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height); x.drawImage(img, b.x, b.y, b.w, b.h, 0, 0, cv.width, cv.height);
    const url = wantUrl ? cv.toDataURL('image/jpeg', q) : '';
    cv.toBlob(bl => bl ? res({ blob: bl, url }) : rej(new Error('Afbeelding kon niet worden verwerkt')), 'image/jpeg', q);
  });
}
function pickFile(cam) {
  return new Promise(done => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; if (cam) inp.capture = 'environment';
    inp.hidden = true; document.body.appendChild(inp); inp.onchange = () => { const f = inp.files[0]; inp.remove(); done(f || null); }; inp.click();
  });
}
async function photoFrom(file) { if (!file) return null; const img = await loadImg(file); return { img, box: null, thumb: (await crop(img, null, 320, .7, true)).url }; }
async function thumbOf(ph, box) { return (await crop(ph.img, box || null, 320, .7, true)).url; }
function el(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }

const ui = {
  say(m, sub, busy) {
    const st = $('#scSt'); st.textContent = m; for (const l of [].concat(sub || [])) { if (!l) continue; const s = document.createElement('small'); s.textContent = l; st.appendChild(s); }
    if (busy) { const d = document.createElement('div'); d.className = 'meter'; d.appendChild(document.createElement('div')); st.appendChild(d); }
  },
  btns(list) {
    const bt = $('#scBtns'); bt.textContent = ''; const out = [];
    for (const [t, f, pri] of list) { if (!t) continue; const b = document.createElement('button'); b.type = 'button'; b.className = 'btn' + (pri ? ' pri' : ''); b.textContent = t; b.onclick = f; bt.appendChild(b); out.push(b); }
    return out;
  },
  hideFrame() { $('#scFrame').hidden = true; $('#scPrev').removeAttribute('src'); },
};
const open = () => { $('#mScan').hidden = false; };
const close = () => { $('#mScan').hidden = true; if (!scanBusy && !lastScan && !holdPhotos) freePhotos(); };

// kader slepen, en randen verslepen om het aan te passen
async function pickBox(img, title, hint) {
  let url = ''; try { url = (await crop(img, null, 1400, .82, true)).url; } catch (e) {}
  return new Promise(done => {
    const fr = $('#scFrame'), sel = $('#scSel'), pv = $('#scPrev'); ui.say(title, hint);
    if (url) { pv.src = url; fr.hidden = false; } else fr.hidden = true;
    sel.hidden = true; fr.classList.add('pick');
    if (!sel.children.length) for (const h of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) { const i = document.createElement('i'); i.className = 'hd ' + h; sel.appendChild(i); }
    let d = null, drag = null; const T = 24, MIN = 24;
    const size = () => { const r = pv.getBoundingClientRect(); return { W: r.width, H: r.height, L: r.left, T: r.top }; };
    const pt = e => { const z = size(); return { x: Math.max(0, Math.min(z.W, e.clientX - z.L)), y: Math.max(0, Math.min(z.H, e.clientY - z.T)), z }; };
    const show = () => { if (!d) { sel.hidden = true; return; } Object.assign(sel.style, { left: d.x + 'px', top: d.y + 'px', width: d.w + 'px', height: d.h + 'px' }); sel.hidden = false; };
    const hit = p => {
      if (!d) return null;
      const dl = Math.abs(p.x - d.x), dr = Math.abs(p.x - (d.x + d.w)), dt = Math.abs(p.y - d.y), db = Math.abs(p.y - (d.y + d.h));
      const inX = p.x > d.x - T && p.x < d.x + d.w + T, inY = p.y > d.y - T && p.y < d.y + d.h + T;
      const g = { l: inY && dl < T && dl <= dr, r: inY && dr < T && dr < dl, t: inX && dt < T && dt <= db, b: inX && db < T && db < dt };
      if (g.l || g.r || g.t || g.b) return { edge: g };
      if (p.x > d.x && p.x < d.x + d.w && p.y > d.y && p.y < d.y + d.h) return { move: 1 };
      return null;
    };
    const upd = () => { const ok = d && d.w >= MIN && d.h >= MIN; bs[0].textContent = ok ? 'Gebruik dit kader' : 'Gebruik hele foto'; bs[1].hidden = !ok; };
    fr.onpointerdown = e => {
      e.preventDefault(); fr.setPointerCapture(e.pointerId); const p = pt(e), h = hit(p);
      if (h && h.edge) drag = { edge: h.edge, o: { ...d } };
      else if (h && h.move) drag = { move: 1, p0: p, o: { ...d } };
      else { drag = { draw: 1, p0: p }; d = { x: p.x, y: p.y, w: 0, h: 0 }; show(); }
    };
    fr.onpointermove = e => {
      const p = pt(e);
      if (!drag) { const h = hit(p); fr.style.cursor = h && h.move ? 'move' : h && h.edge ? ((h.edge.l || h.edge.r) && (h.edge.t || h.edge.b) ? ((h.edge.l && h.edge.t) || (h.edge.r && h.edge.b) ? 'nwse-resize' : 'nesw-resize') : (h.edge.l || h.edge.r) ? 'ew-resize' : 'ns-resize') : 'crosshair'; return; }
      const { W, H } = p.z;
      if (drag.draw) d = { x: Math.min(drag.p0.x, p.x), y: Math.min(drag.p0.y, p.y), w: Math.abs(p.x - drag.p0.x), h: Math.abs(p.y - drag.p0.y) };
      else if (drag.move) { const o = drag.o; d = { ...o, x: Math.max(0, Math.min(W - o.w, o.x + p.x - drag.p0.x)), y: Math.max(0, Math.min(H - o.h, o.y + p.y - drag.p0.y)) }; }
      else {
        const o = drag.o, g = drag.edge; let x1 = o.x, y1 = o.y, x2 = o.x + o.w, y2 = o.y + o.h;
        if (g.l) x1 = Math.min(p.x, x2 - MIN); if (g.r) x2 = Math.max(p.x, x1 + MIN); if (g.t) y1 = Math.min(p.y, y2 - MIN); if (g.b) y2 = Math.max(p.y, y1 + MIN);
        d = { x: Math.max(0, x1), y: Math.max(0, y1), w: Math.min(W, x2) - Math.max(0, x1), h: Math.min(H, y2) - Math.max(0, y1) };
      }
      show(); upd();
    };
    fr.onpointerup = fr.onpointercancel = () => { if (drag && drag.draw && d && (d.w < MIN || d.h < MIN)) { d = null; show(); } drag = null; upd(); };
    const toBox = () => { if (!d || d.w < MIN || d.h < MIN) return null; const k = img.naturalWidth / size().W; return { x: d.x * k, y: d.y * k, w: d.w * k, h: d.h * k }; };
    const fin = v => { fr.onpointerdown = fr.onpointermove = fr.onpointerup = fr.onpointercancel = null; fr.style.cursor = ''; fr.classList.remove('pick'); sel.hidden = true; ui.hideFrame(); done(v); };
    const bs = ui.btns([['Gebruik hele foto', () => fin(toBox()), true], ['Hele foto', () => fin(null)], ['Annuleren', () => fin(false)]]); bs[1].hidden = true;
  });
}

/* ---------- opdrachten voor Claude ---------- */
const CLUE_PROMPT = `These images show the clues of a Dutch crossword puzzle (for example a cryptogram or a regular crossword), with sections HORIZONTAAL (across) and VERTICAAL (down). The clues may be spread over several images or columns.
Transcribe EVERY clue, verbatim, in the original language, including the enumeration in parentheses like (4,9,11). A clue often wraps over several printed lines: join them into one line.
Output format, one clue per line, nothing else:
TITLE|<puzzle title if printed, else empty>
H|<number>|<clue text>
V|<number>|<clue text>
Use H for horizontaal and V for verticaal. Do not solve, translate or comment.`;
function gridPrompt(cl) {
  const list = d => Object.entries(cl[d]).map(([n, t]) => { const L = A.enumLen(t); return n + (L ? '(' + L + ')' : ''); }).join(', ');
  return `This image shows the grid of a Dutch crossword puzzle (for example a cryptogram or a regular crossword). The outline may be irregular (e.g. an oval or a shape): every position outside the outline counts as black.
Small printed numbers mark the start cells. Numbering is standard: reading left-to-right, top-to-bottom, every white cell that starts an across word or a down word gets the next number.

To help you check your work, these are the clue numbers with their answer lengths:
Across: ${list('a') || 'unknown'}
Down: ${list('d') || 'unknown'}

Task: transcribe which cells are black and which are white.
Work carefully, row by row. Count the columns of the full bounding rectangle (widest extent) and use that same width for every row. A white cell is a square with a border inside the puzzle; a black cell is a filled square or a position outside the outline.
Before answering, check that the start cells of your grid produce the numbers above with the right word lengths, and fix rows that don't.

Output format, nothing else after it:
SIZE <rows> <cols>
then exactly <rows> lines, each "R<row number>: " followed by exactly <cols> characters, '#' for black and '.' for white. No spaces between the characters.`;
}
function checkGrid(grid, cl) {
  const sl = A.computeSlots(grid), problems = []; let score = 0;
  const D = d => d === 'a' ? 'Across' : 'Down';
  for (const s of sl) {
    const t = cl[s.dir][s.num];
    if (!t) { problems.push(D(s.dir) + ' ' + s.num + ': your grid has a ' + s.cells.length + '-letter word starting at row ' + (s.r + 1) + ', column ' + (s.c + 1) + ', but there is no clue with this number and direction.'); score += 1; }
    else { const L = A.enumLen(t); if (L && L !== s.cells.length) { problems.push(D(s.dir) + ' ' + s.num + ': the clue needs ' + L + ' letters, but your grid has ' + s.cells.length + ' cells (starting at row ' + (s.r + 1) + ', column ' + (s.c + 1) + ').'); score += 2; } }
  }
  for (const d of ['a', 'd']) for (const n in cl[d]) if (!sl.some(s => s.dir === d && String(s.num) === String(n))) { problems.push(D(d) + ' ' + n + ' (' + (A.enumLen(cl[d][n]) || '?') + ' letters): no word in your grid starts with this number.'); score += 2; }
  return { score, problems };
}
function repairPrompt(grid, problems, cl) {
  return gridPrompt(cl) + `

You already transcribed this grid once:
SIZE ${grid.length} ${grid[0].length}
${grid.map((r, i) => 'R' + (i + 1) + ': ' + r).join('\n')}

Checking it with standard numbering against the clues gives these problems:
${problems.slice(0, 50).map(p => '- ' + p).join('\n')}

Problems early in the grid shift all later numbers, so fix the first ones first. Usually a black cell was missed or added, a row was shifted, or the row/column count is off. Look at the image again carefully and output the complete corrected grid in the same format.`;
}
function missPrompt(list) {
  return `These images show the clues of a Dutch crossword puzzle (for example a cryptogram or a regular crossword), with sections HORIZONTAAL (H, across) and VERTICAAL (V, down).
Transcribe ONLY these clues, verbatim, including the enumeration in parentheses: ${list.join(', ')}.
A clue can wrap over several printed lines: join them. Skip numbers that do not exist in the image.
Output one line per clue, nothing else:
H|<number>|<clue text>
V|<number>|<clue text>`;
}
export function parseClues(t) {
  const cl = { a: {}, d: {} }; let title = '', n = 0;
  for (const l of t.split('\n')) {
    const m = l.trim().match(/^([HVAD])\s*\|\s*(\d+)\s*\|\s*(.+)$/i);
    if (m) { cl[/[VD]/i.test(m[1]) ? 'd' : 'a'][m[2]] = m[3].trim(); n++; }
    else { const tt = l.match(/^TITLE\|(.*)$/i); if (tt) title = tt[1].trim(); }
  }
  if (!n) throw new Error('geen omschrijvingen herkend');
  return { title, cl };
}
export function parseGrid(t) {
  const rs = [];
  for (const l of t.split('\n')) { const m = l.trim().match(/^(?:R?\d+\s*[:|.]\s*)?([#.■□ ]{3,})$/); if (m) rs.push(m[1].replace(/\s/g, '').replace(/■/g, '#').replace(/□/g, '.')); }
  if (rs.length < 3) throw new Error('rooster niet herkend');
  const C = Math.max(...rs.map(r => r.length));
  return rs.map(r => r.padEnd(C, '#'));
}

/* ---------- stap 1: groep en soort foto ---------- */
const SC = { dest: null, mode: null, kind: 'cr', src: 'cam', grid: null, clues: [], name: '' };
export const isScanning = () => scanBusy;
let scanBusy = false, bgMode = false, wakeLock = null, ctl = null, lastScan = null;

export async function openScan(code) {
  if (scanBusy || lastScan) { toForeground(); return; }
  const groups = A.groups();
  SC.mode = null; SC.grid = null; SC.clues = []; SC.name = '';
  SC.dest = groups.some(g => g.code === code) ? code : groups.some(g => g.code === A.local().lastDest) ? A.local().lastDest : (groups[0] && groups[0].code) || null;
  open(); ui.hideFrame(); $('#scUI').textContent = ''; ui.btns([]);
  if (!A.scanUrl) { ui.say('Scannen is nog niet ingesteld.', 'De scan-server is nog niet gekoppeld aan deze website.'); ui.btns([['Sluiten', close]]); return; }
  ui.say('Even controleren…', null, true);
  let s; try { s = await status(); } catch (e) { ui.say('De scan-server is niet bereikbaar.', 'Probeer het later nog eens. (' + (e.message || e) + ')'); ui.btns([['Sluiten', close]]); return; }
  if (!s.allowed && A.isAnon()) {
    ui.say('Log in om te scannen', 'Scannen kan alleen met een account (Google of e-mail). Meepuzzelen kan ook zonder.');
    ui.btns([['Inloggen', () => { close(); A.showLogin(); }, true], ['Sluiten', close]]); return;
  }
  if (!s.allowed) { ui.say('Scannen is (nog) niet beschikbaar voor jouw account.', 'Je bent ingelogd als ' + (s.email || 'onbekend') + '. Vraag de beheerder om dit adres toe te voegen.'); ui.btns([['Sluiten', close]]); return; }
  if (!s.ready) { ui.say('De scan-server is nog niet helemaal ingesteld.', 'De API-sleutel of de daglimiet-opslag ontbreekt nog.'); ui.btns([['Sluiten', close]]); return; }
  SC.left = s.left != null ? s.left : Math.max(0, s.limit - s.used); SC.limit = s.limit;
  if (!groups.length) { ui.say('Maak eerst een groep', 'Een gescande puzzel komt altijd in een groep terecht.'); ui.btns([['Naar mijn groepen', () => { close(); A.go('#groepen'); }, true], ['Sluiten', close]]); return; }
  renderStart();
}
function renderStart() {
  const box = $('#scUI'); box.textContent = ''; $('#scSt').textContent = ''; ui.btns([]);
  box.appendChild(el('p', 'note', 'Groep'));
  const chips = el('div', 'chips');
  for (const g of A.groups()) { const b = el('button', 'btn' + (SC.dest === g.code ? ' on' : ''), g.name); b.type = 'button'; b.onclick = () => { SC.dest = g.code; renderStart(); }; chips.appendChild(b); }
  box.appendChild(chips);
  const kl = el('label', 'note kindl', 'Soort puzzel'), kinds = el('select', 'txt'); kinds.id = 'scKind';
  for (const [v, l] of [['cr', 'Cryptogram of kruiswoord'], ['zw', 'Zweedse puzzel'], ['cd', 'Codekraker'], ['fi', 'Filippine']]) { const o = el('option', '', l); o.value = v; kinds.appendChild(o); }
  kinds.value = SC.kind; kinds.onchange = () => { SC.kind = kinds.value; renderStart(); $('#scKind').focus(); };
  kl.appendChild(kinds); box.appendChild(kl);
  const seg = el('div', 'seg');
  for (const [v, l] of [['cam', 'Camera'], ['gal', 'Uit galerij']]) { const b = el('button', SC.src === v ? 'on' : '', l); b.type = 'button'; b.onclick = () => { SC.src = v; renderStart(); }; seg.appendChild(b); }
  box.appendChild(seg);
  const big = el('div', 'bigs');
  const mk = (mode, t, sub) => {
    const b = el('button', 'big'); b.type = 'button'; b.append(el('b', null, t), el('span', null, sub));
    b.onclick = async () => {
      const f = await pickFile(SC.src === 'cam'); if (!f) return; let ph;
      try { ph = await photoFrom(f); } catch (e) { $('#scSt').textContent = e.message; return; }
      SC.mode = mode; SC.grid = ph; SC.clues = mode === 'one' ? [{ img: ph.img, box: null, thumb: ph.thumb }] : []; renderReview();
    };
    big.appendChild(b);
  };
  if (SC.kind === 'zw') mk('zw', 'Foto van de puzzel', 'De omschrijvingen staan in de vakjes. Fotografeer recht van boven, met goed licht.');
  else if (SC.kind === 'cd') mk('cd', 'Foto van de puzzel', 'Fotografeer het rooster en de codetabel samen, recht van boven, met goed licht.');
  else { mk('one', 'Eén foto', 'Rooster en omschrijvingen staan op dezelfde foto'); mk('sep', 'Aparte foto\'s', 'Eerst het rooster, daarna de omschrijvingen'); if (SC.kind === 'fi') box.appendChild(el('p', 'note', 'Zorg dat de kleine cijfers in de vakjes en de gekleurde balk goed te zien zijn.')); }
  box.appendChild(big);
  box.appendChild(el('p', 'note', 'De foto\'s worden alleen gebruikt om de puzzel te lezen en niet bewaard.' + (SC.limit ? ' Vandaag nog ' + SC.left + ' van ' + SC.limit + ' leesstappen (een puzzel kost er meestal 4 tot 7).' : '')));
  ui.btns([['Annuleren', quit]]);
}
function quit() { $('#scUI').textContent = ''; ui.hideFrame(); close(); }

/* ---------- stap 2: overzicht met optionele kaders ---------- */
function renderReview() {
  const box = $('#scUI'); box.textContent = ''; $('#scSt').textContent = '';
  const grid = el('div', 'rev');
  const card = (label, ph, actions) => {
    const c = el('div', 'rcard'); const im = el('img'); im.src = ph.thumb; im.alt = label; c.append(im, el('b', null, label));
    const row = el('div', 'racts'); for (const [t, f] of actions) { const b = el('button', 'lnk', t); b.type = 'button'; b.onclick = f; row.appendChild(b); } c.appendChild(row); grid.appendChild(c);
  };
  const cropIt = async (ph, title, setBox) => { box.hidden = true; ui.btns([]); const r = await pickBox(ph.img, title, 'Sleep een kader en versleep de randen om het aan te passen. Hoe strakker, hoe scherper Claude leest.'); box.hidden = false; if (r !== false) await setBox(r); renderReview(); };
  const retake = async apply => { const f = await pickFile(SC.src === 'cam'); if (!f) return; try { apply(await photoFrom(f)); } catch (e) {} renderReview(); };
  if (SC.mode === 'zw' || SC.mode === 'cd') {
    const ph = SC.grid;
    card(SC.mode === 'cd' ? 'Codekraker' : 'Zweedse puzzel', ph, [[ph.box ? 'Kader ✓' : 'Kader', () => cropIt(ph, 'Kader om de puzzel', async r => { ph.box = r; ph.thumb = await thumbOf(ph, r); })], ['Andere foto', () => retake(p => { SC.grid = p; })]]);
  } else if (SC.mode === 'one') {
    const ph = SC.grid, cl = SC.clues[0];
    card('Rooster + omschrijvingen', ph, [
      [ph.box ? 'Kader rooster ✓' : 'Kader rooster', () => cropIt(ph, 'Kader om het rooster', async r => { ph.box = r; })],
      [cl.box ? 'Kader omschrijvingen ✓' : 'Kader omschrijvingen', () => cropIt(ph, 'Kader om de omschrijvingen', async r => { cl.box = r; cl.thumb = await thumbOf(ph, r); })],
      ['Andere foto', () => retake(p => { SC.grid = p; SC.clues = [{ img: p.img, box: null, thumb: p.thumb }]; })]]);
  } else {
    const ph = SC.grid;
    card('Rooster', ph, [[ph.box ? 'Kader ✓' : 'Kader', () => cropIt(ph, 'Kader om het rooster', async r => { ph.box = r; ph.thumb = await thumbOf(ph, r); })], ['Andere foto', () => retake(p => { SC.grid = p; })]]);
    SC.clues.forEach((c, i) => card('Omschrijvingen' + (SC.clues.length > 1 ? ' ' + (i + 1) : ''), c, [[c.box ? 'Kader ✓' : 'Kader', () => cropIt(c, 'Kader om de omschrijvingen', async r => { c.box = r; c.thumb = await thumbOf(c, r); })], ['Weghalen', () => { SC.clues.splice(i, 1); renderReview(); }]]));
    const add = el('button', 'radd'); add.type = 'button'; add.append(el('b', null, '+'), el('span', null, SC.clues.length ? 'Nog een foto omschrijvingen' : 'Foto omschrijvingen'));
    add.onclick = () => retake(p => { SC.clues.push(p); }); grid.appendChild(add);
  }
  box.appendChild(grid);
  const lab = el('label', 'note'); lab.style.cssText = 'display:grid;gap:4px;margin-top:12px'; lab.append('Naam van de puzzel (optioneel)');
  const inp = el('input', 'txt'); inp.id = 'scName'; inp.maxLength = 100; inp.placeholder = 'Bijv. Crypto zaterdag'; inp.value = SC.name; inp.oninput = () => { SC.name = inp.value; }; lab.appendChild(inp); box.appendChild(lab);
  const ready = SC.grid && (SC.mode === 'zw' || SC.mode === 'cd' || SC.clues.length);
  box.appendChild(el('p', 'note', ready ? 'Kaders zijn optioneel: zonder kader gebruikt Claude de hele foto.' : 'Maak nog een foto van de omschrijvingen.'));
  const bs = ui.btns([['Puzzel lezen', startRead, true], ['Opnieuw beginnen', () => { SC.mode = null; renderStart(); }], ['Annuleren', quit]]); bs[0].disabled = !ready;
}
async function startRead() {
  try { const l = A.local(); l.lastDest = SC.dest; A.saveLocal(); } catch (e) {}
  $('#scUI').textContent = '';
  const clueParts = []; for (const c of SC.clues) clueParts.push(await crop(c.img, c.box, 2400, .88));
  await readPuzzle(SC.grid.img, SC.grid.box, clueParts, SC.dest, { name: SC.name.trim(), kind: SC.mode === 'zw' || SC.mode === 'cd' ? SC.mode : SC.kind === 'fi' ? 'fi' : 'cr' });
}

/* ---------- op de achtergrond en tussentijds bewaren ---------- */
async function keepAwake(on) {
  try { if (on) { if (!wakeLock && navigator.wakeLock) wakeLock = await navigator.wakeLock.request('screen'); } else if (wakeLock) { await wakeLock.release(); wakeLock = null; } } catch (e) { wakeLock = null; }
}
document.addEventListener('visibilitychange', () => { if (scanBusy && document.visibilityState === 'visible') { wakeLock = null; keepAwake(true); } });
function bgBar(text, btn, fn, extra) {
  const b = $('#bgScan'); b.querySelectorAll('.tmp').forEach(e => e.remove());
  if (!text) { b.hidden = true; return; }
  $('#bgTxt').textContent = text; const k = $('#bgBtn'); k.textContent = btn; k.onclick = fn;
  if (extra) { const x = document.createElement('button'); x.type = 'button'; x.className = 'btn tmp ghost'; x.textContent = extra[0]; x.onclick = extra[1]; b.appendChild(x); }
  b.hidden = false;
}
function toForeground() { bgMode = false; bgBar(null); open(); }
const SCAN_KEY = 'puzzelapp.scan';
function saveScan(dest, st) { try { localStorage.setItem(SCAN_KEY, JSON.stringify({ dest, t: Date.now(), name: st.name || '', kind: st.kind || 'cr', C: st.C || null, best: st.best ? { grid: st.best.grid } : null })); } catch (e) {} }
function loadScan() { try { const x = JSON.parse(localStorage.getItem(SCAN_KEY)); if (x && x.C && Date.now() - x.t < 7 * 864e5) return x; } catch (e) {} return null; }
function clearScan() { try { localStorage.removeItem(SCAN_KEY); } catch (e) {} }
function makePuzzle(C, grid, st) {
  return { title: (st.name || C.title || ('Puzzel ' + new Date().toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' }))).slice(0, 100), grid, cl: C.cl };
}
export function offerResume() {
  const x = loadScan(); if (!x || scanBusy) return;
  bgBar(x.best ? 'Een onderbroken scan is bijna klaar.' : 'Een onderbroken scan: de omschrijvingen zijn al gelezen.', 'Verder', async () => {
    bgBar(null);
    if (!A.groups().some(g => g.code === x.dest)) { clearScan(); return; }
    if (x.best) { clearScan(); await A.addPuzzle(makePuzzle(x.C, x.best.grid, x), x.dest); return; }
    open(); ui.hideFrame(); $('#scUI').textContent = '';
    ui.say('Foto van het rooster', 'De omschrijvingen zijn al gelezen. Maak nog een foto van het rooster om verder te gaan.');
    const go = async cam => {
      const f = await pickFile(cam); if (!f) return; let img; try { img = await loadImg(f); } catch (e) { return; }
      const box = await pickBox(img, 'Foto van het rooster', 'Sleep eventueel een kader om het rooster.'); if (box === false) return offerResume(), close();
      readPuzzle(img, box, [], x.dest, { C: x.C, missDone: true, name: x.name, kind: x.kind });
    };
    ui.btns([['Foto maken', () => go(true), true], ['Uit galerij', () => go(false)], ['Weggooien', () => { clearScan(); close(); }]]);
  }, ['Weggooien', () => { clearScan(); bgBar(null); }]);
}

/* ---------- Zweedse puzzel lezen ---------- */
const ZW_PROMPT = `These images show a Dutch "Zweedse puzzel" (an arrow-word puzzle). The clues are printed inside cells of the grid. Next to each clue a small arrow points to the cell where its answer starts and shows the direction of the answer.
Image 1 is the whole puzzle. Images 2 to 5 are enlarged, overlapping quarters of it (top-left, top-right, bottom-left, bottom-right): use them to read the small clue text and arrows. Rows and columns are numbered from 1, starting at the top-left cell of the whole grid in image 1.

Output this, and nothing else:
SIZE <rows> <cols>
then exactly <rows> lines "R<row>: " followed by exactly <cols> characters, one per cell:
  K = clue cell (holds one or two clues), . = white answer cell, # = any other cell (black, picture, outside the grid).
then one line per clue:
K|<row>|<col>|<start>|<dir>|<clue text>
  <row>|<col> = the clue cell. <start> = where the answer starts, seen from the clue cell: R (the cell to the right), D (the cell below), L (left) or U (above).
  <dir> = A if the answer runs to the right, V if it runs down.
  Usual arrows: pointing right = R|A, pointing down = D|V, right and then bending down = R|V, down and then bending right = D|A.
  A cell with two clues (split by a line) gives two lines, the upper clue first.
then, only if the puzzle has numbered or marked cells that together form a solution word or sentence, one line per such cell:
S|<row>|<col>|<number>
Copy the clue text exactly, in Dutch. Join words that are split over lines, and join hyphenated word parts. Do not solve the puzzle and do not add comments.`;
export function parseZw(t) {
  const rows = [], clues = [], sol = {};
  for (const raw of String(t).split('\n')) {
    const l = raw.trim(); let m;
    if ((m = l.match(/^R?\d+\s*[:|]\s*([Kk.#\s]+)$/))) { const row = m[1].replace(/\s/g, '').toUpperCase(); if (row.length >= 3) rows.push(row); }
    else if ((m = l.match(/^K\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*([RDLU])\s*\|\s*([AVH])\s*\|\s*(.+)$/i))) clues.push({ r: +m[1] - 1, c: +m[2] - 1, s: m[3].toUpperCase(), d: m[4].toUpperCase() === 'V' ? 'd' : 'a', t: m[5].trim() });
    else if ((m = l.match(/^S\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)/i))) sol[(+m[1] - 1) + ',' + (+m[2] - 1)] = +m[3];
  }
  if (rows.length < 3 || !clues.length) throw new Error('Zweedse puzzel niet herkend');
  const C = Math.max(...rows.map(x => x.length)), krows = rows.map(x => x.padEnd(C, '#'));
  const zw = clues.filter(z => z.r >= 0 && z.c >= 0).map(z => ({ r: z.r, c: z.c, t: z.t, d: z.d, sr: z.r + (z.s === 'D' ? 1 : z.s === 'U' ? -1 : 0), sc: z.c + (z.s === 'R' ? 1 : z.s === 'L' ? -1 : 0) }));
  for (const k of Object.keys(sol)) { const [r, c] = k.split(',').map(Number); if (!krows[r] || krows[r][c] !== '.') delete sol[k]; }
  return { krows, grid: krows.map(x => x.replace(/K/g, '#')), zw, sol };
}
export function checkZw(Z) {
  const probs = [], R = Z.grid.length, C = Z.grid[0].length;
  const white = (r, c) => r >= 0 && c >= 0 && r < R && c < C && Z.grid[r][c] === '.';
  const cov = new Set(), used = new Set();
  for (const z of Z.zw) {
    used.add(z.r + ',' + z.c);
    if ((Z.krows[z.r] || '')[z.c] !== 'K') probs.push('Clue "' + z.t + '" is at row ' + (z.r + 1) + ', column ' + (z.c + 1) + ', but that cell is not a K in your grid.');
    if (!white(z.sr, z.sc)) { probs.push('Clue "' + z.t + '" (row ' + (z.r + 1) + ', column ' + (z.c + 1) + ') would start at row ' + (z.sr + 1) + ', column ' + (z.sc + 1) + ', which is not a white cell.'); continue; }
    let r = z.sr, c = z.sc, n = 0; while (white(r, c)) { cov.add(r + ',' + c); n++; if (z.d === 'a') c++; else r++; }
    if (n < 2) probs.push('Clue "' + z.t + '" (row ' + (z.r + 1) + ', column ' + (z.c + 1) + ') has an answer of only ' + n + ' cell.');
  }
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
    if (white(r, c) && !cov.has(r + ',' + c)) probs.push('The white cell at row ' + (r + 1) + ', column ' + (c + 1) + ' is not part of any answer.');
    if (Z.krows[r][c] === 'K' && !used.has(r + ',' + c)) probs.push('The K cell at row ' + (r + 1) + ', column ' + (c + 1) + ' has no clue line.');
  }
  return { score: probs.length, problems: probs };
}
function zwText(Z) {
  const L = ['SIZE ' + Z.krows.length + ' ' + Z.krows[0].length, ...Z.krows.map((x, i) => 'R' + (i + 1) + ': ' + x)];
  for (const z of Z.zw) { const s = z.sr > z.r ? 'D' : z.sr < z.r ? 'U' : z.sc > z.c ? 'R' : 'L'; L.push('K|' + (z.r + 1) + '|' + (z.c + 1) + '|' + s + '|' + (z.d === 'd' ? 'V' : 'A') + '|' + z.t); }
  for (const [k, n] of Object.entries(Z.sol)) { const [r, c] = k.split(',').map(Number); L.push('S|' + (r + 1) + '|' + (c + 1) + '|' + n); }
  return L.join('\n');
}
async function zwImages(img, box) {
  const b = box || { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
  const out = [(await crop(img, b, 2400, .9)).blob];
  const tw = b.w * 0.56, th = b.h * 0.56;
  for (const [fx, fy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) out.push((await crop(img, { x: b.x + fx * (b.w - tw), y: b.y + fy * (b.h - th), w: tw, h: th }, 1800, .9)).blob);
  return out;
}
async function readZw(img, box, opt, say, st) {
  const imgs = await zwImages(img, box);
  say('Puzzel lezen', 'nadenken…');
  const count = ({ text }) => { const n = (text.match(/^K\|/gm) || []).length; say('Puzzel lezen', n ? n + ' omschrijvingen' : (text.match(/^R\d+:/gm) || []).length + ' rijen'); };
  let r = await sample(ZW_PROMPT, opt(imgs, count)), txt = r.text;
  for (let i = 0; i < 3 && r.truncated; i++) {
    say('Puzzel lezen (vervolg)', '');
    r = await sample([{ role: 'user', content: ZW_PROMPT }, { role: 'assistant', content: txt }, { role: 'user', content: 'Your answer was cut off. Continue exactly after the last complete line, in the same format, without repeating earlier lines.' }], opt(imgs));
    txt += '\n' + r.text;
  }
  let Z = parseZw(txt), chk = checkZw(Z);
  if (chk.score > 0) {
    say('Puzzel controleren', chk.problems.length + ' punten kloppen niet');
    try {
      const rp = ZW_PROMPT + '\n\nYou already transcribed this puzzle once:\n' + zwText(Z) + '\n\nChecking it gives these problems:\n' + chk.problems.slice(0, 60).map(x => '- ' + x).join('\n') + '\n\nLook at the images again and output the complete corrected transcription in the same format.';
      const r2 = await sample(rp, opt(imgs, count)); const Z2 = parseZw(r2.text), c2 = checkZw(Z2);
      if (c2.score < chk.score) { Z = Z2; chk = c2; }
    } catch (e) { if (e.name === 'AbortError' || e.code === 'quota') throw e; }
  }
  const cl = { a: {}, d: {} }; Z.zw.forEach((z, i) => { cl[z.d][String(i + 1)] = z.t; });
  const title = (st.name || ('Zweedse puzzel ' + new Date().toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' }))).slice(0, 100);
  return { type: 'zw', title, grid: Z.grid, zw: Z.zw, sol: Z.sol, cl };
}

/* ---------- codekraker lezen ---------- */
const CD_PROMPT = `These images show a Dutch "codekraker" (a codeword puzzle): a crossword grid without clues, in which every white cell holds a small printed number. Cells with the same number hold the same letter. Often a few letters are already given, printed in the grid and/or in a code table (a row of numbered boxes) next to or under the grid.
Image 1 is the whole puzzle. Images 2 to 5 are enlarged, overlapping quarters of it (top-left, top-right, bottom-left, bottom-right): use them to read the small numbers. Rows and columns are numbered from 1, starting at the top-left cell of the grid in image 1. The code table is not part of the grid.

Output this, and nothing else:
SIZE <rows> <cols>
then exactly <rows> lines "R<row>: " followed by exactly <cols> tokens separated by single spaces, one per cell:
  # = a black cell or a position outside the grid; otherwise the number printed in the cell. If a letter is printed in that cell too, write it directly after the number, e.g. 12E.
then one line per letter that is given in the code table:
G|<number>|<letter>
Read every number carefully: the same number must always mean the same letter. Do not solve the puzzle and do not add comments.`;
export function parseCd(t) {
  const rows = [], given = {};
  for (const raw of String(t).split('\n')) {
    const l = raw.trim(); let m;
    if ((m = l.match(/^R?\d+\s*:\s*(.+)$/)) && /^[#\d\sA-Za-z]+$/.test(m[1])) rows.push(m[1].trim().split(/\s+/));
    else if ((m = l.match(/^G\s*\|\s*(\d+)\s*\|\s*([A-Za-z])/))) given[+m[1]] = m[2].toUpperCase();
  }
  if (rows.length < 3) throw new Error('codekraker niet herkend');
  const C = Math.max(...rows.map(x => x.length)), grid = [], num = {};
  rows.forEach((toks, r) => {
    let line = '';
    for (let c = 0; c < C; c++) {
      const m = (toks[c] || '#').match(/^(\d+)([A-Za-z])?$/);
      if (!m || +m[1] < 1 || +m[1] > 99) { line += '#'; continue; }
      line += '.'; num[r + ',' + c] = +m[1]; if (m[2] && !given[+m[1]]) given[+m[1]] = m[2].toUpperCase();
    }
    grid.push(line);
  });
  return { grid, num, given, widths: rows.map(x => x.length), C };
}
export function checkCd(Z) {
  const probs = [], seen = new Set(Object.values(Z.num)), max = Math.max(0, ...seen);
  Z.widths.forEach((w, i) => { if (w !== Z.C) probs.push('Row ' + (i + 1) + ' has ' + w + ' cells, but the grid is ' + Z.C + ' wide.'); });
  for (let n = 1; n <= max; n++) if (!seen.has(n)) probs.push('Number ' + n + ' does not appear in the grid.');
  if (max > 26) probs.push('The highest number is ' + max + ', but a codekraker uses at most 26 numbers.');
  const byL = {}; for (const [n, l] of Object.entries(Z.given)) (byL[l] = byL[l] || []).push(n);
  for (const [l, ns] of Object.entries(byL)) if (ns.length > 1) probs.push('Letter ' + l + ' is given for numbers ' + ns.join(' and ') + '.');
  const R = Z.grid.length, white = (r, c) => r >= 0 && c >= 0 && r < R && c < Z.C && Z.grid[r][c] === '.';
  for (let r = 0; r < R; r++) for (let c = 0; c < Z.C; c++) if (white(r, c) && !white(r, c - 1) && !white(r, c + 1) && !white(r - 1, c) && !white(r + 1, c)) probs.push('The white cell at row ' + (r + 1) + ', column ' + (c + 1) + ' has no white neighbour.');
  return { score: probs.length, problems: probs };
}
function cdText(Z) {
  const L = ['SIZE ' + Z.grid.length + ' ' + Z.C];
  Z.grid.forEach((row, r) => L.push('R' + (r + 1) + ': ' + row.split('').map((ch, c) => ch === '#' ? '#' : String(Z.num[r + ',' + c])).join(' ')));
  for (const [n, l] of Object.entries(Z.given)) L.push('G|' + n + '|' + l);
  return L.join('\n');
}
async function readCd(img, box, opt, say, st) {
  const imgs = await zwImages(img, box);
  say('Puzzel lezen', 'nadenken…');
  const count = ({ text }) => { const n = (text.match(/^R\d+:/gm) || []).length; say('Puzzel lezen', n ? n + ' rijen' : 'nadenken…'); };
  const r = await sample(CD_PROMPT, opt(imgs, count));
  let Z = parseCd(r.text), chk = checkCd(Z);
  if (chk.score > 0) {
    say('Puzzel controleren', chk.problems.length + ' punten kloppen niet');
    try {
      const rp = CD_PROMPT + '\n\nYou already transcribed this puzzle once:\n' + cdText(Z) + '\n\nChecking it gives these problems:\n' + chk.problems.slice(0, 60).map(x => '- ' + x).join('\n') + '\n\nLook at the images again and output the complete corrected transcription in the same format.';
      const r2 = await sample(rp, opt(imgs, count)); const Z2 = parseCd(r2.text), c2 = checkCd(Z2);
      if (c2.score < chk.score) { Z = Z2; chk = c2; }
    } catch (e) { if (e.name === 'AbortError' || e.code === 'quota') throw e; }
  }
  const title = (st.name || ('Codekraker ' + new Date().toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' }))).slice(0, 100);
  return { type: 'cd', title, grid: Z.grid, num: Z.num, given: Z.given, cl: { a: {}, d: {} } };
}

/* ---------- filippine lezen ---------- */
const FI_CLUES = `These images show the clues of a Dutch "filippine" (a word puzzle with numbered clues; the answers go into a diagram of numbered cells). The clues form ONE numbered list, possibly spread over several images or columns. There is no across/down.
Transcribe EVERY clue, verbatim, in the original language, including the enumeration in parentheses like (4,11,6). A clue often wraps over several printed lines: join them into one line. If the clues are marked with letters, use A = 1, B = 2, and so on.
Output format, one clue per line, nothing else:
TITLE|<puzzle title if printed, else empty>
H|<number>|<clue text>
Do not solve, translate or comment.`;
function fiPrompt(cl) {
  return `These images show the grid of a Dutch "filippine": each clue has an answer written horizontally in cells. There are two layouts. ROWS: every numbered answer has its own row, rows start at different positions, so the grid has a ragged edge. RIBBON: the answers run on one after another in a rectangular diagram, continuing on the next line, and a black cell with the clue number comes before each answer; the solution diagram is a separate small grid with numbered cells and black cells. Many cells hold a small printed number: cells with the same number get the same letter. In ROWS, usually some cells are coloured or outlined and form a bar, often one vertical column: there the solution appears.
Image 1 is the whole grid. Images 2 to 5 are enlarged, overlapping quarters of it (top-left, top-right, bottom-left, bottom-right): use them to read the small numbers. The answers may be printed in two blocks next to each other.

The clue numbers with their answer lengths (= number of cells of the answer): ${Object.entries(cl).map(([n, t]) => { const L = A.enumLen(t); return n + (L ? '(' + L + ')' : ''); }).join(', ')}

Output this, and nothing else:
COLS|<number of columns of the diagram> only for RIBBON (omit for ROWS).
BAR|V if the coloured cells form one straight vertical column in each block, BAR|X if they lie in another pattern, BAR|0 if there are no coloured cells.
then one line per answer, in order of clue number:
W|<clue number>|<start>|<cells>
  <start> = the column of the first cell of the row, counting columns from 1 at the leftmost cell of that block. For RIBBON always 1.
  <cells> = one token per cell from left to right, separated by single spaces: the number printed in the cell, or . if it holds no number. Add * to the token if the cell is part of the coloured bar (12* or .*). If a letter is already given in the cell, write it after the number (12E). For RIBBON, list all cells of the answer, also those on the next line.
then, only for RIBBON, one line per row of the separate solution diagram:
S|<one token per cell, separated by spaces: the number, . for an empty cell, # for a black cell>
The clue number printed in front of a row is not a cell. Count the cells of every row carefully and compare with the answer length above. Do not solve the puzzle and do not add comments.`;
}
const soToks = x => x.trim().split(/\s+/).map(k => k[0] === '#' ? -1 : /^\d{1,2}$/.test(k) ? +k : 0);
export function parseFi(t) {
  const words = [], given = {}, so = []; let bar = '0', W = 0;
  for (const raw of String(t).split('\n')) {
    const l = raw.trim(); let m;
    if ((m = l.match(/^COLS\s*\|\s*(\d+)/i))) W = +m[1];
    else if ((m = l.match(/^S\s*\|\s*(.+)$/i))) so.push({ t: soToks(m[1]) });
    else if ((m = l.match(/^BAR\s*\|\s*([VX0])/i))) bar = m[1].toUpperCase();
    else if ((m = l.match(/^W\s*\|\s*(\d+)\s*\|\s*(-?\d+)\s*\|\s*(.+)$/i))) {
      const w = { n: +m[1], s: +m[2] - 1, t: [], b: [] };
      for (const tok of m[3].trim().split(/\s+/)) {
        const q = tok.match(/^(\d{1,2}|\.)([A-Za-z])?(\*)?$/); if (!q) continue;
        const n = q[1] === '.' ? 0 : +q[1]; if (q[3]) w.b.push(w.t.length); if (n && q[2]) given[n] = q[2].toUpperCase(); w.t.push(n);
      }
      if (w.t.length && !words.some(x => x.n === w.n)) words.push(w);
    }
  }
  if (!words.length) throw new Error('filippine niet herkend');
  if (W < 3 || W > 60) W = 0;
  return { bar, words, given, W, so: W ? so : [] };
}
export function checkFi(Z, cl, enumLen) {
  const probs = []; const max = Math.max(...Z.words.map(w => w.b.length));
  for (const n in cl) {
    const w = Z.words.find(x => x.n === +n), L = enumLen(cl[n]);
    if (!w) { probs.push('Clue ' + n + (L ? ' (' + L + ' cells)' : '') + ' has no W line.'); continue; }
    if (L && w.t.length !== L) probs.push('Row ' + n + ': the answer has ' + L + ' letters, but you gave ' + w.t.length + ' cells.');
    if (Z.bar === 'V' && !w.b.length) probs.push('Row ' + n + ': no cell is marked with * although the bar is a vertical column.');
  }
  for (const w of Z.words) if (!cl[w.n]) probs.push('Row ' + w.n + ' has no clue with that number.');
  if (Z.W) probs.push(...soProblems(Z));
  if (Z.bar !== '0' && !max) probs.push('You reported a bar, but no cell is marked with *.');
  return { score: probs.length, problems: probs };
}
// regels onder elkaar zetten; bij een rechte balk bepaalt de balk zelf de plaats, dat is betrouwbaarder dan getelde kolommen
export function layoutFi(Z, cl, enumLen) {
  const words = Z.words.filter(w => cl[w.n] || w.t.length > 1).map(w => ({ n: w.n, s: w.s, t: w.t.slice(), b: w.b.slice() }));
  for (const n in cl) if (!words.some(w => w.n === +n)) { const L = enumLen(cl[n]); if (L) words.push({ n: +n, s: null, t: Array(L).fill(0), b: [] }); }
  words.sort((a, b) => a.n - b.n);
  const max = Math.max(0, ...words.map(w => w.b.length));
  if (Z.bar === '0' || !max) for (const w of words) w.s = 0;
  else if (Z.bar === 'V') {
    const ref = words.find(w => w.b.length === max), cols = ref.b.map(i => i - ref.b[0]); // kolommen van de balk(en), de eerste is 0
    for (const w of words) if (w.b.length === max) w.x = -w.b[0];
    const d = words.filter(w => w.x != null && w.s != null).map(w => w.x - w.s).sort((a, b) => a - b), mid = d.length ? d[d.length >> 1] : 0;
    for (const w of words) if (w.x == null) {
      const guess = w.s == null ? 0 : w.s + mid;
      w.x = w.b.length ? cols.map(c => c - w.b[0]).sort((a, b) => Math.abs(a - guess) - Math.abs(b - guess))[0] : guess;
    }
    for (const w of words) { w.s = w.x; delete w.x; }
  } else for (const w of words) if (w.s == null) w.s = 0;
  if (Z.W) for (const w of words) { const L = enumLen(cl[w.n]); if (L) w.t = Array.from({ length: L }, (_, i) => w.t[i] || 0); w.s = 0; w.b = []; }
  const min = Math.min(...words.map(w => w.s)); for (const w of words) w.s -= min;
  return words;
}
function fiText(Z) { return [...(Z.W ? ['COLS|' + Z.W] : []), 'BAR|' + Z.bar, ...Z.words.map(w => 'W|' + w.n + '|' + (w.s + 1) + '|' + w.t.map((n, i) => (n || '.') + (n && Z.given[n] ? Z.given[n] : '') + (w.b.includes(i) ? '*' : '')).join(' ')), ...(Z.so || []).map(o => 'S|' + o.t.map(n => n < 0 ? '#' : n || '.').join(' '))].join('\n'); }
// het oplossingsdiagram telt gewoon door (1, 2, 3 …) en elk cijfer daaruit moet ook in de puzzel staan
function soProblems(Z) {
  const p = [], s = (Z.so || []).flatMap(o => o.t).filter(n => n > 0); if (!s.length) return p;
  const K = Math.max(...s), S = new Set(s), M = new Set(Z.words.flatMap(w => w.t).filter(Boolean));
  for (let n = 1; n <= K; n++) { if (!S.has(n)) p.push('Number ' + n + ' is missing in the solution diagram.'); if (!M.has(n)) p.push('Number ' + n + ' is in the solution diagram, but in no cell of the main diagram. Probably a number there was misread or missed.'); }
  if (s.length !== S.size) p.push('A number occurs twice in the solution diagram.');
  for (const w of Z.words) w.t.forEach((n, i) => { if (n > K) p.push('Answer ' + w.n + ', cell ' + (i + 1) + ': number ' + n + ' is higher than the highest number in the solution diagram (' + K + ').'); });
  return p;
}
/* Doorlopende filippine: het diagram wordt op de foto opgezocht en in rechte stroken met kolomnummers aangeboden. */
async function findRibbon(img, box, cl) {
  const ns = Object.keys(cl).map(Number).sort((a, b) => a - b), lens = ns.map(n => A.enumLen(cl[n]));
  if (ns.length < 6 || lens.some(l => !l) || ns.some((n, i) => n !== i + 1)) return null;
  const iw = img.naturalWidth, ih = img.naturalHeight, tries = [{ x: 0, y: 0, w: iw, h: ih }];
  if (box) { const x = Math.max(0, box.x - box.w * .03), y = Math.max(0, box.y - box.h * .03); tries.unshift({ x, y, w: Math.min(iw - x, box.w * 1.06), h: Math.min(ih - y, box.h * 1.3) }); }
  for (const b of tries) {
    const f = Math.min(1, 3200 / Math.max(b.w, b.h)), src = document.createElement('canvas'); src.width = Math.round(b.w * f); src.height = Math.round(b.h * f);
    const sx = src.getContext('2d'); sx.fillStyle = '#fff'; sx.fillRect(0, 0, src.width, src.height); sx.drawImage(img, b.x, b.y, b.w, b.h, 0, 0, src.width, src.height);
    const k = Math.max(1, Math.max(src.width, src.height) / 1100), sm = document.createElement('canvas'), w = sm.width = Math.round(src.width / k), h = sm.height = Math.round(src.height / k);
    const mx = sm.getContext('2d'); mx.imageSmoothingQuality = 'high'; mx.drawImage(src, 0, 0, w, h); const D = mx.getImageData(0, 0, w, h).data, g = new Uint8Array(w * h);
    for (let i = 0; i < g.length; i++) g[i] = D[i * 4] * .3 + D[i * 4 + 1] * .59 + D[i * 4 + 2] * .11;
    await new Promise(r => setTimeout(r, 30)); const F = findGrid(g, w, h, lens); if (F && F.ok) return { F, src, k, ns, lens };
  }
  return null;
}
async function readRibbon(X, opt, say) {
  const { F, src, k, ns, lens } = X, { W, H } = F, S = Math.max(34, Math.min(80, Math.floor(1500 / W))), per = Math.max(5, Math.ceil(H / 4)), imgs = [];
  const blob = cv => new Promise((ok, no) => cv.toBlob(b => b ? ok(b) : no(new Error('Afbeelding kon niet worden verwerkt')), 'image/jpeg', .92));
  for (let r = 0; r < H; r += per) imgs.push(await blob(strip(src, k, F, r, Math.min(H, r + per), S, true)));
  imgs.push(await blob(strip(src, k, F, H, H + 7, S, false)));
  const { set } = blacks(lens, W), nMain = imgs.length - 1;
  const pr = `These images show a Dutch "filippine" that was cut into rows. Images 1 to ${nMain} show the main diagram: ${H} rows, each with ${W} cells. In red, "R1", "R2"… is the row number and the red numbers directly above each row are the column numbers. Red text is not part of the puzzle. Many white cells contain a small printed number in the top left corner; other white cells are empty. Black cells contain a large white number.
Image ${nMain + 1} shows the area below the main diagram, also with red column numbers. It normally holds the solution diagram: a few rows of numbered white cells and black cells.

Output this, and nothing else:
${H} lines, one per row of the main diagram, with all ${W} columns:
R<row>|1=<v> 2=<v> … ${W}=<v>
  <v> = the small printed number in that cell, . for an empty white cell, # for a black cell.
then one line per row of the solution diagram, from left to right (omit if there is none):
S|<one token per cell for all ${W} columns, separated by spaces: the small number, . for an empty white cell, # for a black cell>
Read every number carefully; do not guess and do not solve the puzzle.`;
  const count = ({ text }) => { const n = (text.match(/^R\d+\|/gm) || []).length; say('Cijfers lezen', n ? n + ' van ' + H + ' rijen' : 'nadenken…'); };
  const parse = t => {
    const v = Array(W * H).fill(null), so = [];
    for (const raw of String(t).split('\n')) {
      const l = raw.trim(); let m;
      if ((m = l.match(/^R(\d+)\s*[|:]\s*(.+)$/)) && +m[1] >= 1 && +m[1] <= H) { for (const q of m[2].matchAll(/(\d+)\s*=\s*(\d{1,2}|[.#])/g)) if (+q[1] >= 1 && +q[1] <= W) v[(+m[1] - 1) * W + +q[1] - 1] = q[2] === '#' ? -1 : q[2] === '.' ? 0 : +q[2]; }
      else if ((m = l.match(/^S\s*\|\s*(.+)$/))) { const o = soToks(m[1]); if (o.some(n => n > 0)) so.push({ t: o.slice(0, W) }); }
    }
    const probs = []; let p = 0, seen = 0;
    const words = lens.map((L, j) => { p++; const w = { n: ns[j], s: 0, t: [], b: [] }; for (let i = 0; i < L; i++, p++) { w.t.push(v[p] > 0 ? v[p] : 0); if (v[p] > 0) seen++; } return w; });
    for (let r = 0; r < H; r++) {
      const row = v.slice(r * W, r * W + W), miss = row.filter(x => x === null).length, bl = []; row.forEach((x, c) => { if (x !== null && (x === -1) !== set.has(r * W + c)) bl.push(c + 1); });
      if (miss) probs.push('Row ' + (r + 1) + ': ' + miss + ' columns are missing in your output.');
      if (bl.length) probs.push('Row ' + (r + 1) + ': the black cells are not at the right columns (check column ' + bl.join(', ') + '); you probably shifted some cells.');
    }
    const Z = { words, given: {}, bar: '0', W, so }; probs.push(...soProblems(Z)); return { Z, probs, seen };
  };
  say('Cijfers lezen', 'nadenken…');
  const r = await sample(pr, opt(imgs, count)); let text = r.text, best = parse(text); if (!best.seen) throw new Error('geen cijfers gevonden in het diagram');
  for (let i = 0; i < 2 && best.probs.length; i++) {
    say('Cijfers controleren (' + (i + 1) + ')', best.probs.length + ' punten kloppen niet');
    try {
      const r2 = await sample(pr + '\n\nYou already transcribed this once:\n' + text + '\n\nChecking it gives these problems:\n' + best.probs.slice(0, 60).map(x => '- ' + x).join('\n') + '\n\nLook at the images again and output the complete corrected transcription in the same format.', opt(imgs, count));
      const b2 = parse(r2.text); if (b2.seen && b2.probs.length < best.probs.length) { best = b2; text = r2.text; } else break;
    } catch (e) { if (ctl.signal.aborted || e.code === 'quota') throw e; break; }
  }
  return best.Z;
}
async function readFi(img, box, C, opt, say, st) {
  const cl = { ...C.cl.a }, title = (st.name || C.title || ('Filippine ' + new Date().toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' }))).slice(0, 100);
  if (!st.fi) {
    say('Diagram zoeken', ''); let X = null; try { X = await findRibbon(img, box, cl); } catch (e) { console.warn(e); }
    if (X) st.fi = await readRibbon(X, opt, say);
  }
  if (!st.fi) {
    const imgs = await zwImages(img, box), pr = fiPrompt(cl); say('Regels lezen', 'nadenken…');
    const count = ({ text }) => { const n = (text.match(/^W\|/gm) || []).length; say('Regels lezen', n ? n + ' van ' + Object.keys(cl).length : 'nadenken…'); };
    const r = await sample(pr, opt(imgs, count));
    let Z = parseFi(r.text), chk = checkFi(Z, cl, A.enumLen);
    for (let i = 0; i < 2 && chk.score > 0; i++) {
      say('Regels controleren (' + (i + 1) + ')', chk.problems.length + ' punten kloppen niet');
      try {
        const r2 = await sample(pr + '\n\nYou already transcribed this puzzle once:\n' + fiText(Z) + '\n\nChecking it gives these problems:\n' + chk.problems.slice(0, 60).map(x => '- ' + x).join('\n') + '\n\nLook at the images again and output the complete corrected transcription in the same format.', opt(imgs, count));
        const Z2 = parseFi(r2.text), c2 = checkFi(Z2, cl, A.enumLen); if (c2.score < chk.score) { Z = Z2; chk = c2; } else break;
      } catch (e) { if (ctl.signal.aborted || e.code === 'quota') throw e; break; }
    }
    st.fi = Z;
  }
  return A.fiMake(title, layoutFi(st.fi, cl, A.enumLen), { a: cl, d: {} }, st.fi.given, st.fi.W, st.fi.so);
}

/* ---------- stap 3: lezen ---------- */
async function readPuzzle(gImg, gBox, clueParts, dest, st) {
  st = st || {}; lastScan = { gImg, gBox, clueParts, dest, st };
  open(); ui.hideFrame(); $('#scUI').textContent = '';
  ctl = new AbortController(); scanBusy = true; keepAwake(true);
  let phase = 'Omschrijvingen lezen', detail = '';
  const upd = () => {
    ui.say('Claude leest de puzzel…', [phase + (detail ? ': ' + detail : ''), 'Een grote puzzel duurt 2 tot 5 minuten. Je kunt dit venster wegklikken en ondertussen verder puzzelen. Ga niet naar een andere app en vergrendel je telefoon niet: dan pauzeert het lezen.'], true);
    if (bgMode) bgBar('Puzzel lezen… ' + phase + (detail ? ' (' + detail + ')' : ''), 'Bekijken', toForeground);
  };
  upd(); ui.btns([['Verder op de achtergrond', () => { bgMode = true; close(); upd(); }, true], ['Annuleren', () => { ctl.abort(); close(); }]]);
  try {
    const opt = (imgs, on) => ({ images: imgs, signal: ctl.signal, onText: on });
    let p;
    if (st.kind === 'zw') p = await readZw(gImg, gBox, opt, (a, b) => { phase = a; detail = b || ''; upd(); }, st);
    else if (st.kind === 'cd') p = await readCd(gImg, gBox, opt, (a, b) => { phase = a; detail = b || ''; upd(); }, st);
    else {
    const clueImgs = clueParts.map(x => x.blob);
    if (!st.C) {
      const CP = st.kind === 'fi' ? FI_CLUES : CLUE_PROMPT;
      let c = await sample(CP, opt(clueImgs, ({ text }) => { const n = (text.match(/^[HV]\|/gm) || []).length; if (n) { detail = n + ' gevonden'; upd(); } }));
      let clueText = c.text;
      for (let i = 0; i < 3 && c.truncated; i++) {
        phase = 'Omschrijvingen lezen (vervolg)'; upd();
        c = await sample([{ role: 'user', content: CP }, { role: 'assistant', content: clueText }, { role: 'user', content: 'Your answer was cut off. Continue exactly after the last complete clue line, same format, without repeating earlier lines.' }], opt(clueImgs));
        clueText += '\n' + c.text;
      }
      st.C = parseClues(clueText);
      // alleen horizontale omschrijvingen: dan is het geen kruisend rooster maar een filippine
      if (st.kind !== 'fi' && Object.keys(st.C.cl.a).length >= 6 && !Object.keys(st.C.cl.d).length) st.kind = 'fi';
      saveScan(dest, st);
    }
    const C = st.C;
    if (st.kind === 'fi') p = await readFi(gImg, gBox, C, opt, (a, b) => { phase = a; detail = b || ''; upd(); }, st);
    else {
    const gridCrop = await crop(gImg, gBox, 2400, .92);
    if (!st.best) {
      phase = 'Rooster lezen'; detail = ''; upd();
      const g = await sample(gridPrompt(C.cl), opt([gridCrop.blob], ({ text }) => { const n = (text.match(/^R\d+:/gm) || []).length; detail = n ? n + ' rijen' : 'nadenken…'; upd(); }));
      const grid = parseGrid(g.text); st.best = { grid, ...checkGrid(grid, C.cl) }; st.round = 0; saveScan(dest, st);
    }
    while ((st.round || 0) < 2 && st.best.score > 0) {
      st.round = (st.round || 0) + 1;
      phase = 'Rooster controleren (' + st.round + ')'; detail = st.best.problems.length + ' punten kloppen niet'; upd();
      try {
        const r = await sample(repairPrompt(st.best.grid, st.best.problems, C.cl), opt([gridCrop.blob]));
        const g2 = parseGrid(r.text), chk = checkGrid(g2, C.cl);
        if (chk.score < st.best.score) { st.best = { grid: g2, ...chk }; saveScan(dest, st); } else break;
      } catch (e) { if (ctl.signal.aborted || e.code === 'quota') throw e; break; }
    }
    const grid = st.best.grid;
    if (!st.missDone) {
      const miss = A.computeSlots(grid).filter(s => !C.cl[s.dir][s.num]).map(s => (s.dir === 'a' ? 'H' : 'V') + ' ' + s.num);
      if (miss.length && miss.length <= 60 && clueImgs.length) {
        phase = 'Ontbrekende omschrijvingen zoeken'; detail = miss.length + ' nummers'; upd();
        try { const r = await sample(missPrompt(miss), opt(clueImgs)); const M = parseClues(r.text); for (const d of ['a', 'd']) for (const n in M.cl[d]) if (!C.cl[d][n]) C.cl[d][n] = M.cl[d][n]; }
        catch (e) { if (ctl.signal.aborted) throw e; }
      }
      st.missDone = true;
    }
    p = makePuzzle(C, grid, st);
    }
    }
    phase = 'Opslaan'; detail = ''; upd();
    scanBusy = false; keepAwake(false); lastScan = null; clearScan(); holdPhotos = true; // tot de puzzel echt is toegevoegd
    if (bgMode) {
      const full = await A.addPuzzle(p, dest, true);
      bgBar('Puzzel klaar: ' + p.title, 'Openen', () => { bgBar(null); bgMode = false; A.openAdded(full); });
    } else { close(); await A.addPuzzle(p, dest); }
    holdPhotos = false; if ($('#mScan').hidden && !scanBusy) freePhotos(); // staat er al een nieuwe scan open, dan ruimt die alles op
  } catch (e) {
    scanBusy = false; keepAwake(false); holdPhotos = false;
    if (ctl.signal.aborted) { bgBar(null); bgMode = false; clearScan(); lastScan = null; freePhotos(); return; }
    lastScan = { dest, st }; console.warn(e);
    const m = e.code === 'quota' ? (e.info && e.info.total ? 'Er zijn vandaag al te veel puzzels gescand door iedereen samen. Morgen kan het weer.' : 'Je daglimiet voor scannen is bereikt. Morgen kan het weer.')
      : e.code === 'not_allowed' ? 'Je account mag (nog) niet scannen.'
      : e.code === 'busy' || e.code === 'http_429' || (e.info && e.info.status === 429) ? 'Claude heeft het even te druk. Probeer het over een minuut opnieuw.'
      : e.code === 'auth' ? 'Je inlogsessie is verlopen. Log opnieuw in en probeer het nog eens.'
      : 'Het lukte niet om de puzzel te lezen.';
    const done = st.best ? 'Het rooster en de omschrijvingen waren al gelezen; opnieuw proberen gaat verder vanaf daar.' : st.C ? 'De omschrijvingen waren al gelezen; opnieuw proberen gaat verder met het rooster.' : '';
    if (!bgMode) open();
    ui.say(m, [done, 'Details: ' + ((e && (e.message || e.code)) || 'onbekend')].filter(Boolean));
    ui.btns([['Opnieuw proberen', () => { bgMode = false; bgBar(null); readPuzzle(gImg, gBox, clueParts, dest, st); }, true], ['Stoppen', () => { bgMode = false; bgBar(null); lastScan = null; clearScan(); close(); }]]);
    if (bgMode) bgBar('Puzzel lezen mislukt', 'Bekijken', toForeground);
  }
}
