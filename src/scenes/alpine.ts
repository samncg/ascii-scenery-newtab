import { mix, mixPack, pack, packRGB, type RGB, WHITE } from '../core/color';
import type { Grid } from '../core/grid';
import { INK } from '../core/render-common';
import { clamp, fbm, hash2, mulberry32, noise2 } from '../core/math';
import { drawPine, drawReflection, drawRing, mirror, Plume, ridgeChar, seasonOf } from './common';
import { BaseScene, type Env } from './types';

const CABIN = [
  '    ||           ',
  '   _||________   ',
  '  /_/_/_/_/_/_\\  ',
  ' /_/_/_/_/_/_/_\\ ',
  ' |=[#]==|=|=[#]| ',
  ' |======|=|====| ',
  '_|======|_|====|_',
];
const BOAT = ['\\=========/', ' \\_______/ '];
const DUCK_R = ['  _ ', '_(o>', '\\_) '];
const DUCK_L = mirror(DUCK_R);
const BOULDER = ['  .--._   ', ' /     `\\ ', '(________)'];

const ROCK_LIT: RGB = [150, 142, 138];
const ROCK_SHADE: RGB = [66, 70, 92];
const SNOW_LIT: RGB = [246, 248, 255];
const SNOW_SHADE: RGB = [148, 168, 206];
const FOREST: RGB = [34, 64, 46];
const LARCH: RGB = [214, 160, 58];
const FLOWERS: RGB[] = [[236, 120, 160], [244, 214, 92], [170, 124, 224], [240, 240, 236], [255, 150, 90]];

const KIND_ROCK = 1;
const KIND_SNOW = 2;

interface Duck { x: number; y: number; v: number; ph: number }
interface Ring { x: number; y: number; age: number; life: number; big: boolean }

/**
 * A mountain lake: shaded, snow-capped peaks with alpenglow at sunset, larch
 * slopes that turn gold in autumn, a log cabin with smoke curling from the
 * chimney, and the whole scene mirrored in rippling water.
 */
export class AlpineScene extends BaseScene {
  readonly id = 'alpine' as const;
  skyInk = 0.3;
  private H = 0;
  private shoreY = 0;
  private far = new Int16Array(0);
  private mid = new Int16Array(0);
  private nearTop = new Int16Array(0);
  private kind = new Uint8Array(0);
  private side = new Int8Array(0);
  private shade = new Float32Array(0);
  private tex = new Uint16Array(0);
  private larch = new Float32Array(0);
  private trees: Array<{ x: number; h: number; ph: number }> = [];
  private cabin = { x: 0, y: 0 };
  private dock = { x: 0, top: 0, bottom: 0 };
  private fall = { x: 0, y0: 0, y1: 0 };
  private boulders: Array<{ x: number; y: number }> = [];
  private fire = { x: 0, y: 0 };
  private smoke = new Plume(3, 6, 1.6, 0.7, 31);
  private sparks = new Plume(6, 1.4, 5, 1.6, 47);
  private ducks: Duck[] = [];
  private rings: Ring[] = [];
  private builtMonth = -1;
  private night = 0;
  private stopsNow: Array<[number, RGB]> = [];

