// Everything Sweep Stakes draws on a canvas: the player's own board, rivals' small boards (as
// progress only), and the tiles the home screen's backdrop shares. Tiles are pre-drawn once per
// cell size into small sprite canvases, so a frame is a few hundred drawImage calls and no
// allocation per cell. Everything is drawn in device pixels, on whole-pixel cells, so it stays crisp.
import { hexToRgb, mix, rgba, shade } from "@warrick/kit/client/color";
import { mulberry32, shuffle } from "@warrick/kit/shared/rng";
import { BOOM, COVERED, FLAG, RUBBLE } from "../shared/protocol";
import { FX_MS, mySeat, type RoundModel, type SeatModel } from "./model";

// ------------------------------------------------------------------ palette

/** The brand's warm amber. */
export const AMBER = "#ffb53d";
/** A freeze's pale blue. */
export const ICE = "#bfe6ff";
export const BG = "#0b0d17";

/**
 * The numbers' colours, 1 to 8: our own order, each a clearly different lightness as well as hue,
 * so the glyph and its brightness carry it even where the hue doesn't.
 */
export const NUMBER_COLORS = ["", "#a5e05a", "#6cc8ff", "#ffb53d", "#ff6b9a", "#c08cff", "#fff0b3", "#ff5533", "#ffffff"];

const TURF = "#4c7a35";
const TURF_HI = "#79a94f";
const TURF_LO = "#2c4a22";
const BLADE = "#93c95c";
const BLADE_DARK = "#3b6529";
const EARTH = "#2b2019";
const EARTH_LO = "#1a130e";
const EARTH_SPECK = "#3b2c21";
const DUG = "#3f2e21";
const CLOD = "#5d4532";
const RUBBLE_BASE = "#6b5c4b";
const RUBBLE_HI = "#8a7864";
const RUBBLE_LO = "#40352a";
const CRACK = "#251d16";
const PEBBLE = "#b0a593";
const POLE = "#9a6834";
const POLE_DARK = "#5e3d1d";
const SCORCH = "#1a1110";
const BURR_CORE = "#3d2233";
const BURR_SPIKE = "#6b3a52";
const BURR_TIP = "#c25d7c";
const FOG_LIGHT = "#cdd3df";
const FOG_DARK = "#7c8498";
const FRAME = "#2a3152";

// ------------------------------------------------------------------ digits

/** Our own chunky 5 × 7 digits, 1 to 8. */
const GLYPHS: string[][] = [
  [],
  ["..#..", ".##..", "#.#..", "..#..", "..#..", "..#..", "#####"],
  [".###.", "#...#", "....#", "..##.", ".#...", "#....", "#####"],
  ["####.", "....#", "....#", ".###.", "....#", "....#", "####."],
  ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
  ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
  ["..##.", ".#...", "#....", "####.", "#...#", "#...#", ".###."],
  ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
  [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
];

// ------------------------------------------------------------------ sprites

type Paint = (g: CanvasRenderingContext2D, S: number, U: number) => void;

function sprite(S: number, paint: Paint): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const g = c.getContext("2d")!;
  paint(g, S, unit(S));
  return c;
}

/** The art's pixel, in device pixels, for a cell of S device pixels. */
const unit = (S: number): number => Math.max(1, Math.round(S / 14));

/** A filled pixel-art disc. */
function disc(g: CanvasRenderingContext2D, cx: number, cy: number, r: number, U: number): void {
  for (let dy = -r; dy < r; dy += U) {
    const yy = dy + U / 2;
    const half = Math.floor(Math.sqrt(Math.max(0, r * r - yy * yy)) / U) * U;
    if (half > 0) g.fillRect(cx - half, cy + dy, half * 2, U);
  }
}

function burr(g: CanvasRenderingContext2D, S: number, U: number): void {
  const cx = Math.round(S / 2);
  const cy = Math.round(S / 2);
  const len = Math.round(S * 0.4);
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [0.7, 0.7],
    [-0.7, 0.7],
    [0.7, -0.7],
    [-0.7, -0.7],
  ];
  for (const [dx, dy] of dirs) {
    for (let k = 0; k <= len; k += U) {
      g.fillStyle = k > len - 2 * U ? BURR_TIP : BURR_SPIKE;
      g.fillRect(Math.round(cx + dx * k - U / 2), Math.round(cy + dy * k - U / 2), U, U);
    }
  }
  g.fillStyle = BURR_CORE;
  disc(g, cx, cy, Math.max(2 * U, Math.round(S * 0.22)), U);
  g.fillStyle = BURR_SPIKE;
  disc(g, cx, cy, Math.max(U, Math.round(S * 0.14)), U);
  g.fillStyle = "#e3a4b8";
  g.fillRect(cx - Math.round(S * 0.1), cy - Math.round(S * 0.1), U, U);
}

function earth(g: CanvasRenderingContext2D, S: number, U: number, rng: () => number, base = EARTH): void {
  g.fillStyle = base;
  g.fillRect(0, 0, S, S);
  g.fillStyle = EARTH_LO;
  g.fillRect(0, 0, S, U);
  g.fillRect(0, 0, U, S);
  g.fillStyle = EARTH_SPECK;
  for (let i = 0; i < 3; i++) g.fillRect(U * 2 + Math.floor(rng() * (S - 4 * U)), U * 2 + Math.floor(rng() * (S - 4 * U)), U, U);
}

