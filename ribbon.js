/* Filippine met doorlopende regels: de antwoorden staan achter elkaar, gescheiden door zwarte vakjes met een nummer.
   Uit de lengtes in de omschrijvingen is precies te berekenen waar de zwarte vakjes horen. Met dat patroon zoeken we het diagram
   op de foto (ook als die wat scheef is) en maken we er rechte, vergrote stroken met kolomnummers van. */
export function blacks(lens, W) { let p = 0; const out = new Set(); for (const l of lens) { out.add(p); p += l + 1; } return { set: out, n: p, H: Math.ceil(p / W) }; }
function homography(q) { // eenheidsvierkant -> hoeken [lb, rb, ro, lo]
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q, dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3;
  const d = dx1 * dy2 - dx2 * dy1 || 1e-9, g = (sx * dy2 - dx2 * sy) / d, h = (dx1 * sy - sx * dy1) / d;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
}
const at = (m, u, v) => { const w = m[6] * u + m[7] * v + 1; return [(m[0] * u + m[1] * v + m[2]) / w, (m[3] * u + m[4] * v + m[5]) / w]; };
/* g: grijswaarden 0..255 (Uint8), w × h; geeft de beste ligging of null */
export function findGrid(g, w, h, lens) {
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) { let s = 0; for (let x = 0; x < w; x++) { s += g[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + s; } }
  const box = (x, y, r) => { const a = Math.max(0, Math.round(x - r)), b = Math.min(w, Math.round(x + r)), c = Math.max(0, Math.round(y - r)), d = Math.min(h, Math.round(y + r)); if (b <= a || d <= c) return 255; return (I[d * (w + 1) + b] - I[c * (w + 1) + b] - I[d * (w + 1) + a] + I[c * (w + 1) + a]) / ((b - a) * (d - c)); };
  const N = blacks(lens, 1).n, found = [];
  const Ws = []; for (let W = 8; W <= 45; W++) if (N % W === 0 && N / W >= 4 && N / W <= 50) Ws.push(W);
  Ws.sort((a, b) => Math.abs(Math.log(a * a / N / 1.2)) - Math.abs(Math.log(b * b / N / 1.2)));
  for (const W of Ws) {
    const H = N / W;
    const { set } = blacks(lens, W), B = [], L = [];
    for (const p of set) B.push([p % W + .5, (p / W | 0) + .5]);
    // buren van de zwarte vakjes: die horen licht te zijn
    for (const p of set) for (const d of [1, -1, W, -W]) { const k = p + d; if (k >= 0 && k < N && !set.has(k) && !(Math.abs(d) === 1 && (k / W | 0) !== (p / W | 0))) L.push([k % W + .5, (k / W | 0) + .5]); }
    const rate = (x0, y0, sx, sy, min) => {
      const r = Math.min(sx, sy) * .32; let b = 0, l = 0;
      let e = 0; for (let i = 0; i < B.length; i++) { const bx = x0 + B[i][0] * sx, by = y0 + B[i][1] * sy, z = box(bx, by, r); b += z; if (i < 8) { e += box(bx + (B[i][0] > W - 1 ? -sx : sx), by, r) - z; if (i > 1 && e < 22 * (i + 1)) return -1; } }
      b /= B.length; for (const c of L) l += box(x0 + c[0] * sx, y0 + c[1] * sy, r); l /= L.length; return (l - b) / 255;
    };
    let best = { v: -1 };
    for (let sx = Math.min(w / W, h / H * 1.2) * 1.02; sx > w / W * .3 && sx > 7; sx /= 1.012) for (const as of [1, .96, 1.04, .91, 1.09]) {
      const sy = sx * as, mx = w - W * sx, my = h - H * sy; if (mx < -sx * .5 || my < -sy * .5) continue; const st = sx * .3;
      for (let y = -sy * .5; y <= my + sy * .5; y += st) for (let x = -sx * .5; x <= mx + sx * .5; x += st) { const v = rate(x, y, sx, sy); if (v > best.v) best = { v, x, y, sx, sy }; }
    }
    if (best.v > .2) found.push({ W, H, B, L, ...best });
    if (best.v > .4) break;
  }
  if (!found.length) return null;
  const f = found.sort((a, b) => b.v - a.v)[0], { W, H, B, L } = f, s = f.sx;
  let q = [[f.x, f.y], [f.x + W * f.sx, f.y], [f.x + W * f.sx, f.y + H * f.sy], [f.x, f.y + H * f.sy]];
  const px = (x, y) => { x = Math.round(x); y = Math.round(y); return x < 0 || y < 0 || x >= w || y >= h ? 255 : g[y * w + x]; };
  const cells = q => { const m = homography(q); let b = 0, l = 0; for (const c of B) { const p = at(m, c[0] / W, c[1] / H); b += box(p[0], p[1], s * .36); } for (const c of L) { const p = at(m, c[0] / W, c[1] / H); l += box(p[0], p[1], s * .36); } return (l / L.length - b / B.length) / 255; };
  const lines = q => { // lijnen donker, midden van de vakjes licht
    const m = homography(q); let d = 0, n = 0;
    for (let c = 0; c <= W; c++) for (let r = 0; r < H; r++) { const p = at(m, c / W, (r + .62) / H); d += px(...p); n++; }
    for (let r = 0; r <= H; r++) for (let c = 0; c < W; c++) { const p = at(m, (c + .62) / W, r / H); d += px(...p); n++; }
    return -d / n / 255;
  };
  const climb = (fn, from, to) => { let v = fn(q); for (let st = from; st > to; st *= .6) for (let round = 0, up = true; up && round < 12; round++) { up = false;
    const moves = []; for (let i = 0; i < 4; i++) for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) moves.push([[i], d]);
    for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const g2 of [[0, 1], [1, 2], [2, 3], [3, 0], [0, 1, 2, 3]]) moves.push([g2, d]);
    for (const [ids, d] of moves) { const q2 = q.map((p, i) => ids.includes(i) ? [p[0] + d[0] * st, p[1] + d[1] * st] : p), v2 = fn(q2); if (v2 > v + 1e-6) { v = v2; q = q2; up = true; } } } return v; };
  climb(cells, s * .5, s * .06);
  climb(q => lines(q) + cells(q), s * .2, .15);
  // eindcontrole: elk zwart vakje donker, elk ander vakje licht?
  const m = homography(q), { set } = blacks(lens, W), val = []; for (let k = 0; k < N; k++) { const p = at(m, (k % W + .5) / W, ((k / W | 0) + .5) / H); val.push(box(p[0], p[1], s * .33)); }
  const avg = a => a.reduce((x, y) => x + y, 0) / a.length, mb = avg(val.filter((_, k) => set.has(k))), ml = avg(val.filter((_, k) => !set.has(k))), mid = (mb + ml) / 2;
  const wrong = val.filter((v, k) => (v < mid) !== set.has(k)).length;
  return { W, H, q, v: cells(q), wrong, ok: ml - mb > 50 && wrong <= Math.max(2, set.size * .1) };
}
/* rechtgetrokken strook: rijen r0..r1 (mag onder het diagram doorlopen), boven elke rij de kolomnummers */
export function strip(src, k, F, r0, r1, S, label) {
  const { W, H, q } = F, m = homography(q.map(p => [p[0] * k, p[1] * k])), top = Math.round(S * .42), left = Math.round(S * .95), rh = S + top;
  const cv = document.createElement('canvas'); cv.width = left + W * S + 4; cv.height = Math.ceil((r1 - r0) * (label ? rh : S)) + (label ? 0 : top) + 4;
  const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height); const sw = src.width, sh = src.height, sd = src.getContext('2d').getImageData(0, 0, sw, sh).data;
  const put = (v0, v1, y) => { const hh = Math.round((v1 - v0) * S), im = x.createImageData(W * S, hh), D = im.data;
    for (let j = 0; j < hh; j++) for (let i = 0; i < W * S; i++) { const p = at(m, (i + .5) / S / W, (v0 + (j + .5) / S) / H), o = (j * W * S + i) * 4; const fx = p[0] - .5, fy = p[1] - .5, ix = Math.floor(fx), iy = Math.floor(fy), ax = fx - ix, ay = fy - iy; D[o + 3] = 255;
      for (let c = 0; c < 3; c++) { const g = (a, b) => a < 0 || b < 0 || a >= sw || b >= sh ? 255 : sd[(b * sw + a) * 4 + c]; D[o + c] = (g(ix, iy) * (1 - ax) + g(ix + 1, iy) * ax) * (1 - ay) + (g(ix, iy + 1) * (1 - ax) + g(ix + 1, iy + 1) * ax) * ay; } }
    x.putImageData(im, left, y); };
  const ruler = y => { x.fillStyle = '#d00000'; x.font = '700 ' + Math.round(S * .34) + 'px Arial,sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; for (let c = 0; c < W; c++) x.fillText(c + 1, left + (c + .5) * S, y + top / 2 + 1); };
  if (label) for (let r = r0; r < r1; r++) { const y = (r - r0) * rh; ruler(y); put(r, r + 1, y + top); x.fillStyle = '#d00000'; x.font = '700 ' + Math.round(S * .42) + 'px Arial,sans-serif'; x.fillText('R' + (r + 1), left / 2, y + top + S / 2); }
  else { ruler(0); put(r0, r1, top); }
  return cv;
}