  init(cols: number, rows: number): void {
    super.init(cols, rows);
    this.sky = true;
    this.birds = true;
    const H = (this.H = Math.round(rows * 0.55));
    this.horizonRow = H;
    this.shoreY = Math.round(rows * 0.83);
    const r = mulberry32(2024);

    // Far range: one dominant summit, a second shoulder and a ragged crest.
    this.far = new Int16Array(cols);
    const p1 = cols * 0.62;
    const p2 = cols * 0.2;
    for (let x = 0; x < cols; x++) {
      const n = fbm(x * 0.017, 0.5, 4, 11);
      const rd = 1 - Math.abs(2 * fbm(x * 0.034, 2.1, 3, 23) - 1);
      const b1 = Math.pow(Math.max(0, 1 - Math.abs(x - p1) / (cols * 0.15)), 1.35);
      const b2 = 0.62 * Math.pow(Math.max(0, 1 - Math.abs(x - p2) / (cols * 0.12)), 1.5);
      const jag = (noise2(x * 0.45, 7, 3) - 0.5) * 1.6;
      const h = rows * (0.08 + 0.13 * n + 0.07 * rd * rd) + rows * 0.24 * Math.max(b1, b2) + jag;
      this.far[x] = Math.round(clamp(H - 3 - h, rows * 0.08, H - 4));
    }
    // Forested foothills, low in the middle so the valley opens up.
    this.mid = new Int16Array(cols);
    for (let x = 0; x < cols; x++) {
      const e = Math.abs(x / cols - 0.48) * 2;
      this.mid[x] = Math.round(H - 2 - rows * (0.025 + 0.07 * fbm(x * 0.028, 5.3, 3, 31) + 0.13 * e * e));
    }
    this.buildMountains();

    // Shoreline forest of small pines along the far shore.
    this.trees = [];
    for (let x = 0; x < cols; x += 2 + Math.floor(r() * 3)) this.trees.push({ x, h: 3 + Math.floor(r() * 5), ph: r() * 6.28 });

    // Near shore: ragged edge of pebbles and grass.
    this.nearTop = new Int16Array(cols);
    for (let x = 0; x < cols; x++) this.nearTop[x] = Math.round(this.shoreY + (fbm(x * 0.035, 3, 3, 77) - 0.5) * rows * 0.07);

    this.cabin = { x: Math.round(cols * 0.7), y: H - CABIN.length };
    const dx = Math.round(cols * 0.3);
    this.dock = { x: dx, top: H + Math.round((this.shoreY - H) * 0.42), bottom: this.nearTop[dx] + 1 };
    // A thin cascade down the far wall, left of the main summit.
    let fx = Math.round(cols * 0.44);
    for (let x = Math.round(cols * 0.4); x < cols * 0.5; x++) if (this.mid[x] - this.far[x] > this.mid[fx] - this.far[fx]) fx = x;
    this.fall = { x: fx, y0: this.far[fx] + Math.round((this.mid[fx] - this.far[fx]) * 0.35), y1: this.mid[fx] };
    this.boulders = [
      { x: Math.round(cols * 0.08), y: this.nearTop[Math.round(cols * 0.08)] + 1 },
      { x: Math.round(cols * 0.86), y: rows - BOULDER.length - 1 },
    ];
    this.fire = { x: Math.round(cols * 0.58), y: rows - Math.max(3, Math.round(rows * 0.06)) };
    this.ducks = [
      { x: cols * 0.15, y: H + Math.round((this.shoreY - H) * 0.6), v: 1.6, ph: 0 },
      { x: cols * 0.75, y: H + Math.round((this.shoreY - H) * 0.25), v: -1.1, ph: 2 },
    ];
    this.rings = [];
    this.surfaces = [
      [Math.round(cols * 0.02), cols - 2, this.shoreY + 2],
      [dx - 4, dx + 4, this.dock.top + 1],
    ];
  }

  /** Static per-cell shape of the far range: faces, gullies, snowfields. */
  private buildMountains(month = new Date().getMonth()): void {
    const { cols, rows, H } = this;
    this.builtMonth = month;
    const n = cols * H;
    this.kind = new Uint8Array(n);
    this.side = new Int8Array(n);
    this.shade = new Float32Array(n);
    this.tex = new Uint16Array(n);
    this.larch = new Float32Array(n);
    const season = seasonOf(month);
    const shift = { winter: 0.13, spring: 0.06, summer: -0.05, autumn: 0.01 }[season] * rows;
    for (let x = 0; x < cols; x++) {
      const top = this.far[x];
      const snowLine = H - rows * 0.24 + (fbm(x * 0.05, 1, 3, 7) - 0.5) * rows * 0.1 + shift;
      for (let y = top; y < H; y++) {
        const i = y * cols + x;
        const d = y - top;
        // Which face is this cell on? Sample the crest slope, with the spur
        // boundary wandering as it runs downhill.
        const xs = Math.round(x + (fbm(x * 0.09, y * 0.13, 2, 41) - 0.5) * Math.min(12, d * 0.9));
        const a = this.far[Math.max(0, Math.min(cols - 1, xs - 3))];
        const b = this.far[Math.max(0, Math.min(cols - 1, xs + 3))];
        const s = b - a > 0 ? -1 : 1;
        this.side[i] = s;
        // Gullies run along the fall line of each face.
        const u = x + s * d * 0.75;
        const gully = noise2(u * 0.21, y * 0.035, 13);
        this.shade[i] = clamp((gully - 0.45) * 2.2);
        const finger = gully > 0.55 ? (gully - 0.55) * rows * 0.5 : 0;
        const snow = y < snowLine + finger || (d < 2 && top < snowLine + rows * 0.06);
        this.kind[i] = snow ? KIND_SNOW : KIND_ROCK;
        const h = hash2(x, y, 9);
        let c = 32;
        if (d === 0) c = 0; // crest glyph picked at draw time
        else if (snow) c = h < 0.05 ? 46 : gully > 0.62 && h < 0.3 ? 58 : 32;
        else if (h < 0.16) c = (s > 0 ? '/' : '\\').charCodeAt(0);
        else if (h < 0.24) c = gully > 0.5 ? 58 : 46;
        else if (h < 0.27) c = 39;
        this.tex[i] = c;
      }
      // Larch stands on the foothills (gold in autumn).
      for (let y = this.mid[x]; y < H; y++) this.larch[y * cols + x] = fbm(x * 0.06, y * 0.2, 2, 61);
    }
  }

