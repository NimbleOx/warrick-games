/**
 * A course as a 3D mountain, built from its data (`Course`): the piste (a groomed ribbon with a
 * corduroy texture), the powder and the banks either side, the ground rising beyond them into
 * forest (narrower on the inside of a bend, and never into another stretch, so it never folds or
 * overlaps), the start gate and its hut, the finish arch and the run-out's fence, every obstacle,
 * kicker, speed gate and ice patch exactly where the sim has them, edge poles on the banks, and
 * scenery from the theme's seed: pines and birches, chalets and cabins, a chair lift, far peaks.
 *
 * The ground and the forest are cut into stretches along the run (`chunks`), each its own mesh,
 * so only the few the camera can see are drawn; `update` hides those out in the fog. Everything
 * else that comes in numbers is instanced, and the rest is merged.
 *
 * Three's y is up; the sim's x and y are three's x and z. The ground's height is the course's
 * `h` (0 at the start gate, falling): level across the piste and powder, rising into the banks and
 * beyond. `surfaceY(along, d)` gives it anywhere on the swept ground.
 */

import * as THREE from "three";
import { mulberry32 } from "@warrick/kit/shared/rng";
import { heightAt, locate, pointAt, segAt, type Course, type Located } from "../shared/courses";
import { at, canvasTexture, col, instanced, m4, merged, painted, pineGeometry, prism, type Item } from "./geo3d";

/** Rows per stretch of ground (each row is a sample, about 30 apart). */
const CHUNK_ROWS = 48;
/** Rows per grove of trees and poles (smaller than a stretch of ground, so they cull tighter). */
const GROVE_ROWS = 16;
/** Rows added before the top and after the bottom, rising, this far apart. */
const EXT_ROWS = 24;
/** A kicker's red lip band: how far back from the lip it runs. */
const LIP = 26;
const EXT_STEP = 60;
/** The texture along the run repeats every this many units. */
const V_REPEAT = 320;
/** The furthest the ground reaches from the centre line (less on the inside of bends). */
const OUT = 3000;
/** Edge poles every this many units along. */
const POLE_STEP = 150;

/** Difficulty colours: the edge poles' bodies. */
export const DIFFICULTY_COLOR = { green: "#2ea35a", blue: "#2f6fe0", black: "#1d2230" } as const;

const FROST = new THREE.Color(1.5, 1.55, 1.5);

const hash = (i: number, k: number): number => {
  const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return s - Math.floor(s);
};

/** The ground across one side of the run, from the piste's edge out (before squeezing into a bend). */
interface ProfilePoint {
  d: number;
  y: number;
  /** Colour key: 0 piste, 1 powder, 2 bank, 3 forest floor, 4 high slopes. */
  k: number;
  /** How much the height wobbles from row to row (powder's bumps). */
  wob: number;
}

/** Where the squeezable part (beyond the bank) starts, past the wall. */
const BANK_OUT = 46;

function sideProfile(half: number, wall: number): ProfilePoint[] {
  const p = (d: number, y: number, k: number, wob = 0): ProfilePoint => ({ d, y, k, wob });
  return [
    p(half, 0, 0),
    p(half + 4, 1.8, 1),
    p(half + (wall - half) * 0.42, 2.6, 1, 2.2),
    p(wall - 16, 2.4, 1, 1.2),
    p(wall + 4, 21, 2),
    p(wall + 20, 27, 2),
    p(wall + BANK_OUT, 22, 3),
    p(wall + 140, 30, 3, 4),
    p(wall + 320, 66, 3, 8),
    p(wall + 580, 140, 3, 12),
    p(wall + 950, 270, 4, 16),
    p(wall + 1450, 470, 4, 20),
    p(wall + 2150, 760, 4, 20),
    p(wall + OUT, 1100, 4, 0),
  ];
}

export interface Chunk {
  ground: THREE.Mesh;
  /** The middle of the stretch and a radius that holds it. */
  cx: number;
  cy: number;
  cz: number;
  r: number;
}

/** Places of things on the ground, kept apart. */
interface Spot {
  x: number;
  z: number;
  r: number;
}

type Own = <T extends { dispose(): void }>(x: T) => T;
type Add = <T extends THREE.Object3D>(o: T) => T;

