// Draws every profile card twice (light + dark) into profile/cards/ and writes README.md.
// Everything is made of squares, like the GitHub contribution graph.
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import subsetFont from 'subset-font';
import * as simpleIcons from 'simple-icons';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const cardsDir = join(here, 'cards');
const config = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));

/* ------------------------------------------------------------------ */
/* Theme                                                              */
/* ------------------------------------------------------------------ */
const THEMES = {
  light: {
    card: '#FAFAFA', border: '#E0E0E0', text: '#111111', muted: '#666666',
    accent: '#1A7F37',
    ramp: ['#EBEDF0', '#9BE9A8', '#40C463', '#2DA44E', '#116329'],
    avatarRamp: ['#EAEAEA', '#CFCFCF', '#A1A1A1', '#5E5E5E', '#181818'],
    streakRamp: ['#EBEDF0', '#9BE9A8', '#40C463', '#30A14E', '#216E39'],
    nameFill: '#2DA44E',
    streakFill: '#2DA44E',
    streakStroke: '#111111',
    glow: '#FFFFFF',
  },
  dark: {
    card: '#0F0F0F', border: '#2A2A2A', text: '#F2F2F2', muted: '#8C8C8C',
    accent: '#39D353',
    ramp: ['#1B1F1D', '#0E4429', '#006D32', '#26A641', '#39D353'],
    avatarRamp: ['#1C1C1C', '#3B3B3B', '#666666', '#9E9E9E', '#DEDEDE'],
    streakRamp: ['#1B1F1D', '#0E4429', '#006D32', '#26A641', '#39D353'],
    nameFill: '#39D353',
    streakFill: '#39D353',
    streakStroke: '#D4FFE0',
    glow: '#D4FFE0',
  },
};

const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgb2hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
function mix(a, b, t) {
  const A = hex2rgb(a), B = hex2rgb(b);
  return rgb2hex(A.map((v, i) => v + (B[i] - v) * t));
}
// n shades sampled along ramp[1..4]
function shades(ramp, n) {
  const stops = ramp.slice(1);
  return Array.from({ length: n }, (_, i) => {
    const p = (i / (n - 1)) * (stops.length - 1);
    const k = Math.min(Math.floor(p), stops.length - 2);
    return mix(stops[k], stops[k + 1], p - k);
  });
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ascii = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0111/g, 'd').replace(/\u0110/g, 'D');
const r2 = (n) => Math.round(n * 100) / 100;
const fmt = (n) => Number(n).toLocaleString('en-US');
const CW = 0.6; // JetBrains Mono advance width (em)

function seeded(seedStr) {
  let h = 1779033703 ^ seedStr.length;
  for (let i = 0; i < seedStr.length; i++) h = Math.imul(h ^ seedStr.charCodeAt(i), 3432918353), (h = (h << 13) | (h >>> 19));
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

function wrap(text, maxChars, maxLines) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars) { lines.push(cur); cur = w; }
    else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const out = lines.slice(0, maxLines);
    out[maxLines - 1] = out[maxLines - 1].replace(/.{0,3}$/, '...');
    return out;
  }
  return lines;
}

/* ------------------------------------------------------------------ */
/* Card context: text collection (for font subsetting) + animations   */
/* ------------------------------------------------------------------ */
class Card {
  constructor(name, w, h, mode, D = 12) {
    Object.assign(this, { name, w, h, mode, D, T: THEMES[mode] });
    this.chars = new Set();
    this.kf = new Map();
    this.css = [];
    this.clear = D - 1.3; // when the card starts to clear before rebuilding
  }
  P(t) { return r2(Math.max(0, Math.min(100, (t / this.D) * 100))); }
  text(x, y, str, { size = 16, weight = 400, fill, anchor = 'start', cls = '', extra = '' } = {}) {
    const s = ascii(str);
    for (const ch of s) this.chars.add(ch);
    return `<text x="${r2(x)}" y="${r2(y)}" font-size="${size}" font-weight="${weight}" fill="${fill || this.T.text}"${anchor !== 'start' ? ` text-anchor="${anchor}"` : ''}${cls ? ` class="${cls}"` : ''}${extra}>${esc(s)}</text>`;
  }
  /** Returns a class name animating an element in at time s, holding it, and clearing it near the end of the loop. */
  anim(type, s) {
    s = Math.round(s / 0.04) * 0.04;
    const key = `${type}-${s.toFixed(2)}`;
    if (this.kf.has(key)) return this.kf.get(key);
    const prefix = { pop: 'ap', fade: 'af', drop: 'ad', flip: 'al', rise: 'ar' }[type];
    const id = `${prefix}${this.kf.size}`;
    const c = this.clear + Math.min(s, 6) * 0.08;
    const [hid, mid, vis] = {
      pop: ['opacity:0;transform:scale(.25)', 'opacity:1;transform:scale(1.12)', 'opacity:1;transform:scale(1)'],
      fade: ['opacity:0', 'opacity:.6', 'opacity:1'],
      drop: ['opacity:0;transform:translateY(-46px)', 'opacity:1;transform:translateY(3px)', 'opacity:1;transform:translateY(0)'],
      flip: ['opacity:0;transform:scaleX(0)', 'opacity:1;transform:scaleX(-.4)', 'opacity:1;transform:scaleX(1)'],
      rise: ['opacity:0;transform:translateY(12px)', 'opacity:.7;transform:translateY(2px)', 'opacity:1;transform:translateY(0)'],
    }[type];
    this.css.push(
      `@keyframes ${id}{0%,${this.P(s)}%{${hid}}${this.P(s + 0.22)}%{${mid}}${this.P(s + 0.42)}%,${this.P(c)}%{${vis}}${this.P(c + 0.4)}%,100%{${hid}}}` +
        `.${id}{animation:${id} ${this.D}s ease-out infinite}`
    );
    this.kf.set(key, id);
    return id;
  }
  async svg(body, label) {
    const T = this.T;
    const fontCss = await fontFaces([...this.chars].join(''));
    const css = [
      fontCss,
      `text{font-family:'JBM',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}`,
      `[class]{transform-box:fill-box;transform-origin:center}`,
      ...this.css,
      `@media (prefers-reduced-motion:reduce){*{animation:none!important}}`,
    ].join('\n');
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${this.w}" height="${this.h}" viewBox="0 0 ${this.w} ${this.h}" role="img" aria-label="${esc(label)}">` +
      `<title>${esc(label)}</title><style>${css}</style>` +
      `<rect x="1" y="1" width="${this.w - 2}" height="${this.h - 2}" rx="18" fill="${T.card}" stroke="${T.border}" stroke-width="2"/>` +
      body +
      `</svg>`
    );
  }
}