/** Every tile for one cell size. Built once per size and kept. */
export class Sprites {
  readonly U: number;
  readonly turf: HTMLCanvasElement[] = [];
  readonly earth: HTMLCanvasElement[] = [];
  readonly rubble: HTMLCanvasElement[] = [];
  readonly digits: HTMLCanvasElement[] = [];
  readonly dug: HTMLCanvasElement;
  readonly pressed: HTMLCanvasElement;
  readonly scorch: HTMLCanvasElement;
  readonly burr: HTMLCanvasElement;
  readonly cross: HTMLCanvasElement;
  private flags = new Map<string, HTMLCanvasElement>();

  constructor(readonly S: number) {
    this.U = unit(S);
    for (let v = 0; v < 4; v++) {
      this.turf.push(
        sprite(S, (g, S, U) => {
          const rng = mulberry32(101 + v * 31);
          g.fillStyle = TURF;
          g.fillRect(0, 0, S, S);
          g.fillStyle = TURF_HI;
          g.fillRect(0, 0, S, U);
          g.fillRect(0, 0, U, S);
          g.fillStyle = TURF_LO;
          g.fillRect(0, S - U, S, U);
          g.fillRect(S - U, 0, U, S);
          // Tufts: a lighter blade with a dark root.
          for (let i = 0; i < 3; i++) {
            const x = U * 2 + Math.floor(rng() * (S - 5 * U));
            const y = U * 3 + Math.floor(rng() * (S - 6 * U));
            g.fillStyle = BLADE;
            g.fillRect(x, y, U, U * 2);
            g.fillRect(x + U, y - U, U, U * 2);
            g.fillStyle = BLADE_DARK;
            g.fillRect(x, y + U * 2, U * 2, U);
          }
        }),
      );
      this.earth.push(sprite(S, (g, S, U) => earth(g, S, U, mulberry32(7 + v * 13))));
    }
    for (let v = 0; v < 2; v++) {
      this.rubble.push(
        sprite(S, (g, S, U) => {
          const rng = mulberry32(55 + v * 17);
          g.fillStyle = RUBBLE_BASE;
          g.fillRect(0, 0, S, S);
          g.fillStyle = RUBBLE_HI;
          g.fillRect(0, 0, S, U);
          g.fillRect(0, 0, U, S);
          g.fillStyle = RUBBLE_LO;
          g.fillRect(0, S - U, S, U);
          g.fillRect(S - U, 0, U, S);
          // A crack zig-zagging down from the top edge.
          g.fillStyle = CRACK;
          let x = Math.round(S * (0.3 + 0.3 * rng()));
          for (let y = 0; y < S * 0.75; y += U) {
            g.fillRect(x, y, U, U);
            if (rng() < 0.45) x += rng() < 0.5 ? -U : U;
          }
          const bx = x;
          for (let k = 0; k < S * 0.3; k += U) g.fillRect(bx + k, Math.round(S * 0.5) + Math.round(k / 2 / U) * U, U, U);
          // Pebbles, each with a shadow.
          for (let i = 0; i < 4; i++) {
            const px = U * 2 + Math.floor(rng() * (S - 5 * U));
            const py = U * 2 + Math.floor(rng() * (S - 5 * U));
            const ps = U * (i % 2 ? 2 : 1);
            g.fillStyle = RUBBLE_LO;
            g.fillRect(px + U, py + U, ps, ps);
            g.fillStyle = PEBBLE;
            g.fillRect(px, py, ps, ps);
          }
        }),
      );
    }
    this.dug = sprite(S, (g, S, U) => {
      earth(g, S, U, mulberry32(3), DUG);
      g.fillStyle = EARTH_LO;
      g.fillRect(0, 0, S, U * 2);
      g.fillRect(0, 0, U * 2, S);
      g.fillStyle = CLOD;
      const rng = mulberry32(9);
      for (let i = 0; i < 4; i++)
        g.fillRect(U * 3 + Math.floor(rng() * (S - 6 * U)), U * 3 + Math.floor(rng() * (S - 6 * U)), U * 2, U);
      g.fillStyle = TURF_LO;
      g.fillRect(S - U * 2, U * 2, U * 2, S - U * 2);
      g.fillRect(U * 2, S - U * 2, S - U * 2, U * 2);
    });
    this.pressed = sprite(S, (g, S, U) => {
      g.fillStyle = "#3b5a2c";
      g.fillRect(0, 0, S, S);
      g.fillStyle = TURF_LO;
      g.fillRect(0, 0, S, U * 2);
      g.fillRect(0, 0, U * 2, S);
    });
    this.scorch = sprite(S, (g, S, U) => {
      g.fillStyle = SCORCH;
      g.fillRect(0, 0, S, S);
      g.fillStyle = "#4a1a10";
      disc(g, Math.round(S / 2), Math.round(S / 2), Math.round(S * 0.46), U);
      g.fillStyle = "#2a1410";
      disc(g, Math.round(S / 2), Math.round(S / 2), Math.round(S * 0.36), U);
      const rng = mulberry32(77);
      for (let i = 0; i < 5; i++) {
        g.fillStyle = i % 2 ? "#ff7a2f" : AMBER;
        g.fillRect(U + Math.floor(rng() * (S - 3 * U)), U + Math.floor(rng() * (S - 3 * U)), U, U);
      }
      burr(g, S, U);
    });
    this.burr = sprite(S, burr);
    this.cross = sprite(S, (g, S, U) => {
      const w = Math.max(U, Math.round(S / 9));
      for (let k = Math.round(S * 0.15); k < S * 0.85; k += U) {
        g.fillStyle = "#1a0606";
        g.fillRect(k + U, k + U, w, w);
        g.fillRect(S - k - w + U, k + U, w, w);
        g.fillStyle = "#ff3b3b";
        g.fillRect(k, k, w, w);
        g.fillRect(S - k - w, k, w, w);
      }
    });
    this.digits.push(this.dug);
    for (let n = 1; n <= 8; n++) {
      this.digits.push(
        sprite(S, (g, S) => {
          const p = Math.max(1, Math.floor((S * 0.62) / 7));
          const gw = 5 * p;
          const gh = 7 * p;
          const ox = Math.round((S - gw) / 2);
          const oy = Math.round((S - gh) / 2);
          // Bold: each pixel is drawn a little wider than the grid, with a dark shadow beneath.
          const bold = Math.max(1, Math.round(p / 2));
          const sh = Math.max(1, Math.round(p / 2));
          const rows = GLYPHS[n];
          for (const [color, dx, dy] of [
            ["#0d0805", sh, sh],
            [NUMBER_COLORS[n], 0, 0],
          ] as const) {
            g.fillStyle = color;
            for (let y = 0; y < 7; y++) {
              for (let x = 0; x < 5; x++) if (rows[y][x] === "#") g.fillRect(ox + x * p + dx, oy + y * p + dy, p + bold, p);
            }
          }
        }),
      );
    }
  }