export class CourseModel {
  readonly root = new THREE.Group();
  /** Towards the sun. */
  readonly sunDir: THREE.Vector3;
  /** The middle of the whole run (in three's coordinates) and the radius that holds it. */
  readonly middle: { x: number; y: number; z: number; r: number };
  /** The finish line: its middle and the way across it (for confetti). */
  readonly line: { x: number; y: number; z: number; ax: number; az: number };
  /** The start gate's middle. */
  readonly gate: { x: number; y: number; z: number; a: number };
  /** Far peaks all round, kept round the camera by the view. */
  readonly backdrop: THREE.Mesh;
  readonly chunks: Chunk[] = [];
  /** Trees and poles in groves along the run, each with a sphere that holds it. */
  private readonly groves: { meshes: THREE.Object3D[]; c: THREE.Vector3; r: number }[] = [];
  private readonly groveAt = new Map<number, { meshes: THREE.Object3D[]; c: THREE.Vector3; r: number }>();
  /** Rows: the samples, with extra rows before the top and past the bottom. */
  private readonly rows: number;
  private readonly rowAlong: Float64Array;
  private readonly rowBase: Float64Array;
  private readonly rowX: Float64Array;
  private readonly rowZ: Float64Array;
  private readonly rowNX: Float64Array;
  private readonly rowNZ: Float64Array;
  /** Each row's profile each side (0 left, 1 right): offsets and heights, K points a side. */
  private readonly K: number;
  private readonly profD: Float64Array[];
  private readonly profY: Float64Array[];
  private readonly owned: { dispose(): void }[] = [];
  private readonly spots: Spot[] = [];
  /** Points either side of the run from the gate to the line, x y z in turn (for the overview's framing). */
  readonly outline: number[] = [];
  /** The mountain round the run and a lighter forest: both for the overview only. */
  private massif: THREE.Mesh | null = null;
  private overForest: THREE.InstancedMesh | null = null;
  private readonly farItems: Item[] = [];
  private treeN = 0;
  private readonly loc: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };

  constructor(readonly course: Course) {
    const c = course;
    const th = c.theme;
    const own: Own = (x) => {
      this.owned.push(x);
      return x;
    };
    const add: Add = (o) => {
      this.root.add(o);
      return o;
    };

    const e = (th.sun.elevation * Math.PI) / 180;
    const az = (th.sun.azimuth * Math.PI) / 180;
    this.sunDir = new THREE.Vector3(Math.cos(e) * Math.cos(az), Math.sin(e), Math.cos(e) * Math.sin(az)).normalize();

    // ----- Rows.
    const n = c.n;
    const R = n + 2 * EXT_ROWS;
    this.rows = R;
    this.rowAlong = new Float64Array(R);
    this.rowBase = new Float64Array(R);
    this.rowX = new Float64Array(R);
    this.rowZ = new Float64Array(R);
    this.rowNX = new Float64Array(R);
    this.rowNZ = new Float64Array(R);
    const curv = new Float64Array(R);
    for (let r = 0; r < R; r++) {
      const i = r - EXT_ROWS;
      if (i < 0) {
        const along = i * EXT_STEP;
        const p = pointAt(c, along, 0);
        this.rowAlong[r] = along;
        this.rowX[r] = p.x;
        this.rowZ[r] = p.y;
        this.rowNX[r] = -c.ty[0];
        this.rowNZ[r] = c.tx[0];
        // Behind the top, the snow climbs steeply.
        this.rowBase[r] = c.h[0] - along * 0.4 + ((along * along) / 1e4) * 0.4;
      } else if (i >= n) {
        const along = c.total + (i - n + 1) * EXT_STEP;
        const p = pointAt(c, along, 0);
        this.rowAlong[r] = along;
        this.rowX[r] = p.x;
        this.rowZ[r] = p.y;
        this.rowNX[r] = -c.ty[n - 1];
        this.rowNZ[r] = c.tx[n - 1];
        const past = along - c.total;
        this.rowBase[r] = c.h[n - 1] + past * 0.35 + ((past * past) / 1e4) * 0.4;
      } else {
        this.rowAlong[r] = c.cum[i];
        this.rowX[r] = c.px[i];
        this.rowZ[r] = c.py[i];
        const j = Math.max(0, i - 1);
        const ax = c.tx[i] + c.tx[j];
        const az2 = c.ty[i] + c.ty[j];
        const l = Math.hypot(ax, az2) || 1;
        this.rowNX[r] = -az2 / l;
        this.rowNZ[r] = ax / l;
        this.rowBase[r] = c.h[i];
        curv[r] = c.curv[i];
      }
    }

    // ----- How far the ground may reach each side of each row.
    const W = c.wall;
    const reach = [new Float64Array(R), new Float64Array(R)];
    const minReach = W + BANK_OUT + 40;
    for (let r = 0; r < R; r++) {
      for (let s = 0; s < 2; s++) {
        let lim = W + OUT;
        const sign = s ? 1 : -1;
        // The inside of a bend: short of its centre.
        const k = curv[r] * sign;
        if (k > 1e-6) lim = Math.min(lim, 0.9 / k);
        reach[s][r] = lim;
      }
    }
    // Other stretches: no nearer than halfway to them.
    const near = 2 * OUT + 600;
    for (let r = 0; r < R; r += 1) {
      const x = this.rowX[r];
      const z = this.rowZ[r];
      for (let q = 0; q < R; q += 2) {
        if (Math.abs(this.rowAlong[q] - this.rowAlong[r]) < 2 * OUT + 1200) continue;
        const dx = this.rowX[q] - x;
        const dz = this.rowZ[q] - z;
        if (Math.abs(dx) > near || Math.abs(dz) > near) continue;
        const dd = Math.hypot(dx, dz);
        const side = dx * this.rowNX[r] + dz * this.rowNZ[r] > 0 ? 1 : 0;
        const lim = dd / 2 - 40;
        if (lim < reach[side][r]) reach[side][r] = lim;
        // A stretch close behind on the other side too, if it's nearly abreast.
        if (Math.abs(dx * this.rowNX[r] + dz * this.rowNZ[r]) < dd * 0.3 && lim < reach[1 - side][r]) reach[1 - side][r] = lim;
      }
    }
    // Ease the reach along the run (a min over a window, then an average), so the edge is smooth.
    for (let s = 0; s < 2; s++) {
      const a = reach[s];
      const m = new Float64Array(R);
      const span = 10;
      for (let r = 0; r < R; r++) {
        let v = Infinity;
        for (let q = Math.max(0, r - span); q <= Math.min(R - 1, r + span); q++) v = Math.min(v, a[q]);
        m[r] = v;
      }
      for (let r = 0; r < R; r++) {
        let sum = 0;
        let cnt = 0;
        for (let q = Math.max(0, r - span); q <= Math.min(R - 1, r + span); q++) {
          sum += m[q];
          cnt++;
        }
        a[r] = Math.max(minReach, Math.min(m[r] + 200, sum / cnt));
      }
    }

    // ----- Each row's profile.
    const prof = sideProfile(c.half, W);
    const K = prof.length;
    this.K = K;
    this.profD = [new Float64Array(R * K), new Float64Array(R * K)];
    this.profY = [new Float64Array(R * K), new Float64Array(R * K)];
    const startSq = W + BANK_OUT;
    for (let r = 0; r < R; r++) {
      for (let s = 0; s < 2; s++) {
        const k = Math.min(1, (reach[s][r] - startSq) / (OUT - BANK_OUT));
        const ys = Math.min(1, 0.35 + 0.65 * k);
        for (let j = 0; j < K; j++) {
          const p = prof[j];
          let d = p.d;
          let y = p.y;
          if (d > startSq) {
            d = startSq + (d - startSq) * k;
            y *= ys;
          }
          if (p.wob) y += (hash(r, j * 7 + s * 3) - 0.5) * p.wob;
          this.profD[s][r * K + j] = d;
          this.profY[s][r * K + j] = y;
        }
      }
    }

    const mid = {
      x: (c.minX + c.maxX) / 2,
      z: (c.minY + c.maxY) / 2,
    };
    this.middle = {
      x: mid.x,
      z: mid.z,
      y: (c.h[0] + c.h[n - 1]) / 2,
      r: Math.hypot(c.maxX - c.minX, c.maxY - c.minY, c.h[0] - c.h[n - 1]) / 2,
    };
    const fp = pointAt(c, c.finish, 0);
    this.line = { x: fp.x, z: fp.y, y: this.surfaceY(c.finish, 0), ax: -Math.sin(fp.a), az: Math.cos(fp.a) };
    const sp = pointAt(c, c.start, 0);
    this.gate = { x: sp.x, z: sp.y, y: this.surfaceY(c.start, 0), a: sp.a };

    // The run from gate to line as points either side (the overview frames them all).
    for (let along = c.start - 200; ; along += 240) {
      const a = Math.min(along, c.finish + 200);
      for (const d of [-(c.wall + 60), c.wall + 60]) {
        const p = pointAt(c, a, d);
        this.outline.push(p.x, heightAt(c, a), p.y);
      }
      if (a >= c.finish + 200) break;
    }
    this.buildGround(own, add);
    this.buildPoles(own, add);
    this.buildObstacles(own, add);
    this.buildFeatures(own, add);
    this.buildStartFinish(own, add);
    this.buildScenery(own, add);
    // Last: the trees keep off the buildings and the lift.
    this.buildForest(own);
    this.backdrop = this.buildBackdrop(own);
  }

  // ---------------------------------------------------------------------------------------------
  // Heights.

  /** The row (fractional) at a distance along. */
  private rowAt(along: number): number {
    const c = this.course;
    if (along < 0) return Math.max(0, EXT_ROWS + along / EXT_STEP);
    if (along >= c.total) return Math.min(this.rows - 1, EXT_ROWS + c.n - 1 + (along - c.total) / EXT_STEP);
    const i = segAt(c, along);
    return EXT_ROWS + i + Math.min(1, (along - c.cum[i]) / c.len[i]);
  }

  private rowY(r: number, d: number): number {
    const s = d >= 0 ? 1 : 0;
    const a = Math.abs(d);
    const K = this.K;
    const D = this.profD[s];
    const Y = this.profY[s];
    const b = r * K;
    let y: number;
    if (a <= D[b]) y = 0;
    else if (a >= D[b + K - 1]) y = Y[b + K - 1];
    else {
      let j = 0;
      while (j < K - 2 && D[b + j + 1] < a) j++;
      const f = (a - D[b + j]) / Math.max(1e-6, D[b + j + 1] - D[b + j]);
      y = Y[b + j] + (Y[b + j + 1] - Y[b + j]) * f;
    }
    return this.rowBase[r] + y;
  }

  /** The ground's height (three's y) at a distance along and an offset across. */
  surfaceY(along: number, d: number): number {
    const f = this.rowAt(along);
    const r = Math.floor(f);
    const t = f - r;
    if (r >= this.rows - 1) return this.rowY(this.rows - 1, d);
    return this.rowY(r, d) * (1 - t) + this.rowY(r + 1, d) * t;
  }

  /** The ground's height under a point in plan (one `locate` near segment `hint`). */
  groundAtXZ(x: number, z: number, hint: number): number {
    const l = locate(this.course, x, z, hint, this.loc);
    return this.surfaceY(l.along, l.d);
  }

  /**
   * The lowest and highest ground under a footprint (half sizes hx along the model's x, hz along
   * its z, turned by ry about the vertical): what a building standing plumb must be bedded between.
   */
  footprint(x: number, z: number, ry: number, hx: number, hz: number, hint: number): [number, number] {
    const c = Math.cos(ry);
    const s = Math.sin(ry);
    let lo = Infinity;
    let hi = -Infinity;
    for (const [u, v] of [
      [0, 0],
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ]) {
      const px = x + u * hx * c + v * hz * s;
      const pz = z - u * hx * s + v * hz * c;
      const y = this.groundAtXZ(px, pz, hint);
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
    return [lo, hi];
  }

  /** The furthest the ground reaches this side of the centre line, at a distance along (d's sign picks the side). */
  reachAt(along: number, side: number): number {
    const r = Math.round(this.rowAt(along));
    const s = side >= 0 ? 1 : 0;
    return this.profD[s][r * this.K + this.K - 1];
  }

  /** A point on the swept ground: a row and an offset across (squeezed space), on the surface. */
  private rowPoint(r: number, d: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.rowX[r] + this.rowNX[r] * d, this.rowY(r, d), this.rowZ[r] + this.rowNZ[r] * d);
  }

  /** A point at a distance along and offset across, on the ground (or `lift` above it). */
  place(along: number, d: number, lift = 0, out = new THREE.Vector3()): THREE.Vector3 {
    const p = pointAt(this.course, along, d);
    return out.set(p.x, this.surfaceY(along, d) + lift, p.y);
  }

  // ---------------------------------------------------------------------------------------------
  // The ground.

  private buildGround(own: Own, add: Add): void {
    const c = this.course;
    const th = c.theme;
    const R = this.rows;
    const K = this.K;
    const half = c.half;
    // Columns across a row: left side outermost first, then the right side outwards.
    const cols = 2 * K;
    const pos = new Float32Array(R * cols * 3);
    const nor = new Float32Array(R * cols * 3);
    const clr = new Float32Array(R * cols * 3);
    const uv = new Float32Array(R * cols * 2);
    const colors = [
      col(th.piste),
      col(th.snow),
      col(th.snow).multiplyScalar(0.975),
      col(th.snow).multiplyScalar(0.955),
      col(th.snow).multiplyScalar(0.94),
    ];
    const tint = col(th.ambient.color);
    for (let k = 3; k < 5; k++) colors[k].lerp(tint, 0.06 * (k - 2));
    const keyOf = sideProfile(half, c.wall).map((p) => p.k);
    const outD = c.wall + BANK_OUT;
    const tmp = new THREE.Vector3();
    const cc = new THREE.Color();
    for (let r = 0; r < R; r++) {
      for (let q = 0; q < cols; q++) {
        const s = q < K ? 0 : 1;
        const j = s ? q - K : K - 1 - q;
        const dAbs = this.profD[s][r * K + j];
        const d = s ? dAbs : -dAbs;
        this.rowPoint(r, d, tmp);
        const v = r * cols + q;
        pos[v * 3] = tmp.x;
        pos[v * 3 + 1] = tmp.y;
        pos[v * 3 + 2] = tmp.z;
        const key = keyOf[j];
        cc.copy(colors[key]);
        if (key >= 3) cc.multiplyScalar(0.97 + hash(r, q) * 0.05);
        clr[v * 3] = cc.r;
        clr[v * 3 + 1] = cc.g;
        clr[v * 3 + 2] = cc.b;
        // The atlas: the piste's corduroy left, the powder's sparkle right, plain snow at the far right.
        let u: number;
        if (j === 0) u = 0.01 + 0.48 * ((d + half) / (2 * half));
        else if (dAbs <= outD + 1) u = 0.52 + 0.43 * ((dAbs - half) / (outD - half));
        else u = 0.985;
        uv[v * 2] = u;
        uv[v * 2 + 1] = this.rowAlong[r] / V_REPEAT;
      }
    }
    // Piste: each side's first column starts at the piste's edge; the strip between the two edges is the piste.
    // Normals from the grid's neighbours.
    const P = (r: number, q: number, k: number) => pos[(r * cols + q) * 3 + k];
    for (let r = 0; r < R; r++) {
      const r0 = Math.max(0, r - 1);
      const r1 = Math.min(R - 1, r + 1);
      for (let q = 0; q < cols; q++) {
        const q0 = Math.max(0, q - 1);
        const q1 = Math.min(cols - 1, q + 1);
        const ax = P(r, q1, 0) - P(r, q0, 0);
        const ay = P(r, q1, 1) - P(r, q0, 1);
        const az = P(r, q1, 2) - P(r, q0, 2);
        const bx = P(r1, q, 0) - P(r0, q, 0);
        const by = P(r1, q, 1) - P(r0, q, 1);
        const bz = P(r1, q, 2) - P(r0, q, 2);
        let nx = ay * bz - az * by;
        let ny = az * bx - ax * bz;
        let nz = ax * by - ay * bx;
        const l = Math.hypot(nx, ny, nz) || 1;
        nx /= l;
        ny /= l;
        nz /= l;
        const v = r * cols + q;
        nor[v * 3] = nx;
        nor[v * 3 + 1] = ny;
        nor[v * 3 + 2] = nz;
      }
    }

    const tex = own(snowAtlas());
    tex.anisotropy = 8;
    const mat = own(new THREE.MeshLambertMaterial({ vertexColors: true, map: tex }));
    for (let r0 = 0; r0 < R - 1; r0 += CHUNK_ROWS) {
      const r1 = Math.min(R - 1, r0 + CHUNK_ROWS);
      const rows = r1 - r0 + 1;
      const a = r0 * cols;
      const b = (r1 + 1) * cols;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos.slice(a * 3, b * 3), 3));
      g.setAttribute("normal", new THREE.BufferAttribute(nor.slice(a * 3, b * 3), 3));
      g.setAttribute("color", new THREE.BufferAttribute(clr.slice(a * 3, b * 3), 3));
      g.setAttribute("uv", new THREE.BufferAttribute(uv.slice(a * 2, b * 2), 2));
      const idx: number[] = [];
      for (let r = 0; r < rows - 1; r++)
        for (let q = 0; q < cols - 1; q++) {
          const v00 = r * cols + q;
          const v01 = v00 + 1;
          const v10 = v00 + cols;
          const v11 = v10 + 1;
          idx.push(v00, v01, v10, v01, v11, v10);
        }
      g.setIndex(idx);
      g.computeBoundingSphere();
      own(g);
      const mesh = add(new THREE.Mesh(g, mat));
      mesh.receiveShadow = true;
      const bs = g.boundingSphere!;
      this.chunks.push({ ground: mesh, cx: bs.center.x, cy: bs.center.y, cz: bs.center.z, r: bs.radius });
    }

    this.buildMassif(own, add);
  }

  /**
   * For the overview: the mountain the run is cut into, a coarse height field over the whole run
   * and well beyond it. Under the swept ground it lies a little below it (hidden); beyond the
   * ground's edge it carries on from the edge's height, rising away from the run into ridges where
   * two stretches' sides meet, and at its own border it falls away into the cloud. A sparse forest
   * on its gentler slopes joins the overview's trees.
   */
  private buildMassif(own: Own, add: Add): void {
    const c = this.course;
    const th = c.theme;
    const rnd = mulberry32(th.seed * 31 + 5);
    const M = 4500;
    const x0 = c.minX - M;
    const z0 = c.minY - M;
    const w = c.maxX - c.minX + 2 * M;
    const h = c.maxY - c.minY + 2 * M;
    const CELL = 300;
    const nx = Math.ceil(w / CELL) + 1;
    const nz = Math.ceil(h / CELL) + 1;
    const pos = new Float32Array(nx * nz * 3);
    const clr = new Float32Array(nx * nz * 3);
    const out = new Float32Array(nx * nz);
    const loc: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const x = x0 + (i / (nx - 1)) * w;
        const z = z0 + (j / (nz - 1)) * h;
        // The nearest point of the run (a search of the whole run).
        locate(c, x, z, -1, loc);
        const side = loc.d >= 0 ? 1 : -1;
        const reach = this.reachAt(loc.along, side);
        const a = Math.abs(loc.d);
        let y: number;
        if (a <= c.wall + 120) y = this.surfaceY(loc.along, loc.d) - 70;
        else if (a <= reach) {
          // Over the swept ground's mountainside: on it, just above (so the two never show a seam).
          y = this.surfaceY(loc.along, loc.d) + 15;
          out[j * nx + i] = -1;
        } else {
          const past = a - reach;
          const edge = this.surfaceY(loc.along, side * reach) - 70;
          y = edge + (0.35 * past) / (1 + past / 4000);
          out[j * nx + i] = past;
        }
        // Beyond the run's ends, rising away too.
        const beyond = loc.along < -600 ? -600 - loc.along : loc.along > c.total + 600 ? loc.along - c.total - 600 : 0;
        y += (0.3 * beyond) / (1 + beyond / 4000);
        const v = (j * nx + i) * 3;
        pos[v] = x;
        pos[v + 1] = y;
        pos[v + 2] = z;
      }
    }
    // Where two stretches' sides meet, the nearest stretch changes and so would the height, in a
    // step: relax everything off the ground (the ground's own cells stay put) into smooth slopes.
    const Y = new Float32Array(nx * nz);
    for (let k = 0; k < nx * nz; k++) Y[k] = pos[k * 3 + 1];
    const Y2 = new Float32Array(Y);
    for (let pass = 0; pass < 24; pass++) {
      for (let j = 0; j < nz; j++)
        for (let i = 0; i < nx; i++) {
          const k = j * nx + i;
          if (out[k] === 0) continue;
          const l = Y[j * nx + Math.max(0, i - 1)];
          const r = Y[j * nx + Math.min(nx - 1, i + 1)];
          const u = Y[Math.max(0, j - 1) * nx + i];
          const d = Y[Math.min(nz - 1, j + 1) * nx + i];
          // Pulled towards its neighbours, but never far below where it started (the ridges stay).
          // On the swept ground, never below it.
          Y2[k] = Math.max(pos[k * 3 + 1] - (out[k] < 0 ? 0 : 500), (l + r + u + d) / 4);
        }
      Y.set(Y2);
    }
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        let y = Y[k];
        if (out[k] > 0) y += (hash(i, j) - 0.5) * 70;
        else if (out[k] < 0) y += hash(i, j) * 30;
        // At the border, falling away into the cloud.
        const e = Math.min(i, j, nx - 1 - i, nz - 1 - j);
        if (e < 6) {
          const t = 1 - e / 6;
          y -= t * t * 2600;
        }
        pos[k * 3 + 1] = y;
      }
    const idx: number[] = [];
    for (let j = 0; j < nz - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        const v = j * nx + i;
        idx.push(v, v + nx, v + 1, v + 1, v + nx, v + nx + 1);
      }
    const g = own(new THREE.BufferGeometry());
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    // Snow, greyer and bluer where it's steep (rock shows), fading to the cloud at the border.
    const snow = col(th.snow);
    const rock = col("#8d97a8").lerp(col(th.ambient.color), 0.25);
    const cloud = col(th.fog);
    const nor = g.attributes.normal;
    const cc = new THREE.Color();
    const shades = ["#ffffff", "#e3f0e4", "#d2e3d6"].map(col);
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        const ny = nor.getY(k);
        const steep = Math.min(1, Math.max(0, (0.93 - ny) / 0.25));
        cc.copy(snow).lerp(rock, steep * 0.75);
        const edgeCells = Math.min(i, j, nx - 1 - i, nz - 1 - j);
        if (edgeCells < 6) cc.lerp(cloud, 1 - edgeCells / 6);
        clr[k * 3] = cc.r;
        clr[k * 3 + 1] = cc.g;
        clr[k * 3 + 2] = cc.b;
        // Trees on gentle slopes off the ground, thinning with height above the run.
        const past = out[k];
        if (past > 0 && steep < 0.5 && edgeCells > 6 && rnd() < (th.trees * 0.8 + 0.3) * (1 - Math.min(1, past / 6000))) {
          for (let t = 0; t < 1; t++) {
            const x = pos[k * 3] + (rnd() - 0.5) * CELL * 0.6;
            const z = pos[k * 3 + 2] + (rnd() - 0.5) * CELL * 0.6;
            const sc = 60 + rnd() * 40;
            this.farItems.push({ m: m4(x, pos[k * 3 + 1] - 30, z, 0, sc, sc * 1.1, sc), c: shades[t + (k % 2)] });
          }
        }
      }
    g.setAttribute("color", new THREE.BufferAttribute(clr, 3));
    const m = add(new THREE.Mesh(g, own(new THREE.MeshLambertMaterial({ vertexColors: true }))));
    m.visible = false;
    this.massif = m;
  }

  // ---------------------------------------------------------------------------------------------
  // The forest beyond the banks, in stretches.

  private buildForest(own: Own): void {
    const c = this.course;
    const th = c.theme;
    const rnd = mulberry32(th.seed * 7 + 1);
    const W = c.wall;
    const dense = th.trees;
    const dusk = th.time === "dusk";
    const snowC = dusk ? "#f1eef8" : "#f7fbff";
    const nearGeo = own(pineGeometry(4.6, "#4b3626", "#2f6a46", snowC, 3, 6, 5));
    const mat = own(new THREE.MeshLambertMaterial({ vertexColors: true }));
    const greens = ["#ffffff", "#e3f0e4", "#d2e3d6", "#f0f7e6", "#c4d8cc"].map(col);
    const birches = th.scenery.includes("birch");
    const lists: Item[][] = [];
    for (let r = 0; r < this.rows; r += GROVE_ROWS) lists.push([]);
    const tmp = new THREE.Vector3();
    const R = this.rows;
    // Not on the start or finish's huts and arches.
    const clear = (along: number) =>
      Math.abs(along - c.start) < 260 || Math.abs(along - c.finish) < 260 || along < -200 || along > c.total + 100;
    for (let r = 0; r < R; r++) {
      const along = this.rowAlong[r];
      for (let s = 0; s < 2; s++) {
        const sign = s ? 1 : -1;
        const reach = this.profD[s][r * this.K + this.K - 1];
        // Close to the bank: the trees that stream past.
        const closeN = dense * 1.3 + 0.25;
        for (let t = 0; t < 3; t++) {
          if (rnd() > closeN / 3) continue;
          const d = W + 62 + rnd() * rnd() * 380;
          if (d > reach - 20 || (clear(along) && d < W + 400)) continue;
          this.tree(r, sign * d, rnd, tmp, lists, greens, true, birches);
        }
        // Further out, thinning.
        const farN = dense * 0.6 + 0.1;
        for (let t = 0; t < 3; t++) {
          if (rnd() > farN / 3) continue;
          const d = W + 440 + rnd() * (reach - W - 460);
          if (d > reach - 20 || d < W + 440) continue;
          this.tree(r, sign * d, rnd, tmp, lists, greens, false, birches);
        }
      }
    }
    lists.forEach((items, i) => {
      if (!items.length) return;
      const m = instanced(nearGeo, mat, items, false);
      m.receiveShadow = false;
      this.root.add(m);
      this.grove(i, m);
    });
    // The overview's forest: every other tree, a little bigger, as two plain cones (12 triangles).
    if (this.farItems.length) {
      const g = own(
        merged([
          painted(new THREE.ConeGeometry(1, 3.1, 6, 1, true).translate(0, 1.55 + 0.4, 0), "#2f6a46"),
          painted(new THREE.ConeGeometry(0.5, 1.1, 6, 1, true).translate(0, 3.1 - 0.55 + 0.45, 0), snowC),
        ]),
      );
      const m = instanced(g, mat, this.farItems, false);
      m.receiveShadow = false;
      m.visible = false;
      this.root.add(m);
      this.overForest = m;
      this.farItems.length = 0;
    }
  }

  /** Adds an instanced mesh to grove i (its sphere grows to hold it). */
  private grove(i: number, m: THREE.InstancedMesh): void {
    let g = this.groveAt.get(i);
    if (!g) {
      g = { meshes: [], c: new THREE.Vector3(), r: -1 };
      this.groveAt.set(i, g);
      this.groves.push(g);
    }
    g.meshes.push(m);
    const bs = m.boundingSphere!;
    if (g.r < 0) {
      g.c.copy(bs.center);
      g.r = bs.radius;
    } else {
      const d = g.c.distanceTo(bs.center);
      if (d + bs.radius > g.r) g.r = (d + bs.radius + g.r) / 2;
    }
  }

  private tree(
    r: number,
    d: number,
    rnd: () => number,
    tmp: THREE.Vector3,
    lists: Item[][],
    greens: THREE.Color[],
    close: boolean,
    birches: boolean,
  ): void {
    const jr = Math.min(this.rows - 2, r);
    const jd = d + (rnd() - 0.5) * 20;
    this.rowPoint(jr, jd, tmp);
    const along = (rnd() - 0.5) * 24;
    const tx = -this.rowNZ[jr];
    const tz = this.rowNX[jr];
    const x = tmp.x + tx * along;
    const z = tmp.z + tz * along;
    const s = (close ? 30 : 38) + rnd() * 26;
    if (this.spots.some((q) => Math.hypot(q.x - x, q.z - z) < q.r + s * 0.8)) return;
    const list = lists[Math.floor(jr / GROVE_ROWS)] ?? lists[lists.length - 1];
    const m = m4(x, tmp.y - 6, z, rnd() * 6.28, s, s * (0.85 + rnd() * 0.4), s);
    // Birch country: some trees pale and frosted.
    const frost = birches && rnd() < 0.2;
    const tint = frost ? FROST : greens[Math.floor(rnd() * greens.length)];
    list.push({ m, c: tint });
    if (++this.treeN % 2 === 0) {
      const b = s * 1.3;
      this.farItems.push({ m: m4(x, tmp.y - 6, z, 0, b, b * 1.1, b), c: tint });
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Poles on the banks, at a steady spacing.

  private buildPoles(own: Own, add: Add): void {
    const c = this.course;
    const lists: Item[][] = [];
    for (let r = 0; r < this.rows; r += CHUNK_ROWS) lists.push([]);
    const body = DIFFICULTY_COLOR[c.difficulty];
    const tmp = new THREE.Vector3();
    for (let along = c.start - 100; along < c.total - 60; along += POLE_STEP) {
      for (const s of [-1, 1]) {
        const d = s * (c.wall + 10);
        this.place(along, d, 0, tmp);
        const ci = Math.min(lists.length - 1, Math.floor(this.rowAt(along) / CHUNK_ROWS));
        lists[ci].push({ m: m4(tmp.x, tmp.y - 4, tmp.z) });
      }
    }
    const geo = own(
      merged([
        painted(new THREE.CylinderGeometry(1.8, 2.1, 52, 6, 1, true).translate(0, 26, 0), body),
        painted(new THREE.CylinderGeometry(1.9, 1.9, 18, 6, 1, true).translate(0, 61, 0), "#ff7a1a"),
        painted(new THREE.ConeGeometry(2.2, 5, 6).translate(0, 72, 0), "#ff7a1a"),
      ]),
    );
    const mat = own(new THREE.MeshLambertMaterial({ vertexColors: true }));
    lists.forEach((items, i) => {
      if (!items.length) return;
      this.grove(10000 + i, add(instanced(geo, mat, items, false)));
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Obstacles: exactly on their circles.

  private buildObstacles(own: Own, add: Add): void {
    const c = this.course;
    const trees: Item[] = [];
    const rocks: Item[] = [];
    const logs: Item[] = [];
    const wells: THREE.BufferGeometry[] = [];
    const rnd = mulberry32(c.theme.seed + 5);
    const groups = new Map<number, typeof c.obstacles>();
    for (const o of c.obstacles) {
      const y = this.surfaceY(o.along, o.d);
      if (o.kind === "tree") {
        // The lowest branches reach the circle, so what you see is what you hit.
        trees.push({ m: m4(o.x, y - 2, o.y, rnd() * 6.28, o.r * 1.12, o.r * 1.15, o.r * 1.12) });
        wells.push(this.disc(o.x, o.y, o.r + 4, "#9fb3cc", o.along));
      } else if (o.kind === "rock") {
        rocks.push({ m: m4(o.x, y - 3, o.y, rnd() * 6.28, o.r, 22 + o.r * 0.25, o.r) });
        // A broad dark ring of scoured snow round it: a dark rock on dusk-blue snow still reads far off.
        wells.push(this.disc(o.x, o.y, o.r + 10, "#7a87a0", o.along));
      } else {
        const g = groups.get(o.group) ?? [];
        g.push(o);
        groups.set(o.group, g);
      }
    }
    for (const g of groups.values()) {
      g.sort((a, b) => a.d - b.d);
      const a = g[0];
      const b = g[g.length - 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y) + 2 * a.r;
      const mx = (a.x + b.x) / 2;
      const mz = (a.y + b.y) / 2;
      const along = (a.along + b.along) / 2;
      const y = this.surfaceY(along, (a.d + b.d) / 2);
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      logs.push({ m: m4(mx, y, mz, -ang, len, 1, 1) });
      wells.push(this.strip(along, a.d - a.r - 6, b.d + b.r + 6, a.r + 8, "#8592aa"));
    }
    const trunk = "#3f2c20";
    const tree = own(pineGeometry(7.2, trunk, "#24543a", "#f4f8ff", 3, 8));
    const mat = own(new THREE.MeshLambertMaterial({ vertexColors: true }));
    if (trees.length) add(instanced(tree, mat, trees)).frustumCulled = false;
    // A rock: a lumpy grey boulder with snow on its top, unit radius, unit height.
    const rockGeo = new THREE.IcosahedronGeometry(1, 1);
    const p = rockGeo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      const z = p.getZ(i);
      const k = 0.86 + hash(Math.round(x * 50), Math.round(z * 50 + y * 30)) * 0.26;
      p.setXYZ(i, x * k, Math.max(0, y) * k * 0.95, z * k);
    }
    rockGeo.computeVertexNormals();
    const rockG = painted(rockGeo, "#545a66");
    const rc = rockG.attributes.color;
    const rn = rockG.attributes.normal;
    for (let i = 0; i < rc.count; i++)
      if (rn.getY(i) > 0.72 && rockG.attributes.position.getY(i) > 0.55) rc.setXYZ(i, 0.95, 0.97, 1);
    if (rocks.length)
      add(
        instanced(own(rockG), own(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })), rocks),
      ).frustumCulled = false;
    // A log: unit long along x (scaled to its length), 11 round, bark with pale cut ends and a line of snow.
    const logGeo = merged([
      painted(new THREE.CylinderGeometry(11, 11, 1, 9, 1, true).rotateZ(Math.PI / 2).translate(0, 11, 0), "#7a4a2a"),
      painted(new THREE.CircleGeometry(10.5, 9).rotateY(Math.PI / 2).translate(0.5, 11, 0), "#d7a86a"),
      painted(new THREE.CircleGeometry(10.5, 9).rotateY(-Math.PI / 2).translate(-0.5, 11, 0), "#d7a86a"),
      painted(new THREE.BoxGeometry(1, 2.2, 7).translate(0, 22, 0), "#f4f8ff"),
    ]);
    if (logs.length) add(instanced(own(logGeo), mat, logs)).frustumCulled = false;
    if (wells.length) this.decals.push(...wells);
    void own;
  }

  /** Flat things on the snow, merged into one mesh at the end (`buildStartFinish`). */
  private readonly decals: THREE.BufferGeometry[] = [];

  /** A disc on the ground round a point in plan. */
  private disc(x: number, z: number, r: number, color: string, along: number, seg = 14): THREE.BufferGeometry {
    const hint = segAt(this.course, along);
    const pos: number[] = [];
    const y0 = this.groundAtXZ(x, z, hint) + 0.5;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2;
      const a1 = ((i + 1) / seg) * Math.PI * 2;
      const x0 = x + Math.cos(a0) * r;
      const z0 = z + Math.sin(a0) * r;
      const x1 = x + Math.cos(a1) * r;
      const z1 = z + Math.sin(a1) * r;
      pos.push(x, y0, z, x1, this.groundAtXZ(x1, z1, hint) + 0.5, z1, x0, this.groundAtXZ(x0, z0, hint) + 0.5, z0);
    }
    return decalGeo(pos, color);
  }

  /** A strip across the run at a distance along, from d0 to d1, `w` along. */
  private strip(along: number, d0: number, d1: number, w: number, color: string): THREE.BufferGeometry {
    return this.quadAD(along - w, along + w, d0, d1, color);
  }

  /** A quad in course coordinates (from along a0 to a1, across d0 to d1), on the ground. */
  private quadAD(a0: number, a1: number, d0: number, d1: number, color: string, lift = 0.5): THREE.BufferGeometry {
    const P = (a: number, d: number) => this.place(a, d, lift);
    const A = P(a0, d0);
    const B = P(a0, d1);
    const C = P(a1, d0);
    const D = P(a1, d1);
    // Facing up: (A, B, C) with B to the right of A and C ahead of it.
    return decalGeo([A.x, A.y, A.z, B.x, B.y, B.z, C.x, C.y, C.z, B.x, B.y, B.z, D.x, D.y, D.z, C.x, C.y, C.z], color);
  }

  // ---------------------------------------------------------------------------------------------
  // Kickers, speed gates, ice.

  private buildFeatures(own: Own, add: Add): void {
    const c = this.course;
    const th = c.theme;
    const ramps: THREE.BufferGeometry[] = [];
    const bits: THREE.BufferGeometry[] = [];
    const tmp = new THREE.Vector3();
    const packed = col(th.piste).multiplyScalar(0.97);
    const side = col(th.snow).multiplyScalar(0.9);
    const lip = col("#ff4d2e");
    const white = col("#ffffff");
    for (const k of c.kickers) {
      // Rows along from the foot to the lip, then down the back; columns across with sloped sides.
      const steps: { a: number; h: number; c: THREE.Color }[] = [];
      const len = k.end - k.along;
      for (let i = 0; i <= 8; i++) {
        const a = k.along + (len * i) / 8;
        steps.push({ a, h: (k.height * i) / 8, c: packed });
      }
      // The lip: a band of strong colour across its last stretch, with white stripes.
      steps.push({ a: k.end - LIP, h: k.height * (1 - LIP / len), c: lip });
      steps.sort((p, q) => p.a - q.a);
      steps.push({ a: k.end + 0.01, h: k.height, c: lip });
      steps.push({ a: k.end + 2, h: k.height - 4, c: lip });
      steps.push({ a: k.end + 44, h: 0, c: side });
      const cols = [k.d - k.half - 16, k.d - k.half, k.d + k.half, k.d + k.half + 16];
      const pos: number[] = [];
      const clr: number[] = [];
      for (let i = 0; i < steps.length - 1; i++) {
        const s0 = steps[i];
        const s1 = steps[i + 1];
        for (let j = 0; j < 3; j++) {
          const edge = j !== 1;
          const h = (s: (typeof steps)[0], q: number) => (q === 0 || q === 3 ? 0 : s.h);
          const v = (s: (typeof steps)[0], q: number) => this.place(s.a, cols[q], h(s, q) + 0.3, tmp).toArray();
          const A = v(s0, j);
          const B = v(s0, j + 1);
          const C = v(s1, j);
          const D = v(s1, j + 1);
          pos.push(...A, ...B, ...C, ...B, ...D, ...C);
          let cc = s0.c === lip && i >= steps.length - 4 ? lip : edge ? side : s0.c;
          // Stripes on the lip band.
          if (cc === lip && j === 1 && i === steps.length - 4) cc = lip;
          for (let t = 0; t < 6; t++) clr.push(cc.r, cc.g, cc.b);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(clr, 3));
      g.computeVertexNormals();
      ramps.push(g);
      // White stripes across the lip band.
      for (let q = -2; q <= 2; q++) {
        const d = k.d + (q * k.half) / 2.5;
        bits.push(this.rampQuad(k, k.end - LIP, k.end, d - 5, d + 5, white));
      }
      // Red guide lines up the ramp's edges, so its shape reads from far off.
      for (const s of [-1, 1]) {
        const d = k.d + s * (k.half - 7);
        bits.push(this.rampQuad(k, k.along + 4, k.end - LIP, d - 4, d + 4, lip));
      }
      // Tall orange marker poles at the lip's corners, each with a pennant, and little poles at the foot.
      for (const s of [-1, 1]) {
        this.place(k.end, k.d + s * (k.half + 8), 0, tmp);
        bits.push(painted(at(new THREE.CylinderGeometry(2, 2.4, 110, 6), tmp.x, tmp.y + 55, tmp.z), "#ff7a1a"));
        bits.push(painted(at(new THREE.SphereGeometry(4, 8, 6), tmp.x, tmp.y + 112, tmp.z), "#ffffff"));
        bits.push(
          painted(
            at(
              new THREE.ConeGeometry(9, 34, 3).rotateZ(-Math.PI / 2).translate(17, 0, 0),
              tmp.x,
              tmp.y + 96,
              tmp.z,
              0,
              -k.a + Math.PI,
            ),
            "#ff4d2e",
          ),
        );
        this.place(k.along, k.d + s * (k.half + 8), 0, tmp);
        bits.push(painted(at(new THREE.CylinderGeometry(1.4, 1.6, 40, 5), tmp.x, tmp.y + 20, tmp.z), "#ff7a1a"));
      }
    }
    if (ramps.length) {
      const m = add(new THREE.Mesh(own(mergeColored(ramps)), own(new THREE.MeshLambertMaterial({ vertexColors: true }))));
      m.castShadow = m.receiveShadow = true;
    }

    // Speed gates: two feather flags, chevrons on the snow between.
    const chevron = "#ff2f9a";
    for (const gt of c.gates) {
      for (const s of [-1, 1]) {
        const d = gt.d + s * gt.half;
        this.place(gt.along, d, 0, tmp);
        const ry = -gt.a;
        // The flag hangs from the pole on the side away from the run.
        const fx = tmp.x;
        const fz = tmp.z;
        const nx = -Math.sin(gt.a) * s;
        const nz = Math.cos(gt.a) * s;
        bits.push(painted(at(new THREE.CylinderGeometry(1.8, 2.2, 120, 6), fx, tmp.y + 60, fz), "#2a2f3a"));
        bits.push(
          painted(
            at(new THREE.BoxGeometry(2, 76, 26), fx + nx * 14, tmp.y + 78, fz + nz * 14, 0, ry),
            s < 0 ? "#ff2f9a" : "#ffd21f",
          ),
        );
        bits.push(painted(at(new THREE.BoxGeometry(2.4, 14, 27), fx + nx * 14, tmp.y + 100, fz + nz * 14, 0, ry), "#ffffff"));
        bits.push(painted(at(new THREE.SphereGeometry(4, 8, 6), fx, tmp.y + 122, fz), s < 0 ? "#ff2f9a" : "#ffd21f"));
      }
      // Chevrons pointing down the run.
      for (let i = 0; i < 4; i++) {
        const a = gt.along - 150 + i * 50;
        this.decals.push(this.chevron(a, gt.d, gt.half - 14, chevron));
      }
    }
    if (bits.length) {
      const m = add(new THREE.Mesh(own(mergeColored(bits)), own(new THREE.MeshLambertMaterial({ vertexColors: true }))));
      m.castShadow = true;
      m.receiveShadow = true;
    }

    // Ice: a glossy blue ribbon.
    if (c.ice.length) {
      const pos: number[] = [];
      const uvs: number[] = [];
      for (const p of c.ice) {
        const n = Math.max(2, Math.ceil((p.to - p.from) / 15));
        for (let i = 0; i < n; i++) {
          const a0 = p.from + ((p.to - p.from) * i) / n;
          const a1 = p.from + ((p.to - p.from) * (i + 1)) / n;
          const ds = [p.d - p.half, p.d, p.d + p.half];
          for (let j = 0; j < 2; j++) {
            const A = this.place(a0, ds[j], 0.6);
            const B = this.place(a0, ds[j + 1], 0.6);
            const C = this.place(a1, ds[j], 0.6);
            const D = this.place(a1, ds[j + 1], 0.6);
            pos.push(A.x, A.y, A.z, B.x, B.y, B.z, C.x, C.y, C.z, B.x, B.y, B.z, D.x, D.y, D.z, C.x, C.y, C.z);
            const u0 = (ds[j] - p.d) / 120;
            const u1 = (ds[j + 1] - p.d) / 120;
            const v0 = a0 / 120;
            const v1 = a1 / 120;
            uvs.push(u0, v0, u1, v0, u0, v1, u1, v0, u1, v1, u0, v1);
          }
        }
      }
      const g = own(new THREE.BufferGeometry());
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
      g.computeVertexNormals();
      const tex = own(iceTexture());
      const m = add(
        new THREE.Mesh(
          g,
          own(
            new THREE.MeshPhongMaterial({
              color: th.ice,
              map: tex,
              specular: "#ffffff",
              shininess: 70,
              emissive: col(th.ice).multiplyScalar(0.18),
              polygonOffset: true,
              polygonOffsetFactor: -2,
              polygonOffsetUnits: -4,
            }),
          ),
        ),
      );
      m.receiveShadow = true;
      m.frustumCulled = false;
    }
  }

  /** A quad on a kicker's ramp surface (from along a0 to a1, across d0 to d1). */
  private rampQuad(
    k: { along: number; end: number; height: number },
    a0: number,
    a1: number,
    d0: number,
    d1: number,
    c: THREE.Color,
  ): THREE.BufferGeometry {
    const h = (a: number) => (k.height * (a - k.along)) / (k.end - k.along) + 1.1;
    const A = this.place(a0, d0, h(a0));
    const B = this.place(a0, d1, h(a0));
    const C = this.place(a1, d0, h(a1));
    const D = this.place(a1, d1, h(a1));
    return decalGeo([A.x, A.y, A.z, B.x, B.y, B.z, C.x, C.y, C.z, B.x, B.y, B.z, D.x, D.y, D.z, C.x, C.y, C.z], c);
  }

  /** A chevron on the snow pointing down the run: its tip at `along`, arms back to d ± w. */
  private chevron(along: number, d: number, w: number, color: string): THREE.BufferGeometry {
    const back = 34;
    const thick = 14;
    const P = (a: number, dd: number) => this.place(a, dd, 0.55);
    const parts: number[] = [];
    for (const s of [-1, 1]) {
      // The arm: from the tip (along, d) back to (along − back, d + s·w), `thick` along.
      const t0 = P(along, d);
      const t1 = P(along + thick, d);
      const e0 = P(along - back, d + s * w);
      const e1 = P(along - back + thick, d + s * w);
      // Facing up: the winding depends on the side.
      if (s > 0)
        parts.push(t0.x, t0.y, t0.z, e0.x, e0.y, e0.z, t1.x, t1.y, t1.z, e0.x, e0.y, e0.z, e1.x, e1.y, e1.z, t1.x, t1.y, t1.z);
      else parts.push(e0.x, e0.y, e0.z, t0.x, t0.y, t0.z, e1.x, e1.y, e1.z, t0.x, t0.y, t0.z, t1.x, t1.y, t1.z, e1.x, e1.y, e1.z);
    }
    return decalGeo(parts, color);
  }

  // ---------------------------------------------------------------------------------------------
  // The start gate and its hut, the finish arch, the run-out's fence, and the decals.

  private buildStartFinish(own: Own, add: Add): void {
    const c = this.course;
    const parts: THREE.BufferGeometry[] = [];
    const tmp = new THREE.Vector3();
    const banners: { along: number; text: string; top: string; checker: boolean }[] = [
      { along: c.start, text: c.name, top: DIFFICULTY_COLOR[c.difficulty], checker: false },
      { along: c.finish, text: "FINISH", top: "#e8413c", checker: true },
    ];
    for (const b of banners) {
      const p = pointAt(c, b.along, 0);
      const y = this.surfaceY(b.along, 0);
      const span = c.half + 26;
      const ry = -p.a;
      const nx = -Math.sin(p.a);
      const nz = Math.cos(p.a);
      // Posts each side and a beam across, in the difficulty's colour (the finish: red).
      for (const s of [-1, 1]) {
        const x = p.x + nx * s * span;
        const z = p.y + nz * s * span;
        const py = this.groundAtXZ(x, z, p.seg);
        parts.push(painted(at(new THREE.BoxGeometry(14, 190, 14), x, py + 95 - 4, z, 0, ry), "#f4f6fa"));
        parts.push(painted(at(new THREE.BoxGeometry(18, 24, 18), x, py + 10, z, 0, ry), b.top));
      }
      parts.push(painted(at(new THREE.BoxGeometry(10, 10, 2 * span + 14), p.x, y + 186, p.y, 0, ry), b.top));
      // The banner board: textured both ways.
      const tex = own(bannerTexture(b.text, b.top, b.checker));
      const face = own(new THREE.MeshLambertMaterial({ map: tex }));
      const edge = own(new THREE.MeshLambertMaterial({ color: b.top }));
      const board = add(new THREE.Mesh(own(new THREE.BoxGeometry(4, 40, 2 * span - 10)), [face, face, edge, edge, edge, edge]));
      board.position.set(p.x, y + 160, p.y);
      board.rotation.y = ry;
      board.castShadow = true;
      // A line across the snow.
      if (b.checker) {
        const n = 16;
        const w = (2 * c.half) / n;
        for (let i = 0; i < n; i++)
          for (let j = 0; j < 2; j++) {
            const d0 = -c.half + i * w;
            this.decals.push(
              this.quadAD(b.along - 12 + j * 12, b.along + j * 12, d0, d0 + w, (i + j) % 2 ? "#1d2330" : "#f7f7f2"),
            );
          }
      } else this.decals.push(this.quadAD(b.along - 4, b.along + 4, -c.half, c.half, "#e8413c"));
    }

    // The start hut: a little timber hut beside the gate, on the right, with a snowy roof.
    {
      const along = c.start - 40;
      const d = c.wall + 150;
      const p = pointAt(c, along, d);
      const ry = -p.a;
      const [, y] = this.footprint(p.x, p.y, ry - Math.PI / 2, 56, 46, p.seg);
      const hut = merged([
        painted(new THREE.BoxGeometry(110, 70, 90).translate(0, 30, 0), "#8a5a3a"),
        painted(new THREE.BoxGeometry(114, 90, 94).translate(0, -40, 0), "#8e8a86"),
        painted(prism(124, 40, 104).translate(0, 65, 0), "#f4f7fb"),
        painted(new THREE.BoxGeometry(2, 26, 70).translate(-56, 40, 0), "#ffd98a"),
        painted(new THREE.BoxGeometry(2, 50, 24).translate(56, 25, 0), "#5a3a26"),
        painted(new THREE.BoxGeometry(12, 40, 12).translate(30, 100, 20), "#7a4a3a"),
      ]);
      parts.push(at(hut, p.x, y - 4, p.y, 0, ry - Math.PI / 2));
      this.spots.push({ x: p.x, z: p.y, r: 120 });
    }

    // The run-out's end: an orange safety fence across, on posts.
    {
      const along = c.total - 22;
      const p = pointAt(c, along, 0);
      const y = this.surfaceY(along, 0);
      const ry = -p.a;
      const w = 2 * c.wall + 40;
      parts.push(painted(at(new THREE.BoxGeometry(3, 34, w), p.x, y + 26, p.y, 0, ry), "#ff7a1a"));
      for (let q = -6; q <= 6; q++) {
        const d = (q / 6) * (c.wall + 18);
        this.place(along, d, 0, tmp);
        parts.push(painted(at(new THREE.CylinderGeometry(2, 2, 50, 5), tmp.x, tmp.y + 22, tmp.z), "#3b3f4a"));
      }
    }

    // Bunting near the start and the finish ("flags").
    if (c.theme.scenery.includes("flags")) {
      const cs = ["#e8413c", "#ffd21f", "#2f6fe0", "#2ea35a", "#ff2f9a"];
      for (const base of [c.start + 120, c.finish - 300]) {
        for (let i = 0; i < 10; i++) {
          for (const s of [-1, 1]) {
            const along = base + i * 30;
            this.place(along, s * (c.wall + 30), 0, tmp);
            parts.push(
              painted(
                at(new THREE.ConeGeometry(7, 16, 3), tmp.x, tmp.y + 46, tmp.z, Math.PI),
                cs[(i + (s > 0 ? 2 : 0)) % cs.length],
              ),
            );
          }
        }
        for (const s of [-1, 1]) {
          this.place(base - 10, s * (c.wall + 30), 0, tmp);
          parts.push(painted(at(new THREE.CylinderGeometry(1.6, 1.6, 64, 5), tmp.x, tmp.y + 30, tmp.z), "#3b3f4a"));
          this.place(base + 290, s * (c.wall + 30), 0, tmp);
          parts.push(painted(at(new THREE.CylinderGeometry(1.6, 1.6, 64, 5), tmp.x, tmp.y + 30, tmp.z), "#3b3f4a"));
        }
      }
    }

    const m = add(new THREE.Mesh(own(mergeColored(parts)), own(new THREE.MeshLambertMaterial({ vertexColors: true }))));
    m.castShadow = m.receiveShadow = true;

    if (this.decals.length) {
      const d = add(
        new THREE.Mesh(
          own(mergeColored(this.decals)),
          own(
            new THREE.MeshLambertMaterial({
              vertexColors: true,
              polygonOffset: true,
              polygonOffsetFactor: -2,
              polygonOffsetUnits: -3,
              side: THREE.DoubleSide,
            }),
          ),
        ),
      );
      d.receiveShadow = true;
      d.frustumCulled = false;
      this.decals.length = 0;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Scenery by the theme: chalets and cabins, huts, a chair lift.

  /** Where the scenery put its buildings (dev: to go and look at them). */
  readonly sites: { along: number; d: number; kind: string; drop: number }[] = [];

  private buildScenery(own: Own, add: Add): void {
    const c = this.course;
    const th = c.theme;
    const rnd = mulberry32(th.seed * 13 + 3);
    const kinds = th.scenery;
    const W = c.wall;
    const dusk = th.time === "dusk";
    const window = dusk ? "#ffcf6a" : "#46536a";
    const tmp = new THREE.Vector3();

    // Buildings: chalets (big, two storeys), cabins and huts (small), facing the run.
    const houses: Item[] = [];
    const small: Item[] = [];
    const types: ("chalet" | "cabin" | "hut")[] = [];
    if (kinds.includes("chalet")) types.push("chalet");
    if (kinds.includes("cabin")) types.push("cabin");
    if (kinds.includes("hut")) types.push("hut");
    if (types.length) {
      const every = 1300;
      for (let along = c.start + 900; along < c.finish - 300; along += every * (0.6 + rnd() * 0.8)) {
        const s = rnd() < 0.5 ? -1 : 1;
        const kind = types[Math.floor(rnd() * types.length)];
        const r = kind === "chalet" ? 120 : 80;
        const reach = this.reachAt(along, s);
        const sc = 0.85 + rnd() * 0.3;
        const far = W + 140 + rnd() * 260;
        // Plumb, on a stone footing: the floor a little below the highest ground under it, the
        // footing reaching down past the lowest. Too steep a spot for that: try nearer the run,
        // where the mountainside is gentler, else no building.
        const [hx, hz] = kind === "chalet" ? [66 * sc, 86 * sc] : [41 * sc, 46 * sc];
        for (const d of [far, (far + W + 110) / 2, W + 110]) {
          if (d + r > reach) continue;
          const p = pointAt(c, along, s * d);
          if (this.spots.some((q) => Math.hypot(q.x - p.x, q.z - p.y) < q.r + r)) continue;
          // Front (+x of the model) to the run.
          const ry = -(p.a + (s > 0 ? -Math.PI / 2 : Math.PI / 2));
          const [lo, hi] = this.footprint(p.x, p.y, ry, hx, hz, p.seg);
          if (hi - lo > (kind === "chalet" ? 70 : 45) * sc) continue;
          this.spots.push({ x: p.x, z: p.y, r });
          this.sites.push({ along, d: s * d, kind, drop: hi - lo });
          (kind === "chalet" ? houses : small).push({ m: m4(p.x, hi - 6, p.y, ry, sc) });
          break;
        }
      }
    }
    const mat = own(new THREE.MeshLambertMaterial({ vertexColors: true }));
    if (houses.length) {
      const g = merged([
        painted(new THREE.BoxGeometry(130, 110, 170).translate(0, 55, 0), "#b8875a"),
        painted(new THREE.BoxGeometry(134, 120, 174).translate(0, -38, 0), "#8e8a86"),
        painted(
          prism(200, 70, 160)
            .rotateY(Math.PI / 2)
            .translate(0, 108, 0),
          "#f5f8fc",
        ),
        painted(new THREE.BoxGeometry(4, 30, 30).translate(66, 70, -45), window),
        painted(new THREE.BoxGeometry(4, 30, 30).translate(66, 70, 45), window),
        painted(new THREE.BoxGeometry(4, 22, 70).translate(66, 132, 0), window),
        painted(new THREE.BoxGeometry(18, 10, 170).translate(76, 88, 0), "#6b4a32"),
      ]);
      add(instanced(own(g), mat, houses)).frustumCulled = true;
    }
    if (small.length) {
      const g = merged([
        painted(new THREE.BoxGeometry(80, 60, 90).translate(0, 30, 0), "#7d5236"),
        painted(new THREE.BoxGeometry(84, 80, 94).translate(0, -36, 0), "#8e8a86"),
        painted(
          prism(110, 46, 104)
            .rotateY(Math.PI / 2)
            .translate(0, 58, 0),
          "#f5f8fc",
        ),
        painted(new THREE.BoxGeometry(3, 22, 22).translate(41, 36, -20), window),
        painted(new THREE.BoxGeometry(3, 40, 22).translate(41, 20, 22), "#4a2e1e"),
        painted(new THREE.BoxGeometry(10, 36, 10).translate(-20, 100, 26), "#6b4a3a"),
      ]);
      add(instanced(own(g), mat, small));
    }

    // A chair lift up one side: pylons, two cables, chairs.
    if (kinds.includes("pylon")) {
      const s = 1;
      const pylons: Item[] = [];
      const tops: THREE.Vector3[] = [];
      const cable: number[] = [];
      const chairs: Item[] = [];
      const d = W + 240;
      let prev: { l: THREE.Vector3; r: THREE.Vector3 } | null = null;
      for (let along = c.start + 200; along < c.finish; along += 700) {
        if (this.reachAt(along, s) < d + 60 || this.reachAt(along - 350, s) < d + 60) {
          prev = null;
          continue;
        }
        const p = pointAt(c, along, s * d);
        if (this.spots.some((q) => Math.hypot(q.x - p.x, q.z - p.y) < q.r + 30)) {
          prev = null;
          continue;
        }
        this.spots.push({ x: p.x, z: p.y, r: 40 });
        const [lo] = this.footprint(p.x, p.y, -p.a, 12, 12, p.seg);
        const y = lo + 6;
        const H = 300;
        // Plumb, its concrete foot reaching down past the lowest ground under it.
        pylons.push({ m: m4(p.x, lo - 4, p.y, -p.a) });
        const nx = -Math.sin(p.a);
        const nz = Math.cos(p.a);
        const l = new THREE.Vector3(p.x - nx * 60, y + H - 12, p.y - nz * 60);
        const r = new THREE.Vector3(p.x + nx * 60, y + H - 12, p.y + nz * 60);
        tops.push(l);
        if (prev) {
          for (const [a, b] of [
            [prev.l, l],
            [prev.r, r],
          ]) {
            // Sagging a little in the middle: two pieces.
            const m = a.clone().lerp(b, 0.5);
            m.y -= 26;
            cable.push(a.x, a.y, a.z, m.x, m.y, m.z, m.x, m.y, m.z, b.x, b.y, b.z);
            for (const f of [0.3, 0.7]) {
              const q = f < 0.5 ? a.clone().lerp(m, f * 2) : m.clone().lerp(b, f * 2 - 1);
              chairs.push({ m: m4(q.x, q.y, q.z, -p.a) });
            }
          }
        }
        prev = { l, r };
      }
      if (pylons.length) {
        const g = merged([
          painted(new THREE.BoxGeometry(16, 300, 16).translate(0, 150, 0), "#8b929e"),
          painted(new THREE.BoxGeometry(30, 40, 30).translate(0, 4, 0), "#a7a29b"),
          painted(new THREE.BoxGeometry(12, 10, 140).translate(0, 290, 0), "#5b6270"),
          painted(new THREE.CylinderGeometry(7, 7, 6, 8).rotateX(Math.PI / 2).translate(0, 288, -60), "#3b3f4a"),
          painted(new THREE.CylinderGeometry(7, 7, 6, 8).rotateX(Math.PI / 2).translate(0, 288, 60), "#3b3f4a"),
        ]);
        add(instanced(own(g), mat, pylons));
        const chairG = merged([
          painted(new THREE.BoxGeometry(2, 60, 2).translate(0, -30, 0), "#3b3f4a"),
          painted(new THREE.BoxGeometry(22, 4, 34).translate(0, -60, 0), "#e8413c"),
          painted(new THREE.BoxGeometry(4, 20, 34).translate(-10, -50, 0), "#e8413c"),
        ]);
        add(instanced(own(chairG), mat, chairs, false));
        const lg = own(new THREE.BufferGeometry());
        lg.setAttribute("position", new THREE.Float32BufferAttribute(cable, 3));
        add(new THREE.LineSegments(lg, own(new THREE.LineBasicMaterial({ color: "#2b2f38" }))));
      }
      void tops;
    }
    void tmp;
  }

  // ---------------------------------------------------------------------------------------------
  // Far peaks: a ring of snowy mountains, drawn behind everything, kept round the camera.

  private buildBackdrop(own: Own): THREE.Mesh {
    const th = this.course.theme;
    const rnd = mulberry32(th.seed + 99);
    const parts: THREE.BufferGeometry[] = [];
    const haze = col(th.fog);
    const rockC = col(th.time === "dusk" ? "#6a6a92" : th.time === "noon" ? "#7f93ad" : "#8aa2c2").lerp(haze, 0.35);
    const snowC = col(th.time === "dusk" ? "#f2c9c0" : "#f4f8ff").lerp(haze, 0.2);
    const N = 34;
    for (let ring = 0; ring < 2; ring++) {
      for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2 + rnd() * 0.15 + ring * 0.09;
        const dist = ring ? 1 : 0.86;
        const h = (ring ? 0.16 : 0.1) + rnd() * (ring ? 0.16 : 0.09);
        const w = 0.12 + rnd() * 0.12;
        const x = Math.cos(a) * dist;
        const z = Math.sin(a) * dist;
        const fade = ring ? 0.45 : 0.15;
        const rc = rockC.clone().lerp(haze, fade);
        const sc = snowC.clone().lerp(haze, fade);
        const body = new THREE.ConeGeometry(w, h, 5, 1, true);
        body.translate(0, h / 2, 0);
        parts.push(painted(at(body, x, -0.03, z, 0, rnd() * 6), rc));
        const cap = new THREE.ConeGeometry(w * 0.42, h * 0.42, 5, 1, true);
        cap.translate(0, h * 0.79 + 0.001, 0);
        parts.push(painted(at(cap, x, -0.03, z, 0, rnd() * 6), sc));
      }
    }
    const mesh = new THREE.Mesh(
      own(merged(parts)),
      own(
        new THREE.MeshBasicMaterial({
          vertexColors: true,
          fog: false,
          depthWrite: false,
          depthTest: false,
          side: THREE.DoubleSide,
        }),
      ),
    );
    mesh.renderOrder = -1;
    mesh.frustumCulled = false;
    return mesh;
  }

  /** Shows only the stretches within `far` of the camera (`all`: all the ground, the mountain round it and a lighter forest, for the overview). */
  update(camX: number, camY: number, camZ: number, far: number, all = false): void {
    for (const ch of this.chunks) {
      const d = Math.hypot(ch.cx - camX, ch.cy - camY, ch.cz - camZ) - ch.r;
      ch.ground.visible = all || d < far;
    }
    // Trees deep in the fog are hardly seen: drop them sooner.
    const lim = Math.min(far * 0.62, 6500);
    for (const g of this.groves) {
      const d = Math.hypot(g.c.x - camX, g.c.y - camY, g.c.z - camZ) - g.r;
      // The overview: too small to see, and too many to draw.
      const vis = !all && d < lim;
      for (const m of g.meshes) m.visible = vis;
    }
    if (this.overForest) this.overForest.visible = all;
    if (this.massif) this.massif.visible = all;
  }

  dispose(): void {
    for (const o of this.owned) o.dispose();
    this.owned.length = 0;
  }
}

// ---------------------------------------------------------------------------------------------

/** A non-indexed coloured geometry from triangle positions, normals facing up. */
function decalGeo(pos: number[], color: string | THREE.Color): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  // Always facing up, whichever way the triangles wind.
  const n = g.attributes.normal;
  for (let i = 0; i < n.count; i++) if (n.getY(i) < 0) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  return painted(g, color);
}

/** Merges geometries that all have position, normal and colour (non-indexed). */
function mergeColored(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const ps = parts.map((p) => {
    const g = p.index ? p.toNonIndexed() : p;
    for (const name of Object.keys(g.attributes))
      if (name !== "position" && name !== "normal" && name !== "color") g.deleteAttribute(name);
    if (!g.attributes.normal) g.computeVertexNormals();
    return g;
  });
  return merged(ps);
}

/** The ground's texture: the piste's corduroy in the left half, the powder's sparkle in the right, plain at the far right. */
function snowAtlas(): THREE.CanvasTexture {
  const W = 512;
  const H = 512;
  const t = canvasTexture(W, H, (g) => {
    const rnd = mulberry32(17);
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, W, H);
    // Corduroy: fine ridges along the run (columns), groomer passes every so often.
    const half = W / 2;
    for (let x = 0; x < half; x += 4) {
      g.fillStyle = `rgba(120,140,170,${0.1 + rnd() * 0.05})`;
      g.fillRect(x, 0, 2, H);
    }
    for (let x = 0; x < half; x += 64) {
      g.fillStyle = "rgba(255,255,255,0.7)";
      g.fillRect(x + 1, 0, 3, H);
      g.fillStyle = "rgba(110,130,165,0.16)";
      g.fillRect(x + 4, 0, 2, H);
    }
    // Soft blotches and cross ripples, so the snow streams past.
    for (let i = 0; i < 90; i++) {
      const x = rnd() * half;
      const y = rnd() * H;
      const r = 10 + rnd() * 40;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, `rgba(105,130,170,${0.05 + rnd() * 0.07})`);
      gr.addColorStop(1, "rgba(105,130,170,0)");
      g.fillStyle = gr;
      g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    for (let y = 0; y < H; y += 16) {
      g.fillStyle = `rgba(110,130,165,${0.035 + rnd() * 0.04})`;
      g.fillRect(0, y + rnd() * 6, half, 3);
    }
    // Old sled tracks: thin wandering lines.
    g.strokeStyle = "rgba(95,120,160,0.16)";
    g.lineWidth = 1.5;
    for (let i = 0; i < 6; i++) {
      let x = 20 + rnd() * (half - 40);
      g.beginPath();
      g.moveTo(x, 0);
      for (let y = 0; y <= H; y += 32) {
        x += (rnd() - 0.5) * 10;
        g.lineTo(Math.max(4, Math.min(half - 4, x)), y);
      }
      g.stroke();
    }
    // Powder: soft lumps and glints.
    for (let i = 0; i < 260; i++) {
      const x = half + 8 + rnd() * (half * 0.9 - 16);
      const y = rnd() * H;
      const r = 6 + rnd() * 22;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, `rgba(120,145,185,${0.04 + rnd() * 0.07})`);
      gr.addColorStop(1, "rgba(120,145,185,0)");
      g.fillStyle = gr;
      g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    for (let i = 0; i < 500; i++) {
      g.fillStyle = `rgba(150,175,210,${0.2 + rnd() * 0.2})`;
      g.fillRect(half + 4 + rnd() * (half * 0.9 - 8), rnd() * H, 1.5, 1.5);
    }
    // The plain strip at the far right.
    g.fillStyle = "#ffffff";
    g.fillRect(W - 14, 0, 14, H);
  });
  t.wrapS = THREE.ClampToEdgeWrapping;
  return t;
}

