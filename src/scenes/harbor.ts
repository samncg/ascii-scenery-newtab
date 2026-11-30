import { hex, mix, mixPack, pack, packRGB, type RGB, WHITE } from '../core/color';
import type { Grid } from '../core/grid';
import { INK } from '../core/render-common';
import { clamp, fbm, hash2, irange, mulberry32, noise2, pick } from '../core/math';
import { drawReflection, flipGlyph, mirror, ridge, ridgeChar, seasonOf, windowLit } from './common';
import { BaseScene, type Env } from './types';

const WALLS = ['#f0d9a8', '#e8a87c', '#f4e6d0', '#c9d8e8', '#e6c3c3', '#b8d4b0', '#f2c46a', '#d8b4dc', '#ffffff'].map(hex);
const ROOFS = ['#b0563a', '#8c4a36', '#c46a44', '#6a5048', '#4a5a6a'].map(hex);
const AWNINGS = ['#c83c3c', '#2f6fb0', '#2c8a5a', '#e0a020'].map(hex);
const HULLS = ['#2f5f9a', '#b8302c', '#e8e8e0', '#2f7a58', '#d8a030'].map(hex);
const BULBS: RGB[] = [[255, 214, 120], [255, 160, 90], [255, 236, 180], [255, 120, 100]];

const FISHING = [
  '     |      ',
  '     |      ',
  '    _|___   ',
  '   |[]_[]|  ',
  ' __|_____|__',
  ' \\_________/',
];
const SLOOP = [
  '    |\\     ',
  '    | \\    ',
  '    |  \\   ',
  '    |___\\  ',
  ' \\_______/ ',
];
const SKIFF = [' ___o__ ', ' \\____/ '];
const SAIL_FAR = [' |\\ ', ' |_\\', '\\__/'];

interface House {
  x: number;
  w: number;
  h: number;
  base: number;
  wall: RGB;
  roof: RGB;
  gable: boolean;
  shop: boolean;
  awning: RGB;
  chimney: number;
  seed: number;
}
interface Boat { x: number; lines: string[]; hull: RGB; ph: number; light: boolean; row: number }

/**
 * A hillside fishing town above a stone harbor: terraced houses with shutters
 * and flower boxes, a church on the hill, string lights along the quay, boats
 * rocking at their moorings and the whole waterfront mirrored in the basin.
 */
export class HarborScene extends BaseScene {
  readonly id = 'harbor' as const;
  skyInk = 0.3;
  private Q = 0;
  private townX0 = 0;
  private hill = new Int16Array(0);
  private island: Int16Array = new Int16Array(0);
  private houses: House[] = [];
  private church = { x: 0, base: 0 };
  private cypress: Array<{ x: number; base: number; h: number; ph: number }> = [];
  private lamps: number[] = [];
  private boats: Boat[] = [];
  private sail = { x: 0, y: 0 };
  private night = 0;
  private stopsNow: Array<[number, RGB]> = [];