/* ------------------------------------------------------------------ */
/* Font: JetBrains Mono, subset per card, embedded as base64          */
/* ------------------------------------------------------------------ */
const fontFiles = {
  400: require.resolve('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2'),
  700: require.resolve('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2'),
};
const fontBufs = {};
for (const [w, f] of Object.entries(fontFiles)) fontBufs[w] = await readFile(f);
async function fontFaces(chars) {
  if (!chars) return '';
  const out = [];
  for (const [w, buf] of Object.entries(fontBufs)) {
    const sub = await subsetFont(buf, chars + ' ', { targetFormat: 'woff2' });
    out.push(`@font-face{font-family:'JBM';font-weight:${w};src:url(data:font/woff2;base64,${sub.toString('base64')}) format('woff2')}`);
  }
  return out.join('\n');
}

/* ------------------------------------------------------------------ */
/* Icons: simple-icons, with line-drawn fallbacks                     */
/* ------------------------------------------------------------------ */
const iconsBySlug = new Map(Object.values(simpleIcons).filter((i) => i && i.slug).map((i) => [i.slug, i]));
// Fallback line icons, drawn in a 24x24 box with stroke.
const LINE_ICONS = {
  shield: '<path d="M12 2.5 4 5.5v6c0 5 3.4 8.6 8 10 4.6-1.4 8-5 8-10v-6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  scan: '<path d="M3 8V4h4M17 4h4v4M21 16v4h-4M7 20H3v-4"/><circle cx="11" cy="11" r="3.5"/><path d="m13.6 13.6 3 3"/>',
  windows: '<rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="3" width="8" height="8" rx="1"/><rect x="3" y="13" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/>',
  linkedin: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M7.5 10.5V17M7.5 7.3v.2M11.5 17v-6.5M11.5 13.2c0-1.6 1.1-2.7 2.5-2.7s2.5 1 2.5 2.7V17"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 6.5 8.5 6.5 8.5-6.5"/>',
  github: '<path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/>',
  box: '<rect x="4" y="4" width="16" height="16" rx="3"/>',
  repo: '<path d="M5 19V5a2 2 0 0 1 2-2h12v14H7a2 2 0 0 0-2 2 2 2 0 0 0 2 2h12v-4"/><path d="M9 7h6"/>',
};
const BRAND_COLORS = {
  // Custom line icons
  shield: '#00A9E0',   // Wazuh blue
  scan: '#E03E3E',     // YARA red
  windows: '#0078D4',  // Windows blue
  // Brand overrides where simple-icons hex is monochrome/too pale
  openjdk: '#ED8B00',  // Java orange (simple-icons uses #000000)
  n8n: '#EA4B71',      // n8n coral-red
  docker: '#2496ED',   // Docker whale blue
  cplusplus: '#00599C',
};
function brandColor(spec, mode, fallback) {
  let hex = spec.color || BRAND_COLORS[spec.slug] || BRAND_COLORS[spec.icon];
  if (!hex && spec.slug && iconsBySlug.has(spec.slug)) hex = '#' + iconsBySlug.get(spec.slug).hex;
  if (!hex) return fallback;
  // Keep very dark/very bright brand colors readable on light/dark tiles
  const [r, g, b] = hex2rgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (mode === 'dark' && lum < 0.25) return mix(hex, '#FFFFFF', 0.32);
  if (mode === 'light' && lum > 0.78) return mix(hex, '#000000', 0.18);
  return hex;
}
/** Icon at (x,y) with size s, in colour `color`. */
function icon(spec, x, y, s, color) {
  const si = iconsBySlug.get(spec.slug) || (!LINE_ICONS[spec.icon] && iconsBySlug.get(spec.icon));
  const k = s / 24;
  if (si) return `<path transform="translate(${r2(x)} ${r2(y)}) scale(${r2(k)})" d="${si.path}" fill="${color}"/>`;
  const body = LINE_ICONS[spec.icon] || LINE_ICONS.box;
  return `<g transform="translate(${r2(x)} ${r2(y)}) scale(${r2(k)})" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
}

/* ------------------------------------------------------------------ */
/* 5x7 pixel font                                                     */
/* ------------------------------------------------------------------ */
const GLYPHS = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.####', '#....', '#....', '#.###', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '#####'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#.#.#', '#..##', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
};

/* ------------------------------------------------------------------ */
/* Data                                                               */
/* ------------------------------------------------------------------ */
function sampleData() {
  const rnd = seeded(config.username + '-sample');
  const end = new Date();
  const days = [];
  for (let i = 370; i >= 0; i--) {
    const d = new Date(end);
    d.setUTCDate(d.getUTCDate() - i);
    const r = rnd();
    days.push({ date: d.toISOString().slice(0, 10), count: r < 0.45 ? 0 : Math.floor(r * r * 12) });
  }
  return {
    sample: true,
    stats: { commits: 248, prs: 6, issues: 4, stars: 3, repos: 8, followers: 2 },
    languages: [
      { name: 'Python', size: 42 }, { name: 'JavaScript', size: 22 }, { name: 'CSS', size: 14 },
      { name: 'Java', size: 12 }, { name: 'C++', size: 7 }, { name: 'Shell', size: 3 },
    ],
    calendar: days,
    totalContributions: days.reduce((s, d) => s + d.count, 0),
  };
}

const dataFile = join(here, 'data', 'github.json');
const data = existsSync(dataFile) ? JSON.parse(await readFile(dataFile, 'utf8')) : sampleData();
if (data.sample) console.log('[render] No fetched data found - using sample data.');

function streaks(cal) {
  let longest = { len: 0, start: null, end: null, from: -1 };
  let run = 0;
  cal.forEach((d, i) => {
    if (d.count > 0) {
      run++;
      if (run > longest.len) longest = { len: run, start: cal[i - run + 1].date, end: d.date, from: i - run + 1 };
    } else run = 0;
  });
  let i = cal.length - 1;
  if (i >= 0 && cal[i].count === 0) i--; // today may not have activity yet
  let cur = 0;
  const curEnd = i >= 0 ? cal[i].date : null;
  while (i >= 0 && cal[i].count > 0) { cur++; i--; }
  return { longest, current: { len: cur, start: cur ? cal[i + 1].date : null, end: cur ? curEnd : null } };
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (s) => { if (!s) return '-'; const [y, m, d] = s.split('-'); return `${MONTHS[+m - 1]} ${+d}, ${y}`; };

function sampleBadge(c, x, y) {
  if (!data.sample) return '';
  const label = 'Sample data';
  const w = label.length * 12 * CW + 20;
  return `<g opacity=".9"><rect x="${r2(x - w)}" y="${y}" width="${r2(w)}" height="24" rx="6" fill="none" stroke="${c.T.muted}" stroke-dasharray="3 3"/>` +
    c.text(x - w / 2, y + 16, label, { size: 12, fill: c.T.muted, anchor: 'middle' }) + `</g>`;
}

/* ------------------------------------------------------------------ */
/* Avatar -> 40x40 grid                                               */
/* ------------------------------------------------------------------ */
async function avatarGrid(N = 40) {
  const file = join(here, config.avatar?.file || 'avatar.jpg');
  if (!existsSync(file)) return null;
  const img = sharp(file);
  const meta = await img.metadata();
  const side = Math.min(meta.width, meta.height);
  const crop = config.avatar?.crop || { left: 0, top: 0, size: 1 };
  const size = Math.round(Math.min(side, crop.size * side));
  const left = Math.max(0, Math.min(meta.width - size, Math.round(crop.left * meta.width)));
  const top = Math.max(0, Math.min(meta.height - size, Math.round(crop.top * meta.height)));
  const S = N * 4; // work at 4x for background detection
  const { data: px } = await sharp(file)
    .extract({ left, top, width: size, height: size })
    .resize(S, S, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  // Plain background = bright pixels connected to the border (flood fill).
  const bright = (i) => px[i] > 225;
  const bg = new Uint8Array(S * S);
  const stack = [];
  for (let i = 0; i < S; i++) for (const p of [i, (S - 1) * S + i, i * S, i * S + S - 1]) if (bright(p) && !bg[p]) { bg[p] = 1; stack.push(p); }
  while (stack.length) {
    const p = stack.pop(), x = p % S, y = (p / S) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= S || ny >= S) continue;
      const q = ny * S + nx;
      if (!bg[q] && bright(q)) { bg[q] = 1; stack.push(q); }
    }
  }
  const cells = [];
  for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < N; gx++) {
    let sum = 0, bgc = 0;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      const p = (gy * 4 + y) * S + gx * 4 + x;
      sum += px[p]; bgc += bg[p];
    }
    const lum = sum / 16 / 255;
    // darkness 0..1 -> level 1..7 ; background -> 0
    const level = bgc >= 9 ? 0 : 1 + Math.min(6, Math.floor((1 - lum) * 7));
    cells.push({ gx, gy, level });
  }
  return cells;
}
const avatarCells = await avatarGrid();

/* ------------------------------------------------------------------ */
/* Cards                                                              */
/* ------------------------------------------------------------------ */
async function headerCard(mode) {
  const c = new Card('header', 1280, 420, mode, 13);
  const T = c.T;
  let body = '';

  // Left: avatar grid (crisp monochrome to match the B&W artwork)
  const N = 40, pitch = 9.5, sq = 8, ox = 40, oy = 20;
  if (avatarCells) {
    const sh = shades(T.avatarRamp, 7); // light -> strong
    // light mode: dark pixels = strong shade; dark mode: flipped so it still reads as a face
    const colorFor = (lv) => (lv === 0 ? T.avatarRamp[0] : mode === 'light' ? sh[lv - 1] : sh[7 - lv]);
    body += `<g>`;
    for (const { gx, gy, level } of avatarCells) {
      const cls = c.anim('pop', 0.1 + (gx + gy) * 0.022);
      body += `<rect class="${cls}" x="${r2(ox + gx * pitch)}" y="${r2(oy + gy * pitch)}" width="${sq}" height="${sq}" rx="1.6" fill="${colorFor(level)}"/>`;
    }
    body += `</g>`;
  }

  // Right: name on a contribution grid
  const name = ascii(config.headerName || config.username).toUpperCase().slice(0, 8);
  const glyphs = [...name].map((ch) => GLYPHS[ch] || GLYPHS[' ']);
  const nameCols = glyphs.length * 6 - 1;
  const gp = Math.min(22, Math.floor(760 / (nameCols + 8)));
  const gs = gp - 4;
  const cols = Math.floor(760 / gp), rows = 11;
  const gx0 = 480 + (760 - cols * gp) / 2, gy0 = 34;
  const nc0 = Math.floor((cols - nameCols) / 2), nr0 = 2;
  const lit = new Set();
  glyphs.forEach((g, gi) => g.forEach((row, ry) => [...row].forEach((ch, rx) => { if (ch === '#') lit.add(`${nc0 + gi * 6 + rx},${nr0 + ry}`); })));
  const rnd = seeded(config.username + mode);
  const tName = 3.4; // when the name begins to light up
  let rndKf = new Map();
  const rndClass = (s, t1) => {
    const key = `${Math.round(s / 0.04)}-${Math.round(t1 / 0.04)}`;
    if (rndKf.has(key)) return rndKf.get(key);
    const id = `rg${rndKf.size}`;
    c.css.push(`@keyframes ${id}{0%,${c.P(s)}%{opacity:0;transform:scale(.3)}${c.P(s + 0.3)}%,${c.P(t1)}%{opacity:1;transform:scale(1)}${c.P(t1 + 0.5)}%,100%{opacity:0;transform:scale(1)}}.${id}{animation:${id} ${c.D}s ease-out infinite}`);
    rndKf.set(key, id);
    return id;
  };
  let grid = '', layer = '', nameRects = '', clip = '';
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const X = r2(gx0 + x * gp), Y = r2(gy0 + y * gp);
    grid += `<rect x="${X}" y="${Y}" width="${gs}" height="${gs}" rx="3.5" fill="${T.ramp[0]}"/>`;
    const lv = rnd() < 0.42 ? 0 : 1 + Math.floor(rnd() * 4);
    if (lv) layer += `<rect class="${rndClass(0.15 + x * 0.035 + rnd() * 0.25, tName + x * 0.05)}" x="${X}" y="${Y}" width="${gs}" height="${gs}" rx="3.5" fill="${T.ramp[lv]}" opacity="0"/>`;
    if (lit.has(`${x},${y}`)) {
      nameRects += `<rect class="${c.anim('pop', tName + (x - nc0) * 0.07)}" x="${X}" y="${Y}" width="${gs}" height="${gs}" rx="3.5" fill="${T.nameFill}"/>`;
      clip += `<rect x="${X}" y="${Y}" width="${gs}" height="${gs}" rx="3.5"/>`;
    }
  }
  const sweepStart = tName + nameCols * 0.07 + 0.5;
  c.css.push(`@keyframes sw{0%,${c.P(sweepStart)}%{transform:translateX(0)}${c.P(sweepStart + 1.4)}%,100%{transform:translateX(${760 + 320}px)}}.sw{animation:sw ${c.D}s ease-in-out infinite}`);
  body += `<defs><clipPath id="nm">${clip}</clipPath><linearGradient id="sg" x1="0" x2="1"><stop offset="0" stop-color="${T.glow}" stop-opacity="0"/><stop offset=".5" stop-color="${T.glow}" stop-opacity=".9"/><stop offset="1" stop-color="${T.glow}" stop-opacity="0"/></linearGradient></defs>`;
  body += `<g>${grid}</g><g>${layer}</g><g>${nameRects}</g>`;
  body += `<g clip-path="url(#nm)"><rect class="sw" x="${r2(gx0 - 240)}" y="${gy0}" width="200" height="${rows * gp}" fill="url(#sg)"/></g>`;

  // Role, location
  const ty = gy0 + rows * gp + 40;
  body += c.text(gx0 + 2, ty, config.role, { size: 26, weight: 700, cls: c.anim('rise', sweepStart - 0.6) });
  body += c.text(gx0 + 2, ty + 36, `${config.tagline}`, { size: 17, fill: T.muted, cls: c.anim('rise', sweepStart - 0.4) });
  body += `<g class="${c.anim('rise', sweepStart - 0.2)}">` +
    `<rect x="${r2(gx0 + 2)}" y="${ty + 54}" width="12" height="12" rx="2.5" fill="${T.accent}"/>` +
    c.text(gx0 + 24, ty + 65, `${config.location}  \u00b7  @${config.username}`, { size: 16, fill: T.muted }) + `</g>`;

  return c.svg(body, `${ascii(config.fullName)} - ${config.role}, ${config.location}`);
}

async function aboutCard(mode) {
  const items = config.about;
  const lineH = 52, top = 92;
  const c = new Card('about', 1280, top + items.length * lineH + 30, mode, 12);
  const T = c.T;
  let body = '';
  // terminal title bar
  body += [T.accent, T.ramp[2], T.ramp[1]].map((f, i) => `<rect x="${32 + i * 22}" y="28" width="12" height="12" rx="3" fill="${f}"/>`).join('');
  body += c.text(110, 39, `~/${config.username}`, { size: 14, fill: T.muted });
  body += c.text(1248, 39, 'about.md', { size: 14, fill: T.muted, anchor: 'end' });
  body += `<rect x="32" y="56" width="1216" height="1" fill="${T.border}"/>`;
  body += c.text(48, 82, '$ git log --graph --oneline --about', { size: 15, fill: T.muted, cls: c.anim('fade', 0.1) });

  const gx = 60;
  const y0 = top + 26, y1 = top + 26 + (items.length - 1) * lineH;
  const L = y1 - y0;
  const tEnd = 0.5 + (items.length - 1) * 0.5;
  c.css.push(`@keyframes br{0%,${c.P(0.4)}%{stroke-dashoffset:${L}}${c.P(tEnd)}%,${c.P(c.clear)}%{stroke-dashoffset:0}${c.P(c.clear + 0.6)}%,100%{stroke-dashoffset:${L}}}.br{animation:br ${c.D}s linear infinite}`);
  body += `<path class="br" d="M${gx} ${y0}V${y1}" stroke="${T.accent}" stroke-width="3" stroke-dasharray="${L}" stroke-dashoffset="0" fill="none"/>`;
  items.forEach((it, i) => {
    const y = top + 26 + i * lineH;
    const s = 0.5 + i * 0.5;
    const hash = createHash('sha1').update(it.message).digest('hex').slice(0, 7);
    let x = 92;
    let row = `<rect x="${gx - 8}" y="${y - 8}" width="16" height="16" rx="3.5" fill="${i === 0 ? T.accent : T.card}" stroke="${T.accent}" stroke-width="3"/>`;
    row += c.text(x, y + 6, hash, { size: 18, fill: T.ramp[3] });
    x += 8 * 18 * CW + 6;
    if (i === 0) {
      const lbl = '(HEAD -> main)';
      row += c.text(x, y + 6, lbl, { size: 18, weight: 700, fill: T.accent });
      x += (lbl.length + 1) * 18 * CW;
    }
    row += c.text(x, y + 6, it.message, { size: 18 });
    row += c.text(1240, y + 6, it.date, { size: 15, fill: T.muted, anchor: 'end' });
    body += `<g class="${c.anim('rise', s)}">${row}</g>`;
  });
  return c.svg(body, `About ${ascii(config.fullName)}: ` + items.map((i) => i.message).join('; '));
}

async function stackCard(mode) {
  const items = config.stack.slice(0, 16);
  const per = 8, tile = 136, gap = 14;
  const rows = Math.ceil(items.length / per);
  const ox = (1280 - (per * tile + (per - 1) * gap)) / 2, oy = 76;
  const c = new Card('stack', 1280, oy + rows * (tile + gap) + 20, mode, 12);
  const T = c.T;
  let body = c.text(ox, 48, '## stack', { size: 22, weight: 700 });
  body += c.text(ox + 150, 48, '// tools I use for detection, response & building', { size: 15, fill: T.muted });
  items.forEach((it, i) => {
    const col = i % per, row = Math.floor(i / per);
    const x = ox + col * (tile + gap), y = oy + row * (tile + gap);
    const cls = c.anim('flip', 0.2 + i * 0.12);
    const label = it.name.length > 11 ? it.name.slice(0, 10) + '.' : it.name;
    body += `<g class="${cls}"><rect x="${r2(x)}" y="${y}" width="${tile}" height="${tile}" rx="14" fill="${T.ramp[0]}" stroke="${T.border}" stroke-width="1.5"/>` +
      icon(it, x + tile / 2 - 24, y + 26, 48, brandColor(it, mode, T.accent)) +
      c.text(x + tile / 2, y + tile - 22, label, { size: 15, anchor: 'middle' }) + `</g>`;
  });
  return c.svg(body, `Tech stack: ${items.map((i) => i.name).join(', ')}`);
}

async function statsCard(mode) {
  const c = new Card('stats', 630, 360, mode, 12);
  const T = c.T;
  const s = data.stats;
  const metrics = [['commits', s.commits], ['PRs', s.prs], ['issues', s.issues], ['stars', s.stars], ['repos', s.repos]];
  const maxV = Math.max(...metrics.map((m) => m[1]), 1);
  const maxBlocks = 9, bw = 64, bh = 18, bg = 4;
  const base = 300;
  let body = c.text(32, 48, '## stats', { size: 22, weight: 700 }) + c.text(150, 48, data.sample ? '// last year' : `// last year \u00b7 ${data.fetchedAt}`, { size: 14, fill: T.muted });
  body += sampleBadge(c, 598, 30);
  const step = (630 - 64) / metrics.length;
  metrics.forEach(([label, v], k) => {
    const n = v > 0 ? 1 + Math.round((Math.log10(v + 1) / Math.log10(maxV + 1)) * (maxBlocks - 1)) : 0;
    const x = 32 + k * step + (step - bw) / 2;
    for (let b = 0; b < n; b++) {
      const lv = 1 + Math.min(3, Math.floor((b / maxBlocks) * 4));
      body += `<rect class="${c.anim('drop', 0.2 + k * 0.3 + b * 0.08)}" x="${r2(x)}" y="${base - (b + 1) * (bh + bg)}" width="${bw}" height="${bh}" rx="3.5" fill="${T.ramp[lv]}"/>`;
    }
    if (n === 0) body += `<rect x="${r2(x)}" y="${base - bh - bg}" width="${bw}" height="${bh}" rx="3.5" fill="none" stroke="${T.border}" stroke-dasharray="3 3"/>`;
    const topY = base - Math.max(n, 1) * (bh + bg) - 12;
    body += c.text(x + bw / 2, topY, fmt(v), { size: 20, weight: 700, anchor: 'middle', cls: c.anim('rise', 0.4 + k * 0.3 + n * 0.08) });
    body += c.text(x + bw / 2, base + 28, label, { size: 15, fill: T.muted, anchor: 'middle' });
  });
  body += `<rect x="32" y="${base + 2}" width="566" height="2" fill="${T.border}"/>`;
  return c.svg(body, `GitHub stats: ${metrics.map(([l, v]) => `${v} ${l}`).join(', ')}`);
}