  stops(env: Env): Array<[number, RGB]> {
    this.night = clamp((env.pal.lights - 0.45) / 0.45);
    this.skyInk = 0.3 + 0.7 * this.night;
    this.stopsNow = super.stops(env).map(([o, c]) => [o, mix(c, INK, this.night * 0.75)]);
    return this.stopsNow;
  }

  fogBias(y: number): number {
    const d = (y - this.H) / (this.rows * 0.1);
    return 0.25 + 0.75 * Math.exp(-d * d);
  }

  ambientFog(env: Env): number {
    return 0.14 * Math.exp(-(((env.time.hour - 6.8) / 1.4) ** 2));
  }

  draw(g: Grid, env: Env): void {
    if (env.month !== this.builtMonth) this.buildMountains(env.month);
    if (!this.stopsNow.length) this.stops(env);
    const { t, pal, w } = env;
    const { cols, rows, H } = this;
    const night = this.night;
    const season = seasonOf(env.month);
    const L = pal.lights;

    this.drawFar(g, env);
    this.drawFoothills(g, env, season);
    this.drawWaterfall(g, env);
    this.drawTreeline(g, env, season);
    this.drawCabin(g, env);

    // The lake mirrors everything above it.
    const water = mix(mix(pal.waterBg, [18, 44, 60], 0.4), [4, 8, 14], night * 0.7);
    drawReflection(g, {
      axis: H,
      y1: this.shoreY + 6,
      bottom: this.nearTop,
      t,
      amp: 0.5 + Math.abs(w.wind) * 2.2 + w.rain * 1.2 + w.storm * 1.5,
      tint: water,
      stops: this.stopsNow,
      sheen: mix(mix(pal.skyBottom, WHITE, 0.35), [90, 110, 140], night * 0.6),
      seed: 17,
    });
    // Warm window light streaks down the water at night.
    if (L > 0.3) {
      const k = clamp((L - 0.3) * 1.6);
      for (const wx of [this.cabin.x + 3, this.cabin.x + 13]) {
        for (let y = H + 1; y < H + 10; y++) {
          const f = (1 - (y - H) / 10) * k;
          const jx = wx + Math.round((noise2(wx, y * 0.9 - t * 1.2, 3) - 0.5) * 3);
          g.set(jx, y, y % 2 ? '=' : '-', mixPack([120, 80, 40], [255, 200, 120], f));
          g.addGlow(jx, y, pal.light, 0.12 * f);
        }
      }
    }
    this.drawMist(g, env);
    this.drawLakeLife(g, env);
    this.drawDock(g, env);
    this.drawShore(g, env, season);
    this.drawFire(g, env);

    // Tall framing pines, black against the light.
    const sway = Math.sin(t * 0.55) * (0.4 + Math.abs(w.wind) * 3 + w.storm * 2);
    const pineC = mix(mix([22, 40, 30], pal.nearBg, 0.4), [0, 0, 0], night * 0.9);
    const pineE = mixPack(pineC, [70, 110, 80], 0.5 * (1 - night));
    const pineT = mixPack(pineC, [50, 90, 60], 0.6 * (1 - night));
    drawPine(g, Math.round(cols * 0.02), rows + 1, Math.round(rows * 0.66), pineE, pineT, pack(pineC), sway, 3);
    drawPine(g, Math.round(cols * 0.075), rows + 1, Math.round(rows * 0.4), pineE, pineT, pack(pineC), sway * 0.8, 4);
    drawPine(g, Math.round(cols * 0.975), rows + 1, Math.round(rows * 0.56), pineE, pineT, pack(pineC), sway * 1.1, 5);
  }

