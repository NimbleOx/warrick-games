/**
 * A track as a 3D world, built from its data (`Track`): the ground, the road (a ribbon along the
 * samples, with painted edge lines and a broken centre line from a texture mapped along its
 * length), the verges, the walls by the theme (a clipped hedge, a dry-stone wall or a harbour
 * railing), the start line with a banner over the road, the milk crates, and scenery outside the
 * walls placed from the theme's seed: cottages, trees and lamp posts, and by theme a pond, a
 * church, boats on the sea. Distant hills (or the sea) and a dawn sky round it off.
 *
 * Everything that comes in numbers is instanced, and the rest is merged, so the whole world is a
 * few dozen draw calls. Built once per track; `dispose` frees it.
 *
 * Three's y is up; the sim's x and y are three's x and z. The road's surface is y = 0.
 */

import * as THREE from "three";
import { mulberry32 } from "@warrick/kit/shared/rng";
import type { Pad } from "../shared/sim";
import { CRATE_LANES, pointAt, type Track } from "../shared/tracks";
import { CRATE_COLORS, at, crateParts, merged, painted, prism } from "./items3d";

/** The texture along the road repeats about every this many units. */
const ROAD_REPEAT = 400;
const GROUND_Y = -1.5;

const hash = (i: number, k: number): number => {
  const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return s - Math.floor(s);
};

interface ProfilePoint {
  d: number;
  y: number;
  c: THREE.Color;
  /** How much the height wobbles from sample to sample (a hedge's top). */
  wob?: number;
}
type Profile = [ProfilePoint, ProfilePoint][];

const col = (c: string) => new THREE.Color(c);
const pp = (d: number, y: number, c: THREE.Color, wob = 0): ProfilePoint => ({ d, y, c, wob });

/** A profile mirrored to the other side of the road (each segment reversed, so it still faces out). */
function mirror(p: Profile): Profile {
  return p.map(([a, b]) => [
    { ...b, d: -b.d },
    { ...a, d: -a.d },
  ]);
}

/**
 * A cross-section swept round the loop. Each segment of the profile becomes a strip, facing
 * to its left (for a segment drawn towards +d, up). `u` runs along a segment, `v` along the lap
 * (in `vRepeat` units). `shade` varies each sample's colour a little.
 */