async function languagesCard(mode) {
  const c = new Card('languages', 630, 360, mode, 12);
  const T = c.T;
  const langs = (data.languages || []).filter((l) => l.size > 0);
  const total = langs.reduce((s, l) => s + l.size, 0) || 1;
  const top = langs.slice(0, 5);
  const other = langs.slice(5).reduce((s, l) => s + l.size, 0);
  const parts = top.map((l) => ({ name: l.name, v: l.size }));
  if (other > 0) parts.push({ name: 'Other', v: other });
  // largest remainder rounding to 100
  const raw = parts.map((p) => (p.v / total) * 100);
  const pct = raw.map(Math.floor);
  let rest = 100 - pct.reduce((a, b) => a + b, 0);
  raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (rest > 0) { pct[i]++; rest--; } });
  const palette = mode === 'light'
    ? ['#116329', '#2DA44E', '#4AC26B', '#1B7C83', '#9BE9A8', '#8B949E']
    : ['#39D353', '#26A641', '#006D32', '#2DD4BF', '#0E4429', '#57606A'];
  let body = c.text(32, 48, '## languages', { size: 22, weight: 700 }) + c.text(210, 48, '// 1 square = 1%', { size: 14, fill: T.muted });
  body += sampleBadge(c, 598, 30);
  const pitch = 25, sq = 21, ox = 32, oy = 76;
  const owner = [];
  parts.forEach((p, i) => { for (let k = 0; k < pct[i]; k++) owner.push(i); });
  for (let i = 0; i < 100; i++) {
    const x = ox + (i % 10) * pitch, y = oy + Math.floor(i / 10) * pitch;
    body += `<rect x="${x}" y="${y}" width="${sq}" height="${sq}" rx="4" fill="${T.ramp[0]}"/>`;
    if (owner[i] !== undefined) body += `<rect class="${c.anim('pop', 0.2 + i * 0.035)}" x="${x}" y="${y}" width="${sq}" height="${sq}" rx="4" fill="${palette[owner[i]]}"/>`;
  }
  parts.forEach((p, i) => {
    const y = oy + 14 + i * 40;
    body += `<g class="${c.anim('rise', 0.4 + i * 0.2)}"><rect x="320" y="${y - 13}" width="16" height="16" rx="3.5" fill="${palette[i]}"/>` +
      c.text(348, y, p.name, { size: 17 }) + c.text(598, y, `${pct[i]}%`, { size: 17, weight: 700, anchor: 'end' }) + `</g>`;
  });
  if (!parts.length) body += c.text(320, oy + 20, 'No language data yet', { size: 16, fill: T.muted });
  return c.svg(body, `Top languages: ${parts.map((p, i) => `${p.name} ${pct[i]}%`).join(', ')}`);
}