  /** A stake with a pennant in `color`, on a transparent tile, to draw over turf. */
  flag(color: string): HTMLCanvasElement {
    let f = this.flags.get(color);
    if (f) return f;
    f = sprite(this.S, (g, S, U) => {
      const pw = Math.max(U, Math.round(S / 11));
      const px = Math.round(S * 0.32);
      const top = Math.round(S * 0.14);
      const foot = Math.round(S * 0.82);
      // The mound of dug earth at its foot.
      g.fillStyle = "#3b2a1d";
      g.fillRect(px - pw * 2, foot, pw * 5, U * 2);
      g.fillStyle = POLE_DARK;
      g.fillRect(px + pw, top, Math.max(1, Math.round(pw / 2)), foot - top + U);
      g.fillStyle = POLE;
      g.fillRect(px, top, pw, foot - top + U);
      // A pennant: rows growing shorter towards its tip, the lower half a shade darker.
      const ph = Math.max(3 * U, Math.round(S * 0.36));
      const len = Math.round(S * 0.46);
      const mid = ph / 2;
      const lo = shade(color, -0.3);
      for (let y = 0; y < ph; y += U) {
        const l = Math.max(U, Math.round((len * (1 - Math.abs(y + U / 2 - mid) / mid)) / U) * U);
        g.fillStyle = y < mid ? color : lo;
        g.fillRect(px + pw, top + y, l, U);
      }
      g.fillStyle = "#fff";
      g.fillRect(px + pw, top, U, U);
    });
    this.flags.set(color, f);
    return f;
  }
}

const spriteCache = new Map<number, Sprites>();

/** The tiles for cells of S device pixels, built on first use. */
export function spritesFor(S: number): Sprites {
  let s = spriteCache.get(S);
  if (!s) {
    if (spriteCache.size > 12) spriteCache.clear();
    s = new Sprites(S);
    spriteCache.set(S, s);
  }
  return s;
}

/** A little magpie, wings up or down, centred on (x, y), `u` device pixels to its pixel. */
export function drawBird(g: CanvasRenderingContext2D, x: number, y: number, u: number, up: boolean): void {
  const px = (dx: number, dy: number, w: number, h: number, c: string) => {
    g.fillStyle = c;
    g.fillRect(Math.round(x + dx * u), Math.round(y + dy * u), w * u, h * u);
  };
  px(-3, -1, 5, 2, "#11131c"); // body
  px(-1, 0, 2, 1, "#f2f2f2"); // white belly
  px(2, -2, 2, 2, "#11131c"); // head
  px(4, -1, 1, 1, AMBER); // beak
  px(3, -2, 1, 1, "#fff"); // eye
  px(-6, -1, 3, 1, "#2a3a6a"); // tail, with its blue sheen
  if (up) {
    px(-2, -4, 2, 3, "#11131c");
    px(-1, -5, 2, 2, "#f2f2f2");
  } else {
    px(-2, 1, 2, 3, "#11131c");
    px(-1, 3, 2, 2, "#f2f2f2");
  }
}

// ------------------------------------------------------------------ the player's own board

/** Ms over which a cell of an "open" effect pops. */
const POP_MS = 100;
/**
 * A spread ripples out from where it was dug over at most this long, so its last cell is fully
 * shown POP_MS later (180 ms after the answer, however big the spread). One cell shows at once.
 */
const RIPPLE_MS = 80;

