import { mix, mixPack, pack, packRGB, type RGB, WHITE } from '../core/color';
import type { Grid } from '../core/grid';
import { INK } from '../core/render-common';
import { clamp, fbm, hash2, mulberry32, noise2 } from '../core/math';
import { drawReflection, Fireflies } from './common';
import { BaseScene, type Env } from './types';

interface Crown { cx: number; cy: number; rx: number; ry: number; layer: number; seed: number; ph: number }
interface Trunk { x: number; y0: number; y1: number; w: number }
interface Vine { x: number; len: number; ph: number }
interface Leaf { bx: number; by: number; ang: number; len: number; wid: number; ph: number; split: boolean }
interface Drop { x: number; y: number; vx: number; vy: number; age: number; life: number }
interface Fly { x: number; y: number; ph: number; sp: number; hue: number }

const LEAF_DARK: RGB = [16, 52, 30];
const LEAF_LIT: RGB = [104, 168, 72];
const ROCK: RGB = [104, 96, 86];
const MOSS: RGB = [72, 116, 52];
const TOUCAN = ['  ___    ', ' / o \\==>', ' \\  /    ', '  ||     '];
const FOLIAGE = ' .,:;%&@';

/**
 * A rainforest gorge: a waterfall thundering into a pool, spray drifting up
 * with a rainbow in the afternoon sun, a river running toward you between
 * mossy banks, and the jungle crowding in from every side.
 */
export class FallsScene extends BaseScene {
  readonly id = 'falls' as const;
  skyInk = 0.3;
  private lip = 0;
  private poolY = 0;
  private poolY2 = 0;
  private gx0 = 0;
  private gx1 = 0;
  private fx0 = 0;
  private fx1 = 0;
  private wallTop = new Int16Array(0);
  private poolBottom = new Int16Array(0);
  private crowns: Crown[] = [];
  private trunks: Trunk[] = [];
  private vines: Vine[] = [];
  private leaves: Leaf[] = [];
  private rocks: Array<{ u: number; y: number; w: number }> = [];
  private drops: Drop[] = [];
  private flies: Fly[] = [];
  private bugs = new Fireflies(30, 52);
  private perch = { x: 0, y: 0 };
  private night = 0;
  private stopsNow: Array<[number, RGB]> = [];