async function streakCard(mode) {
  const c = new Card('streak', 1280, 330, mode, 13);
  const T = c.T;
  const all = data.calendar || [];
  const lastWd = all.length ? new Date(all[all.length - 1].date + 'T00:00:00Z').getUTCDay() : 6;
  const cal = all.slice(-(52 * 7 + lastWd + 1)); // 53 full columns ending in the current week
  const { longest, current } = streaks(cal);
  const first = cal.length ? new Date(cal[0].date + 'T00:00:00Z').getUTCDay() : 0;
  const pitch = 16, sq = 12.5, ox = 72, oy = 96;
  const max = Math.max(1, ...cal.map((d) => d.count));
  const level = (n) => (n === 0 ? 0 : Math.min(4, Math.ceil((n / max) * 4)));
  let body = c.text(32, 48, '## streak', { size: 22, weight: 700 }) + c.text(160, 48, '// one year of contributions', { size: 14, fill: T.muted });
  body += sampleBadge(c, 1248, 30);
  ['Mon', 'Wed', 'Fri'].forEach((d, i) => { body += c.text(ox - 10, oy + (1 + i * 2) * pitch + 11, d, { size: 12, fill: T.muted, anchor: 'end' }); });
  let lastMonth = -1;
  const longestStart = longest.from, longestLen = longest.len;
  const step = longestLen ? Math.min(0.12, 3.6 / longestLen) : 0;
  let cells = '', hl = '';
  cal.forEach((d, i) => {
    const k = i + first, col = Math.floor(k / 7), row = k % 7;
    const x = r2(ox + col * pitch), y = r2(oy + row * pitch);
    const m = +d.date.slice(5, 7) - 1;
    if (row === 0 && m !== lastMonth && col < 52) { if (col > 0 || +d.date.slice(8) <= 7) body += c.text(x, oy - 12, MONTHS[m], { size: 12, fill: T.muted }); lastMonth = m; }
    cells += `<rect class="${c.anim('pop', 0.1 + col * 0.03)}" x="${x}" y="${y}" width="${sq}" height="${sq}" rx="3" fill="${T.streakRamp[level(d.count)]}"/>`;
    if (longestLen && i >= longestStart && i < longestStart + longestLen) {
      hl += `<rect class="${c.anim('pop', 2.1 + (i - longestStart) * step)}" x="${r2(x - 0.5)}" y="${r2(y - 0.5)}" width="${sq + 1}" height="${sq + 1}" rx="3.2" fill="${T.streakFill}" stroke="${T.streakStroke}" stroke-width="1"/>`;
    }
  });
  body += `<g>${cells}</g><g>${hl}</g>`;
  // legend
  const ly = oy + 7 * pitch + 22;
  body += c.text(ox, ly + 11, 'Less', { size: 12, fill: T.muted });
  T.streakRamp.forEach((f, i) => { body += `<rect x="${ox + 40 + i * 17}" y="${ly}" width="13" height="13" rx="3" fill="${f}"/>`; });
  body += c.text(ox + 40 + 5 * 17 + 6, ly + 11, 'More', { size: 12, fill: T.muted });
  body += `<rect x="${ox + 180}" y="${ly}" width="13" height="13" rx="3" fill="${T.streakFill}" stroke="${T.streakStroke}" stroke-width="1.5"/>` + c.text(ox + 200, ly + 11, 'longest streak', { size: 12, fill: T.muted });

  // side panel
  const px = 980;
  body += `<rect x="${px - 24}" y="76" width="1" height="200" fill="${T.border}"/>`;
  const total = data.totalContributions ?? cal.reduce((s, d) => s + d.count, 0);
  const rowsP = [
    ['total contributions', fmt(total), cal.length ? `${fmtDate(cal[0].date)} - now` : ''],
    ['current streak', `${current.len} day${current.len === 1 ? '' : 's'}`, current.len ? `${fmtDate(current.start)} - ${fmtDate(current.end)}` : 'start one today'],
    ['longest streak', `${longest.len} day${longest.len === 1 ? '' : 's'}`, longest.len ? `${fmtDate(longest.start)} - ${fmtDate(longest.end)}` : '-'],
  ];
  rowsP.forEach(([label, val, sub], i) => {
    const y = 100 + i * 66;
    body += `<g class="${c.anim('rise', 1.2 + i * 0.3)}">` +
      (i === 2 ? `<rect x="${px}" y="${y - 10}" width="10" height="10" rx="2.5" fill="${T.streakFill}"/>` + c.text(px + 16, y, label, { size: 13, fill: T.muted }) : c.text(px, y, label, { size: 13, fill: T.muted })) +
      c.text(px, y + 26, val, { size: 24, weight: 700, fill: i === 2 ? T.accent : T.text }) + c.text(px, y + 44, sub, { size: 12, fill: T.muted }) + `</g>`;
  });
  return c.svg(body, `Contributions: ${total} in the last year, current streak ${current.len} days, longest streak ${longest.len} days`);
}