  init(cols: number, rows: number): void {
    super.init(cols, rows);
    this.sky = true;
    this.birds = true;
    const r = mulberry32(777);
    const H = (this.horizonRow = Math.round(rows * 0.43));
    const Q = (this.Q = Math.round(rows * 0.64));
    const X0 = (this.townX0 = Math.round(cols * 0.3));

    this.island = ridge(cols, H, rows * 0.05, 0.05, 12, 3);
    for (let x = 0; x < cols; x++) {
      const u = x / (cols * 0.26);
      if (u > 1) this.island[x] = H + 1;
      else this.island[x] = Math.round(H - (H - this.island[x]) * Math.sin(Math.PI * u) - 1);
    }

    this.hill = new Int16Array(cols).fill(Q);
    for (let x = X0 - 8; x < cols; x++) {
      const u = clamp((x - X0 + 8) / (cols - X0 + 8));
      this.hill[x] = Math.round(clamp(Q - rows * (0.05 + 0.47 * Math.pow(u, 0.75)) - fbm(x * 0.05, 2, 3, 8) * rows * 0.06, rows * 0.08, Q));
    }

    // Terraces of houses climbing the hill; each tier sits a little higher.
    this.houses = [];
    for (let k = 0; k < 12; k++) {
      const base = Q - 1 - k * 5;
      let x = X0 + irange(r, 0, 4) - (k === 0 ? 2 : 0);
      while (x < cols) {
        const w = irange(r, 7, 12);
        let top = 0;
        for (let i = x; i < Math.min(cols, x + w); i++) top = Math.max(top, this.hill[i]);
        const h = irange(r, 4, 6);
        if (top <= base - h + 2 && (k === 0 || r() > 0.12)) {
          this.houses.push({
            x, w, h, base,
            wall: pick(r, WALLS),
            roof: pick(r, ROOFS),
            gable: r() < 0.65,
            shop: k === 0,
            awning: pick(r, AWNINGS),
            chimney: r() < 0.45 ? irange(r, 1, w - 2) : -1,
            seed: irange(r, 1, 1e5),
          });
        }
        x += w + (r() < 0.25 ? irange(r, 1, 3) : 0);
      }
    }
    // Church near the crest, cypresses scattered above the roofs.
    let cx = Math.round(cols * 0.8);
    for (let x = Math.round(cols * 0.7); x < cols * 0.9; x++) if (this.hill[x] < this.hill[cx]) cx = x;
    let cb = 0;
    for (let x = cx - 6; x <= cx + 6; x++) cb = Math.max(cb, this.hill[Math.max(0, Math.min(cols - 1, x))]);
    this.church = { x: cx - 6, base: cb + 1 };
    this.houses = this.houses.filter((h) => h.x + h.w < cx - 7 || h.x > cx + 8 || h.base > cb + 6);
    this.cypress = [];
    for (let x = X0; x < cols; x += irange(r, 4, 11)) {
      if (Math.abs(x - cx) < 9) continue;
      this.cypress.push({ x, base: this.hill[x] + 1, h: irange(r, 4, 8), ph: r() * 6 });
    }

    this.lamps = [];
    for (let x = Math.round(cols * 0.12); x < cols - 2; x += 16) this.lamps.push(x);
    this.boats = [];
    let bx = Math.round(cols * 0.16);
    while (bx < cols - 10) {
      const lines = pick(r, [FISHING, SLOOP, SKIFF, FISHING, SLOOP]);
      const flip = r() < 0.5;
      this.boats.push({ x: bx, lines: flip ? mirror(lines) : lines, hull: pick(r, HULLS), ph: r() * 6.28, light: r() < 0.5, row: this.boats.length % 3 });
      bx += Math.round(lines[0].length * 0.7) + irange(r, 2, 10);
    }
    this.boats.sort((a, b) => a.row - b.row);
    this.sail = { x: cols * 0.05, y: H + Math.round((Q - H) * 0.45) };
    this.surfaces = [[Math.round(cols * 0.06), cols - 1, Q - 1]];
  }

  stops(env: Env): Array<[number, RGB]> {
    this.night = clamp((env.pal.lights - 0.45) / 0.45);
    this.skyInk = 0.3 + 0.7 * this.night;
    this.stopsNow = super.stops(env).map(([o, c]) => [o, mix(c, INK, this.night * 0.7)]);
    return this.stopsNow;
  }

  fogBias(y: number): number {
    const d = (y - this.Q) / (this.rows * 0.14);
    return 0.3 + 0.7 * Math.exp(-d * d);
  }

  draw(g: Grid, env: Env): void {
    if (!this.stopsNow.length) this.stops(env);
    const { t, pal, w } = env;
    const { rows, Q } = this;
    this.drawSea(g, env);
    this.drawHill(g, env);
    for (let i = this.houses.length - 1; i >= 0; i--) {
      const h = this.houses[i];
      if (h.base < Q - 1) this.drawHouse(g, env, h);
    }
    this.drawChurch(g, env);
    for (const h of this.houses) if (h.base >= Q - 1) this.drawHouse(g, env, h);
    this.drawQuay(g, env);

    const water = mix(mix(pal.waterBg, [16, 52, 66], 0.35), [3, 7, 14], this.night * 0.7);
    drawReflection(g, {
      axis: Q + 2,
      y1: rows,
      t,
      amp: 0.45 + Math.abs(w.wind) * 2 + w.rain + w.storm * 1.4,
      tint: water,
      stops: this.stopsNow,
      sheen: mix(mix(pal.skyBottom, WHITE, 0.35), [80, 100, 130], this.night * 0.6),
      seed: 29,
    });
    // Lamp light runs down the water in broken streaks.
    const L = clamp((pal.lights - 0.25) * 1.6);
    if (L > 0) {
      for (const lx of this.lamps) {
        for (let y = Q + 2; y < Math.min(rows, Q + 16); y++) {
          const f = (1 - (y - Q - 2) / 14) * L;
          const jx = lx + Math.round((noise2(lx, y * 0.8 - t * 1.4, 7) - 0.5) * (2 + (y - Q) * 0.25));
          if (hash2(jx, y, Math.floor(t * 4)) < 0.75) g.set(jx, y, y % 2 ? '=' : '-', mixPack([110, 80, 50], [255, 214, 140], f));
          g.addGlow(jx, y, pal.light, 0.1 * f);
        }
      }
    }
    this.drawBoats(g, env);
  }