  init(cols: number, rows: number): void {
    super.init(cols, rows);
    this.sky = true;
    this.birds = true;
    const r = mulberry32(5150);
    this.horizonRow = Math.round(rows * 0.3);
    this.lip = Math.round(rows * 0.27);
    this.poolY = Math.round(rows * 0.66);
    this.poolY2 = Math.round(rows * 0.75);
    this.gx0 = Math.round(cols * 0.22);
    this.gx1 = Math.round(cols * 0.78);
    this.fx0 = Math.round(cols * 0.445);
    this.fx1 = Math.round(cols * 0.535);

    this.wallTop = new Int16Array(cols);
    for (let x = 0; x < cols; x++) {
      const inFall = x >= this.fx0 - 1 && x <= this.fx1 + 1;
      this.wallTop[x] = this.lip + (inFall ? 0 : -1 - Math.round(fbm(x * 0.12, 1, 2, 5) * 3));
    }
    this.poolBottom = new Int16Array(cols).fill(this.poolY);
    for (let x = this.gx0; x < this.gx1; x++) {
      const u = (x - this.gx0) / (this.gx1 - this.gx0) * 2 - 1;
      this.poolBottom[x] = Math.round(this.poolY + (this.poolY2 - this.poolY) * Math.sqrt(Math.max(0, 1 - u * u * u * u)));
    }

    // Distant canopy behind the gorge, then the near jungle on both sides.
    this.crowns = [];
    for (let x = -4; x < cols + 4; x += 4 + r() * 6) {
      this.crowns.push({ cx: x, cy: rows * (0.21 + r() * 0.07), rx: 4 + r() * 7, ry: 2 + r() * 3, layer: 0, seed: Math.floor(r() * 1e5), ph: r() * 6 });
    }
    const side = (x0: number, x1: number) => {
      for (let i = 0; i < 14; i++) {
        const cy = rows * (-0.04 + r() * 0.62);
        this.crowns.push({ cx: x0 + r() * (x1 - x0), cy, rx: 7 + r() * 12, ry: 3 + r() * 6, layer: 1, seed: Math.floor(r() * 1e5), ph: r() * 6 });
      }
    };
    side(-6, cols * 0.27);
    side(cols * 0.73, cols + 6);
    // Overhanging canopy across the top corners.
    for (const cx of [cols * 0.06, cols * 0.18, cols * 0.28, cols * 0.72, cols * 0.82, cols * 0.94]) {
      this.crowns.push({ cx, cy: -2 + r() * 2, rx: 10 + r() * 8, ry: 3 + r() * 2, layer: 1, seed: Math.floor(r() * 1e5), ph: r() * 6 });
    }
    this.trunks = [
      { x: Math.round(cols * 0.06), y0: Math.round(rows * 0.2), y1: Math.round(rows * 0.8), w: 2 },
      { x: Math.round(cols * 0.17), y0: Math.round(rows * 0.3), y1: Math.round(rows * 0.76), w: 1 },
      { x: Math.round(cols * 0.84), y0: Math.round(rows * 0.25), y1: Math.round(rows * 0.78), w: 2 },
      { x: Math.round(cols * 0.94), y0: Math.round(rows * 0.15), y1: Math.round(rows * 0.82), w: 1 },
    ];
    this.perch = { x: Math.round(cols * 0.84) - 9, y: Math.round(rows * 0.42) };
    this.vines = [];
    for (let i = 0; i < 9; i++) {
      const x = i < 5 ? cols * (0.04 + r() * 0.3) : cols * (0.66 + r() * 0.3);
      this.vines.push({ x, len: rows * (0.12 + r() * 0.3), ph: r() * 6.28 });
    }
    this.leaves = [
      { bx: -2, by: rows + 1, ang: -0.95, len: rows * 0.55, wid: rows * 0.11, ph: 0, split: true },
      { bx: cols * 0.06, by: rows + 2, ang: -1.35, len: rows * 0.4, wid: rows * 0.08, ph: 1.7, split: false },
      { bx: cols + 2, by: rows + 1, ang: -2.2, len: rows * 0.5, wid: rows * 0.1, ph: 3.1, split: true },
      { bx: cols * 0.93, by: rows + 2, ang: -1.75, len: rows * 0.36, wid: rows * 0.07, ph: 4.4, split: false },
    ];
    this.rocks = [];
    for (let i = 0; i < 6; i++) this.rocks.push({ u: -0.7 + r() * 1.4, y: Math.round(this.poolY2 + 2 + r() * (rows - this.poolY2 - 4)), w: 2 + Math.floor(r() * 4) });
    this.flies = Array.from({ length: 4 }, () => ({ x: cols * (0.3 + r() * 0.4), y: rows * (0.7 + r() * 0.2), ph: r() * 6.28, sp: 0.5 + r() * 0.6, hue: r() }));
    this.bugs.place(4, rows * 0.55, cols - 4, rows - 2);
    this.drops = [];
    this.surfaces = [
      [0, this.gx0 - 2, this.poolY + 1],
      [this.gx1 + 2, cols - 1, this.poolY + 1],
    ];
  }

  stops(env: Env): Array<[number, RGB]> {
    this.night = clamp((env.pal.lights - 0.45) / 0.45);
    this.skyInk = 0.3 + 0.7 * this.night;
    this.stopsNow = super.stops(env).map(([o, c]) => [o, mix(c, INK, this.night * 0.75)]);
    return this.stopsNow;
  }

  fogBias(y: number): number {
    const d = (y - this.poolY) / (this.rows * 0.15);
    return 0.35 + 0.65 * Math.exp(-d * d);
  }

  ambientFog(env: Env): number {
    return 0.06 + 0.12 * Math.exp(-(((env.time.hour - 7) / 1.8) ** 2));
  }

  draw(g: Grid, env: Env): void {
    if (!this.stopsNow.length) this.stops(env);
    const { t, pal, w } = env;
    const night = this.night;
    this.drawCrowns(g, env, 0);
    this.drawWall(g, env);
    this.drawFalls(g, env);
    // The pool mirrors the falls, then churns white at their foot.
    const water = mix(mix(pal.waterBg, [20, 64, 58], 0.5), [3, 8, 10], night * 0.75);
    drawReflection(g, {
      axis: this.poolY,
      y1: this.poolY2 + 1,
      bottom: this.poolBottom,
      t,
      amp: 1.4 + Math.abs(w.wind) + w.rain,
      tint: water,
      stops: this.stopsNow,
      sheen: mix(mix(pal.skyBottom, WHITE, 0.4), [80, 100, 120], night * 0.6),
      seed: 41,
    });
    this.drawPoolFoam(g, env);
    this.drawRiver(g, env, water);
    this.drawBanks(g, env);
    this.drawCrowns(g, env, 2);
    this.drawTrunks(g, env);
    this.drawCrowns(g, env, 1);
    this.drawToucan(g, env);
    this.drawVines(g, env);
    this.drawSpray(g, env);
    this.drawWings(g, env);
    this.bugs.draw(g, t, env.dt, night * (1 - Math.min(1, w.rain + w.storm)));
    for (const leaf of this.leaves) this.drawLeaf(g, env, leaf);
  }