async function projectsHeadCard(mode) {
  const c = new Card('projects', 1280, 96, mode, 12);
  const T = c.T;
  let body = c.text(32, 58, '## projects', { size: 22, weight: 700 }) + c.text(200, 58, '// featured repos - click a card to open it', { size: 15, fill: T.muted });
  for (let i = 0; i < 12; i++) body += `<rect class="${c.anim('pop', 0.2 + i * 0.06)}" x="${1040 + (i % 6) * 34}" y="${30 + Math.floor(i / 6) * 22}" width="18" height="18" rx="4" fill="${T.ramp[1 + ((i * 7) % 4)]}"/>`;
  return c.svg(body, 'Featured projects');
}

async function projectCard(mode, p, idx) {
  const c = new Card(`project-${idx + 1}`, 630, 220, mode, 12);
  const T = c.T;
  const s0 = 0.2 + idx * 0.15;
  let body = `<g class="${c.anim('pop', s0)}"><rect x="28" y="30" width="34" height="34" rx="8" fill="${T.ramp[0]}" stroke="${T.border}"/>` +
    icon({ icon: 'repo' }, 35, 37, 20, T.accent) + `</g>`;
  const name = p.name.length > 34 ? p.name.slice(0, 33) + '.' : p.name;
  body += c.text(76, 55, name, { size: 21, weight: 700, fill: T.accent, cls: c.anim('rise', s0 + 0.1) });
  body += c.text(598, 55, '->', { size: 20, fill: T.muted, anchor: 'end', cls: c.anim('rise', s0 + 0.1) });
  wrap(p.description, 52, 3).forEach((ln, i) => { body += c.text(30, 98 + i * 24, ln, { size: 16, fill: T.muted, cls: c.anim('rise', s0 + 0.2 + i * 0.1) }); });
  let x = 30;
  const y = 186;
  body += `<g class="${c.anim('rise', s0 + 0.45)}"><rect x="${x}" y="${y - 12}" width="13" height="13" rx="3" fill="${T.accent}"/>` + c.text(x + 21, y, p.language, { size: 14 }) + `</g>`;
  x += 21 + p.language.length * 14 * CW + 20;
  (p.tags || []).slice(0, 3).forEach((tg, i) => {
    const w = tg.length * 13 * CW + 20;
    body += `<g class="${c.anim('rise', s0 + 0.55 + i * 0.1)}"><rect x="${r2(x)}" y="${y - 17}" width="${r2(w)}" height="24" rx="6" fill="${T.ramp[0]}" stroke="${T.border}"/>` +
      c.text(x + w / 2, y, tg, { size: 13, fill: T.text, anchor: 'middle' }) + `</g>`;
    x += w + 8;
  });
  return c.svg(body, `${p.name}: ${p.description}`);
}