function iceTexture(): THREE.CanvasTexture {
  return canvasTexture(256, 256, (g) => {
    const rnd = mulberry32(23);
    g.fillStyle = "#e9f6ff";
    g.fillRect(0, 0, 256, 256);
    // Glossy streaks.
    for (let i = 0; i < 26; i++) {
      g.strokeStyle = `rgba(255,255,255,${0.4 + rnd() * 0.5})`;
      g.lineWidth = 1 + rnd() * 4;
      const x = rnd() * 256;
      const y = rnd() * 256;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + 30 + rnd() * 60, y + (rnd() - 0.5) * 20);
      g.stroke();
    }
    // Cracks.
    g.strokeStyle = "rgba(70,120,170,0.45)";
    g.lineWidth = 1.2;
    for (let i = 0; i < 12; i++) {
      let x = rnd() * 256;
      let y = rnd() * 256;
      g.beginPath();
      g.moveTo(x, y);
      for (let k = 0; k < 5; k++) {
        x += (rnd() - 0.5) * 50;
        y += (rnd() - 0.5) * 50;
        g.lineTo(x, y);
      }
      g.stroke();
    }
  });
}

function bannerTexture(text: string, color: string, checker: boolean): THREE.CanvasTexture {
  return canvasTexture(1024, 128, (g) => {
    g.fillStyle = "#fbfbf7";
    g.fillRect(0, 0, 1024, 128);
    if (checker) {
      for (let i = 0; i < 64; i++)
        for (let j = 0; j < 2; j++) {
          g.fillStyle = (i + j) % 2 ? "#1d2330" : "#fbfbf7";
          g.fillRect(i * 16, j * 12, 16, 12);
          g.fillRect(i * 16, 104 + j * 12, 16, 12);
        }
    } else {
      g.fillStyle = color;
      g.fillRect(0, 0, 1024, 14);
      g.fillRect(0, 114, 1024, 14);
    }
    g.fillStyle = "#1d2330";
    g.font = "800 72px Nunito, system-ui, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(text.toUpperCase(), 512, 66);
  });
}