  /** Leafy crowns shaded from above, ragged at the edges. */
  private drawCrowns(g: Grid, env: Env, layer: number): void {
    const { t, pal, w, aspect } = env;
    const night = this.night;
    const day = pal.daylight;
    const golden = clamp((0.85 - day) * 2) * (1 - night);
    const haze = layer === 0 ? 0.45 : 0;
    const dark = mix(mix(mix(LEAF_DARK, pal.skyBottom, haze), pal.near, 0.2), [2, 6, 6], night * 0.92);
    const lit = mix(mix(mix(LEAF_LIT, [214, 170, 80], golden * 0.5), pal.skyBottom, haze), [20, 34, 34], night * 0.9);
    const body = env.sun.visible ? env.sun : null;
    const lx = body ? clamp((body.x / this.cols) * 2 - 1, -1, 1) : 0;
    const gust = 0.4 + Math.abs(w.wind) * 2 + w.storm * 2;
    const fill = layer === 0 ? pack(mix(dark, [0, 0, 0], 0.15)) : -1;
    if (layer === 0) {
      // Solid jungle between the distant canopy and the banks.
      for (let x = 0; x < this.cols; x++) for (let y = Math.round(this.rows * 0.27); y < this.poolY; y++) g.blank(x, y, fill);
    } else if (layer === 2) {
      // Dense undergrowth walls on both sides, ragged where they meet the gorge.
      const deep = mix(dark, [0, 0, 0], 0.35);
      for (let y = 0; y < this.poolY + 2; y++) {
        const edge = (fbm(y * 0.12, t * 0.05, 3, 77) - 0.5) * this.cols * 0.06;
        const xl = this.cols * (0.2 + 0.06 * (y / this.rows)) + edge;
        const xr = this.cols * (0.8 - 0.06 * (y / this.rows)) - edge;
        for (let x = 0; x < this.cols; x++) {
          if (x > xl && x < xr) continue;
          const n = noise2(x * 0.3, y * 0.4, 12);
          const bg = mixPack(deep, dark, n * 0.6);
          if (n > 0.62) g.put(x, y, n > 0.75 ? '%' : ';', mixPack(deep, lit, (n - 0.5) * 0.9), bg);
          else g.blank(x, y, bg);
        }
      }
    }
    for (const c of this.crowns) {
      if (c.layer !== layer) continue;
      const sway = Math.sin(t * 0.5 + c.ph) * gust * (layer === 0 ? 0.3 : 0.9);
      const cx = c.cx + sway;
      const x0 = Math.floor(cx - c.rx * 1.3);
      const x1 = Math.ceil(cx + c.rx * 1.3);
      const y0 = Math.floor(c.cy - c.ry * 1.3);
      const y1 = Math.ceil(c.cy + c.ry * 1.3);
      for (let y = Math.max(0, y0); y <= y1; y++) {
        const dy = (y - c.cy) / c.ry;
        for (let x = Math.max(0, x0); x <= Math.min(this.cols - 1, x1); x++) {
          const dx = (x - cx) / c.rx;
          const edge = 1 + (fbm(x * 0.35, y * 0.35 * aspect, 2, c.seed) - 0.5) * 0.9;
          const d = dx * dx + dy * dy;
          if (d > edge) continue;
          // Light from above (and the sun's side), leaf clumps from noise.
          const clump = noise2(x * 0.45 + c.seed, y * 0.6, 3);
          let l = 0.5 - 0.45 * dy + 0.22 * dx * lx + (clump - 0.5) * 0.7 - (d > edge - 0.18 ? 0.15 : 0);
          l = clamp(l * (0.55 + 0.45 * day) + 0.1);
          const gi = Math.min(FOLIAGE.length - 1, Math.floor(l * FOLIAGE.length));
          const bg = packRGB(dark[0] + (lit[0] - dark[0]) * l * 0.55, dark[1] + (lit[1] - dark[1]) * l * 0.55, dark[2] + (lit[2] - dark[2]) * l * 0.55);
          if (gi === 0) g.blank(x, y, bg);
          else g.put(x, y, FOLIAGE[gi], mixPack(dark, lit, Math.min(1, l * 1.25)), bg);
        }
      }
    }
  }

