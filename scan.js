// Puzzels scannen op de website: foto's → scan-server (Cloudflare Worker) → Claude leest rooster en omschrijvingen.
// De foto's blijven in het geheugen van de browser en worden na het lezen weggegooid; alleen de uitkomst wordt bewaard.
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
function loadImg(file) { return new Promise((res, rej) => { const img = new Image(), u = URL.createObjectURL(file); img.onload = () => res(img); img.onerror = () => rej(new Error('Dit bestand kon niet als afbeelding worden geopend')); img.src = u; }); }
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
const close = () => { $('#mScan').hidden = true; };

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
const SC = { dest: null, mode: null, src: 'cam', grid: null, clues: [], name: '' };
let scanBusy = false, bgMode = false, wakeLock = null, ctl = null, lastScan = null;

export async function openScan(code) {
  if (scanBusy || lastScan) { toForeground(); return; }
  const groups = A.groups();
  SC.mode = null; SC.grid = null; SC.clues = []; SC.name = '';
  SC.dest = groups.some(g => g.code === code) ? code : groups.some(g => g.code === A.local().lastDest) ? A.local().lastDest : (groups[0] && groups[0].code) || null;
  open(); ui.hideFrame(); $('#scUI').textContent = ''; ui.btns([]);
  if (!A.scanUrl) { ui.say('Scannen is nog niet ingesteld.', 'De scan-server is nog niet gekoppeld aan deze website.'); ui.btns([['Sluiten', close]]); return; }
  if (A.isAnon()) {
    ui.say('Log in om te scannen', 'Scannen kan alleen met een account (Google of e-mail). Meepuzzelen kan ook zonder.');
    ui.btns([['Inloggen', () => { close(); A.showLogin(); }, true], ['Sluiten', close]]); return;
  }
  ui.say('Even controleren…', null, true);
  let s; try { s = await status(); } catch (e) { ui.say('De scan-server is niet bereikbaar.', 'Probeer het later nog eens. (' + (e.message || e) + ')'); ui.btns([['Sluiten', close]]); return; }
  if (!s.allowed) { ui.say('Scannen is (nog) niet beschikbaar voor jouw account.', 'Je bent ingelogd als ' + (s.email || 'onbekend') + '. Vraag de beheerder om dit adres toe te voegen.'); ui.btns([['Sluiten', close]]); return; }
  if (!s.ready) { ui.say('De scan-server is nog niet helemaal ingesteld.', 'De API-sleutel of de daglimiet-opslag ontbreekt nog.'); ui.btns([['Sluiten', close]]); return; }
  SC.left = Math.max(0, s.limit - s.used); SC.limit = s.limit;
  if (!groups.length) { ui.say('Maak eerst een groep', 'Een gescande puzzel komt altijd in een groep terecht.'); ui.btns([['Naar mijn groepen', () => { close(); A.go('#groepen'); }, true], ['Sluiten', close]]); return; }
  renderStart();
}
function renderStart() {
  const box = $('#scUI'); box.textContent = ''; $('#scSt').textContent = ''; ui.btns([]);
  box.appendChild(el('p', 'note', 'Groep'));
  const chips = el('div', 'chips');
  for (const g of A.groups()) { const b = el('button', 'btn' + (SC.dest === g.code ? ' on' : ''), g.name); b.type = 'button'; b.onclick = () => { SC.dest = g.code; renderStart(); }; chips.appendChild(b); }
  box.appendChild(chips);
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
  mk('one', 'Eén foto', 'Rooster en omschrijvingen staan op dezelfde foto');
  mk('sep', 'Aparte foto\'s', 'Eerst het rooster, daarna de omschrijvingen');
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
  if (SC.mode === 'one') {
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
  const ready = SC.grid && SC.clues.length;
  box.appendChild(el('p', 'note', ready ? 'Kaders zijn optioneel: zonder kader gebruikt Claude de hele foto.' : 'Maak nog een foto van de omschrijvingen.'));
  const bs = ui.btns([['Puzzel lezen', startRead, true], ['Opnieuw beginnen', () => { SC.mode = null; renderStart(); }], ['Annuleren', quit]]); bs[0].disabled = !ready;
}
async function startRead() {
  try { const l = A.local(); l.lastDest = SC.dest; A.saveLocal(); } catch (e) {}
  $('#scUI').textContent = '';
  const clueParts = []; for (const c of SC.clues) clueParts.push(await crop(c.img, c.box, 2400, .88));
  await readPuzzle(SC.grid.img, SC.grid.box, clueParts, SC.dest, { name: SC.name.trim() });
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
function saveScan(dest, st) { try { localStorage.setItem(SCAN_KEY, JSON.stringify({ dest, t: Date.now(), name: st.name || '', C: st.C || null, best: st.best ? { grid: st.best.grid } : null })); } catch (e) {} }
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
      readPuzzle(img, box, [], x.dest, { C: x.C, missDone: true, name: x.name });
    };
    ui.btns([['Foto maken', () => go(true), true], ['Uit galerij', () => go(false)], ['Weggooien', () => { clearScan(); close(); }]]);
  }, ['Weggooien', () => { clearScan(); bgBar(null); }]);
}