/** Draws the player's own board. */
export class BoardView {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  /** Cell and padding in device pixels. */
  private S = 20;
  private P = 4;
  private sp: Sprites | null = null;
  /** Per cell, reused every frame: when its pop starts (-1 for none), and whether it's held down. */
  private pop = new Float64Array(0);
  private held = new Uint8Array(0);
  private revealRef: number[] | null = null;
  private revealMask = new Uint8Array(0);
  /** Frost crystals round the board's edge: x, y, size, in device pixels. */
  private frost: number[] = [];

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
  }

  layout(w: number, h: number, maxW: number, maxH: number): number {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const padCss = 4;
    const s = Math.max(6, Math.min(44, Math.floor(Math.min((maxW - 2 * padCss) / w, (maxH - 2 * padCss) / h))));
    const S = Math.max(4, Math.round(s * dpr));
    const P = Math.max(2, Math.round(padCss * dpr));
    const W = w * S + 2 * P;
    const H = h * S + 2 * P;
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    this.canvas.style.width = `${W / dpr}px`;
    this.canvas.style.height = `${H / dpr}px`;
    this.canvas.style.imageRendering = "pixelated";
    if (w !== this.w || h !== this.h || S !== this.S || !this.sp) {
      this.w = w;
      this.h = h;
      this.S = S;
      this.P = P;
      this.sp = spritesFor(S);
      this.pop = new Float64Array(w * h).fill(-1);
      this.held = new Uint8Array(w * h);
      this.revealRef = null;
      this.buildFrost();
    }
    this.P = P;
    return s;
  }

  cellAt(clientX: number, clientY: number): number {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height || !this.w) return -1;
    const k = this.canvas.width / r.width;
    const x = Math.floor(((clientX - r.left) * k - this.P) / this.S);
    const y = Math.floor(((clientY - r.top) * (this.canvas.height / r.height) - this.P) / this.S);
    return x >= 0 && x < this.w && y >= 0 && y < this.h ? y * this.w + x : -1;
  }

  draw(m: RoundModel, now: number, t: number, o: { color: string; press: readonly number[]; flagMode: boolean }): void {
    const { ctx, canvas } = this;
    const b = m.mine;
    if (!this.sp || m.w !== this.w || m.h !== this.h) {
      // Not laid out for this board yet: fit it to the canvas as it stands.
      this.layout(m.w, m.h, (canvas.clientWidth || m.w * 24) + 8, (canvas.clientHeight || m.h * 24) + 8);
    }
    const sp = this.sp!;
    const { S, P, w, h } = this;
    const U = sp.U;
    const n = w * h;
    const BW = w * S;
    const BH = h * S;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = 1;
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Reveal: which cells had mines, once the round is over.
    const reveal = m.over ? m.reveal : null;
    if (reveal !== this.revealRef) {
      this.revealRef = reveal;
      this.revealMask = new Uint8Array(n);
      if (reveal) for (const c of reveal) if (c >= 0 && c < n) this.revealMask[c] = 1;
    }
    const mask = this.revealMask;

    // Effects: the shake, and when each opened cell pops.
    let shake = 0;
    let shakeX = 0;
    let shakeY = 0;
    const fx = b?.fx ?? [];
    for (const f of fx) {
      const age = t - f.t;
      if (age < 0 || age > FX_MS) continue;
      if (f.kind === "boom" && age < 300) shake = Math.max(shake, (1 - age / 300) * 3 * U);
      if (f.kind === "cave" && age < 350) shake = Math.max(shake, (1 - age / 350) * 2 * U);
      if (f.kind === "refused" && age < 200) shakeX += Math.round(Math.sin(age / 18) * 2 * U * (1 - age / 200));
      if (f.kind === "open" && f.cells.length > 1) {
        const first = f.cells[0];
        const fx0 = first % w;
        const fy0 = Math.floor(first / w);
        let maxd = 0;
        for (const c of f.cells) maxd = Math.max(maxd, Math.abs((c % w) - fx0), Math.abs(Math.floor(c / w) - fy0));
        const step = maxd ? Math.min(32, RIPPLE_MS / maxd) : 0;
        for (const c of f.cells) {
          if (c < 0 || c >= n) continue;
          const d = Math.max(Math.abs((c % w) - fx0), Math.abs(Math.floor(c / w) - fy0));
          this.pop[c] = f.t + d * step;
        }
      }
    }
    if (shake) {
      shakeX += Math.round(Math.sin(t / 23) * shake);
      shakeY += Math.round(Math.cos(t / 29) * shake);
    }
    for (const c of o.press) if (c >= 0 && c < n) this.held[c] = 1;

    ctx.save();
    ctx.translate(P + shakeX, P + shakeY);
    ctx.fillStyle = EARTH_LO;
    ctx.fillRect(0, 0, BW, BH);
    if (b) {
      const cells = b.cells;
      for (let c = 0; c < n; c++) {
        const x = (c % w) * S;
        const y = Math.floor(c / w) * S;
        const ch = cells[c] ?? COVERED;
        const v = (c * 7 + (c >> 2) * 3) & 3;
        if (ch >= "0" && ch <= "8") {
          const num = ch.charCodeAt(0) - 48;
          ctx.drawImage(sp.earth[v], x, y);
          if (num) ctx.drawImage(sp.digits[num], x, y);
          const p = this.pop[c];
          if (p >= 0) {
            const k = (t - p) / POP_MS;
            if (k < 0) ctx.drawImage(sp.turf[v], x, y);
            else if (k < 1) {
              // The turf lifts and shrinks away.
              const sz = Math.round(S * (1 - k));
              const off = Math.round((S - sz) / 2);
              ctx.globalAlpha = 1 - k * 0.6;
              ctx.drawImage(sp.turf[v], x + off, y + off - Math.round(k * S * 0.3), sz, sz);
              ctx.globalAlpha = 1;
            }
            this.pop[c] = -1;
          }
        } else if (b.pending.has(c)) {
          ctx.drawImage(sp.dug, x, y);
        } else if (ch === BOOM) {
          ctx.drawImage(sp.scorch, x, y);
        } else if (ch === RUBBLE) {
          ctx.drawImage(this.held[c] ? sp.dug : sp.rubble[v & 1], x, y);
        } else if (ch === FLAG) {
          ctx.drawImage(sp.turf[v], x, y);
          ctx.drawImage(sp.flag(o.color), x, y);
          if (reveal && !mask[c]) ctx.drawImage(sp.cross, x, y);
        } else if (reveal && mask[c]) {
          // A mine nobody found.
          ctx.drawImage(sp.earth[v], x, y);
          ctx.drawImage(sp.burr, x, y);
        } else {
          ctx.drawImage(this.held[c] ? sp.pressed : sp.turf[v], x, y);
        }
      }
    } else {
      for (let c = 0; c < n; c++) ctx.drawImage(sp.turf[(c * 7 + (c >> 2) * 3) & 3], (c % w) * S, Math.floor(c / w) * S);
    }
    for (const c of o.press) if (c >= 0 && c < n) this.held[c] = 0;

    if (b) this.drawFx(m, t);
    if (b) this.drawFogs(m, now, t);
    ctx.restore();

    // Whole-board states, over everything.
    const seat = mySeat(m);
    ctx.save();
    ctx.translate(P, P);
    ctx.beginPath();
    ctx.rect(0, 0, BW, BH);
    ctx.clip();
    if (seat && now < seat.fz && !m.over) this.drawIce(Math.min(1, (seat.fz - now) / 300), t);
    if (now < m.goAt) {
      // Dimmed a little before the go, but not so much the opening can't be studied.
      ctx.fillStyle = "rgb(5 6 12 / 0.28)";
      ctx.fillRect(0, 0, BW, BH);
    }
    if (seat && seat.place > 0) {
      ctx.fillStyle = "rgb(255 181 61 / 0.07)";
      ctx.fillRect(0, 0, BW, BH);
      const span = BW + BH;
      const pos = ((t / 1700) % 1.5) * span * 1.2 - span * 0.2;
      const bw = S * 2;
      ctx.fillStyle = "rgb(255 236 180 / 0.2)";
      ctx.beginPath();
      ctx.moveTo(pos, 0);
      ctx.lineTo(pos + bw, 0);
      ctx.lineTo(pos + bw - BH, BH);
      ctx.lineTo(pos - BH, BH);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // The frame: the player's colour in flag mode, amber once cleared, plain otherwise.
    const fw = Math.max(1, P - Math.max(1, Math.round(P / 4)));
    ctx.fillStyle = o.flagMode ? o.color : seat && seat.place > 0 ? AMBER : FRAME;
    const W = canvas.width;
    const H = canvas.height;
    ctx.fillRect(0, 0, W, fw);
    ctx.fillRect(0, H - fw, W, fw);
    ctx.fillRect(0, 0, fw, H);
    ctx.fillRect(W - fw, 0, fw, H);
    if (o.flagMode) {
      // Little pennants in the corners, so flag mode reads without colour too.
      const f = sp.flag(o.color);
      const k = Math.max(6, Math.round(S * 0.5));
      ctx.drawImage(f, 0, 0, k, k);
      ctx.drawImage(f, W - k, 0, k, k);
      ctx.drawImage(f, 0, H - k, k, k);
      ctx.drawImage(f, W - k, H - k, k, k);
    }
  }

  private drawFx(m: RoundModel, t: number): void {
    const { ctx, S, w } = this;
    const sp = this.sp!;
    const U = sp.U;
    for (const f of m.mine!.fx) {
      const age = t - f.t;
      if (age < 0 || age > FX_MS) continue;
      const a = age / FX_MS;
      if (f.kind === "boom") {
        for (const c of f.cells) {
          const cx = (c % w) * S + S / 2;
          const cy = Math.floor(c / w) * S + S / 2;
          if (age < 120) {
            ctx.fillStyle = `rgb(255 240 200 / ${1 - age / 120})`;
            ctx.fillRect(cx - S / 2, cy - S / 2, S, S);
          }
          // Sparks flying out, and a ring of heat.
          ctx.fillStyle = `rgb(255 140 50 / ${1 - a})`;
          for (let i = 0; i < 10; i++) {
            const ang = (i / 10) * Math.PI * 2 + c;
            const r = S * (0.4 + a * 1.4);
            ctx.fillRect(Math.round(cx + Math.cos(ang) * r), Math.round(cy + Math.sin(ang) * r), U * 2, U * 2);
          }
          ctx.strokeStyle = `rgb(255 90 40 / ${(1 - a) * 0.8})`;
          ctx.lineWidth = U * 2;
          ctx.strokeRect(cx - S * (0.5 + a), cy - S * (0.5 + a), S * (1 + 2 * a), S * (1 + 2 * a));
        }
      } else if (f.kind === "cave") {
        for (const c of f.cells) {
          const x = (c % w) * S;
          const y = Math.floor(c / w) * S;
          ctx.fillStyle = `rgb(140 120 96 / ${0.6 * (1 - a)})`;
          ctx.fillRect(x, y, S, S);
          ctx.fillStyle = `rgb(176 165 147 / ${1 - a})`;
          for (let i = 0; i < 3; i++) {
            const px = x + ((i * 5 + c * 3) % 7) * (S / 8) + U;
            const py = y + S * 0.1 + a * a * S * (0.9 + i * 0.2) - S * 0.3 * (1 - a) * (i % 2);
            ctx.fillRect(Math.round(px), Math.round(py), U * 2, U * 2);
          }
        }
      } else if (f.kind === "magpie") {
        const flag = sp.flag("#d8d8d8");
        for (const c of f.cells) {
          const x = (c % w) * S;
          const y = Math.floor(c / w) * S;
          ctx.globalAlpha = 1 - a;
          ctx.drawImage(flag, Math.round(x + a * S * 1.5), Math.round(y - a * S * 2));
          ctx.globalAlpha = 1;
        }
        if (f.cells.length) {
          const c = f.cells[0];
          const cx = (c % w) * S + S / 2;
          const cy = Math.floor(c / w) * S + S / 2;
          const bu = Math.max(1, Math.round(S / 9));
          drawBird(ctx, cx - S * 3 + a * S * 6, cy - a * S * 3, bu, Math.floor(t / 90) % 2 === 0);
        }
      } else if (f.kind === "refused") {
        for (const c of f.cells) {
          if (age > 300) continue;
          ctx.fillStyle = `rgb(255 60 60 / ${0.35 * (1 - age / 300)})`;
          ctx.fillRect((c % w) * S, Math.floor(c / w) * S, S, S);
        }
      }
    }
  }

  private drawFogs(m: RoundModel, now: number, t: number): void {
    const { ctx, S, w, h } = this;
    const b = m.mine!;
    // The newest fog rolls in from its left edge.
    let rollT = -1e9;
    for (const f of b.fx) if (f.kind === "fog") rollT = Math.max(rollT, f.t);
    const U = this.sp!.U;
    b.fogs.forEach((f, i) => {
      if (now >= f.until) return;
      const fade = Math.min(1, (f.until - now) / 500);
      const x0 = Math.max(0, f.x);
      const y0 = Math.max(0, f.y);
      const x1 = Math.min(w, f.x + f.w);
      const y1 = Math.min(h, f.y + f.h);
      if (x1 <= x0 || y1 <= y0) return;
      const roll = i === b.fogs.length - 1 ? Math.min(1, Math.max(0, (t - rollT) / 380)) : 1;
      const rx = x0 * S;
      const ry = y0 * S;
      const rw = Math.round((x1 - x0) * S * roll);
      const rh = (y1 - y0) * S;
      if (rw <= 0) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(rx, ry, rw, rh);
      ctx.clip();
      ctx.fillStyle = `rgb(150 158 178 / ${0.97 * fade})`;
      ctx.fillRect(rx, ry, rw, rh);
      // Drifting puffs, quantised to the art's pixel.
      const count = Math.min(48, Math.round((x1 - x0) * (y1 - y0) * 0.8) + 4);
      const span = (x1 - x0) * S + 3 * S;
      for (let k = 0; k < count; k++) {
        const speed = 0.012 + (k % 3) * 0.006;
        const px = rx - 1.5 * S + ((((k * 97 + t * speed) % span) + span) % span);
        const py = ry + ((k * 53) % Math.max(1, rh)) - S * 0.3;
        const sz = Math.round((S * (0.8 + (k % 4) * 0.3)) / U) * U;
        ctx.fillStyle = k % 2 ? rgba(FOG_LIGHT, 0.55 * fade) : rgba(FOG_DARK, 0.45 * fade);
        const qx = Math.round(px / U) * U;
        const qy = Math.round(py / U) * U;
        ctx.fillRect(qx, qy, sz, Math.round(sz / 2 / U) * U);
        ctx.fillRect(
          qx + Math.round(sz / 5 / U) * U,
          qy - Math.round(sz / 4 / U) * U,
          Math.round((sz * 3) / 5 / U) * U,
          Math.round(sz / 4 / U) * U,
        );
      }
      ctx.restore();
    });
  }

  private buildFrost(): void {
    const { S, w, h } = this;
    const U = unit(S);
    const BW = w * S;
    const BH = h * S;
    const rng = mulberry32(w * 31 + h);
    const out: number[] = [];
    const count = Math.round((w + h) * 5);
    for (let i = 0; i < count; i++) {
      const side = Math.floor(rng() * 4);
      const along = rng();
      // Deeper near the corners, thin in the middle of each side.
      const edge = Math.min(along, 1 - along);
      const depth = Math.floor(rng() ** 2 * S * (1.4 - edge * 1.6));
      const size = U * (1 + Math.floor(rng() * 3));
      let x = 0;
      let y = 0;
      if (side === 0) [x, y] = [along * BW, depth];
      else if (side === 1) [x, y] = [along * BW, BH - depth - size];
      else if (side === 2) [x, y] = [depth, along * BH];
      else [x, y] = [BW - depth - size, along * BH];
      out.push(Math.round(x / U) * U, Math.round(y / U) * U, size);
    }
    this.frost = out;
  }

  private drawIce(a: number, t: number): void {
    const { ctx, S, w, h } = this;
    const BW = w * S;
    const BH = h * S;
    ctx.fillStyle = `rgb(170 220 255 / ${0.24 * a})`;
    ctx.fillRect(0, 0, BW, BH);
    const U = this.sp!.U;
    ctx.fillStyle = `rgb(220 242 255 / ${0.85 * a})`;
    const f = this.frost;
    for (let i = 0; i < f.length; i += 3) ctx.fillRect(f[i], f[i + 1], f[i + 2], f[i + 2]);
    ctx.fillStyle = `rgb(191 230 255 / ${0.9 * a})`;
    ctx.fillRect(0, 0, BW, U);
    ctx.fillRect(0, BH - U, BW, U);
    ctx.fillRect(0, 0, U, BH);
    ctx.fillRect(BW - U, 0, U, BH);
    // A glint sliding along the ice.
    const g = ((t / 900) % 1) * (BW + BH);
    ctx.fillStyle = `rgb(255 255 255 / ${0.7 * a})`;
    if (g < BW) ctx.fillRect(Math.round(g), 0, S / 2, U * 2);
    else ctx.fillRect(BW - U * 2, Math.round(g - BW), U * 2, S / 2);
  }
}