  private drawWall(g: Grid, env: Env): void {
    const { pal } = env;
    const { gx0, gx1, poolY, fx0, fx1 } = this;
    const night = this.night;
    const day = pal.daylight;
    const rock = mix(mix(ROCK, pal.mid, 0.3), [8, 10, 14], night * 0.88);
    const moss = mix(mix(MOSS, pal.foliage, 0.3), [6, 12, 10], night * 0.88);
    const fc = (fx0 + fx1) / 2;
    for (let x = gx0 - 6; x < gx1 + 6; x++) {
      const top = this.wallTop[x];
      // The wall tapers out into the jungle on both sides.
      const edgeFade = x < gx0 ? (gx0 - x) / 6 : x >= gx1 ? (x - gx1 + 1) / 6 : 0;
      const bottom = Math.round(poolY - edgeFade * (poolY - top) * 0.6);
      for (let y = top; y <= bottom; y++) {
        const ledge = hash2(0, y, 17) < 0.22;
        const wet = Math.exp(-(((x - fc) / ((fx1 - fx0) * 1.1)) ** 2));
        const mz = fbm(x * 0.08, y * 0.2, 3, 29);
        const isMoss = mz > 0.56 - (ledge ? 0.15 : 0);
        const base = isMoss ? moss : rock;
        const shade = 0.7 + 0.3 * noise2(x * 0.25, y * 0.5, 7) - wet * 0.3 - (y === top ? -0.2 : 0);
        const c = mix(base, [30, 60, 80], wet * 0.35);
        const bg = packRGB(c[0] * shade, c[1] * shade, c[2] * shade);
        const fg = packRGB(c[0] * (shade + 0.45) + 8, c[1] * (shade + 0.45) + 8, c[2] * (shade + 0.45) + 8);
        const h = hash2(x, y, 3);
        let ch = ' ';
        if (y === top) ch = isMoss ? '"' : '_';
        else if (ledge) ch = isMoss ? (h < 0.5 ? '"' : ',') : h < 0.7 ? '_' : '=';
        else if (wet > 0.3 && h < 0.25 * day + 0.08) ch = ':';
        else if (h < 0.06) ch = '|';
        else if (h < 0.1) ch = isMoss ? ',' : '.';
        if (ch === ' ') g.blank(x, y, bg);
        else g.put(x, y, ch, fg, bg);
      }
    }
  }

  private drawFalls(g: Grid, env: Env): void {
    const { t, pal, w } = env;
    const { lip, poolY, fx0, fx1 } = this;
    const night = this.night;
    const golden = clamp((0.85 - pal.daylight) * 2) * (1 - night);
    const white = mix(mix([228, 240, 248], [255, 220, 190], golden * 0.4), [74, 94, 124], night * 0.8);
    const body = mix(mix([140, 186, 204], [200, 160, 140], golden * 0.3), [26, 40, 60], night * 0.8);
    const vol = 1 + w.rain * 0.6 + w.storm * 0.6;
    const spread = 2 + vol;
    for (let y = lip; y <= poolY + 1; y++) {
      const k = (y - lip) / (poolY - lip);
      const x0 = Math.round(fx0 - k * spread - vol);
      const x1 = Math.round(fx1 + k * spread + vol);
      for (let x = x0; x <= x1; x++) {
        const u = (x - x0) / Math.max(1, x1 - x0);
        const edge = Math.min(u, 1 - u);
        const s = noise2(x * 0.85, y * 0.22 - t * (3 + k * 2.5), 3);
        if (edge < 0.1 && hash2(x, y, Math.floor(t * 8)) < 0.55) continue;
        const b = clamp(0.35 + s * 0.8 + (k > 0.85 ? 0.3 : 0));
        const ch = y === lip ? (s > 0.5 ? '~' : '=') : s > 0.7 ? '|' : s > 0.52 ? '!' : s > 0.36 ? ':' : "'";
        g.put(x, y, ch, mixPack(body, white, Math.min(1, b + 0.25)), mixPack(body, white, b * 0.55));
      }
    }
    // Water sliding over the lip from the river above.
    for (let x = fx0 - 2; x <= fx1 + 2; x++) {
      const s = noise2(x * 0.4 - t * 0.6, 3, 9);
      g.put(x, lip - 1, s > 0.55 ? '~' : '-', mixPack(body, white, 0.6), mixPack(body, white, 0.25));
    }
  }