  /** Lit vs shadowed faces, snow, gullies, alpenglow and moonlight. */
  private drawFar(g: Grid, env: Env): void {
    const { pal } = env;
    const { cols, H } = this;
    const night = this.night;
    const golden = clamp((0.85 - pal.daylight) * 2) * (1 - night);
    const body = env.sun.visible ? env.sun : env.moon.visible ? env.moon : null;
    const lightX = body ? body.x : cols * 0.5;
    const high = body ? clamp(body.alt) : 0.3;
    const moonK = 0.55 + env.time.moon.illumination * 0.45;
    const haze = (c: RGB): RGB => mix(mix(c, pal.skyBottom, 0.3), pal.far, 0.2);
    const glow: RGB = [255, 150, 118];
    const nightOf = (c: RGB, k: number): RGB => mix(c, [c[2] * 0.22 * k, c[2] * 0.26 * k, c[2] * 0.4 * k], night);
    const rl = nightOf(mix(haze(ROCK_LIT), [196, 112, 92], golden * 0.55), moonK);
    const rs = nightOf(mix(haze(ROCK_SHADE), [92, 64, 96], golden * 0.4), moonK);
    const sl = nightOf(mix(haze(SNOW_LIT), glow, golden * 0.7), moonK);
    const ss = nightOf(mix(haze(SNOW_SHADE), [150, 120, 170], golden * 0.45), moonK);
    const snowFall = clamp(env.w.snow * 1.2);
    for (let x = 0; x < cols; x++) {
      const top = this.far[x];
      const toLight = x > lightX ? 1 : -1;
      const l = x > 0 ? this.far[x - 1] : top;
      const r = x < cols - 1 ? this.far[x + 1] : top;
      for (let y = top; y < H; y++) {
        const i = y * cols + x;
        const lit = this.side[i] === toLight ? 1 : 0.22 + 0.45 * high;
        const k = lit * (1 - this.shade[i] * 0.35);
        const snow = this.kind[i] === KIND_SNOW || (snowFall > 0.3 && hash2(x, y, 4) < snowFall);
        const A = snow ? ss : rs;
        const B = snow ? sl : rl;
        const cr = A[0] + (B[0] - A[0]) * k;
        const cg = A[1] + (B[1] - A[1]) * k;
        const cb = A[2] + (B[2] - A[2]) * k;
        const bg = packRGB(cr, cg, cb);
        const c = this.tex[i];
        if (y === top) g.put(x, y, ridgeChar(l, top, r), packRGB(cr * 1.15 + 14, cg * 1.15 + 14, cb * 1.15 + 16), bg);
        else if (c === 32) g.blank(x, y, bg);
        else g.put(x, y, c, packRGB(cr * (snow ? 0.8 : 1.35) + 8, cg * (snow ? 0.84 : 1.35) + 8, cb * (snow ? 0.9 : 1.3) + 10), bg);
      }
    }
    // Last light catches only the summit at sunset.
    if (golden > 0.2 && env.sun.visible) {
      let px = 0;
      for (let x = 1; x < cols; x++) if (this.far[x] < this.far[px]) px = x;
      g.backAt(px, this.far[px] + 2, cols * 0.06, 3, glow, 0.25 * golden);
    }
  }

  private drawFoothills(g: Grid, env: Env, season: string): void {
    const { pal } = env;
    const { cols, H } = this;
    const night = this.night;
    const base = mix(mix(FOREST, pal.mid, 0.3), pal.skyBottom, 0.18);
    const bgC = mix(base, [6, 10, 14], night * 0.9);
    const tipC = mix(mix(base, [90, 140, 96], 0.45), [20, 30, 34], night);
    const gold = season === 'autumn' ? 1 : season === 'winter' ? 0 : 0.15;
    const larch = mix(mix(LARCH, pal.mid, 0.25), [40, 34, 24], night);
    const snowy = season === 'winter' ? 0.6 : 0;
    const snowC = mix([230, 236, 248], [60, 66, 90], night);
    const bgP = pack(bgC);
    for (let x = 0; x < cols; x++) {
      const top = this.mid[x];
      for (let y = top; y < H; y++) {
        const i = y * cols + x;
        const h = hash2(x, y, 23);
        const lz = this.larch[i];
        if (y === top || h < 0.38) {
          let col = tipC;
          if (gold > 0 && lz > 0.6) col = mix(tipC, larch, gold);
          if (snowy && hash2(y, x, 2) < snowy) col = snowC;
          g.put(x, y, y === top && h < 0.5 ? 'A' : '^', pack(col), bgP);
        } else g.blank(x, y, bgP);
      }
    }
  }