async function linkCard(mode, l, idx) {
  const c = new Card(`link-${idx + 1}`, 400, 96, mode, 12);
  const T = c.T;
  const spec = iconsBySlug.has(l.icon) ? { slug: l.icon } : { icon: l.icon };
  let body = `<g class="${c.anim('pop', 0.2 + idx * 0.15)}"><rect x="24" y="22" width="52" height="52" rx="12" fill="${T.ramp[0]}" stroke="${T.border}"/>` + icon(spec, 36, 34, 28, T.accent) + `</g>`;
  body += c.text(96, 56, l.label, { size: 22, weight: 700, cls: c.anim('rise', 0.35 + idx * 0.15) });
  body += c.text(372, 56, '->', { size: 20, fill: T.accent, anchor: 'end', cls: c.anim('rise', 0.45 + idx * 0.15) });
  return c.svg(body, l.label);
}

async function footerCard(mode) {
  const c = new Card('footer', 1280, 170, mode, 12);
  const T = c.T;
  const cmd = 'git push origin main';
  const fs = 20, cw = fs * CW;
  const x0 = 60;
  let body = c.text(32, 58, '$', { size: fs, weight: 700, fill: T.accent });
  // typing: reveal the command with a stepped clip
  const tw = cmd.length * cw;
  c.css.push(`@keyframes ty{0%,${c.P(0.2)}%{width:0}${c.P(1.4)}%,${c.P(c.clear)}%{width:${r2(tw + 4)}px}${c.P(c.clear + 0.3)}%,100%{width:0}}.ty{animation:ty ${c.D}s steps(${cmd.length}) infinite}`);
  body += `<defs><clipPath id="tc"><rect class="ty" x="${x0}" y="30" width="${r2(tw + 4)}" height="40"/></clipPath></defs>`;
  body += `<g clip-path="url(#tc)">${c.text(x0, 58, cmd, { size: fs })}</g>`;
  const nb = 48, bp = 20, bw = 16, bx = 32, by = 84;
  for (let i = 0; i < nb; i++) {
    body += `<rect x="${bx + i * bp}" y="${by}" width="${bw}" height="${bw}" rx="3.5" fill="${T.ramp[0]}"/>`;
    body += `<rect class="${c.anim('pop', 1.6 + i * 0.045)}" x="${bx + i * bp}" y="${by}" width="${bw}" height="${bw}" rx="3.5" fill="${T.ramp[1 + Math.min(3, Math.floor((i / nb) * 4))]}"/>`;
  }
  body += c.text(bx + nb * bp + 14, by + 14, '100% done', { size: 15, fill: T.muted, cls: c.anim('fade', 1.6 + nb * 0.045) });
  body += c.text(32, 140, 'Everything up-to-date', { size: fs, weight: 700, fill: T.accent, cls: c.anim('rise', 1.9 + nb * 0.045) });
  body += c.text(1248, 140, `thanks for visiting \u00b7 ${config.username}`, { size: 14, fill: T.muted, anchor: 'end', cls: c.anim('fade', 2.2 + nb * 0.045) });
  return c.svg(body, 'git push origin main - Everything up-to-date');
}