  private drawPoolFoam(g: Grid, env: Env): void {
    const { t, pal } = env;
    const { poolY, fx0, fx1 } = this;
    const night = this.night;
    const fc = (fx0 + fx1) / 2;
    const foam = mix([240, 246, 250], [80, 100, 130], night * 0.75);
    for (let y = poolY; y <= this.poolY2; y++) {
      for (let x = this.gx0; x < this.gx1; x++) {
        if (y >= this.poolBottom[x]) continue;
        const f = Math.exp(-(((x - fc) / ((fx1 - fx0) * 1.3)) ** 2)) * Math.exp(-(y - poolY) / 3.5);
        const n = noise2(x * 0.5 + t * 0.8, y * 0.9 - t * 1.6, 15);
        if (n > 1 - f * 1.3) {
          g.set(x, y, n > 0.85 ? '@' : n > 0.7 ? 'o' : '~', mixPack(pal.waterBg, foam, Math.min(1, 0.4 + f)));
          if (f > 0.5) g.setBg(x, y, mixPack(pal.waterBg, foam, f * 0.5));
        }
      }
    }
  }

  private drawRiver(g: Grid, env: Env, water: RGB): void {
    const { t, pal, w } = env;
    const { rows, poolY2 } = this;
    const night = this.night;
    const foam = mix([236, 244, 248], [70, 90, 120], night * 0.75);
    const crest = mix(mix(water, WHITE, 0.45), [60, 80, 110], night * 0.5);
    const speed = 1 + w.rain * 0.8;
    for (let y = poolY2 - 1; y < rows; y++) {
      const k = (y - poolY2) / Math.max(1, rows - poolY2);
      const c = this.riverCenter(k);
      const hw = this.riverHalf(k);
      const bgRow = mix(water, [0, 0, 0], 0.1 - k * 0.1);
      for (let x = Math.floor(c - hw); x <= Math.ceil(c + hw); x++) {
        const u = Math.abs(x - c) / hw;
        if (u > 1) continue;
        const n = noise2(x * (0.14 / (0.6 + k)), y * 0.45 - t * speed * (2 + k * 4), 8);
        const bg = pack(mix(bgRow, [0, 0, 0], u * 0.15));
        if (u > 0.9 && hash2(x, y, Math.floor(t * 5)) < 0.6) g.put(x, y, '~', mixPack(water, foam, 0.7), bg);
        else if (n > 0.7) g.put(x, y, '~', mixPack(water, crest, (n - 0.5) * 2), bg);
        else if (n > 0.6) g.put(x, y, '-', mixPack(water, crest, 0.5), bg);
        else if (n > 0.56) g.put(x, y, '.', mixPack(water, crest, 0.4), bg);
        else g.blank(x, y, bg);
      }
    }
    // Boulders splitting the current.
    const rock = mix(mix(ROCK, pal.mid, 0.25), [10, 10, 14], night * 0.85);
    for (const b of this.rocks) {
      const k = (b.y - poolY2) / Math.max(1, rows - poolY2);
      const x = Math.round(this.riverCenter(k) + b.u * this.riverHalf(k));
      const half = Math.round(b.w * (0.7 + k));
      for (let dx = -half; dx <= half; dx++) {
        const e = Math.abs(dx) === half;
        g.put(x + dx, b.y, e ? (dx < 0 ? '(' : ')') : '_', pack(mix(rock, WHITE, 0.2)), pack(rock));
        if (Math.abs(dx) < half) g.put(x + dx, b.y - 1, dx === 0 ? 'n' : '-', pack(mix(rock, WHITE, 0.3)), pack(mix(rock, [0, 0, 0], -0.1)));
      }
      // White water piling up on the upstream side and a V wake below.
      for (let dx = -half - 1; dx <= half + 1; dx++) if (hash2(dx, Math.floor(t * 6), b.y) < 0.7) g.set(x + dx, b.y - 2, '~', pack(foam));
      for (let s = 1; s < 4; s++) {
        g.set(x - half - s, b.y + s, '\\', mixPack(water, foam, 1 - s / 4));
        g.set(x + half + s, b.y + s, '/', mixPack(water, foam, 1 - s / 4));
      }
    }
  }