  private drawWaterfall(g: Grid, env: Env): void {
    const { t, pal } = env;
    const { x, y0, y1 } = this.fall;
    if (y1 - y0 < 3) return;
    const night = this.night;
    const c = mix(mix([226, 238, 250], pal.far, 0.25), [60, 70, 96], night * 0.85);
    for (let y = y0; y <= y1; y++) {
      const k = (y - y0) / (y1 - y0);
      const ph = Math.floor(y * 1.3 - t * 9) % 3;
      g.set(x + (k > 0.6 ? Math.round(noise2(y, t * 2, 4)) : 0), y, ph === 0 ? '|' : ph === 1 ? ':' : '!', mixPack(c, pal.far, 0.25 * (1 - k)));
    }
    for (let dx = -2; dx <= 2; dx++) if (hash2(dx, Math.floor(t * 6), 3) < 0.6) g.set(x + dx, y1 - 1, dx === 0 ? '*' : '.', pack(c));
  }

  private drawTreeline(g: Grid, env: Env, season: string): void {
    const { t, pal, w } = env;
    const { cols, H } = this;
    const night = this.night;
    const c = mix(mix([24, 48, 36], pal.near, 0.35), [3, 5, 8], night);
    const bg = pack(c);
    const edgeC = season === 'winter' ? mix([210, 220, 236], c, 0.3 + night * 0.4) : mix(c, [70, 112, 80], 0.55 * (1 - night));
    const edge = pack(edgeC);
    const tex = mixPack(c, [60, 96, 70], 0.5 * (1 - night));
    for (let x = 0; x < cols; x++) g.blank(x, H - 1, bg);
    for (const tr of this.trees) {
      const s = Math.sin(t * 0.7 + tr.ph) * (0.2 + Math.abs(w.wind) * 0.8);
      drawPine(g, tr.x, H - 1, tr.h, edge, tex, bg, s, tr.x);
    }
  }

  private drawCabin(g: Grid, env: Env): void {
    const { pal, t, w } = env;
    const { x, y } = this.cabin;
    const night = this.night;
    const day = pal.daylight;
    const L = clamp((pal.lights - 0.25) * 1.6);
    const wood = mix(mix([104, 82, 66], pal.near, 0.35 - 0.2 * day), [24, 16, 14], night * 0.75);
    const woodBg = mix(wood, [0, 0, 0], 0.35);
    const roof = mix(mix([78, 58, 52], pal.near, 0.35), [16, 12, 16], night * 0.8);
    const stone = mix([128, 124, 120], [30, 30, 36], night * 0.8);
    const lamp = mix([255, 196, 110], [255, 230, 170], 0.3 + 0.3 * Math.sin(t * 7) * Math.sin(t * 3.1));
    const glass = mix([60, 80, 100], pal.skyBottom, 0.3);
    const winter = seasonOf(env.month) === 'winter' || w.snow > 0.3;
    const color = (c: string, _lx: number, ly: number): number => {
      if (ly < 2 && c === '|') return pack(stone);
      if (c === '[' || c === ']') return pack(mix(wood, WHITE, 0.2));
      if (c === '#') return L > 0 ? pack(mix(glass, lamp, L)) : pack(glass);
      if (ly >= 2 && ly < 4) return winter && ly === 2 ? pack(mix([236, 240, 250], [60, 64, 84], night)) : pack(mix(roof, WHITE, 0.15));
      return pack(mix(wood, WHITE, 0.12));
    };
    g.sprite(x, y, CABIN.slice(0, 4), color, pack(roof), true);
    g.sprite(x, y + 4, CABIN.slice(4), (c, lx, ly) => color(c, lx, ly + 4), pack(woodBg), true);
    if (L > 0) {
      for (const wx of [x + 3, x + 4, x + 13, x + 14]) g.setBg(wx, y + 4, mixPack([40, 30, 20], lamp, L * 0.85));
      g.glowAt(x + 4, y + 4, 5, 3, lamp, 0.35 * L);
      g.glowAt(x + 13, y + 4, 5, 3, lamp, 0.35 * L);
    }
    // Wood smoke: thicker on cold days and in the evening.
    const cold = env.tempC === undefined ? 0.4 : clamp((16 - env.tempC) / 16);
    const active = cold > 0.15 || pal.lights > 0.4;
    this.smoke.rate = 1.5 + cold * 3;
    this.smoke.update(env.dt, x + 4.5, y - 1, w.wind + 0.15, active);
    this.smoke.draw(g, mix(mix(pal.skyBottom, WHITE, 0.45), [90, 96, 110], night * 0.7), pal.skyMid, '()~.');
  }