/* ------------------------------------------------------------------ */
/* Build                                                              */
/* ------------------------------------------------------------------ */
const jobs = [
  ['header', headerCard],
  ['about', aboutCard],
  ['stack', stackCard],
  ['stats', statsCard],
  ['languages', languagesCard],
  ['streak', streakCard],
  ['projects', projectsHeadCard],
  ...config.projects.slice(0, 4).map((p, i) => [`project-${i + 1}`, (m) => projectCard(m, p, i)]),
  ...config.links.slice(0, 4).map((l, i) => [`link-${i + 1}`, (m) => linkCard(m, l, i)]),
  ['footer', footerCard],
];

await rm(cardsDir, { recursive: true, force: true });
await mkdir(cardsDir, { recursive: true });
for (const [name, fn] of jobs) {
  for (const mode of ['light', 'dark']) {
    const svg = await fn(mode);
    await writeFile(join(cardsDir, `${name}-${mode}.svg`), svg);
  }
}

/* README */
const pic = (name, alt, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(alt)}"></picture>`;
const linkW = config.links.length >= 4 ? '23%' : config.links.length === 3 ? '32%' : '48%';
const readme = `<!-- Generated by profile/render.mjs - edit profile/config.json instead of this file. -->
<div align="center">

${pic('header', `${ascii(config.fullName)} - ${config.role}`, '100%')}

${pic('about', 'About me as a git log', '100%')}

${pic('stack', 'Tech stack', '100%')}

${pic('stats', 'GitHub stats', '49%')} ${pic('languages', 'Top languages', '49%')}

${pic('streak', 'Contribution streak', '100%')}

${pic('projects', 'Featured projects', '100%')}

${config.projects.slice(0, 4).map((p, i) => `<a href="${esc(p.url)}">${pic(`project-${i + 1}`, `${p.name}: ${p.description}`, '49%')}</a>`).reduce((acc, s, i) => acc + s + (i % 2 ? '\n\n' : ' '), '').trim()}

${config.links.slice(0, 4).map((l, i) => `<a href="${esc(l.url)}">${pic(`link-${i + 1}`, l.label, linkW)}</a>`).join(' ')}

${pic('footer', 'git push origin main - Everything up-to-date', '100%')}

</div>
`;
await writeFile(join(root, 'README.md'), readme);
console.log(`[render] Wrote ${jobs.length * 2} cards to profile/cards and README.md${data.sample ? ' (sample data)' : ''}.`);