  private riverCenter(k: number): number {
    return this.cols * (0.5 + Math.sin(k * 2.4 + 0.4) * 0.05 - 0.02);
  }

  private riverHalf(k: number): number {
    return this.cols * (0.12 + 0.2 * k * k + 0.04 * k);
  }

  private drawBanks(g: Grid, env: Env): void {
    const { t, pal, w } = env;
    const { cols, rows, poolY, poolY2 } = this;
    const night = this.night;
    const moss = mix(mix(MOSS, pal.foliage, 0.35), [4, 10, 8], night * 0.9);
    const earth = mix([70, 54, 40], [6, 6, 8], night * 0.9);
    const fern = mix(mix([90, 150, 70], pal.foliage, 0.3), [10, 20, 16], night * 0.9);
    const flower = mix([230, 70, 50], [30, 10, 10], night * 0.85);
    const orchid = mix([236, 140, 210], [30, 16, 30], night * 0.85);
    const sway = Math.sin(t * 0.9) * (0.3 + Math.abs(w.wind));
    for (let y = poolY; y < rows; y++) {
      const k = (y - poolY2) / Math.max(1, rows - poolY2);
      const c = this.riverCenter(clamp(k));
      const hw = y < poolY2 ? -1 : this.riverHalf(clamp(k));
      for (let x = 0; x < cols; x++) {
        if (y < poolY2 + 1 && x >= this.gx0 && x < this.gx1 && y < this.poolBottom[x]) continue;
        if (hw > 0 && Math.abs(x - c) <= hw) continue;
        const m = fbm(x * 0.06, y * 0.15, 3, 61);
        const base = mix(earth, moss, clamp(m * 1.6 - 0.2));
        const shade = 0.75 + 0.25 * noise2(x * 0.3, y * 0.4, 4);
        const bg = packRGB(base[0] * shade, base[1] * shade, base[2] * shade);
        const h = hash2(x, y, 73);
        const near = Math.abs(x - c) - hw;
        if (hw > 0 && near < 1.5) g.put(x, y, h < 0.5 ? 'o' : '.', pack(mix(base, WHITE, 0.3)), bg);
        else if (h < 0.012) g.put(x, y, '>', pack(flower), bg);
        else if (h < 0.02) g.put(x, y, '*', pack(orchid), bg);
        else if (h < 0.2) {
          const b = sway + (noise2(x * 0.2, t * 0.5, 2) - 0.5);
          g.put(x, y, h < 0.08 ? (b > 0.3 ? '/' : b < -0.3 ? '\\' : '|') : h < 0.14 ? '"' : ',', pack(mix(fern, [0, 0, 0], h * 2)), bg);
        } else g.blank(x, y, bg);
      }
    }
  }

  private drawTrunks(g: Grid, env: Env): void {
    const { pal } = env;
    const night = this.night;
    const bark = mix(mix([96, 80, 64], pal.near, 0.3), [6, 6, 8], night * 0.9);
    const moss = mix(MOSS, [6, 10, 8], night * 0.9);
    for (const tr of this.trunks) {
      for (let y = tr.y0; y <= tr.y1; y++) {
        for (let dx = -tr.w; dx <= tr.w; dx++) {
          const h = hash2(tr.x + dx, y, 19);
          const ch = dx === -tr.w ? '(' : dx === tr.w ? ')' : h < 0.3 ? '|' : ' ';
          const c = h < 0.2 && dx !== 0 ? moss : mix(bark, [0, 0, 0], dx > 0 ? 0.3 : 0);
          g.put(tr.x + dx, y, ch, pack(mix(c, WHITE, 0.2)), pack(c));
        }
      }
      // Buttress roots flaring into the ground.
      for (let s = 1; s <= 3; s++) {
        g.set(tr.x - tr.w - s, tr.y1 - 2 + s, '/', pack(bark));
        g.set(tr.x + tr.w + s, tr.y1 - 2 + s, '\\', pack(bark));
      }
    }
    // A branch for the toucan.
    const b = this.perch;
    for (let x = b.x - 2; x < this.trunks[2].x - 2; x++) g.put(x, b.y + 4, '=', pack(mix(bark, WHITE, 0.2)), pack(bark));
  }