  /** Morning mist lying on the water. */
  private drawMist(g: Grid, env: Env): void {
    const h = env.time.hour;
    const k = 0.55 * Math.exp(-(((h - 7) / 1.6) ** 2)) + 0.25 * env.w.fog + 0.12 * Math.exp(-(((h - 20.5) / 1.5) ** 2));
    if (k < 0.03) return;
    const { cols, H } = this;
    const c = mix(env.pal.fog, WHITE, 0.2);
    for (let y = H - 3; y < H + 7; y++) {
      const fall = Math.exp(-(((y - H - 1) / 3.2) ** 2));
      for (let x = 0; x < cols; x++) {
        const n = fbm(x * 0.03 - env.t * 0.04, y * 0.35 + env.t * 0.01, 3, 71);
        const a = clamp((n - 0.42) * 2.2) * fall * k;
        if (a > 0.01) g.paintHaze(x, y, c, a);
      }
    }
  }

  private drawLakeLife(g: Grid, env: Env): void {
    const { t, dt, pal, w } = env;
    const { cols, H } = this;
    const night = this.night;
    const ringC = mix(mix(pal.skyBottom, WHITE, 0.4), [80, 96, 130], night * 0.6);
    // Raindrop rings and the odd fish rising.
    const rain = w.rain + w.drizzle * 0.5 + w.storm;
    const r = Math.random;
    if (rain > 0.05) for (let k = 0; k < rain * cols * 0.04 * dt * 20; k++) {
      const y = H + 1 + Math.floor(r() * (this.shoreY - H - 1));
      this.rings.push({ x: r() * cols, y, age: 0, life: 0.7 + r() * 0.4, big: false });
    }
    if (rain < 0.3 && night < 0.8 && r() < dt * 0.12) {
      const y = H + 2 + Math.floor(r() * (this.shoreY - H - 4));
      this.rings.push({ x: cols * (0.1 + r() * 0.8), y, age: 0, life: 3.2, big: true });
    }
    for (const ring of this.rings) {
      ring.age += dt;
      const k = ring.age / ring.life;
      const rad = ring.big ? k * 3.2 : k * 1.2;
      if (ring.big && ring.age < 0.35) g.set(ring.x, ring.y - 1 - (ring.age < 0.18 ? 1 : 0), ring.age < 0.18 ? '^' : "'", pack(ringC));
      if (ring.y >= this.nearTop[Math.max(0, Math.min(cols - 1, Math.round(ring.x)))]) continue;
      drawRing(g, ring.x, ring.y, rad, mixPack(ringC, pal.waterBg, k));
    }
    this.rings = this.rings.filter((q) => q.age < q.life);

    // Ducks paddling across, trailing a V wake.
    if (pal.daylight < 0.15 || w.storm > 0.4) return;
    const body = mix(mix([120, 96, 70], pal.near, 0.3), [30, 30, 36], 1 - pal.daylight);
    const head = mix([40, 110, 70], body, 0.3);
    const wake = mix(mix(pal.skyBottom, WHITE, 0.3), pal.waterBg, 0.3);
    for (const d of this.ducks) {
      d.x += d.v * dt;
      if (d.x > cols + 6) d.x = -6;
      if (d.x < -6) d.x = cols + 6;
      const dir = Math.sign(d.v);
      const y = d.y + Math.round(Math.sin(t * 0.2 + d.ph) * 0.4);
      const tail = dir > 0 ? d.x : d.x + 3;
      for (let k = 1; k < 10; k++) {
        const wx = tail - dir * k * 1.4;
        const spread = k * 0.38;
        const col = mixPack(wake, pal.waterBg, k / 10);
        g.set(wx, y + 1 - spread * 0.2, dir > 0 ? '\\' : '/', col);
        g.set(wx, y + 1 + spread * 0.55, dir > 0 ? '/' : '\\', col);
      }
      g.sprite(Math.round(d.x), y - 1, dir > 0 ? DUCK_R : DUCK_L, (c) => (c === 'o' || c === '>' || c === '<' ? pack(head) : pack(body)));
    }
  }

