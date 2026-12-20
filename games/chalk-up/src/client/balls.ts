/**
 * The balls, drawn pixel by pixel as real spheres: each ball keeps its own orientation (a
 * rotation matrix, turned as it rolls along the cloth), and every pixel of its disc looks up the
 * point of the ball it shows, so numbers and stripes roll over the top and round the back as the
 * ball moves. The light stays where the lamp is, so the highlight sits still while the ball turns
 * under it. Each ball has its own little canvas, redrawn only when it has turned or the table has
 * been resized.
 */

import { BALL_COUNT } from "../shared/types";

/** Ball colours: 1–7 and 9–15 share theirs; the eight is near-black. Traditional, in our own tints. */
const COLORS: Record<number, [number, number, number]> = {
  1: [244, 190, 38],
  2: [36, 84, 208],
  3: [214, 46, 46],
  4: [104, 58, 168],
  5: [240, 118, 30],
  6: [28, 138, 80],
  7: [128, 34, 38],
  8: [22, 23, 28],
};

const CUE_BASE: [number, number, number] = [246, 241, 226];
const IVORY: [number, number, number] = [246, 242, 230];
const CUE_DOT: [number, number, number] = [196, 46, 58];
const INK: [number, number, number] = [24, 22, 26];

/** A ball's own colour (the cue ball's is its ivory). */
export function ballColor(id: number): [number, number, number] {
  if (id === 0) return CUE_BASE;
  return COLORS[id > 8 ? id - 8 : id];
}

export function ballCss(id: number): string {
  const c = ballColor(id);
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/** Half the angular width of the number's white disc (as a sine), and of the stripe's band. */
const SPOT = 0.5;
const BAND = 0.56;
const DOT = 0.985;
/** The number's mask: D×D, alpha of the ink. */
const D = 64;

const masks: (Float32Array | null)[] = [];

function numberMask(id: number): Float32Array | null {
  if (id === 0) return null;
  if (masks[id] !== undefined) return masks[id];
  const c = document.createElement("canvas");
  c.width = c.height = D;
  const g = c.getContext("2d");
  if (!g) return (masks[id] = null);
  g.fillStyle = "#000";
  g.textAlign = "center";
  g.textBaseline = "middle";
  const two = id >= 10;
  g.font = `800 ${two ? 30 : 36}px Nunito, ui-rounded, system-ui, sans-serif`;
  if (two) g.scale(0.86, 1);
  g.fillText(String(id), two ? D / 2 / 0.86 : D / 2, D / 2 + 2);
  g.setTransform(1, 0, 0, 1, 0, 0);
  // A 6 and a 9 look alike upside down: underline them.
  if (id === 6 || id === 9) g.fillRect(D / 2 - 8, D / 2 + 17, 16, 3);
  const data = g.getImageData(0, 0, D, D).data;
  const m = new Float32Array(D * D);
  for (let i = 0; i < D * D; i++) m[i] = data[i * 4 + 3] / 255;
  masks[id] = m;
  return m;
}

/** Forgets the number masks, so they're drawn again once the font has loaded. */
export function resetMasks(): void {
  masks.length = 0;
}

function sampleMask(m: Float32Array, u: number, v: number): number {
  const x = (u * 0.5 + 0.5) * (D - 1);
  const y = (v * 0.5 + 0.5) * (D - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= D - 1 || y0 >= D - 1) return 0;
  const fx = x - x0;
  const fy = y - y0;
  const i = y0 * D + x0;
  return (m[i] * (1 - fx) + m[i + 1] * fx) * (1 - fy) + (m[i + D] * (1 - fx) + m[i + D + 1] * fx) * fy;
}

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// The lamp: up and to the left of the screen, and towards the viewer (screen z points into it).
const L = norm3(-0.42, -0.62, -0.66);
const H = norm3(L[0], L[1], L[2] - 1);
// The cloth's colour bounces up into the lower side of each ball.
const BOUNCE = norm3(0.2, 0.55, 0.4);

function norm3(x: number, y: number, z: number): [number, number, number] {
  const n = Math.hypot(x, y, z);
  return [x / n, y / n, z / n];
}

/** Every ball's orientation: body to table, row-major 3×3, and a count of turns, to know when to redraw. */
export class Orientations {
  readonly m: Float64Array[] = [];
  readonly version = new Uint32Array(BALL_COUNT);

  constructor() {
    for (let i = 0; i < BALL_COUNT; i++) this.m.push(new Float64Array(9));
    this.randomize();
  }

  /** Each ball turned any old way, as balls come out of a rack. */
  randomize(seed = Math.random() * 1e9): void {
    let s = seed >>> 0 || 1;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < BALL_COUNT; i++) {
      const m = this.m[i];
      m.set([1, 0, 0, 0, 1, 0, 0, 0, 1]);
      // Numbers mostly face up when racked, turned a little.
      this.turn(i, 1, 0, 0, (rnd() - 0.5) * 1.4);
      this.turn(i, 0, 1, 0, (rnd() - 0.5) * 1.4);
      this.turn(i, 0, 0, 1, rnd() * Math.PI * 2);
      this.version[i]++;
    }
  }

  /** Rolls ball `i` along the cloth by (dx, dy) table units, without slipping. */
  roll(i: number, dx: number, dy: number, r: number): void {
    const d = Math.hypot(dx, dy);
    if (d < 1e-4) return;
    // Table z points down into the cloth; the ball turns about v × z.
    this.turn(i, dy / d, -dx / d, 0, d / r);
  }

  /** Spins ball `i` about the table's vertical (side spin you can see). */
  spin(i: number, angle: number): void {
    if (Math.abs(angle) > 1e-5) this.turn(i, 0, 0, 1, angle);
  }

  private turn(i: number, ax: number, ay: number, az: number, a: number): void {
    const c = Math.cos(a);
    const s = Math.sin(a);
    const t = 1 - c;
    const r00 = t * ax * ax + c;
    const r01 = t * ax * ay - s * az;
    const r02 = t * ax * az + s * ay;
    const r10 = t * ax * ay + s * az;
    const r11 = t * ay * ay + c;
    const r12 = t * ay * az - s * ax;
    const r20 = t * ax * az - s * ay;
    const r21 = t * ay * az + s * ax;
    const r22 = t * az * az + c;
    const m = this.m[i];
    const out = [
      r00 * m[0] + r01 * m[3] + r02 * m[6],
      r00 * m[1] + r01 * m[4] + r02 * m[7],
      r00 * m[2] + r01 * m[5] + r02 * m[8],
      r10 * m[0] + r11 * m[3] + r12 * m[6],
      r10 * m[1] + r11 * m[4] + r12 * m[7],
      r10 * m[2] + r11 * m[5] + r12 * m[8],
      r20 * m[0] + r21 * m[3] + r22 * m[6],
      r20 * m[1] + r21 * m[4] + r22 * m[7],
      r20 * m[2] + r21 * m[5] + r22 * m[8],
    ];
    m.set(out);
    this.version[i]++;
    // Rounding creeps in over thousands of turns: straighten the matrix now and then.
    if ((this.version[i] & 63) === 0) orthonormalize(m);
  }
}