  private drawToucan(g: Grid, env: Env): void {
    const { pal, t } = env;
    if (pal.daylight < 0.25) return;
    const { x, y } = this.perch;
    const blink = Math.sin(t * 0.7) > 0.97;
    const dim = 1 - pal.daylight;
    g.sprite(x, y, TOUCAN, (c, lx, ly) => {
      if (c === '=' || c === '>') return mixPack([250, 150, 40], [40, 30, 20], dim);
      if (c === 'o') return blink ? packRGB(20, 20, 20) : mixPack([240, 236, 180], [40, 40, 30], dim);
      if (ly === 2 && lx < 3) return mixPack([250, 220, 80], [40, 30, 20], dim);
      return mixPack([40, 40, 44], [10, 10, 12], dim);
    }, packRGB(14, 14, 16), true);
  }

  private drawVines(g: Grid, env: Env): void {
    const { t, pal, w } = env;
    const night = this.night;
    const vine = pack(mix(mix([60, 90, 40], pal.near, 0.3), [4, 8, 6], night * 0.9));
    const leaf = pack(mix(mix([90, 150, 60], pal.foliage, 0.3), [8, 16, 10], night * 0.9));
    for (const v of this.vines) {
      let px = v.x;
      for (let y = 0; y < v.len; y++) {
        const f = y / v.len;
        const x = v.x + Math.sin(y * 0.22 + t * 0.6 + v.ph) * 1.4 * f + w.wind * 2 * f * f;
        const dx = x - px;
        px = x;
        g.set(x, y, dx > 0.15 ? '\\' : dx < -0.15 ? '/' : y % 3 === 0 ? ')' : '(', vine);
        if (y % 4 === 2) g.set(x + (y % 8 < 4 ? 1 : -1), y, '&', leaf);
      }
    }
  }

  /** Spray billowing from the plunge pool, with a rainbow when the sun is out. */
  private drawSpray(g: Grid, env: Env): void {
    const { t, dt, pal, w } = env;
    const { fx0, fx1, poolY } = this;
    const night = this.night;
    const fc = (fx0 + fx1) / 2;
    const mist = mix(mix(pal.fog, WHITE, 0.4), [60, 70, 90], night * 0.7);
    const rx = (fx1 - fx0) * 2.6;
    for (let y = poolY - 12; y < poolY + 6; y++) {
      for (let x = Math.floor(fc - rx); x <= fc + rx; x++) {
        const d = ((x - fc) / rx) ** 2 + ((y - poolY + 1) / 7) ** 2;
        if (d >= 1) continue;
        const n = fbm(x * 0.12 - t * 0.2, y * 0.25 + t * 0.5, 3, 33);
        g.paintHaze(x, y, mist, (1 - d) * clamp(n * 1.4 - 0.25) * 0.45);
      }
    }
    // Droplets flung out of the churn.
    const r = Math.random;
    const n = dt * 40 * (1 + w.rain);
    for (let i = 0; i < n; i++) {
      this.drops.push({ x: fc + (r() - 0.5) * (fx1 - fx0) * 1.6, y: poolY, vx: (r() - 0.5) * 10, vy: -4 - r() * 6, age: 0, life: 0.6 + r() * 0.9 });
    }
    for (const p of this.drops) {
      p.age += dt;
      p.vy += 9 * dt;
      p.x += (p.vx + w.wind * 3) * dt;
      p.y += p.vy * dt;
      const k = p.age / p.life;
      g.set(p.x, p.y, k < 0.3 ? 'o' : k < 0.7 ? '.' : "'", mixPack(mist, pal.waterBg, k * 0.6));
    }
    this.drops = this.drops.filter((p) => p.age < p.life);
    // Rainbow arcs in the spray when the sun shines.
    const sunK = env.sun.visible ? clamp((pal.daylight - 0.35) * 2) * clamp(1 - w.cloud * 1.2 - w.rain - w.fog) : 0;
    if (sunK > 0.02) {
      const bands: RGB[] = [[255, 70, 70], [255, 160, 60], [255, 240, 90], [90, 220, 110], [80, 150, 255], [150, 90, 230]];
      const R = (fx1 - fx0) * 0.55;
      for (let i = 0; i < bands.length; i++) {
        const rr = R + i * 0.55;
        for (let a = Math.PI * 1.08; a < Math.PI * 1.92; a += 0.015) {
          const x = Math.round(fc + Math.cos(a) * rr * 2.2);
          const y = Math.round(poolY + 2 + Math.sin(a) * rr);
          // Strongest low in the spray, fading toward the top of the arc.
          const fade = 0.35 + 0.65 * clamp((y - (poolY - rr)) / rr);
          g.paintHaze(x, y, bands[i], 0.16 * sunK * fade);
        }
      }
    }
  }