  private drawSea(g: Grid, env: Env): void {
    const { t, pal, w } = env;
    const { cols, Q, horizonRow: H } = this;
    const night = this.night;
    // Distant island, hazy blue.
    const iC = mix(mix(pal.far, pal.skyBottom, 0.45), [8, 10, 20], night * 0.8);
    const iBg = pack(mix(iC, pal.skyBottom, 0.15));
    for (let x = 0; x < cols; x++) {
      const top = this.island[x];
      if (top >= H) continue;
      const l = x > 0 ? this.island[x - 1] : top;
      const r = x < cols - 1 ? this.island[x + 1] : top;
      for (let y = top; y < H; y++) {
        if (y === top) g.put(x, y, ridgeChar(l, top, r), mixPack(iC, WHITE, 0.15), iBg);
        else if (lit(x, y)) g.put(x, y, '.', mixPack(iC, [255, 210, 140], pal.lights), iBg);
        else g.blank(x, y, iBg);
      }
    }
    function lit(x: number, y: number): boolean {
      return pal.lights > 0.4 && y > H - 3 && hash2(x, y, 5) < 0.08;
    }
    // Open sea beyond the breakwater.
    const deep = mix(mix(pal.waterBg, pal.skyBottom, 0.3), [4, 8, 16], night * 0.6);
    const crest = mix(mix(pal.water, WHITE, 0.25), [60, 80, 110], night * 0.5);
    const rough = 0.6 + Math.abs(w.wind) + w.storm;
    for (let y = H; y < Q; y++) {
      const depth = (y - H) / Math.max(1, Q - H);
      const bg = pack(mix(mix(pal.skyBottom, deep, 0.5 + 0.5 * depth), deep, 0.15));
      for (let x = 0; x < cols; x++) {
        const n = noise2(x * (0.25 - depth * 0.12) + t * 0.3 * rough, y * 1.3 - t * 0.2, 4);
        const c = n > 0.74 ? '~' : n > 0.66 ? '-' : n > 0.62 ? '.' : '';
        if (c) g.put(x, y, c, mixPack(deep, crest, 0.4 + n * 0.6), bg);
        else g.blank(x, y, bg);
      }
    }
    const body = env.sun.visible ? env.sun : env.moon.visible ? env.moon : null;
    if (body) {
      const c = body === env.sun ? pal.sun : pal.moon;
      const k = clamp(1 - w.cloud * 0.8 - w.fog * 0.6 - w.rain * 0.6) * (body === env.sun ? 0.85 : 0.3 + env.time.moon.illumination * 0.6);
      for (let y = H + 1; y < Q && k > 0.05; y++) {
        const spread = 1 + ((y - H) / (Q - H)) * 6;
        for (let dx = -Math.ceil(spread); dx <= spread; dx++) {
          const x = Math.round(body.x) + dx;
          const n = noise2(x * 0.7, y * 1.4 - t * 2.4, 13);
          if (n < 0.45 + (Math.abs(dx) / spread) * 0.4) continue;
          g.set(x, y, n > 0.75 ? '=' : '~', mixPack(pal.water, mix(c, WHITE, 0.3), k));
          g.addGlow(x, y, c, 0.08 * k);
        }
      }
    }
    // A sailboat tacking slowly across the bay.
    this.sail.x += env.dt * (0.7 + Math.abs(w.wind));
    if (this.sail.x > this.townX0 + 4) this.sail.x = -6;
    const sc = mix([236, 232, 220], [60, 64, 84], night * 0.8);
    g.sprite(Math.round(this.sail.x), this.sail.y - 2, SAIL_FAR, pack(sc));
    if (pal.lights > 0.5) g.addGlow(Math.round(this.sail.x) + 1, this.sail.y - 2, [255, 200, 120], 0.3);
  }