function sweep(track: Track, profile: Profile, vRepeat: number, shade = 0): THREE.BufferGeometry {
  const { n, px, py, tx, ty, cum, total } = track;
  const verts = n + 1;
  const pos: number[] = [];
  const colr: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const reps = Math.max(1, Math.round(total / vRepeat));
  const L = total / reps;
  // Normals at each sample: the average of the segments either side, so the ribbon bends smoothly.
  const nx = new Float64Array(n);
  const nz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const j = (i - 1 + n) % n;
    const ax = tx[i] + tx[j];
    const az = ty[i] + ty[j];
    const l = Math.hypot(ax, az) || 1;
    nx[i] = -az / l;
    nz[i] = ax / l;
  }
  const c = new THREE.Color();
  for (const [a, b] of profile) {
    const base = pos.length / 3;
    for (let s = 0; s < verts; s++) {
      const i = s % n;
      const k = 1 + (shade ? (hash(i, 3) - 0.5) * shade : 0);
      for (const [p, u] of [
        [a, 0],
        [b, 1],
      ] as [ProfilePoint, number][]) {
        const y = p.y + (p.wob ? (hash(i, p.d) - 0.5) * p.wob : 0);
        pos.push(px[i] + nx[i] * p.d, y, py[i] + nz[i] * p.d);
        c.copy(p.c).multiplyScalar(k);
        colr.push(c.r, c.g, c.b);
        uv.push(u, (s === n ? total : cum[i]) / L);
      }
    }
    for (let s = 0; s < n; s++) {
      const A = base + s * 2;
      const B = A + 1;
      const A1 = A + 2;
      const B1 = A + 3;
      idx.push(A, B, A1, B, B1, A1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(colr, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Tarmac with white edge lines and a broken centre line. u across the road, v along it. */
function roadTexture(road: string): THREE.CanvasTexture {
  return canvasTexture(128, 256, (g) => {
    g.fillStyle = road;
    g.fillRect(0, 0, 128, 256);
    const rnd = mulberry32(7);
    for (let i = 0; i < 2400; i++) {
      const v = rnd();
      g.fillStyle = v < 0.5 ? "rgba(0,0,0,0.10)" : "rgba(255,255,255,0.07)";
      g.fillRect(rnd() * 128, rnd() * 256, 1 + rnd() * 1.5, 1 + rnd() * 1.5);
    }
    // Two darker lines worn by tyres.
    g.fillStyle = "rgba(0,0,0,0.07)";
    g.fillRect(30, 0, 14, 256);
    g.fillRect(84, 0, 14, 256);
    g.fillStyle = "#f1eee4";
    g.fillRect(5, 0, 4, 256);
    g.fillRect(119, 0, 4, 256);
    g.fillRect(62, 0, 4, 110);
  });
}

function grassTexture(): THREE.CanvasTexture {
  return canvasTexture(128, 128, (g) => {
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 128, 128);
    const rnd = mulberry32(3);
    for (let i = 0; i < 900; i++) {
      const v = 0.8 + rnd() * 0.2;
      const c = Math.round(v * 255);
      g.fillStyle = `rgb(${c},${Math.min(255, c + 8)},${Math.round(c * 0.92)})`;
      g.fillRect(rnd() * 128, rnd() * 128, 2 + rnd() * 6, 2 + rnd() * 6);
    }
    // Mown stripes.
    g.fillStyle = "rgba(255,255,255,0.10)";
    g.fillRect(0, 0, 64, 128);
  });
}

function stoneTexture(): THREE.CanvasTexture {
  return canvasTexture(128, 64, (g) => {
    g.fillStyle = "#5d5850";
    g.fillRect(0, 0, 128, 64);
    const rnd = mulberry32(5);
    for (let row = 0; row < 4; row++) {
      let x = -rnd() * 20;
      while (x < 128) {
        const w = 14 + rnd() * 22;
        const v = 175 + rnd() * 55;
        g.fillStyle = `rgb(${v},${v * 0.95},${v * 0.86})`;
        g.beginPath();
        g.roundRect(x + 1.5, row * 16 + 1.5, w - 3, 13, 4);
        g.fill();
        x += w;
      }
    }
  });
}

function hedgeTexture(): THREE.CanvasTexture {
  return canvasTexture(64, 64, (g) => {
    g.fillStyle = "#c8d8bc";
    g.fillRect(0, 0, 64, 64);
    const rnd = mulberry32(9);
    for (let i = 0; i < 500; i++) {
      const v = 120 + rnd() * 135;
      g.fillStyle = `rgb(${v * 0.85},${v},${v * 0.7})`;
      g.beginPath();
      g.ellipse(rnd() * 64, rnd() * 64, 1.5 + rnd() * 2.5, 1 + rnd() * 1.5, rnd() * 3, 0, Math.PI * 2);
      g.fill();
    }
  });
}

function checkerTexture(): THREE.CanvasTexture {
  const t = canvasTexture(128, 16, (g) => {
    for (let i = 0; i < 16; i++)
      for (let j = 0; j < 2; j++) {
        g.fillStyle = (i + j) % 2 ? "#1d2330" : "#f7f5ee";
        g.fillRect(i * 8, j * 8, 8, 8);
      }
  });
  t.magFilter = THREE.NearestFilter;
  return t;
}

function bannerTexture(name: string): THREE.CanvasTexture {
  return canvasTexture(1024, 128, (g) => {
    g.fillStyle = "#f7f3e6";
    g.fillRect(0, 0, 1024, 128);
    g.fillStyle = "#2a4f8f";
    g.fillRect(0, 0, 1024, 12);
    g.fillRect(0, 116, 1024, 12);
    g.fillStyle = "#1d2a44";
    g.font = "800 76px Nunito, system-ui, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(name.toUpperCase(), 512, 68);
    // A milk bottle each end.
    for (const x of [70, 954]) {
      g.fillStyle = "#ffffff";
      g.beginPath();
      g.roundRect(x - 16, 40, 32, 62, 8);
      g.fill();
      g.fillRect(x - 9, 26, 18, 18);
      g.fillStyle = "#f2c230";
      g.fillRect(x - 10, 20, 20, 9);
      g.strokeStyle = "#1d2a44";
      g.lineWidth = 3;
      g.strokeRect(x - 16, 40, 32, 62);
    }
  });
}

/** Whitewash and windows, with a door, for a cottage's walls (tinted by the instance's colour). */
function cottageTexture(): THREE.CanvasTexture {
  return canvasTexture(128, 64, (g) => {
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 128, 64);
    g.fillStyle = "#3a3f4c";
    for (const x of [14, 88]) g.fillRect(x, 16, 24, 20);
    g.fillStyle = "#ffd98a";
    for (const x of [14, 88]) {
      g.fillRect(x + 2, 18, 9, 7);
      g.fillRect(x + 13, 18, 9, 7);
      g.fillRect(x + 2, 27, 9, 7);
      g.fillRect(x + 13, 27, 9, 7);
    }
    g.fillStyle = "#5a3b2e";
    g.fillRect(54, 26, 20, 38);
    g.fillStyle = "rgba(0,0,0,0.08)";
    g.fillRect(0, 58, 128, 6);
  });
}

/** One instanced mesh from a geometry and the transforms (and colours) of its copies. */
function instanced(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  items: { m: THREE.Matrix4; c?: THREE.Color }[],
  shadow = true,
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
  mesh.count = items.length;
  items.forEach((it, i) => {
    mesh.setMatrixAt(i, it.m);
    if (it.c) mesh.setColorAt(i, it.c);
  });
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

const m4 = (x: number, y: number, z: number, ry = 0, sx = 1, sy = sx, sz = sx): THREE.Matrix4 =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry),
    new THREE.Vector3(sx, sy, sz),
  );

interface Spot {
  x: number;
  z: number;
  r: number;
}

export class TrackModel {
  readonly root = new THREE.Group();
  /** Towards the sun (for the sky and the light), and its light colour. */
  readonly sunDir: THREE.Vector3;
  /** The middle of the track and the radius that holds it all. */
  readonly middle: { x: number; z: number; r: number };
  /** The start line: its middle and the way across it (for confetti). */
  readonly line: { x: number; z: number; ax: number; az: number };
  private readonly owned: { dispose(): void }[] = [];
  private readonly crates: THREE.InstancedMesh;
  private readonly crateTops: THREE.InstancedMesh;
  /** Each crate's pop-in: seconds since it came back (large: settled), or −1 while it's away. */
  private readonly back: number[];
  private readonly spots: Spot[] = [];
  /** The road's centre line as points, for keeping scenery off it. */
  private readonly grid = new Map<number, number[]>();
  private readonly m = new THREE.Matrix4();

  constructor(readonly track: Track) {
    const t = track;
    const theme = t.theme;
    const W = t.wall;
    const H = t.half;
    this.middle = { x: (t.minX + t.maxX) / 2, z: (t.minY + t.maxY) / 2, r: Math.hypot(t.maxX - t.minX, t.maxY - t.minY) / 2 };
    // The sun: low, ahead and to the left of the start straight.
    const sunAz = t.heading[0] - 0.55;
    this.sunDir = new THREE.Vector3(Math.cos(sunAz), 0.42, Math.sin(sunAz)).normalize();
    const p0 = pointAt(t, 0, 0);
    this.line = { x: p0.x, z: p0.y, ax: -Math.sin(p0.a), az: Math.cos(p0.a) };
    for (let i = 0; i < t.n; i++) {
      const key = this.cell(t.px[i], t.py[i]);
      const list = this.grid.get(key) ?? [];
      list.push(i);
      this.grid.set(key, list);
    }

    const own = <T extends { dispose(): void }>(x: T): T => {
      this.owned.push(x);
      return x;
    };
    const add = <T extends THREE.Object3D>(o: T): T => {
      this.root.add(o);
      return o;
    };
    const harbour = theme.scenery.includes("boat");
    const seaZ = t.maxY + 260;

    // The ground: grass to the hills (or to the quay, on the harbour).
    const grassTex = own(grassTexture());
    grassTex.repeat.set(60, 60);
    const groundCol = col(theme.grass).multiplyScalar(0.86);
    const groundSize = 30000;
    const ground = add(
      new THREE.Mesh(
        own(new THREE.PlaneGeometry(groundSize, harbour ? seaZ + 15000 - this.middle.z : groundSize).rotateX(-Math.PI / 2)),
        own(new THREE.MeshLambertMaterial({ color: groundCol, map: grassTex })),
      ),
    );
    ground.position.set(this.middle.x, GROUND_Y, harbour ? (seaZ + this.middle.z - 15000) / 2 : this.middle.z);
    if (harbour) grassTex.repeat.set(60, (60 * (seaZ + 15000 - this.middle.z)) / groundSize);
    ground.receiveShadow = true;

    if (harbour) {
      const sea = add(
        new THREE.Mesh(
          own(new THREE.PlaneGeometry(40000, 16000).rotateX(-Math.PI / 2)),
          own(new THREE.MeshStandardMaterial({ color: "#4f8aa3", roughness: 0.18, metalness: 0.15 })),
        ),
      );
      sea.position.set(this.middle.x, -14, seaZ + 8000);
      const quay = add(
        new THREE.Mesh(own(new THREE.BoxGeometry(40000, 16, 14)), own(new THREE.MeshLambertMaterial({ color: "#a89f8e" }))),
      );
      quay.position.set(this.middle.x, GROUND_Y - 8 + 0.4, seaZ);
      quay.receiveShadow = true;
    }

    // The road.
    const roadTex = own(roadTexture(theme.road));
    roadTex.anisotropy = 8;
    const white = col("#ffffff");
    const road = add(
      new THREE.Mesh(
        own(sweep(t, [[pp(-H, 0, white), pp(H, 0, white)]], ROAD_REPEAT)),
        own(new THREE.MeshLambertMaterial({ map: roadTex })),
      ),
    );
    road.receiveShadow = true;

    // The verges: a dusty edge by the road, then grass, dipping a little to the wall.
    const sand = col("#c2ae86");
    const grass = col(theme.grass);
    const grass2 = col(theme.grass).multiplyScalar(0.92);
    const vergeR: Profile = [
      [pp(H, 0, sand), pp(H + 10, -0.6, grass)],
      [pp(H + 10, -0.6, grass), pp(W + 6, GROUND_Y, grass2)],
    ];
    const vergeTex = own(grassTexture());
    const verges = add(
      new THREE.Mesh(
        own(sweep(t, [...vergeR, ...mirror(vergeR)], 300, 0.06)),
        own(new THREE.MeshLambertMaterial({ vertexColors: true, map: vergeTex })),
      ),
    );
    verges.receiveShadow = true;

    this.buildWalls(own, add);
    this.buildStart(own, add);

    // Crates.
    const cp = crateParts();
    own(cp.geo);
    own(cp.mat);
    own(cp.tops);
    const topsMat = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4 }));
    const items = t.crates.map((c) => ({
      m: m4(c.x, 0, c.y),
      c: col(CRATE_COLORS[Math.max(0, CRATE_LANES.indexOf(c.d)) % CRATE_COLORS.length]),
    }));
    this.crates = add(instanced(cp.geo, cp.mat, items));
    this.crateTops = add(
      instanced(
        cp.tops,
        topsMat,
        items.map((i) => ({ m: i.m })),
        false,
      ),
    );
    this.crates.frustumCulled = this.crateTops.frustumCulled = false;
    this.back = t.crates.map(() => 10);

    this.buildScenery(own, add, harbour, seaZ);
    this.buildHills(own, add, harbour, seaZ);
  }

  private cell(x: number, z: number): number {
    return Math.floor(x / 400) * 100003 + Math.floor(z / 400);
  }

  /** The distance from (x, z) to the nearest sample of the centre line (to within about 15). */
  distToRoad(x: number, z: number): number {
    const t = this.track;
    let best = Infinity;
    const cx = Math.floor(x / 400);
    const cz = Math.floor(z / 400);
    // Search outwards ring by ring; samples are dense enough that the first hit settles it within a ring.
    for (let r = 0; r < 40; r++) {
      for (let i = -r; i <= r; i++)
        for (let j = -r; j <= r; j++) {
          if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
          const list = this.grid.get((cx + i) * 100003 + (cz + j));
          if (!list) continue;
          for (const s of list) best = Math.min(best, Math.hypot(t.px[s] - x, t.py[s] - z));
        }
      if (best < (r - 1) * 400) break;
    }
    return best;
  }

  /** Whether a round thing of radius r fits at (x, z) clear of the road (by `gap` past the wall) and of what's placed. */
  private fits(x: number, z: number, r: number, gap: number): boolean {
    if (this.distToRoad(x, z) < this.track.wall + gap + r) return false;
    for (const s of this.spots) if (Math.hypot(s.x - x, s.z - z) < s.r + r) return false;
    return true;
  }

  private buildWalls(own: <T extends { dispose(): void }>(x: T) => T, add: <T extends THREE.Object3D>(o: T) => T): void {
    const t = this.track;
    const W = t.wall;
    const y0 = GROUND_Y;
    if (t.theme.wall === "hedge") {
      const h = 30;
      const T = 24;
      const side = col("#4f7f3a");
      const top = col("#6c9a48");
      const p: Profile = [
        [pp(W, y0, side), pp(W, h - 5, side, 4)],
        [pp(W, h - 5, side, 4), pp(W + 6, h, top, 5)],
        [pp(W + 6, h, top, 5), pp(W + T - 6, h, top, 5)],
        [pp(W + T - 6, h, top, 5), pp(W + T, h - 5, side, 4)],
        [pp(W + T, h - 5, side, 4), pp(W + T, y0, side)],
      ];
      const tex = own(hedgeTexture());
      const mesh = add(
        new THREE.Mesh(
          own(sweep(t, [...p, ...mirror(p)], 60, 0.12)),
          own(new THREE.MeshLambertMaterial({ vertexColors: true, map: tex })),
        ),
      );
      mesh.castShadow = mesh.receiveShadow = true;
    } else if (t.theme.wall === "stone") {
      const h = 20;
      const T = 14;
      const c = col("#e2d8c4");
      const cap = col("#cfc4ae");
      const p: Profile = [
        [pp(W, y0, c), pp(W + 1, h - 3, c)],
        [pp(W - 1, h - 3, cap), pp(W - 1, h, cap)],
        [pp(W - 1, h, cap, 2), pp(W + T + 1, h, cap, 2)],
        [pp(W + T + 1, h, cap), pp(W + T + 1, h - 3, cap)],
        [pp(W + T - 1, h - 3, c), pp(W + T, y0, c)],
      ];
      const tex = own(stoneTexture());
      const mesh = add(
        new THREE.Mesh(
          own(sweep(t, [...p, ...mirror(p)], 64, 0.1)),
          own(new THREE.MeshLambertMaterial({ vertexColors: true, map: tex })),
        ),
      );
      mesh.castShadow = mesh.receiveShadow = true;
    } else {
      // The harbour railing: a low kerb, posts, and two rails.
      const kerb = col("#cfcac0");
      const rail = col("#2f7486");
      const k: Profile = [
        [pp(W, y0, kerb), pp(W, 6, kerb)],
        [pp(W, 6, kerb), pp(W + 10, 6, kerb)],
        [pp(W + 10, 6, kerb), pp(W + 10, y0, kerb)],
      ];
      const r = (y: number, s: number): Profile => [
        [pp(W + 5 - s, y - s, rail), pp(W + 5 - s, y + s, rail)],
        [pp(W + 5 - s, y + s, rail), pp(W + 5 + s, y + s, rail)],
        [pp(W + 5 + s, y + s, rail), pp(W + 5 + s, y - s, rail)],
      ];
      const all = [...k, ...r(17, 1.4), ...r(29, 1.8)];
      const mesh = add(
        new THREE.Mesh(
          own(sweep(t, [...all, ...mirror(all)], 60, 0.05)),
          own(new THREE.MeshLambertMaterial({ vertexColors: true })),
        ),
      );
      mesh.castShadow = mesh.receiveShadow = true;
      const posts: { m: THREE.Matrix4 }[] = [];
      for (let i = 0; i < t.n; i += 2) {
        const nx = -t.ty[i];
        const nz = t.tx[i];
        for (const s of [-1, 1]) posts.push({ m: m4(t.px[i] + nx * s * (W + 5), 0, t.py[i] + nz * s * (W + 5)) });
      }
      add(
        instanced(
          own(new THREE.CylinderGeometry(1.6, 1.6, 30, 6).translate(0, 15, 0)),
          own(new THREE.MeshLambertMaterial({ color: rail })),
          posts,
          false,
        ),
      );
    }
  }

  private buildStart(own: <T extends { dispose(): void }>(x: T) => T, add: <T extends THREE.Object3D>(o: T) => T): void {
    const t = this.track;
    const H = t.half;
    const p = pointAt(t, 0, 0);
    // The chequered line.
    const checker = add(
      new THREE.Mesh(
        own(new THREE.PlaneGeometry(2 * H, 20).rotateX(-Math.PI / 2).rotateY(Math.PI / 2)),
        own(
          new THREE.MeshLambertMaterial({
            map: own(checkerTexture()),
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
          }),
        ),
      ),
    );
    checker.position.set(p.x, 0.05, p.y);
    checker.rotation.y = -p.a;
    checker.receiveShadow = true;

    // Grid boxes: a white bar ahead of each place and a short stroke at its outer side.
    const marks: THREE.BufferGeometry[] = [];
    for (const g of t.grid) {
      const fx = Math.cos(g.a);
      const fz = Math.sin(g.a);
      const bar = at(
        new THREE.PlaneGeometry(40, 3).rotateX(-Math.PI / 2).rotateY(Math.PI / 2),
        g.x + fx * 36,
        0.04,
        g.y + fz * 36,
        0,
        -g.a,
      );
      marks.push(painted(bar, "#f1eee4"));
    }
    add(
      new THREE.Mesh(
        own(merged(marks)),
        own(
          new THREE.MeshLambertMaterial({
            vertexColors: true,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
          }),
        ),
      ),
    ).receiveShadow = true;

    // The banner: a gantry over the road with the track's name both ways.
    const span = H + 40;
    const gantry = new THREE.Group();
    gantry.position.set(p.x, 0, p.y);
    gantry.rotation.y = -p.a;
    const frame = merged([
      painted(at(new THREE.CylinderGeometry(3, 3.5, 150, 8), 0, 75, -span), "#2a4f8f"),
      painted(at(new THREE.CylinderGeometry(3, 3.5, 150, 8), 0, 75, span), "#2a4f8f"),
      painted(at(new THREE.BoxGeometry(4, 4, 2 * span + 8), 0, 148, 0), "#2a4f8f"),
    ]);
    const fm = new THREE.Mesh(own(frame), own(new THREE.MeshLambertMaterial({ vertexColors: true })));
    fm.castShadow = true;
    gantry.add(fm);
    const face = own(new THREE.MeshLambertMaterial({ map: own(bannerTexture(t.name)) }));
    const edge = own(new THREE.MeshLambertMaterial({ color: "#2a4f8f" }));
    const board = new THREE.Mesh(own(new THREE.BoxGeometry(3, 34, 2 * span - 20)), [face, face, edge, edge, edge, edge]);
    board.position.y = 128;
    board.castShadow = true;
    gantry.add(board);
    add(gantry);
  }

  private buildScenery(
    own: <T extends { dispose(): void }>(x: T) => T,
    add: <T extends THREE.Object3D>(o: T) => T,
    harbour: boolean,
    seaZ: number,
  ): void {
    const t = this.track;
    const kinds = t.theme.scenery;
    const rnd = mulberry32(t.theme.seed);
    const W = t.wall;
    const onLand = (z: number, r: number) => !harbour || z + r < seaZ - 40;
    const nrm = (i: number) => ({ x: -t.ty[i], z: t.tx[i] });

    // A church: near the road, a good clear spot.
    if (kinds.includes("church")) {
      for (let tries = 0; tries < 400; tries++) {
        const i = Math.floor(rnd() * t.n);
        const s = rnd() < 0.5 ? -1 : 1;
        const d = W + 260 + rnd() * 200;
        const n = nrm(i);
        const x = t.px[i] + n.x * s * d;
        const z = t.py[i] + n.z * s * d;
        if (!onLand(z, 200) || !this.fits(x, z, 190, 40)) continue;
        this.spots.push({ x, z, r: 190 });
        const stone = "#d8cdb8";
        const slate = "#59606e";
        const g = merged([
          painted(at(new THREE.BoxGeometry(220, 80, 100), 0, 40, 0), stone),
          painted(at(prism(226, 55, 112), 0, 80, 0), slate),
          painted(at(new THREE.BoxGeometry(64, 170, 64), 140, 85, 0), stone),
          painted(at(new THREE.BoxGeometry(70, 8, 70), 140, 172, 0), "#c9bea8"),
          painted(at(new THREE.ConeGeometry(42, 140, 4), 140, 246, 0, 0, Math.PI / 4), slate),
          painted(at(new THREE.CylinderGeometry(12, 12, 2, 16), 140, 130, 32.5, Math.PI / 2), "#f3efe2"),
          painted(at(new THREE.BoxGeometry(14, 40, 3), 0, 50, 51), "#6c7fa8"),
          painted(at(new THREE.BoxGeometry(14, 40, 3), -60, 50, 51), "#6c7fa8"),
          painted(at(new THREE.BoxGeometry(14, 40, 3), 60, 50, 51), "#6c7fa8"),
        ]);
        const church = add(new THREE.Mesh(own(g), own(new THREE.MeshLambertMaterial({ vertexColors: true }))));
        church.position.set(x, GROUND_Y, z);
        // Its long side (and windows) to the road.
        church.rotation.y = Math.atan2(-n.x * s, -n.z * s);
        church.castShadow = church.receiveShadow = true;
        break;
      }
    }

    // A pond: the clearest spot in the infield (or anywhere).
    if (kinds.includes("pond")) {
      let best: Spot | null = null;
      for (let tries = 0; tries < 300; tries++) {
        const x = t.minX + rnd() * (t.maxX - t.minX);
        const z = t.minY + rnd() * (t.maxY - t.minY);
        const r = Math.min(360, this.distToRoad(x, z) - W - 90);
        if (r < 120 || !onLand(z, r)) continue;
        if (this.spots.some((s) => Math.hypot(s.x - x, s.z - z) < s.r + r)) continue;
        if (!best || r > best.r) best = { x, z, r };
      }
      if (best) {
        this.spots.push({ ...best, r: best.r + 30 });
        const shape = new THREE.Shape();
        const N = 28;
        for (let i = 0; i <= N; i++) {
          const a = (i / N) * Math.PI * 2;
          const rr = best.r * (0.85 + 0.15 * Math.sin(a * 3 + 1) + 0.06 * Math.sin(a * 7));
          if (i === 0) shape.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
          else shape.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
        }
        const bank = add(
          new THREE.Mesh(
            own(new THREE.ShapeGeometry(shape, 1).rotateX(-Math.PI / 2).scale(1.12, 1, 1.12)),
            own(new THREE.MeshLambertMaterial({ color: "#a89a70" })),
          ),
        );
        bank.position.set(best.x, GROUND_Y + 0.3, best.z);
        bank.receiveShadow = true;
        const water = add(
          new THREE.Mesh(
            own(new THREE.ShapeGeometry(shape, 1).rotateX(-Math.PI / 2)),
            own(new THREE.MeshStandardMaterial({ color: "#5d93ad", roughness: 0.12, metalness: 0.2 })),
          ),
        );
        water.position.set(best.x, GROUND_Y + 0.8, best.z);
        water.receiveShadow = true;
        // Ducks.
        const ducks: THREE.BufferGeometry[] = [];
        for (let i = 0; i < 5; i++) {
          const a = rnd() * Math.PI * 2;
          const rr = rnd() * best.r * 0.55;
          const dx = best.x + Math.cos(a) * rr;
          const dz = best.z + Math.sin(a) * rr;
          const ry = rnd() * Math.PI * 2;
          const duck = merged([
            painted(at(new THREE.SphereGeometry(7, 8, 6), 0, 3, 0, 0, 0, 0, 1.4, 0.8, 1), "#fbfaf4"),
            painted(at(new THREE.SphereGeometry(4, 8, 6), 8, 9, 0), "#fbfaf4"),
            painted(at(new THREE.ConeGeometry(1.8, 5, 6), 13, 9, 0, 0, 0, -Math.PI / 2), "#f2a33a"),
          ]);
          ducks.push(duck.applyMatrix4(m4(dx, GROUND_Y + 1, dz, ry)));
        }
        add(new THREE.Mesh(own(merged(ducks)), own(new THREE.MeshLambertMaterial({ vertexColors: true })))).castShadow = true;
      }
    }

    // Lamp posts along the outside of the wall, every so often, alternating sides.
    if (kinds.includes("lamp")) {
      const lamps: { m: THREE.Matrix4 }[] = [];
      let side = 1;
      for (let i = 4; i < t.n; i += 9) {
        side = -side;
        const n = nrm(i);
        const d = W + 34;
        const x = t.px[i] + n.x * side * d;
        const z = t.py[i] + n.z * side * d;
        if (!onLand(z, 10) || !this.fits(x, z, 6, 20)) continue;
        this.spots.push({ x, z, r: 10 });
        // The arm reaches back over the wall towards the road.
        lamps.push({ m: m4(x, GROUND_Y, z, Math.atan2(n.z * side, -n.x * side) + Math.PI) });
      }
      const post = merged([
        painted(new THREE.CylinderGeometry(1.6, 2.4, 84, 6).translate(0, 42, 0), "#2d3a35"),
        painted(new THREE.BoxGeometry(22, 2, 2).translate(-10, 82, 0), "#2d3a35"),
        painted(new THREE.CylinderGeometry(4.5, 4, 2, 6).translate(-20, 83, 0), "#2d3a35"),
      ]);
      add(instanced(own(post), own(new THREE.MeshLambertMaterial({ vertexColors: true })), lamps));
      add(
        instanced(
          own(new THREE.CylinderGeometry(3.2, 2.4, 7, 6).translate(-20, 78, 0)),
          own(new THREE.MeshBasicMaterial({ color: "#ffd88a" })),
          lamps,
          false,
        ),
      );
    }

    // Cottages along the road, facing it.
    if (kinds.includes("cottage")) {
      const walls: { m: THREE.Matrix4; c: THREE.Color }[] = [];
      const roofs: { m: THREE.Matrix4; c: THREE.Color }[] = [];
      const chimneys: { m: THREE.Matrix4 }[] = [];
      const wash = ["#f7f2e4", "#f3e3c4", "#efd3c8", "#e4eadb", "#f6f0d0", "#dfe6ec"].map(col);
      const roofC = ["#5a5f6c", "#a5583e", "#bf9e5a", "#6b4a3e"].map(col);
      for (let i = 0; i < t.n; i += 3) {
        if (rnd() > (harbour ? 0.6 : 0.5)) continue;
        const s = rnd() < 0.5 ? -1 : 1;
        const n = nrm(i);
        const sx = 0.85 + rnd() * 0.5;
        const d = W + 120 + rnd() * (rnd() < 0.7 ? 80 : 500);
        const x = t.px[i] + n.x * s * d;
        const z = t.py[i] + n.z * s * d;
        const r = 62 * sx;
        if (!onLand(z, r) || !this.fits(x, z, r, 70)) continue;
        this.spots.push({ x, z, r });
        // Front (+z of the model) towards the road.
        const ry = Math.atan2(-n.x * s, -n.z * s);
        const m = m4(x, GROUND_Y, z, ry, sx, 0.9 + rnd() * 0.3, 1);
        walls.push({ m, c: wash[Math.floor(rnd() * wash.length)] });
        roofs.push({ m, c: roofC[Math.floor(rnd() * roofC.length)] });
        chimneys.push({ m: m.clone().multiply(new THREE.Matrix4().makeTranslation(rnd() < 0.5 ? -40 : 40, 0, 0)) });
      }
      const ctex = own(cottageTexture());
      ctex.wrapS = ctex.wrapT = THREE.ClampToEdgeWrapping;
      add(
        instanced(
          own(new THREE.BoxGeometry(110, 50, 70).translate(0, 25, 0)),
          own(new THREE.MeshLambertMaterial({ map: ctex })),
          walls,
        ),
      );
      add(
        instanced(own(prism(122, 42, 84).translate(0, 50, 0)), own(new THREE.MeshLambertMaterial({ flatShading: true })), roofs),
      );
      add(
        instanced(
          own(new THREE.BoxGeometry(14, 30, 14).translate(0, 80, 0)),
          own(new THREE.MeshLambertMaterial({ color: "#9c5a44" })),
          chimneys,
        ),
      );
    }

    // Boats on the sea.
    if (kinds.includes("boat") && harbour) {
      const hulls: { m: THREE.Matrix4; c: THREE.Color }[] = [];
      const hullC = ["#e8413c", "#2f7fe0", "#f4f1e8", "#1fb8b0", "#f5c52a"].map(col);
      for (let i = 0; i < 18; i++) {
        const x = t.minX - 400 + rnd() * (t.maxX - t.minX + 800);
        const z = seaZ + 180 + rnd() * 1400;
        hulls.push({ m: m4(x, -14, z, rnd() * Math.PI * 2, 0.8 + rnd() * 0.6), c: hullC[i % hullC.length] });
      }
      const hull = new THREE.CylinderGeometry(22, 14, 90, 8, 1, false, Math.PI / 2, Math.PI)
        .rotateZ(Math.PI / 2)
        .rotateX(Math.PI)
        .translate(0, 8, 0);
      const boatMat = own(new THREE.MeshLambertMaterial({ flatShading: true }));
      add(instanced(own(hull), boatMat, hulls));
      const top = merged([
        painted(at(new THREE.BoxGeometry(28, 16, 24), -8, 16, 0), "#f7f4ea"),
        painted(at(new THREE.CylinderGeometry(1.2, 1.2, 80, 5), 14, 46, 0), "#8a6a4a"),
        painted(at(new THREE.BoxGeometry(6, 4, 46), 14, 70, 0), "#8a6a4a"),
      ]);
      add(
        instanced(
          own(top),
          own(new THREE.MeshLambertMaterial({ vertexColors: true })),
          hulls.map((h) => ({ m: h.m })),
        ),
      );
    }

    // Trees wherever there's room: thick near the road, thinning out.
    if (kinds.includes("tree")) {
      const trunks: { m: THREE.Matrix4 }[] = [];
      const crowns: { m: THREE.Matrix4; c: THREE.Color }[] = [];
      const greens = ["#4f8a3a", "#5c9a42", "#3f7a36", "#6aa04a", "#7a9a3a"].map(col);
      const many = harbour ? 160 : t.theme.wall === "hedge" ? 420 : 320;
      const pad = 1600;
      for (let tries = 0; tries < many * 6 && trunks.length < many; tries++) {
        let x: number;
        let z: number;
        if (rnd() < 0.55) {
          const i = Math.floor(rnd() * t.n);
          const s = rnd() < 0.5 ? -1 : 1;
          const n = nrm(i);
          const d = W + 60 + rnd() * rnd() * 900;
          x = t.px[i] + n.x * s * d;
          z = t.py[i] + n.z * s * d;
        } else {
          x = t.minX - pad + rnd() * (t.maxX - t.minX + 2 * pad);
          z = t.minY - pad + rnd() * (t.maxY - t.minY + 2 * pad);
        }
        const s = 0.7 + rnd() * 0.7;
        const r = 34 * s;
        if (!onLand(z, r) || !this.fits(x, z, r, 40)) continue;
        this.spots.push({ x, z, r: r * 0.8 });
        const ry = rnd() * Math.PI * 2;
        trunks.push({ m: m4(x, GROUND_Y, z, ry, s) });
        crowns.push({
          m: m4(x, GROUND_Y, z, ry, s * (0.9 + rnd() * 0.25), s * (0.85 + rnd() * 0.45), s),
          c: greens[Math.floor(rnd() * greens.length)],
        });
      }
      add(
        instanced(
          own(new THREE.CylinderGeometry(4, 6, 60, 5).translate(0, 30, 0)),
          own(new THREE.MeshLambertMaterial({ color: "#6b4f3a" })),
          trunks,
        ),
      );
      add(
        instanced(
          own(new THREE.IcosahedronGeometry(38, 1).scale(1, 1.15, 1).translate(0, 88, 0)),
          own(new THREE.MeshLambertMaterial({ flatShading: true })),
          crowns,
        ),
      );
    }
  }

  /** Low hills in a ring far off, hazy in the fog (none over the sea). */
  private buildHills(
    own: <T extends { dispose(): void }>(x: T) => T,
    add: <T extends THREE.Object3D>(o: T) => T,
    harbour: boolean,
    seaZ: number,
  ): void {
    const rnd = mulberry32(this.track.theme.seed + 99);
    const parts: THREE.BufferGeometry[] = [];
    const { x: mx, z: mz, r } = this.middle;
    const greens = ["#7e9a6a", "#8aa274", "#6f8d60", "#97a77c"];
    const N = 30;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2 + rnd() * 0.2;
      const d = r + 2600 + rnd() * 2600;
      const x = mx + Math.cos(a) * d;
      const z = mz + Math.sin(a) * d;
      if (harbour && z > seaZ - 400) continue;
      const rad = 1400 + rnd() * 1600;
      const h = 260 + rnd() * 520;
      parts.push(
        painted(
          at(
            new THREE.SphereGeometry(1, 12, 5, 0, Math.PI * 2, 0, Math.PI / 2),
            x,
            GROUND_Y - 30,
            z,
            0,
            rnd() * 3,
            0,
            rad,
            h,
            rad * (0.6 + rnd() * 0.5),
          ),
          greens[i % greens.length],
        ),
      );
    }
    if (!parts.length) return;
    const hills = add(
      new THREE.Mesh(own(merged(parts)), own(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }))),
    );
    hills.receiveShadow = false;
  }

  /** The crates: turning and bobbing, gone while away, popping back. `refill` 0 is there. */
  update(pads: Pad[], seconds: number, dt: number): void {
    const t = this.track;
    for (let i = 0; i < t.crates.length; i++) {
      const c = t.crates[i];
      const away = (pads[i]?.refill ?? 0) > 0;
      if (away) this.back[i] = -1;
      else if (this.back[i] < 0) this.back[i] = 0;
      else this.back[i] += dt;
      let s = 0;
      if (!away) {
        const p = Math.min(1, this.back[i] / 0.35);
        // Pop in with a little overshoot.
        const c1 = 2.2;
        const q = p - 1;
        s = 1 + (c1 + 1) * q * q * q + c1 * q * q;
      }
      const bob = 7 + Math.sin(seconds * 2.4 + i * 1.3) * 3;
      this.m.compose(
        new THREE.Vector3(c.x, bob, c.y),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), seconds * 1.3 + i * 0.7),
        new THREE.Vector3(s, s, s),
      );
      this.crates.setMatrixAt(i, this.m);
      this.crateTops.setMatrixAt(i, this.m);
    }
    this.crates.instanceMatrix.needsUpdate = true;
    this.crateTops.instanceMatrix.needsUpdate = true;
  }

  /** A crate's colour (for its slats when taken). */
  crateColor(i: number): string {
    const c = this.track.crates[i];
    return c ? CRATE_COLORS[Math.max(0, CRATE_LANES.indexOf(c.d)) % CRATE_COLORS.length] : CRATE_COLORS[0];
  }

  dispose(): void {
    for (const o of this.owned) o.dispose();
    this.owned.length = 0;
  }
}