// ------------------------------------------------------------------ rivals' small boards

const orders = new Map<string, Uint16Array>();

/**
 * Each tile's place in the fill order for a w × h small board: the same every time for a given
 * size, and nothing to do with any real cells. Patches grow out from a few fixed points, with
 * enough jitter that it reads as digging rather than a sweep.
 */
export function fillRank(w: number, h: number): Uint16Array {
  const key = `${w}x${h}`;
  let rank = orders.get(key);
  if (rank) return rank;
  const n = w * h;
  const rng = mulberry32(w * 7919 + h * 104729);
  const seeds = Array.from({ length: 4 }, () => [rng() * w, rng() * h]);
  const score = Array.from({ length: n }, (_, c) => {
    const x = c % w;
    const y = Math.floor(c / w);
    let d = Infinity;
    for (const [sx, sy] of seeds) d = Math.min(d, Math.hypot(x - sx, y - sy));
    return d + rng() * 3.5;
  });
  const idx = shuffle(
    rng,
    Array.from({ length: n }, (_, c) => c),
  ).sort((a, b) => score[a] - score[b]);
  rank = new Uint16Array(n);
  idx.forEach((c, i) => (rank![c] = i));
  orders.set(key, rank);
  return rank;
}

/** How long a small board flashes when trouble lands on it (ms). */
export const MINI_HIT_MS = 800;