/* ---------- stap 3: lezen ---------- */
async function readPuzzle(gImg, gBox, clueParts, dest, st) {
  st = st || {}; lastScan = { gImg, gBox, clueParts, dest, st };
  open(); ui.hideFrame(); $('#scUI').textContent = '';
  const gridCrop = await crop(gImg, gBox, 2400, .92);
  ctl = new AbortController(); scanBusy = true; keepAwake(true);
  let phase = 'Omschrijvingen lezen', detail = '';
  const upd = () => {
    ui.say('Claude leest de puzzel…', [phase + (detail ? ': ' + detail : ''), 'Een grote puzzel duurt 2 tot 5 minuten. Je kunt dit venster wegklikken en ondertussen verder puzzelen. Ga niet naar een andere app en vergrendel je telefoon niet: dan pauzeert het lezen.'], true);
    if (bgMode) bgBar('Puzzel lezen… ' + phase + (detail ? ' (' + detail + ')' : ''), 'Bekijken', toForeground);
  };
  upd(); ui.btns([['Verder op de achtergrond', () => { bgMode = true; close(); upd(); }, true], ['Annuleren', () => { ctl.abort(); close(); }]]);
  try {
    const opt = (imgs, on) => ({ images: imgs, signal: ctl.signal, onText: on });
    const clueImgs = clueParts.map(x => x.blob);
    if (!st.C) {
      let c = await sample(CLUE_PROMPT, opt(clueImgs, ({ text }) => { const n = (text.match(/^[HV]\|/gm) || []).length; if (n) { detail = n + ' gevonden'; upd(); } }));
      let clueText = c.text;
      for (let i = 0; i < 3 && c.truncated; i++) {
        phase = 'Omschrijvingen lezen (vervolg)'; upd();
        c = await sample([{ role: 'user', content: CLUE_PROMPT }, { role: 'assistant', content: clueText }, { role: 'user', content: 'Your answer was cut off. Continue exactly after the last complete clue line, same format, without repeating earlier lines.' }], opt(clueImgs));
        clueText += '\n' + c.text;
      }
      st.C = parseClues(clueText); saveScan(dest, st);
    }
    const C = st.C;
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
    const p = makePuzzle(C, grid, st);
    phase = 'Opslaan'; detail = ''; upd();
    scanBusy = false; keepAwake(false); lastScan = null; clearScan();
    if (bgMode) {
      const full = await A.addPuzzle(p, dest, true);
      bgBar('Puzzel klaar: ' + p.title, 'Openen', () => { bgBar(null); bgMode = false; A.openAdded(full); });
    } else { close(); await A.addPuzzle(p, dest); }
  } catch (e) {
    scanBusy = false; keepAwake(false);
    if (ctl.signal.aborted) { bgBar(null); bgMode = false; clearScan(); lastScan = null; return; }
    console.warn(e);
    const m = e.code === 'quota' ? 'Je daglimiet voor scannen is bereikt. Morgen kan het weer.'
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