  private drawHill(g: Grid, env: Env): void {
    const { t, pal, w } = env;
    const { cols, Q } = this;
    const night = this.night;
    const season = seasonOf(env.month);
    const grassBase: RGB = season === 'summer' ? [150, 146, 84] : season === 'winter' ? [104, 116, 96] : [104, 136, 74];
    const grass = mix(mix(grassBase, pal.mid, 0.3), [8, 12, 14], night * 0.9);
    const bgP = pack(mix(grass, [0, 0, 0], 0.3));
    const tex = pack(mix(grass, WHITE, 0.15));
    for (let x = 0; x < cols; x++) {
      const top = this.hill[x];
      if (top >= Q) continue;
      const l = x > 0 ? this.hill[x - 1] : top;
      const r = x < cols - 1 ? this.hill[x + 1] : top;
      for (let y = top; y < Q; y++) {
        const h = hash2(x, y, 51);
        if (y === top) g.put(x, y, ridgeChar(l, top, r), tex, bgP);
        else if (h < 0.12) g.put(x, y, h < 0.04 ? '*' : h < 0.08 ? '"' : ',', tex, bgP);
        else g.blank(x, y, bgP);
      }
    }
    // Stone stairway zig-zagging up through the town.
    const step = pack(mix(mix([200, 190, 170], pal.mid, 0.3), [30, 30, 36], night * 0.85));
    let sx = this.townX0 + Math.round((cols - this.townX0) * 0.35);
    for (let y = Q - 1; y > this.hill[sx] + 1; y--) {
      const dir = Math.floor((Q - y) / 5) % 2 ? 1 : -1;
      sx += dir;
      g.set(sx, y, dir > 0 ? '/' : '\\', step);
    }
    // Cypresses swaying on the slope.
    const cy = mix(mix([34, 62, 40], pal.near, 0.3), [2, 4, 6], night);
    const cyE = pack(mix(cy, [80, 120, 80], 0.45 * (1 - night)));
    for (const c of this.cypress) {
      const s = Math.sin(t * 0.8 + c.ph) * (0.2 + Math.abs(w.wind) * 0.8);
      for (let k = 0; k < c.h; k++) {
        const y = c.base - 1 - k;
        const bend = Math.round(s * (k / c.h));
        const half = k === c.h - 1 ? 0 : 1;
        if (half === 0) g.put(c.x + bend, y, '^', cyE, pack(cy));
        else {
          g.put(c.x - 1 + bend, y, '(', cyE, pack(cy));
          g.put(c.x + bend, y, '%', cyE, pack(cy));
          g.put(c.x + 1 + bend, y, ')', cyE, pack(cy));
        }
      }
    }
  }

