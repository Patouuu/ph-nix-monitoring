'use strict';
// Generates the PNG icons used in Discord embeds (Discord does not render SVG):
//   public/assets/wh/<event>.png  (128 px, tinted rounded square + stroked glyph)
//   public/assets/wh/logo.png     (256 px, default avatar when no logo is set)
// Run: node scripts/gen-webhook-icons.js
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// ---------- PNG encoder ----------
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---------- tiny SVG path parser -> polylines ----------
function arcPoints(x1, y1, rx, ry, phi, fa, fs, x2, y2) {
  // SVG arc endpoint -> center parameterisation (phi = 0 for our icons)
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  let rx2 = rx * rx, ry2 = ry * ry;
  const lam = (dx * dx) / rx2 + (dy * dy) / ry2;
  if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); rx2 = rx * rx; ry2 = ry * ry; }
  let co = Math.sqrt(Math.max(0, (rx2 * ry2 - rx2 * dy * dy - ry2 * dx * dx) / (rx2 * dy * dy + ry2 * dx * dx)));
  if (fa === fs) co = -co;
  const cxp = co * (rx * dy) / ry, cyp = co * -(ry * dx) / rx;
  const cx = cxp + (x1 + x2) / 2, cy = cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => { const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); return a; };
  const t1 = ang(1, 0, (dx - cxp) / rx, (dy - cyp) / ry);
  let dt = ang((dx - cxp) / rx, (dy - cyp) / ry, (-dx - cxp) / rx, (-dy - cyp) / ry);
  if (!fs && dt > 0) dt -= 2 * Math.PI; else if (fs && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(8, Math.ceil(Math.abs(dt) * 12));
  const out = [];
  for (let i = 1; i <= n; i++) { const t = t1 + (dt * i) / n; out.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]); }
  return out;
}
function parsePath(d) {
  const toks = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e-?\d+)?/g);
  const lines = []; let cur = null; let x = 0, y = 0, sx = 0, sy = 0, cmd = null, i = 0;
  const num = () => parseFloat(toks[i++]);
  const isNum = () => i < toks.length && !/[a-zA-Z]/.test(toks[i]);
  while (i < toks.length) {
    if (/[a-zA-Z]/.test(toks[i])) cmd = toks[i++];
    const rel = cmd === cmd.toLowerCase(); const C = cmd.toUpperCase();
    if (C === 'M') { x = num() + (rel ? x : 0); y = num() + (rel ? y : 0); sx = x; sy = y; cur = [[x, y]]; lines.push(cur); cmd = rel ? 'l' : 'L'; continue; }
    if (C === 'Z') { cur.push([sx, sy]); x = sx; y = sy; continue; }
    if (C === 'L') { x = num() + (rel ? x : 0); y = num() + (rel ? y : 0); cur.push([x, y]); }
    else if (C === 'H') { x = num() + (rel ? x : 0); cur.push([x, y]); }
    else if (C === 'V') { y = num() + (rel ? y : 0); cur.push([x, y]); }
    else if (C === 'C') {
      const p = [num(), num(), num(), num(), num(), num()].map((v, k) => v + (rel ? (k % 2 ? y : x) : 0));
      const [x0, y0] = [x, y];
      for (let k = 1; k <= 24; k++) { const t = k / 24, u = 1 - t; cur.push([u * u * u * x0 + 3 * u * u * t * p[0] + 3 * u * t * t * p[2] + t * t * t * p[4], u * u * u * y0 + 3 * u * u * t * p[1] + 3 * u * t * t * p[3] + t * t * t * p[5]]); }
      x = p[4]; y = p[5];
    } else if (C === 'A') {
      const rx = num(), ry = num(), phi = num(), fa = num(), fsw = num(); const nx = num() + (rel ? x : 0), ny = num() + (rel ? y : 0);
      cur.push(...arcPoints(x, y, rx, ry, phi, fa, fsw, nx, ny)); x = nx; y = ny;
    } else throw new Error(`unsupported path command ${cmd}`);
    if (!isNum()) continue;
  }
  return lines;
}
const circlePath = (cx, cy, r) => `M${cx + r} ${cy}A${r} ${r} 0 1 1 ${cx - r} ${cy}A${r} ${r} 0 1 1 ${cx + r} ${cy}`;