export class MiniView {
  private ctx: CanvasRenderingContext2D;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
  }

  draw(seat: SeatModel, m: RoundModel, color: string, now: number, t: number): void {
    const { canvas, ctx } = this;
    const cw = canvas.clientWidth;
    const chh = canvas.clientHeight;
    if (!cw || !chh || !m.w || !m.h) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.round(cw * dpr);
    const H = Math.round(chh * dpr);
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, H);
    const n = m.w * m.h;
    const cs = Math.max(1, Math.floor(Math.min(W / m.w, H / m.h)));
    const bw = cs * m.w;
    const bh = cs * m.h;
    let ox = Math.floor((W - bw) / 2);
    let oy = Math.floor((H - bh) / 2);
    const hitAge = seat.hitKind ? t - seat.hitT : Infinity;
    const hit = hitAge >= 0 && hitAge < MINI_HIT_MS ? seat.hitKind : null;
    const ha = hit ? hitAge / MINI_HIT_MS : 1;
    if (hit === "cave") {
      ox += Math.round(Math.sin(hitAge / 25) * 2 * (1 - ha) * dpr);
      oy += Math.round(Math.cos(hitAge / 31) * (1 - ha) * dpr);
    }
    const rank = fillRank(m.w, m.h);
    const done = seat.place > 0;
    const filled = done ? n : Math.round((Math.min(seat.cl, m.safe) / Math.max(1, m.safe)) * n);
    const grey = seat.gone;
    const fill = grey ? "#5d6275" : color;
    const fillHi = grey ? "#7b8094" : shade(color, 0.35);
    const fillLo = grey ? "#3c4050" : shade(color, -0.35);
    const gap = cs >= 4 ? 1 : 0;
    const t1 = cs - gap;

    ctx.fillStyle = grey ? "#15171f" : "#141a12";
    ctx.fillRect(ox, oy, bw, bh);
    // Untouched ground, then cleared tiles in the rival's colour.
    ctx.fillStyle = grey ? "#262935" : "#2b4322";
    for (let c = 0; c < n; c++) if (rank[c] >= filled) ctx.fillRect(ox + (c % m.w) * cs, oy + Math.floor(c / m.w) * cs, t1, t1);
    ctx.fillStyle = fillLo;
    for (let c = 0; c < n; c++) if (rank[c] < filled) ctx.fillRect(ox + (c % m.w) * cs, oy + Math.floor(c / m.w) * cs, t1, t1);
    if (cs >= 3) {
      const hs = Math.max(1, Math.floor(cs / 3));
      ctx.fillStyle = fill;
      for (let c = 0; c < n; c++)
        if (rank[c] < filled) ctx.fillRect(ox + (c % m.w) * cs, oy + Math.floor(c / m.w) * cs, t1, t1 - hs);
      ctx.fillStyle = fillHi;
      for (let c = 0; c < n; c++) if (rank[c] < filled) ctx.fillRect(ox + (c % m.w) * cs, oy + Math.floor(c / m.w) * cs, t1, hs);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(ox, oy, bw, bh);
    ctx.clip();
    if (hit === "fog") {
      ctx.fillStyle = `rgb(170 176 194 / ${0.85 * (1 - ha)})`;
      ctx.fillRect(ox, oy, bw, bh);
      ctx.fillStyle = `rgb(215 220 232 / ${0.8 * (1 - ha)})`;
      for (let k = 0; k < 6; k++) {
        const px = ox + ((k * 37 + hitAge * 0.05 * dpr) % (bw + cs * 4)) - cs * 2;
        const py = oy + ((k * 29) % Math.max(1, bh));
        ctx.fillRect(Math.round(px), Math.round(py), cs * 3, cs * 2);
      }
    } else if (hit === "cave") {
      ctx.fillStyle = `rgb(120 96 70 / ${0.7 * (1 - ha)})`;
      const k = Math.max(2, Math.round(Math.min(m.w, m.h) / 3));
      ctx.fillRect(ox + Math.floor((m.w - k) / 2) * cs, oy + Math.floor((m.h - k) / 2) * cs, k * cs, k * cs);
      ctx.fillStyle = `rgb(200 190 170 / ${1 - ha})`;
      for (let i = 0; i < 6; i++)
        ctx.fillRect(ox + (((i * 5) % m.w) | 0) * cs, oy + (bh * ha * (0.5 + (i % 3) * 0.2) + i * cs), cs, cs);
    } else if (hit === "magpie") {
      // Black-and-white flicker with the bird crossing.
      if (Math.floor(hitAge / 80) % 2 === 0) {
        ctx.fillStyle = `rgb(255 255 255 / ${0.35 * (1 - ha)})`;
        ctx.fillRect(ox, oy, bw, bh);
      }
      const u = Math.max(1, Math.round(Math.min(bw, bh) / 28));
      drawBird(ctx, ox + bw * (ha * 1.3 - 0.15), oy + bh * (0.6 - ha * 0.4), u, Math.floor(hitAge / 90) % 2 === 0);
    }
    if (now < seat.fz && !m.over && !done) {
      const a = Math.min(1, (seat.fz - now) / 300);
      ctx.fillStyle = `rgb(180 225 255 / ${0.45 * a})`;
      ctx.fillRect(ox, oy, bw, bh);
      ctx.fillStyle = `rgb(230 246 255 / ${0.9 * a})`;
      const e = Math.max(1, Math.round(cs / 2));
      ctx.fillRect(ox, oy, bw, e);
      ctx.fillRect(ox, oy + bh - e, bw, e);
      ctx.fillRect(ox, oy, e, bh);
      ctx.fillRect(ox + bw - e, oy, e, bh);
      for (let i = 0; i < m.w; i += 2) ctx.fillRect(ox + i * cs, oy + e, cs, cs);
    }
    if (done) {
      const span = bw + bh;
      const pos = ((t / 1500) % 1.4) * span * 1.2 - span * 0.2;
      ctx.fillStyle = "rgb(255 240 200 / 0.35)";
      ctx.beginPath();
      ctx.moveTo(ox + pos, oy);
      ctx.lineTo(ox + pos + cs * 3, oy);
      ctx.lineTo(ox + pos + cs * 3 - bh, oy + bh);
      ctx.lineTo(ox + pos - bh, oy + bh);
      ctx.closePath();
      ctx.fill();
    }
    if (grey) {
      ctx.fillStyle = "rgb(10 12 20 / 0.45)";
      ctx.fillRect(ox, oy, bw, bh);
    }
    ctx.restore();

    // A border: amber once finished, flashing the trouble's colour when hit.
    const edge = hit ? (hit === "fog" ? "#d7dce8" : hit === "cave" ? "#c8a070" : "#f4f4f4") : done ? AMBER : null;
    if (edge && (!hit || Math.floor(hitAge / 100) % 2 === 0)) {
      ctx.fillStyle = edge;
      const e = Math.max(1, Math.round(dpr));
      ctx.fillRect(ox, oy, bw, e);
      ctx.fillRect(ox, oy + bh - e, bw, e);
      ctx.fillRect(ox, oy, e, bh);
      ctx.fillRect(ox + bw - e, oy, e, bh);
    }
  }
}

/** A colour part way to another, as CSS: for anything that wants to blend the palette. */
export function blend(a: string, b: string, k: number): string {
  const c = mix(hexToRgb(a), hexToRgb(b), k);
  return `rgb(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])})`;
}