  private drawHouse(g: Grid, env: Env, h: House): void {
    const { pal, t } = env;
    const night = this.night;
    const day = pal.daylight;
    const L = pal.lights;
    const season = seasonOf(env.month);
    const shade = (c: RGB): RGB => mix(mix(c, pal.mid, 0.25 - 0.15 * day), [10, 12, 22], night * 0.82);
    const wall = shade(h.wall);
    const wallP = pack(wall);
    const side = pack(mix(wall, [0, 0, 0], 0.3));
    const roof = pack(shade(h.roof));
    const roofE = pack(mix(shade(h.roof), WHITE, 0.25));
    const y0 = h.base - h.h + 1;
    // Roof.
    if (h.gable) {
      g.put(h.x, y0, '/', roofE, roof);
      for (let x = h.x + 1; x < h.x + h.w - 1; x++) g.put(x, y0, '=', roofE, roof);
      g.put(h.x + h.w - 1, y0, '\\', roofE, roof);
    } else for (let x = h.x; x < h.x + h.w; x++) g.put(x, y0, '_', roofE, side);
    if (h.chimney > 0) g.put(h.x + h.chimney, y0 - 1, 'n', roof, roof);
    // Walls, with a shaded east side for depth.
    const glassC = mix([60, 80, 100], pal.skyBottom, 0.35);
    const shutter = pack(mix(mix([60, 110, 90], h.wall, 0.2), [10, 14, 20], night * 0.8));
    const lampC: RGB = [255, 206, 130];
    for (let y = y0 + 1; y <= h.base; y++) {
      const ly = y - y0;
      for (let x = h.x; x < h.x + h.w; x++) {
        const lx = x - h.x;
        const edge = lx === h.w - 1;
        g.blank(x, y, edge ? side : wallP);
        const isWin = lx % 3 === 2 && lx < h.w - 2 && (ly % 2 === 1 || h.h <= 4) && !(h.shop && y === h.base);
        if (isWin) {
          const lit = L > 0.05 && windowLit(x, y, h.seed, t, L * 0.65);
          const c = lit ? mix([60, 40, 20], lampC, 0.6 + 0.4 * hash2(x, y, h.seed)) : glassC;
          g.put(x, y, lit ? '+' : '#', pack(mix(c, [0, 0, 0], 0.4)), pack(c));
          g.set(x - 1, y, '|', shutter);
          if (lit) g.addGlow(x, y, lampC, 0.12);
          // Geraniums in the window box.
          if ((season === 'spring' || season === 'summer') && hash2(x, y, h.seed + 3) < 0.45 && y + 1 <= h.base)
            g.set(x, y + 1, '*', pack(mix([228, 60, 70], [30, 10, 14], night * 0.8)));
        }
      }
    }
    // Waterfront shops: a door and a striped awning.
    if (h.shop) {
      const ay = h.base - 1;
      for (let x = h.x; x < h.x + h.w - 1; x++) {
        const stripe = (x - h.x) % 2 === 0;
        const c = shade(stripe ? h.awning : [240, 236, 228]);
        g.put(x, ay, '\\', pack(mix(c, [0, 0, 0], 0.3)), pack(c));
      }
      const dx = h.x + Math.floor(h.w / 2) - 1;
      const lit = L > 0.3 && hash2(h.seed, 1) < 0.7;
      const door = lit ? mix([90, 60, 30], lampC, 0.7) : mix([90, 60, 40], [10, 10, 14], night);
      g.put(dx, h.base, '[', pack(mix(door, [0, 0, 0], 0.5)), pack(door));
      g.put(dx + 1, h.base, ']', pack(mix(door, [0, 0, 0], 0.5)), pack(door));
      if (lit) g.glowAt(dx + 1, h.base, 4, 2, lampC, 0.25);
    }
  }

  private drawChurch(g: Grid, env: Env): void {
    const { pal, t } = env;
    const { x, base } = this.church;
    const night = this.night;
    const stone = mix(mix([238, 232, 216], pal.mid, 0.2), [14, 16, 26], night * 0.82);
    const sP = pack(stone);
    const sE = pack(mix(stone, [0, 0, 0], 0.35));
    const roof = pack(mix([150, 70, 50], [16, 12, 18], night * 0.82));
    // Nave.
    for (let y = base - 4; y <= base; y++) for (let k = 0; k < 13; k++) g.blank(x + k, y, k === 12 ? sE : sP);
    g.text(x, base - 5, '/===========\\', pack(mix(stone, WHITE, 0.2)), roof);
    for (const k of [3, 6, 9]) g.put(x + k, base - 2, 'n', pack(mix([60, 80, 120], [255, 200, 120], clamp((pal.lights - 0.3) * 2))), sP);
    // Bell tower with a slowly swinging bell.
    const tx = x + 1;
    const top = base - 13;
    for (let y = top; y <= base - 5; y++) for (let k = 0; k < 5; k++) g.blank(tx + k, y, k === 4 ? sE : sP);
    g.text(tx, top - 1, '/^^^\\', pack(mix(stone, WHITE, 0.2)), roof);
    g.set(tx + 2, top - 2, '+', pack(mix([200, 170, 80], [60, 60, 70], night * 0.6)));
    g.text(tx + 1, top + 1, '( )', sE, sP);
    const swing = Math.sin(t * 0.6) > 0.6 ? 'd' : Math.sin(t * 0.6) < -0.6 ? 'b' : 'o';
    g.put(tx + 2, top + 1, swing, pack(mix([200, 160, 60], [50, 40, 30], night * 0.7)), sP);
    // Clock face.
    const L = clamp((pal.lights - 0.3) * 2);
    g.put(tx + 2, top + 4, '@', pack(mix([60, 60, 70], [255, 230, 170], L)), sP);
    if (L > 0) g.glowAt(tx + 2, top + 4, 3, 2, [255, 220, 150], 0.3 * L);
  }