  private drawDock(g: Grid, env: Env): void {
    const { pal, t } = env;
    const { x, top, bottom } = this.dock;
    const night = this.night;
    const wood = mix(mix([128, 112, 96], pal.near, 0.35 - 0.2 * pal.daylight), [28, 22, 20], night * 0.8);
    const wBg = mix(wood, [0, 0, 0], 0.25);
    const dark = mix(wood, [0, 0, 0], 0.6);
    const shadow = mix(mix(pal.waterBg, [0, 0, 0], 0.45), [0, 0, 0], night * 0.6);
    for (let y = top; y <= bottom; y++) {
      const k = (y - top) / Math.max(1, bottom - top);
      const half = Math.round(2.5 + k * 4.5);
      for (let dx = -half; dx <= half; dx++) {
        const edgeCol = Math.abs(dx) === half;
        g.put(x + dx, y, edgeCol ? '|' : (y - top) % 2 ? '=' : '-', pack(edgeCol ? dark : mix(wood, WHITE, 0.15)), pack(wBg));
      }
      // Shadow on the water beside the planks.
      g.setBg(x + half + 1, y, pack(shadow));
      if (y - top < 3) g.setBg(x - half - 1, y, pack(shadow));
    }
    // Mooring posts and a lantern at the far end.
    for (const px of [x - 3, x + 3]) {
      g.put(px, top - 1, '|', pack(dark), pack(wBg));
      g.put(px, top - 2, 'n', pack(dark), pack(wBg));
    }
    const L = clamp((pal.lights - 0.3) * 1.6);
    if (L > 0) {
      const f = 0.85 + 0.15 * Math.sin(t * 9) * Math.sin(t * 2.3);
      g.put(x + 3, top - 3, 'o', packRGB(255, 220, 150), packRGB(120 * L, 80 * L, 40 * L));
      g.glowAt(x + 3, top - 3, 6, 4, pal.light, 0.5 * L * f);
      for (let y = top - 1; y > top - 6; y--) g.addGlow(x + 3 + Math.round(noise2(y, t, 2) - 0.5), y + 9, pal.light, 0.05 * L);
    }
    // Rowboat tied up alongside, drifting on its rope.
    const bx = Math.round(x + 9 + Math.sin(t * 0.35) * 1.2);
    const by = top + 2;
    const hull = mix(mix([60, 110, 120], pal.near, 0.3), [14, 18, 24], night * 0.8);
    g.sprite(bx, by, BOAT, pack(mix(hull, WHITE, 0.25)), pack(hull), true);
    for (let k = x + 4; k < bx; k++) g.set(k, by - (k < x + 6 ? 1 : 0), '~', pack(mix(wood, WHITE, 0.3)));
    for (let k = 1; k < BOAT[0].length - 1; k++) g.set(bx + k, by + 2, '~', pack(shadow));
  }