function orthonormalize(m: Float64Array): void {
  // Gram–Schmidt on the columns.
  let x0 = m[0],
    x1 = m[3],
    x2 = m[6];
  let n = Math.hypot(x0, x1, x2);
  x0 /= n;
  x1 /= n;
  x2 /= n;
  let y0 = m[1],
    y1 = m[4],
    y2 = m[7];
  const d = x0 * y0 + x1 * y1 + x2 * y2;
  y0 -= d * x0;
  y1 -= d * x1;
  y2 -= d * x2;
  n = Math.hypot(y0, y1, y2);
  y0 /= n;
  y1 /= n;
  y2 /= n;
  const z0 = x1 * y2 - x2 * y1;
  const z1 = x2 * y0 - x0 * y2;
  const z2 = x0 * y1 - x1 * y0;
  m.set([x0, y0, z0, x1, y1, z1, x2, y2, z2]);
}

interface Sprite {
  canvas: HTMLCanvasElement;
  version: number;
  rPx: number;
  rot: number;
  felt: string;
}

/**
 * Draws ball sprites: one small canvas per ball, of radius `rPx` device pixels, for a table
 * turned `rot` quarter turns on the screen (0: x to the right; 1: x up the screen).
 */
export class BallPainter {
  private sprites: Sprite[] = [];
  private felt: [number, number, number] = [30, 110, 130];
  private feltKey = "";

  setFelt(rgb: [number, number, number]): void {
    this.felt = rgb;
    this.feltKey = rgb.join(",");
  }

  sprite(id: number, o: Orientations, rPx: number, rot: number): HTMLCanvasElement {
    let sp = this.sprites[id];
    if (!sp) {
      sp = this.sprites[id] = { canvas: document.createElement("canvas"), version: -1, rPx: 0, rot: -1, felt: "" };
    }
    if (sp.version !== o.version[id] || sp.rPx !== rPx || sp.rot !== rot || sp.felt !== this.feltKey) {
      this.paint(sp.canvas, id, o.m[id], rPx, rot);
      sp.version = o.version[id];
      sp.rPx = rPx;
      sp.rot = rot;
      sp.felt = this.feltKey;
    }
    return sp.canvas;
  }

  /** Forget every sprite (the font loaded: numbers are drawn again). */
  reset(): void {
    this.sprites = [];
  }