  private drawQuay(g: Grid, env: Env): void {
    const { pal, t } = env;
    const { cols, rows, Q } = this;
    const night = this.night;
    const stone = mix(mix([170, 160, 146], pal.mid, 0.25), [18, 18, 26], night * 0.82);
    const top = pack(mix(stone, WHITE, 0.2));
    const sBg = pack(stone);
    const dBg = pack(mix(stone, [0, 0, 0], 0.25));
    const x0 = Math.round(cols * 0.06);
    for (let x = x0; x < cols; x++) {
      g.put(x, Q, x % 4 === 0 ? '|' : '_', top, sBg);
      g.put(x, Q + 1, (x + 2) % 4 === 0 ? '|' : '_', top, dBg);
    }
    // Breakwater rocks below the far end.
    for (let x = x0 - 3; x < x0 + 2; x++) g.put(x, Q + 1, 'n', top, dBg);
    // Bollards, mooring rings and lamp posts.
    const iron = pack(mix([40, 44, 50], [10, 10, 14], night));
    for (let x = x0 + 4; x < cols; x += 9) g.set(x, Q - 1, 'n', iron);
    const L = clamp((pal.lights - 0.25) * 1.6);
    const lampC: RGB = [255, 214, 140];
    for (const lx of this.lamps) {
      for (let y = Q - 4; y < Q; y++) g.set(lx, y, '|', iron);
      g.set(lx, Q - 6, 'n', iron);
      g.put(lx, Q - 5, 'o', L > 0 ? packRGB(255, 236, 190) : pack(mix([120, 120, 110], [30, 30, 34], night)), L > 0 ? mixPack([40, 30, 20], lampC, L) : iron);
      if (L > 0) {
        g.glowAt(lx, Q - 5, 7, 4, lampC, 0.55 * L);
        g.backAt(lx, Q - 1, 6, 2, lampC, 0.12 * L);
      }
    }
    // Festoon lights strung between the posts.
    if (L > 0.05) {
      for (let i = 0; i + 1 < this.lamps.length; i++) {
        const a = this.lamps[i];
        const b = this.lamps[i + 1];
        for (let x = a + 1; x < b; x++) {
          const u = (x - a) / (b - a);
          const y = Q - 6 + Math.round(2.4 * 4 * u * (1 - u));
          if ((x - a) % 2 === 0) {
            const c = BULBS[(x >> 1) % BULBS.length];
            const tw = 0.85 + 0.15 * Math.sin(t * 2 + x);
            g.set(x, y, '*', mixPack([60, 50, 40], c, L * tw));
            g.addGlow(x, y, c, 0.18 * L * tw);
          } else g.set(x, y, '-', pack(mix([60, 60, 60], [20, 20, 24], night)));
        }
      }
    }
    // Lighthouse at the end of the breakwater, beam sweeping the bay.
    const lx = x0 + 1;
    const th = Math.max(6, Math.round(rows * 0.1));
    for (let k = 0; k < th; k++) {
      const band = Math.floor(k / Math.max(1, th / 4)) % 2 === 0;
      const c = mix(band ? [232, 232, 224] : [44, 130, 90], [20, 22, 30], night * 0.7);
      for (let dx = -1; dx <= 1; dx++) g.blank(lx + dx, Q - 1 - k, pack(dx === 1 ? mix(c, [0, 0, 0], 0.3) : c));
    }
    const ly = Q - th - 1;
    g.text(lx - 1, ly - 1, '/^\\', pack(mix([60, 60, 64], [20, 20, 24], night)));
    if (L > 0) {
      g.put(lx, ly, '@', packRGB(255, 244, 200), mixPack([60, 50, 30], lampC, L));
      g.glowAt(lx, ly, 6, 4, lampC, 0.7 * L);
      const ang = t * 0.8;
      const reach = Math.cos(ang) * cols * 0.4;
      const steps = Math.abs(Math.round(reach));
      for (let s = 1; s < steps; s++) {
        const x = lx + Math.sign(reach) * s;
        const k = (1 - s / steps) * L * (0.4 + 0.6 * Math.abs(Math.cos(ang)));
        g.paintBack(x, ly, lampC, 0.3 * k);
        g.paintBack(x, ly - 1, lampC, 0.12 * k);
        g.paintBack(x, ly + 1, lampC, 0.12 * k);
      }
    } else g.put(lx, ly, 'o', pack([120, 120, 110]), pack([40, 40, 40]));
  }