  private drawShore(g: Grid, env: Env, season: string): void {
    const { t, pal, w } = env;
    const { cols, rows } = this;
    const night = this.night;
    const day = pal.daylight;
    const winter = season === 'winter' || w.snow > 0.5;
    const grass = mix(mix([66, 104, 56], pal.ground, 0.4), [8, 12, 12], night * 0.9);
    const grassBg = winter ? mix([214, 222, 236], [40, 46, 66], night * 0.85) : mix(grass, [0, 0, 0], 0.35);
    const blade = winter ? mix([170, 180, 200], [30, 34, 50], night) : mix(grass, [140, 180, 90], 0.45 * day);
    const pebble = mix(mix([140, 132, 124], pal.ground, 0.25), [24, 24, 30], night * 0.85);
    const wet = mix(pebble, [0, 0, 0], 0.4);
    const sway = Math.sin(t * 1.1) * w.wind + Math.sin(t * 0.37) * 0.25;
    const flowers = season === 'summer' ? 0.035 : season === 'spring' ? 0.05 : 0;
    const leaves = season === 'autumn' ? 0.05 : 0;
    const bgP = pack(grassBg);
    for (let x = 0; x < cols; x++) {
      const top = this.nearTop[x];
      for (let y = top; y < rows; y++) {
        const d = y - top;
        const h = hash2(x, y, 41);
        if (d < 2 && !winter) {
          g.put(x, y, h < 0.25 ? 'o' : h < 0.5 ? '.' : h < 0.6 ? ',' : ' ', pack(mix(pebble, WHITE, 0.15)), pack(d === 0 ? wet : pebble));
          continue;
        }
        const depth = (y - top) / Math.max(1, rows - top);
        if (h < flowers * (0.4 + depth)) {
          g.put(x, y, h < flowers * 0.3 ? '@' : '*', pack(mix(FLOWERS[Math.floor(hash2(y, x, 5) * FLOWERS.length)], [20, 20, 30], night * 0.8)), bgP);
        } else if (h < leaves) {
          g.put(x, y, ',', pack(mix([220, 120, 40], [30, 20, 20], night)), bgP);
        } else if (!winter && h < 0.25 + depth * 0.5) {
          // Taller, wind-bent blades toward the viewer.
          const bend = sway + (noise2(x * 0.15, t * 0.6, 3) - 0.5) * 0.8;
          const c = depth > 0.45 ? (bend > 0.35 ? '/' : bend < -0.35 ? '\\' : '|') : h < 0.12 ? '"' : h < 0.18 ? "'" : ',';
          g.put(x, y, c, pack(mix(blade, [0, 0, 0], h * 1.2)), bgP);
        } else if (winter && h < 0.04) g.put(x, y, '.', pack(blade), bgP);
        else g.blank(x, y, bgP);
      }
    }
    // Reeds and cattails at the water's edge.
    const reed = mix(mix([110, 120, 70], pal.near, 0.3), [10, 12, 12], night * 0.9);
    const head = mix([110, 70, 40], [14, 10, 10], night * 0.9);
    for (let x = 2; x < cols; x++) {
      if (hash2(x, 1, 77) > 0.18 || (x > cols * 0.22 && x < cols * 0.8)) continue;
      const top = this.nearTop[x];
      const hgt = 2 + Math.floor(hash2(x, 2, 77) * 4);
      const bend = Math.round((Math.sin(t * 1.2 + x) * 0.5 + w.wind) * 0.9);
      for (let k = 0; k < hgt; k++) g.set(x + (k > hgt / 2 ? bend : 0), top - k + 1, bend > 0 && k > hgt / 2 ? '/' : bend < 0 && k > hgt / 2 ? '\\' : '|', pack(reed));
      if (hash2(x, 3, 77) < 0.5) g.set(x + bend, top - hgt + 1, '0', pack(head));
    }
    // Boulders.
    const rock = mix(mix([120, 116, 112], pal.ground, 0.2), [18, 18, 24], night * 0.85);
    for (const b of this.boulders) {
      g.sprite(b.x, b.y - BOULDER.length + 1, BOULDER, (_c, lx) => pack(mix(rock, WHITE, lx < 4 ? 0.3 : 0.05)), pack(mix(rock, [0, 0, 0], 0.25)), true);
      if (winter) g.text(b.x + 2, b.y - BOULDER.length + 1, '.--.', pack(mix([240, 244, 250], [60, 64, 84], night)));
    }
  }

  /** A campfire on the shore after dark, with flickering light and sparks. */
  private drawFire(g: Grid, env: Env): void {
    const { t, dt, pal, w } = env;
    const { x, y } = this.fire;
    const on = clamp((pal.lights - 0.35) * 2) * clamp(1 - (w.rain + w.storm) * 1.5);
    const stone = mix([110, 106, 100], [36, 34, 40], this.night * 0.7);
    g.text(x - 4, y, 'o', pack(stone));
    g.text(x + 4, y, 'o', pack(stone));
    g.text(x - 3, y, '=/\\/\\=', pack(mix([110, 70, 40], [40, 24, 18], this.night * 0.6)));
    this.sparks.update(dt, x + 0.5, y - 3, w.wind * 0.6, on > 0.2);
    if (on <= 0.02) return;
    const flick = 0.75 + 0.25 * noise2(t * 6, 0, 9);
    for (let dx = -2; dx <= 2; dx++) {
      const hgt = Math.max(0, Math.round((3.2 - Math.abs(dx) * 1.1 + (noise2(t * 7, dx * 3, 4) - 0.5) * 2) * on));
      for (let k = 0; k < hgt; k++) {
        const f = k / Math.max(1, hgt);
        const c = k === hgt - 1 ? (dx < 0 ? '(' : dx > 0 ? ')' : '^') : f < 0.4 ? 'W' : '*';
        g.set(x + 0.5 + dx + (k > 1 ? Math.round(noise2(t * 5, k, 2) - 0.5) : 0), y - 1 - k, c, mixPack([255, 236, 140], [230, 70, 30], f));
      }
    }
    g.glowAt(x + 0.5, y - 1, 13, 7, [255, 140, 60], 0.55 * on * flick);
    g.backAt(x + 0.5, y, 18, 5, [255, 120, 50], 0.12 * on * flick);
    this.sparks.draw(g, [255, 200, 110], [120, 40, 20], "**''");
  }
}