  /** Blue morpho butterflies over the river by day. */
  private drawWings(g: Grid, env: Env): void {
    const { t, dt, pal, w } = env;
    if (pal.daylight < 0.3 || w.rain > 0.4) return;
    for (const f of this.flies) {
      f.x += (Math.sin(t * f.sp + f.ph) * 3 + w.wind * 2) * dt;
      f.y += Math.cos(t * f.sp * 1.3 + f.ph) * 1.2 * dt;
      if (f.x < 2) f.x = this.cols - 3;
      if (f.x > this.cols - 2) f.x = 3;
      f.y = clamp(f.y, this.rows * 0.5, this.rows - 3);
      const open = Math.sin(t * 14 + f.ph) > 0;
      const c: RGB = mix([60, 140, 255], [120, 220, 255], f.hue);
      g.text(Math.round(f.x), Math.round(f.y), open ? '}{' : ')(', mixPack([20, 30, 60], c, pal.daylight));
      g.addGlow(Math.round(f.x), Math.round(f.y), c, 0.08 * pal.daylight);
    }
  }

  /** A huge leaf in the foreground: midrib, veins, splits, slow sway. */
  private drawLeaf(g: Grid, env: Env, lf: Leaf): void {
    const { t, pal, w, aspect } = env;
    const night = this.night;
    const day = pal.daylight;
    const ang = lf.ang + Math.sin(t * 0.6 + lf.ph) * (0.025 + Math.abs(w.wind) * 0.05 + w.storm * 0.06);
    const ux = Math.cos(ang);
    const uy = Math.sin(ang);
    const dark = mix(mix([14, 44, 24], pal.nearBg, 0.3), [0, 0, 0], night * 0.95);
    const lit = mix(mix([60, 120, 52], [40, 80, 40], 1 - day), [6, 12, 8], night * 0.9);
    const vein = mix(lit, [160, 210, 120], 0.4 * day);
    const len = lf.len * aspect;
    const wid = lf.wid * aspect;
    const ex = lf.bx + (ux * len);
    const ey = lf.by + (uy * len) / aspect;
    const pad = wid;
    const x0 = Math.floor(Math.min(lf.bx, ex) - pad);
    const x1 = Math.ceil(Math.max(lf.bx, ex) + pad);
    const y0 = Math.floor(Math.min(lf.by, ey) - pad / aspect);
    const y1 = Math.ceil(Math.max(lf.by, ey) + pad / aspect);
    const rib = Math.abs(ux) < 0.4 ? '|' : ux * uy < 0 ? '/' : '\\';
    const veinA = ux * uy < 0 ? '\\' : '/';
    for (let y = Math.max(0, y0); y <= Math.min(this.rows - 1, y1); y++) {
      for (let x = Math.max(0, x0); x <= Math.min(this.cols - 1, x1); x++) {
        const px = x - lf.bx;
        const py = (y - lf.by) * aspect;
        const u = (px * ux + py * uy) / len;
        if (u <= 0 || u >= 1) continue;
        const v = -px * uy + py * ux;
        const half = wid * Math.pow(Math.sin(Math.PI * u), 0.75) * (1 - 0.25 * u);
        const av = Math.abs(v);
        if (av > half) continue;
        const across = av / Math.max(0.01, half);
        // Banana-leaf tears between the veins.
        if (lf.split && across > 0.35 && ((u * 9 + across * 0.6 + (v > 0 ? 0.5 : 0)) % 1) < 0.06) continue;
        const shade = (1 - across * 0.6) * (0.6 + 0.4 * noise2(x * 0.2, y * 0.2, 9));
        const bg = mixPack(dark, lit, shade * 0.7);
        if (av < 0.7) g.put(x, y, rib, pack(vein), bg);
        else if (((u * 11 - across * 0.9) % 1 + 1) % 1 < 0.12) g.put(x, y, v > 0 ? veinA : veinA === '/' ? '\\' : '/', mixPack(dark, vein, 0.8), bg);
        else if (across > 0.92) g.put(x, y, ',', mixPack(dark, vein, 0.5), bg);
        else g.blank(x, y, bg);
      }
    }
  }
}