  private drawBoats(g: Grid, env: Env): void {
    const { pal, t, w } = env;
    const { Q, rows } = this;
    const night = this.night;
    const rock = 0.5 + Math.abs(w.wind) * 1.5 + w.storm;
    const L = clamp((pal.lights - 0.3) * 1.6);
    const lamp: RGB = [255, 210, 140];
    for (const b of this.boats) {
      const roll = Math.sin(t * 0.9 + b.ph) * rock;
      const dx = Math.round(Math.sin(t * 0.3 + b.ph) * 0.7);
      const hull = mix(mix(b.hull, pal.near, 0.25 - 0.15 * pal.daylight), [10, 12, 20], night * 0.8);
      const trim = mix(hull, WHITE, 0.45);
      const wood = mix([150, 110, 70], [20, 18, 18], night * 0.8);
      const lines = b.lines;
      const n = lines.length;
      const bottom = Math.min(rows - 3, Q + (n > 3 ? 7 : 8) + b.row * 4);
      const y0 = bottom - n + 1;
      const sailboat = lines[0].includes('\\') || lines[0].includes('/');
      const mastC = roll > 0.6 ? '/' : roll < -0.6 ? '\\' : '|';
      const water = mix(mix(pal.waterBg, [16, 52, 66], 0.35), [3, 7, 14], night * 0.7);
      const canvas = mix([240, 236, 226], [50, 54, 70], night * 0.8);
      const cabinBg = pack(mix(trim, [0, 0, 0], 0.15));
      const sailBg = pack(mix(canvas, [0, 0, 0], 0.12));
      for (let ly = 0; ly < n; ly++) {
        const line = lines[ly];
        const hullRow = n <= 2 || ly >= n - 2;
        // Sails and cabins are solid between their outlines.
        const filled = !hullRow && (sailboat || ly >= 2);
        const fillBg = sailboat ? sailBg : cabinBg;
        const first = line.search(/\S/);
        const last = line.length - 1 - line.split('').reverse().join('').search(/\S/);
        for (let lx = 0; lx < line.length; lx++) {
          let c = line[lx];
          if (c === ' ') {
            if (filled && lx > first && lx < last) g.blank(b.x + dx + lx, y0 + ly, fillBg);
            continue;
          }
          if (c === '|' && ly < 2 && !hullRow) c = mastC;
          const x = b.x + dx + lx;
          let col: RGB;
          if (hullRow) col = trim;
          else if (c === '[' || c === ']') col = L > 0 && b.light ? lamp : mix(trim, [40, 60, 80], 0.5);
          else if (sailboat && line[lx] !== '|') col = canvas;
          else col = wood;
          if (hullRow) g.put(x, y0 + ly, c, pack(col), pack(hull));
          else if (filled && c !== '|') g.put(x, y0 + ly, c, pack(mix(col, [0, 0, 0], 0.35)), fillBg);
          else g.set(x, y0 + ly, c, pack(mix(col, WHITE, 0.2)));
          // Upside-down copy of the hull in the water below.
          const ry = bottom + (n - ly);
          if (hullRow && ry < rows) {
            const rx = x + Math.round((noise2(x * 0.3, ry * 0.9 - t, 5) - 0.5) * 2);
            g.put(rx, ry, flipGlyph(c.charCodeAt(0)), mixPack(col, water, 0.55), mixPack(hull, water, 0.6));
          }
        }
      }
      if (L > 0 && b.light) g.glowAt(b.x + dx + Math.floor(lines[0].length / 2), y0 + n - 3, 4, 2, lamp, 0.3 * L);
    }
  }
}