// ---------- raster ----------
function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay; const l = vx * vx + vy * vy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l)) : 0;
  const dx = px - (ax + t * vx), dy = py - (ay + t * vy); return Math.sqrt(dx * dx + dy * dy);
}
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
function blend(buf, i, [r, g, b], a) {
  if (a <= 0) return;
  const da = buf[i + 3] / 255; const oa = a + da * (1 - a);
  buf[i] = Math.round((r * a + buf[i] * da * (1 - a)) / oa); buf[i + 1] = Math.round((g * a + buf[i + 1] * da * (1 - a)) / oa);
  buf[i + 2] = Math.round((b * a + buf[i + 2] * da * (1 - a)) / oa); buf[i + 3] = Math.round(oa * 255);
}
function render({ size, bg, bgAlpha, shape, glyph, glyphColor, width, box }) {
  const buf = Buffer.alloc(size * size * 4);
  const rad = shape === 'circle' ? size / 2 : size * 0.22;
  // background: rounded square or circle (SDF, anti-aliased)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = x + 0.5, py = y + 0.5;
    const qx = Math.abs(px - size / 2) - (size / 2 - rad), qy = Math.abs(py - size / 2) - (size / 2 - rad);
    const d = Math.sqrt(Math.max(qx, 0) ** 2 + Math.max(qy, 0) ** 2) + Math.min(Math.max(qx, qy), 0) - rad;
    blend(buf, (y * size + x) * 4, hex(bg), bgAlpha * Math.max(0, Math.min(1, 0.5 - d)));
  }
  const s = box / 24; const off = (size - box) / 2;
  const lines = glyph.flatMap(parsePath).map((l) => l.map(([gx, gy]) => [off + gx * s, off + gy * s]));
  const hw = (width * s) / 2;
  const col = hex(glyphColor);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = x + 0.5, py = y + 0.5; let d = Infinity;
    for (const l of lines) for (let k = 0; k < l.length - 1 || (l.length === 1 && k === 0); k++) {
      const a = l[k], b = l[k + 1] || l[k]; d = Math.min(d, segDist(px, py, a[0], a[1], b[0], b[1]));
    }
    blend(buf, (y * size + x) * 4, col, Math.max(0, Math.min(1, hw - d + 0.5)));
  }
  return png(size, size, buf);
}

const ICONS = {
  down: { color: '#F2555A', width: 2.4, glyph: ['M6 6L18 18', 'M18 6L6 18'] },
  degraded: { color: '#F5B841', width: 2.2, glyph: ['M12 4L21 20H3Z', 'M12 10v4', 'M12 17.2v0.01'] },
  update: { color: '#A78BFA', width: 2.2, glyph: [circlePath(11, 11, 6), 'M15.5 15.5L20 20'] },
  resolved: { color: '#3DD68C', width: 2.6, glyph: ['M5 12l4.5 4.5L19 7'] },
  maintenance: { color: '#5B9DFF', width: 2, glyph: ['M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-.5-.5-2.5z'] },
  restart: { color: '#FF8A65', width: 2.4, glyph: ['M20 12a8 8 0 1 1-2.3-5.7', 'M20 4v5h-5'] },
  cert: { color: '#22D3EE', width: 2.2, glyph: ['M7 11h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z', 'M8 11V8a4 4 0 0 1 8 0v3'] },
  recap: { color: '#A1A1AA', width: 2.2, glyph: ['M4 6h16', 'M4 12h16', 'M4 18h10'] },
};

const out = path.join(__dirname, '..', 'public', 'assets', 'wh');
fs.mkdirSync(out, { recursive: true });
for (const [k, ic] of Object.entries(ICONS)) {
  fs.writeFileSync(path.join(out, `${k}.png`), render({ size: 128, bg: ic.color, bgAlpha: 0.18, shape: 'square', glyph: ic.glyph, glyphColor: ic.color, width: ic.width, box: 68 }));
}
fs.writeFileSync(path.join(out, 'logo.png'), render({ size: 256, bg: '#FF6A3D', bgAlpha: 1, shape: 'circle', glyphColor: '#140700', width: 2.4, box: 150,
  glyph: ['M12 22c4.4 0 7-3 7-7 0-3-2-5.5-3.5-7-.4 2-1.5 3-2.5 3 0-3-1-6-4-9 0 4-5 7-5 13 0 4 3.6 7 8 7z'] }));
console.log('icons written to', out);