  private paint(canvas: HTMLCanvasElement, id: number, m: Float64Array, rPx: number, rot: number): void {
    const size = Math.ceil(rPx * 2 + 2);
    if (canvas.width !== size) canvas.width = canvas.height = size;
    const g = canvas.getContext("2d");
    if (!g) return;
    const img = g.createImageData(size, size);
    const px = img.data;
    const c = size / 2;
    const mask = numberMask(id);
    const base = ballColor(id);
    const stripe = id > 8;
    const aa = 1.4 / rPx;
    const felt = this.felt;
    const edge = (1 + 1 / rPx) ** 2;
    for (let y = 0; y < size; y++) {
      const sy = (y + 0.5 - c) / rPx;
      for (let x = 0; x < size; x++) {
        const sx = (x + 0.5 - c) / rPx;
        const d2 = sx * sx + sy * sy;
        if (d2 > edge) continue;
        const dist = Math.sqrt(d2);
        const cover = Math.min(1, Math.max(0, (1 - dist) * rPx + 0.5));
        if (cover <= 0) continue;
        const sz = -Math.sqrt(Math.max(0, 1 - Math.min(1, d2)));
        const nx = dist > 1 ? sx / dist : sx;
        const ny = dist > 1 ? sy / dist : sy;
        // The screen's normal in the table's frame, then in the ball's own.
        const tx = rot ? -ny : nx;
        const ty = rot ? nx : ny;
        const tz = sz;
        const bx = m[0] * tx + m[3] * ty + m[6] * tz;
        const by = m[1] * tx + m[4] * ty + m[7] * tz;
        const bz = m[2] * tx + m[5] * ty + m[8] * tz;

        let r: number, gg: number, b: number;
        if (id === 0) {
          // The cue ball: ivory, with six small red dots so you can see it turn and spin.
          const a = Math.max(Math.abs(bx), Math.abs(by), Math.abs(bz));
          const t = smooth(DOT - aa * 0.3, DOT + aa * 0.3, a);
          r = CUE_BASE[0] + (CUE_DOT[0] - CUE_BASE[0]) * t;
          gg = CUE_BASE[1] + (CUE_DOT[1] - CUE_BASE[1]) * t;
          b = CUE_BASE[2] + (CUE_DOT[2] - CUE_BASE[2]) * t;
        } else {
          let col = base;
          let t = 1;
          if (stripe) t = 1 - smooth(BAND - aa, BAND + aa, Math.abs(by));
          r = IVORY[0] + (col[0] - IVORY[0]) * t;
          gg = IVORY[1] + (col[1] - IVORY[1]) * t;
          b = IVORY[2] + (col[2] - IVORY[2]) * t;
          // The number's white disc, on both sides.
          const rad = Math.hypot(bx, by);
          const inSpot = 1 - smooth(SPOT - aa, SPOT + aa, rad);
          if (inSpot > 0) {
            r += (IVORY[0] - r) * inSpot;
            gg += (IVORY[1] - gg) * inSpot;
            b += (IVORY[2] - b) * inSpot;
            if (mask) {
              const u = (bz > 0 ? bx : -bx) / SPOT;
              const v = by / SPOT;
              const ink = sampleMask(mask, u, v) * inSpot;
              if (ink > 0) {
                r += (INK[0] - r) * ink;
                gg += (INK[1] - gg) * ink;
                b += (INK[2] - b) * ink;
              }
            }
          }
          col = base;
        }

        // Light: the lamp (diffuse, a tight highlight and a broad sheen), the cloth bouncing up,
        // and a darker rim where the ball turns away.
        const ndl = Math.max(0, sx * L[0] + sy * L[1] + sz * L[2]);
        const ndh = Math.max(0, sx * H[0] + sy * H[1] + sz * H[2]);
        const bounce = Math.max(0, sx * BOUNCE[0] + sy * BOUNCE[1] - sz * BOUNCE[2] * 0.2);
        const light = 0.3 + 0.82 * ndl;
        const rim = 0.82 + 0.18 * -sz;
        const spec = Math.pow(ndh, 70) * 0.95 + Math.pow(ndh, 8) * 0.1;
        const bnc = bounce * bounce * 0.16;
        r = (r * light + felt[0] * bnc) * rim + 255 * spec;
        gg = (gg * light + felt[1] * bnc) * rim + 255 * spec;
        b = (b * light + felt[2] * bnc) * rim + 255 * spec;

        const k = (y * size + x) * 4;
        px[k] = r > 255 ? 255 : r;
        px[k + 1] = gg > 255 ? 255 : gg;
        px[k + 2] = b > 255 ? 255 : b;
        px[k + 3] = cover * 255;
      }
    }
    g.putImageData(img, 0, 0);
  }
}
