/**
 * A stage in 3D, built from its data alone: the sim's x/y plane is the track, given depth. The
 * ground is extruded from the stage's polylines (a driving lane with verges on top, the earth's
 * layers in the cut face), movers are solid pieces posed by the stage clock, checkpoints and the
 * finish are gates, and scenery in layers behind and in front is laid out from a seed and a theme
 * picked by the stage's index. Nothing here knows any stage by name.
 */

import * as THREE from "three";
import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { moverPose } from "../shared/sim";
import { groundAt, type Mover, type Stage } from "../shared/stages";
import { themeFor, type Theme } from "./theme";

/** The lane's half-width: cars drive at z 0, their wheels at about ±34. */
export const LANE = 72;
/** The top of the ground runs back to here (where the near scenery stands) and forward to the lip. */
const BACK = -560;
export const FRONT = 120;
/** How far down the cut face goes. */
const BOTTOM = -3400;
/** A pit's floor is deep below everything: anything lower than this isn't ground worth sampling. */
const PIT_Y = -1000;

const tmpColor = new THREE.Color();
const tmpColor2 = new THREE.Color();

/** Vertices, normals and colours for one mesh, with quads that face where they should. */
class Geo {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  idx: number[] = [];

  vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, c: THREE.Color): number {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.col.push(c.r, c.g, c.b);
    return this.pos.length / 3 - 1;
  }

  /** A quad a b c d (round its edge), wound to face along (nx, ny, nz). */
  quad(a: number, b: number, c: number, d: number, nx: number, ny: number, nz: number): void {
    const p = this.pos;
    const ax = p[a * 3];
    const ay = p[a * 3 + 1];
    const az = p[a * 3 + 2];
    const ux = p[b * 3] - ax;
    const uy = p[b * 3 + 1] - ay;
    const uz = p[b * 3 + 2] - az;
    const vx = p[c * 3] - ax;
    const vy = p[c * 3 + 1] - ay;
    const vz = p[c * 3 + 2] - az;
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    if (cx * nx + cy * ny + cz * nz >= 0) this.idx.push(a, b, c, a, c, d);
    else this.idx.push(a, c, b, a, d, c);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const col = (hex: string) => new THREE.Color(hex);

/** A run of ground that isn't a wall: points, and a normal at each (smoothed, split at corners). */
interface Run {
  xs: number[];
  ys: number[];
  nx: number[];
  ny: number[];
}

/** Splits the polyline into runs (at walls and sharp corners), each subdivided to `step` or less. */
function runsOf(line: number[], step: number): { runs: Run[]; walls: [number, number, number][] } {
  const runs: Run[] = [];
  const walls: [number, number, number][] = [];
  let run: Run | null = null;
  let lastDir: [number, number] | null = null;
  const n = line.length / 2;
  for (let i = 0; i + 1 < n; i++) {
    const ax = line[2 * i];
    const ay = line[2 * i + 1];
    const bx = line[2 * i + 2];
    const by = line[2 * i + 3];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    if (Math.abs(dx) < 2) {
      walls.push([ax, ay, by]);
      run = null;
      lastDir = null;
      continue;
    }
    const ux = dx / len;
    const uy = dy / len;
    if (run && lastDir && ux * lastDir[0] + uy * lastDir[1] < Math.cos((38 * Math.PI) / 180)) run = null;
    if (!run) {
      run = { xs: [ax], ys: [ay], nx: [-uy], ny: [ux] };
      runs.push(run);
    } else {
      // Average this segment's normal into the shared point.
      const k = run.nx.length - 1;
      const mx = run.nx[k] - uy;
      const my = run.ny[k] + ux;
      const ml = Math.hypot(mx, my) || 1;
      run.nx[k] = mx / ml;
      run.ny[k] = my / ml;
    }
    const parts = Math.max(1, Math.ceil(len / step));
    for (let j = 1; j <= parts; j++) {
      run.xs.push(ax + (dx * j) / parts);
      run.ys.push(ay + (dy * j) / parts);
      run.nx.push(-uy);
      run.ny.push(ux);
    }
    lastDir = [ux, uy];
  }
  return { runs, walls };
}

/** A soft wave for the layers in the cut face, so they don't look ruled. */
function wave(x: number, k: number, seed: number): number {
  return Math.sin(x * 0.0023 * (1 + k * 0.37) + seed + k * 1.9) * (3 + k * 2.2) + Math.sin(x * 0.0071 + k * 4.1 + seed) * 2;
}

/** Depths below the surface where the cut face's layers change. */
const LAYERS = [6, 16, 42, 96, 190, 340];

function buildGround(stage: Stage, th: Theme, seed: number): THREE.Mesh {
  const geo = new Geo();
  // Across the top, back to front: verge, lane (with two ruts), verge, the lip.
  const stops: [number, string, number][] = [
    [BACK, th.vergeBack, 0],
    [-150, th.vergeBack, 0],
    [-84, th.verge, 0],
    [-LANE, th.verge, 0],
    [-LANE, th.lane, 0],
    [-44, th.lane, 0],
    [-38, th.rut, 0],
    [-28, th.rut, 0],
    [-22, th.lane, 0],
    [22, th.lane, 0],
    [28, th.rut, 0],
    [38, th.rut, 0],
    [44, th.lane, 0],
    [LANE, th.lane, 0],
    [LANE, th.verge, 0],
    [96, th.lip, 0],
    [FRONT - 6, th.lip, -1],
    [FRONT, th.strata[0], -6],
  ];
  const stopCols = stops.map((s) => col(s[1]));
  const strata = th.strata.map(col);

  for (const line0 of stage.ground) {
    // Banks beyond the walls at either end, so the ends are solid ground, not a card's edge.
    const line = [line0[0] - 1400, line0[1], ...line0, line0[line0.length - 2] + 1400, line0[line0.length - 1]];
    const { runs, walls } = runsOf(line, 40);
    for (const r of runs) {
      const n = r.xs.length;
      // The top.
      const rows: number[][] = [];
      for (let i = 0; i < n; i++) {
        const row: number[] = [];
        const x = r.xs[i];
        const y = r.ys[i];
        // A little variation along the verges, so they're not flat paint.
        const v = 0.94 + 0.06 * Math.sin(x * 0.013 + seed) * Math.sin(x * 0.0041 + 1.3);
        for (let k = 0; k < stops.length; k++) {
          const [z, , dy] = stops[k];
          tmpColor.copy(stopCols[k]);
          if (k < 4 || k > 13) tmpColor.multiplyScalar(v);
          const lip = k === stops.length - 1;
          row.push(
            geo.vert(x, y + dy, z, lip ? r.nx[i] * 0.4 : r.nx[i], lip ? r.ny[i] * 0.5 : r.ny[i], lip ? 0.75 : 0, tmpColor),
          );
        }
        rows.push(row);
      }
      for (let i = 0; i + 1 < n; i++) {
        for (let k = 0; k + 1 < stops.length; k++) {
          if (stops[k][0] === stops[k + 1][0]) continue;
          geo.quad(rows[i][k], rows[i + 1][k], rows[i + 1][k + 1], rows[i][k + 1], r.nx[i], r.ny[i], 0);
        }
      }
      // The cut face: layers following the surface, then down to the bottom.
      for (let k = 0; k <= LAYERS.length; k++) {
        const top: number[] = [];
        const bot: number[] = [];
        const c = strata[Math.min(k, strata.length - 1)];
        for (let i = 0; i < n; i++) {
          const x = r.xs[i];
          const y = r.ys[i] - 6;
          const d0 = k === 0 ? 0 : LAYERS[k - 1] + wave(x, k - 1, seed);
          const d1 = k < LAYERS.length ? LAYERS[k] + wave(x, k, seed) : y - BOTTOM;
          tmpColor.copy(c).multiplyScalar(1.06);
          top.push(geo.vert(x, y - d0, FRONT, 0, 0, 1, tmpColor));
          tmpColor.copy(c).multiplyScalar(k === LAYERS.length ? 0.35 : 0.9);
          bot.push(geo.vert(x, y - d1, FRONT, 0, 0, 1, tmpColor));
        }
        for (let i = 0; i + 1 < n; i++) geo.quad(top[i], top[i + 1], bot[i + 1], bot[i], 0, 0, 1);
      }
    }
    // Walls: pit sides, steps and the ends, across the whole depth.
    for (const [x, ya, yb] of walls) {
      const nx = yb < ya ? 1 : -1;
      const hi = Math.max(ya, yb);
      const lo = Math.min(ya, yb);
      const edges = [0, ...LAYERS.filter((d) => d < hi - lo), hi - lo];
      for (let k = 0; k + 1 < edges.length; k++) {
        const c = k === 0 ? col(th.lip) : strata[Math.min(k, strata.length - 1)];
        tmpColor.copy(c);
        const y0 = hi - edges[k];
        const y1 = hi - edges[k + 1];
        tmpColor2.copy(c).multiplyScalar(k + 2 === edges.length ? 0.3 : 0.88);
        const a = geo.vert(x, y0, BACK, nx, 0, 0, tmpColor);
        const b = geo.vert(x, y0, FRONT, nx, 0, 0, tmpColor);
        const cc = geo.vert(x, y1, FRONT, nx, 0, 0, tmpColor2);
        const d = geo.vert(x, y1, BACK, nx, 0, 0, tmpColor2);
        geo.quad(a, b, cc, d, nx, 0, 0);
      }
    }
  }
  const mesh = new THREE.Mesh(geo.build(), new THREE.MeshLambertMaterial({ vertexColors: true }));
  mesh.receiveShadow = true;
  return mesh;
}

// ---------------------------------------------------------------------------------------------
// Textures drawn in code.

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function stripes(a: string, b: string): THREE.CanvasTexture {
  const t = canvasTexture(64, 64, (g) => {
    g.fillStyle = a;
    g.fillRect(0, 0, 64, 64);
    g.fillStyle = b;
    for (let i = -64; i < 128; i += 32) {
      g.beginPath();
      g.moveTo(i, 0);
      g.lineTo(i + 16, 0);
      g.lineTo(i + 16 - 64, 64);
      g.lineTo(i - 64, 64);
      g.closePath();
      g.fill();
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function checker(cells: number, rows: number, label: string | null): THREE.CanvasTexture {
  const S = 32;
  return canvasTexture(cells * S, rows * S, (g) => {
    for (let i = 0; i < cells; i++)
      for (let j = 0; j < rows; j++) {
        g.fillStyle = (i + j) % 2 ? "#1d2030" : "#fbfaf4";
        g.fillRect(i * S, j * S, S, S);
      }
    if (label) {
      const w = cells * S;
      const h = rows * S;
      g.fillStyle = "rgba(255,255,255,0.92)";
      g.fillRect(w * 0.14, h * 0.22, w * 0.72, h * 0.56);
      g.fillStyle = "#1d2030";
      g.font = `800 ${Math.round(h * 0.4)}px Nunito, system-ui, sans-serif`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(label, w / 2, h / 2 + 2);
    }
  });
}

function flagTexture(n: number, bg: string): THREE.CanvasTexture {
  return canvasTexture(128, 96, (g) => {
    g.fillStyle = bg;
    g.beginPath();
    g.roundRect(0, 0, 128, 96, 14);
    g.fill();
    g.fillStyle = "rgba(255,255,255,0.95)";
    g.font = "800 62px Nunito, system-ui, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(String(n), 64, 52);
  });
}

// ---------------------------------------------------------------------------------------------
// Movers.

export interface MoverView {
  mover: Mover;
  group: THREE.Group;
}

function buildMover(m: Mover, th: Theme, hazard: THREE.Texture): MoverView {
  const group = new THREE.Group();
  const shape = new THREE.Shape();
  for (let i = 0; i < m.shape.length; i += 2) {
    if (i === 0) shape.moveTo(m.shape[i], m.shape[i + 1]);
    else shape.lineTo(m.shape[i], m.shape[i + 1]);
  }
  shape.closePath();
  const depth = 2 * LANE + 12;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 3,
    bevelSize: 2.5,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -depth / 2);
  const tex = hazard.clone();
  tex.repeat.set(1 / 40, 1 / 40);
  tex.needsUpdate = true;
  const capMat = new THREE.MeshLambertMaterial({ map: tex });
  const sideMat = new THREE.MeshLambertMaterial({ color: m.kind === "seesaw" ? th.wood : th.metal });
  if (m.kind === "seesaw") capMat.color.set(th.wood);
  const plank = new THREE.Mesh(geo, [capMat, sideMat]);
  plank.castShadow = true;
  plank.receiveShadow = true;
  group.add(plank);

  const metal = new THREE.MeshLambertMaterial({ color: th.metal });
  if (m.kind === "lift") {
    // Rams under the platform, down into the pit: they ride with it, so it looks pushed up.
    const ramGeo = new THREE.CylinderGeometry(9, 9, 2600, 10);
    const sleeve = new THREE.CylinderGeometry(13, 13, 40, 10);
    const steel = new THREE.MeshLambertMaterial({ color: "#c9d2de" });
    for (const z of [-44, 44]) {
      const ram = new THREE.Mesh(ramGeo, steel);
      ram.position.set(0, -18 - 1300, z);
      group.add(ram);
      const s = new THREE.Mesh(sleeve, metal);
      s.position.set(0, -38, z);
      group.add(s);
    }
  } else if (m.kind === "gate") {
    // The axle it hangs from, turning with it.
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(8, 8, depth + 20, 12), metal);
    axle.rotation.x = Math.PI / 2;
    group.add(axle);
  } else if (m.kind === "bridge") {
    const hinge = new THREE.Mesh(new THREE.CylinderGeometry(12, 12, depth + 30, 14), metal);
    hinge.rotation.x = Math.PI / 2;
    hinge.position.set(0, -9, 0);
    group.add(hinge);
  }
  return { mover: m, group };
}

/**
 * What holds a gate up: a post behind the lane, its foot on the ground under the pivot, and a beam
 * out over the lane to the axle. The data has no support, so this is scenery only; it stays
 * behind the lane, off the flat ground the car drives.
 */
function gantry(m: Mover, th: Theme, ground: number): THREE.Group {
  const g = new THREE.Group();
  const metal = new THREE.MeshLambertMaterial({ color: th.metal });
  const top = m.py + 26;
  const backZ = -(LANE + 40);
  const post = new THREE.Mesh(new THREE.BoxGeometry(16, top - ground, 16), metal);
  post.position.set(m.px, (top + ground) / 2, backZ);
  post.castShadow = true;
  g.add(post);
  const brace = new THREE.Mesh(new THREE.BoxGeometry(10, 60, 10), metal);
  brace.position.set(m.px, top - 34, backZ + 18);
  brace.rotation.x = -0.6;
  g.add(brace);
  const frontZ = LANE + 22;
  const beam = new THREE.Mesh(new THREE.BoxGeometry(14, 14, frontZ - backZ + 8), metal);
  beam.position.set(m.px, m.py + 14, (frontZ + backZ) / 2);
  beam.castShadow = true;
  g.add(beam);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(7, 10, 8), new THREE.MeshBasicMaterial({ color: "#ffcf3f" }));
  lamp.position.set(m.px, top + 6, backZ);
  g.add(lamp);
  return g;
}

/**
 * What holds a tunnel's roof up: a post at each end, behind the lane, from the ground to the roof's
 * top. Scenery only, like a gate's gantry.
 */
function roofPosts(m: Mover, th: Theme, stage: Stage): THREE.Group {
  const g = new THREE.Group();
  const metal = new THREE.MeshLambertMaterial({ color: th.metal });
  let x0 = Infinity;
  let x1 = -Infinity;
  let top = -Infinity;
  for (let i = 0; i < m.shape.length; i += 2) {
    x0 = Math.min(x0, m.shape[i]);
    x1 = Math.max(x1, m.shape[i]);
    top = Math.max(top, m.shape[i + 1]);
  }
  const backZ = -(LANE + 30);
  for (const x of [m.px + x0 + 12, m.px + x1 - 12]) {
    const ground = groundAt(stage, x);
    const post = new THREE.Mesh(new THREE.BoxGeometry(20, m.py + top - ground, 20), metal);
    post.position.set(x, (m.py + top + ground) / 2, backZ);
    post.castShadow = true;
    g.add(post);
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// Gates.

export interface Gate {
  x: number;
  /** The light across the lane: lit while still to pass, dim once passed. */
  curtain: THREE.Mesh;
  flag: THREE.Mesh | null;
  passedTex: THREE.Texture | null;
  todoTex: THREE.Texture | null;
  passed: boolean;
}

function curtainMesh(color: string, height: number): THREE.Mesh {
  const g = new THREE.PlaneGeometry(2 * LANE + 30, height, 1, 4);
  const cols: number[] = [];
  const pos = g.getAttribute("position");
  const c = new THREE.Color(color);
  for (let i = 0; i < pos.count; i++) {
    const f = Math.max(0, 0.5 - pos.getY(i) / height);
    cols.push(c.r * f, c.g * f, c.b * f);
  }
  g.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
  g.rotateY(Math.PI / 2);
  const m = new THREE.Mesh(
    g,
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  m.position.y = height / 2;
  return m;
}

function buildGates(stage: Stage, th: Theme, root: THREE.Group): Gate[] {
  const gates: Gate[] = [];
  const poleMat = new THREE.MeshLambertMaterial({ color: "#f4f1ea" });
  const poleGeo = new THREE.CylinderGeometry(4, 5, 1, 10);
  poleGeo.translate(0, 0.5, 0);
  const capGeo = new THREE.SphereGeometry(8, 12, 8);
  const lampMat = new THREE.MeshBasicMaterial({ color: "#7ff3ff" });
  const pole = (x: number, y: number, z: number, h: number, mat: THREE.Material = poleMat) => {
    const p = new THREE.Mesh(poleGeo, mat);
    p.scale.y = h;
    p.position.set(x, y, z);
    p.castShadow = true;
    root.add(p);
    return p;
  };
  for (let i = 1; i < stage.checkpoints.length; i++) {
    const cp = stage.checkpoints[i];
    const x = cp.x;
    const y = cp.ground;
    pole(x, y, -LANE - 26, 250);
    pole(x, y, LANE + 22, 14);
    const lamp = new THREE.Mesh(capGeo, lampMat);
    lamp.position.set(x, y + 18, LANE + 22);
    root.add(lamp);
    const todoTex = flagTexture(i, "#18a7c9");
    const passedTex = flagTexture(i, "#3fbf6e");
    const flag = new THREE.Mesh(
      new THREE.PlaneGeometry(84, 63),
      new THREE.MeshLambertMaterial({ map: todoTex, side: THREE.DoubleSide }),
    );
    flag.position.set(x + 44, y + 214, -LANE - 26);
    flag.rotation.y = -0.12;
    flag.castShadow = true;
    root.add(flag);
    const curtain = curtainMesh("#59e6ff", 230);
    curtain.position.x = x;
    curtain.position.y += y;
    root.add(curtain);
    const line = new THREE.Mesh(
      new THREE.BoxGeometry(8, 1.5, 2 * LANE),
      new THREE.MeshLambertMaterial({ color: "#ffffff", transparent: true, opacity: 0.8 }),
    );
    line.position.set(x, y + 0.8, 0);
    root.add(line);
    gates.push({ x, curtain, flag, passedTex, todoTex, passed: false });
  }
  // The finish: a chequered banner between two tall posts behind the lane, a chequered strip
  // across it, and a gold curtain.
  const fx = stage.finish;
  const fy = groundAt(stage, fx);
  const postMat = new THREE.MeshLambertMaterial({ color: "#1d2030" });
  pole(fx - 120, fy, -LANE - 30, 330, postMat);
  pole(fx + 120, fy, -LANE - 30, 330, postMat);
  const banner = new THREE.Mesh(
    new THREE.BoxGeometry(260, 66, 4),
    new THREE.MeshLambertMaterial({ map: checker(12, 3, "FINISH") }),
  );
  banner.position.set(fx, fy + 290, -LANE - 30);
  banner.castShadow = true;
  root.add(banner);
  const strip = new THREE.Mesh(
    new THREE.PlaneGeometry(36, 2 * LANE),
    new THREE.MeshLambertMaterial({ map: checker(2, 8, null) }),
  );
  strip.rotation.x = -Math.PI / 2;
  strip.position.set(fx, fy + 0.8, 0);
  strip.receiveShadow = true;
  root.add(strip);
  pole(fx, fy, LANE + 22, 14, postMat);
  const curtain = curtainMesh("#ffd166", 300);
  curtain.position.x = fx;
  curtain.position.y += fy;
  root.add(curtain);
  gates.push({ x: fx, curtain, flag: null, passedTex: null, todoTex: null, passed: false });
  void th;
  return gates;
}

// ---------------------------------------------------------------------------------------------
// Scenery.

/** The ground smoothed and with pits filled, for laying the background out on. */
function profile(stage: Stage, x0: number, x1: number, step: number): { at: (x: number) => number } {
  const n = Math.ceil((x1 - x0) / step) + 1;
  const raw: number[] = [];
  let last = 0;
  for (let i = 0; i < n; i++) {
    const x = Math.min(Math.max(x0 + i * step, stage.minX + 1), stage.maxX - 1);
    let g = groundAt(stage, x);
    if (!(g > PIT_Y)) g = last;
    last = g;
    raw.push(g);
  }
  const R = 8;
  const sm = raw.map((_, i) => {
    let s = 0;
    let c = 0;
    for (let k = -R; k <= R; k++) {
      const j = i + k;
      if (j < 0 || j >= n) continue;
      s += raw[j];
      c++;
    }
    return s / c;
  });
  return {
    at: (x: number) => {
      const f = (x - x0) / step;
      const i = Math.max(0, Math.min(n - 2, Math.floor(f)));
      const u = Math.max(0, Math.min(1, f - i));
      return sm[i] + (sm[i + 1] - sm[i]) * u;
    },
  };
}

function ridgeHeight(kind: Theme["farRidge"], x: number, rng: number, scale: number): number {
  const s = rng;
  switch (kind) {
    case "peaks": {
      // Sharp peaks: folded sines.
      const a = 1 - Math.abs(Math.sin(x * 0.0011 * scale + s));
      const b = 1 - Math.abs(Math.sin(x * 0.0027 * scale + s * 2.1));
      return a * a * 520 + b * 160;
    }
    case "mesas": {
      const v = Math.sin(x * 0.0009 * scale + s) + 0.5 * Math.sin(x * 0.0023 * scale + s * 1.7);
      // Flat tops and steep sides.
      const t = Math.max(-1, Math.min(1, v * 3));
      return 220 + t * 170;
    }
    case "dunes":
      return 90 + Math.sin(x * 0.0012 * scale + s) * 70 + Math.sin(x * 0.0031 * scale + s * 3) * 25;
    default:
      return 220 + Math.sin(x * 0.0013 * scale + s) * 150 + Math.sin(x * 0.0037 * scale + s * 1.3) * 60;
  }
}

/** A flat cut-out of hills at depth z, its top following the ground's profile plus a ridge. */
function ridgeMesh(
  p: { at: (x: number) => number },
  x0: number,
  x1: number,
  z: number,
  kind: Theme["farRidge"],
  color: string,
  lift: number,
  scale: number,
  seed: number,
): THREE.Mesh {
  const geo = new Geo();
  const c = col(color);
  const dark = col(color).multiplyScalar(0.8);
  const step = 60;
  let prevTop = -1;
  let prevBot = -1;
  for (let x = x0; x <= x1; x += step) {
    const top = p.at(x) * 0.6 + lift + ridgeHeight(kind, x, seed, scale);
    const t = geo.vert(x, top, z, 0, 0.3, 1, c);
    const b = geo.vert(x, BOTTOM, z, 0, 0, 1, dark);
    if (prevTop >= 0) geo.quad(prevTop, t, b, prevBot, 0, 0, 1);
    prevTop = t;
    prevBot = b;
  }
  const mesh = new THREE.Mesh(geo.build(), new THREE.MeshLambertMaterial({ vertexColors: true }));
  return mesh;
}

/** Instanced trees of the theme's kind: a trunk and a crown (or two), placed by `spots`. */
function trees(th: Theme, spots: { x: number; y: number; z: number; s: number }[], rng: Rng, shadows: boolean): THREE.Object3D[] {
  if (!spots.length) return [];
  const parts: { geo: THREE.BufferGeometry; color: string; alt?: string; at: THREE.Matrix4 }[] = [];
  const m = (x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) =>
    new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz));
  switch (th.tree) {
    case "pine":
      parts.push({ geo: new THREE.CylinderGeometry(5, 7, 40, 6), color: th.trunk, at: m(0, 20, 0) });
      parts.push({ geo: new THREE.ConeGeometry(46, 90, 7), color: th.leaf, alt: th.leaf2, at: m(0, 80, 0) });
      parts.push({ geo: new THREE.ConeGeometry(34, 74, 7), color: th.leaf, alt: th.leaf2, at: m(0, 130, 0) });
      break;
    case "cactus":
      parts.push({ geo: new THREE.CapsuleGeometry(12, 90, 4, 8), color: th.leaf, alt: th.leaf2, at: m(0, 57, 0) });
      parts.push({ geo: new THREE.CapsuleGeometry(8, 34, 4, 8), color: th.leaf, alt: th.leaf2, at: m(22, 72, 0) });
      parts.push({ geo: new THREE.CapsuleGeometry(8, 26, 4, 8), color: th.leaf, alt: th.leaf2, at: m(-20, 60, 0) });
      parts.push({
        geo: new THREE.CylinderGeometry(6, 6, 22, 8),
        color: th.leaf,
        at: m(13, 48, 0, 1, 1, 1).multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2)),
      });
      parts.push({
        geo: new THREE.CylinderGeometry(6, 6, 20, 8),
        color: th.leaf,
        at: m(-11, 42, 0).multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2)),
      });
      break;
    case "palm":
      parts.push({
        geo: new THREE.CylinderGeometry(5, 8, 150, 7),
        color: th.trunk,
        at: m(6, 75, 0).multiply(new THREE.Matrix4().makeRotationZ(-0.08)),
      });
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2;
        const leaf = new THREE.ConeGeometry(12, 80, 4);
        leaf.rotateZ(Math.PI / 2 + 0.5);
        leaf.translate(36, -10, 0);
        leaf.rotateY(a);
        parts.push({ geo: leaf, color: th.leaf, alt: th.leaf2, at: m(12, 150, 0) });
      }
      break;
    default:
      parts.push({ geo: new THREE.CylinderGeometry(5, 7, 60, 6), color: th.trunk, at: m(0, 30, 0) });
      parts.push({ geo: new THREE.IcosahedronGeometry(42, 0), color: th.leaf, alt: th.leaf2, at: m(0, 92, 0) });
      parts.push({ geo: new THREE.IcosahedronGeometry(30, 0), color: th.leaf2, alt: th.leaf, at: m(18, 120, 8) });
  }
  const out: THREE.Object3D[] = [];
  const place = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const tints = spots.map(() => rng());
  const turns = spots.map(() => rng() * Math.PI * 2);
  for (const part of parts) {
    const mesh = new THREE.InstancedMesh(part.geo, new THREE.MeshLambertMaterial({ flatShading: true }), spots.length);
    spots.forEach((s, i) => {
      q.setFromAxisAngle(up, turns[i]);
      place.compose(new THREE.Vector3(s.x, s.y, s.z), q, new THREE.Vector3(s.s, s.s, s.s)).multiply(part.at);
      mesh.setMatrixAt(i, place);
      tmpColor.set(part.color);
      if (part.alt) tmpColor.lerp(tmpColor2.set(part.alt), tints[i]);
      mesh.setColorAt(i, tmpColor);
    });
    mesh.castShadow = shadows;
    mesh.receiveShadow = false;
    mesh.computeBoundingSphere();
    out.push(mesh);
  }
  return out;
}

export interface Cloud {
  obj: THREE.Object3D;
  speed: number;
  x0: number;
  span: number;
}

function buildScenery(stage: Stage, th: Theme, root: THREE.Group, rng: Rng, seed: number): Cloud[] {
  const x0 = stage.minX - 5000;
  const x1 = stage.maxX + 5000;
  const p = profile(stage, x0, x1, 100);

  // Far ridge, two layers of nearer hills.
  root.add(ridgeMesh(p, x0 - 6000, x1 + 6000, -5200, th.farRidge, th.far, 500, 0.55, seed));
  const midFar = new THREE.Color(th.mid).lerp(new THREE.Color(th.far), 0.45).getStyle();
  root.add(ridgeMesh(p, x0 - 3000, x1 + 3000, -2600, th.midRidge, midFar, 140, 1.1, seed + 3));
  root.add(ridgeMesh(p, x0, x1, -1300, th.midRidge, th.mid, -20, 1.9, seed + 7));

  // Trees on the near hills (small, no shadows), and on the verge behind the lane.
  const midSpots: { x: number; y: number; z: number; s: number }[] = [];
  for (let x = x0; x < x1; x += 90 + rng() * 260) {
    const y = p.at(x) * 0.6 - 20 + ridgeHeight(th.midRidge, x, seed + 7, 1.9);
    midSpots.push({ x, y: y - 10, z: -1300 + 30 + rng() * 40, s: 0.9 + rng() * 0.7 });
  }
  for (const o of trees(th, midSpots, rng, false)) root.add(o);

  const nearSpots: { x: number; y: number; z: number; s: number }[] = [];
  const rocks: { x: number; y: number; z: number; s: number }[] = [];
  const blocked = (x: number) => {
    for (const m of stage.movers) if (Math.abs(x - m.px) < m.reach + 100) return true;
    for (const d of [-70, 0, 70]) if (!(groundAt(stage, x + d) > PIT_Y)) return true;
    return false;
  };
  for (let x = stage.minX - 900; x < stage.maxX + 900; x += 120 + rng() * 320) {
    const xx = Math.min(Math.max(x, stage.minX + 2), stage.maxX - 2);
    if (blocked(x) || x !== xx) {
      if (x < stage.minX || x > stage.maxX) {
        // On the banks past either end.
        const y = x < stage.minX ? stage.ground[0][1] : stage.ground[0][stage.ground[0].length - 1];
        nearSpots.push({ x, y, z: -200 - rng() * 320, s: 0.8 + rng() * 0.6 });
      }
      continue;
    }
    const y = groundAt(stage, x);
    if (rng() < 0.72) nearSpots.push({ x, y, z: -190 - rng() * 330, s: 0.75 + rng() * 0.65 });
    else rocks.push({ x, y, z: -130 - rng() * 300, s: 0.6 + rng() * 1.1 });
  }
  for (const o of trees(th, nearSpots, rng, true)) root.add(o);

  // Rocks: behind the lane, and a few on the lip at the front.
  for (let x = stage.minX; x < stage.maxX; x += 300 + rng() * 700) {
    if (blocked(x)) continue;
    rocks.push({ x, y: groundAt(stage, x) - 4, z: 96 + rng() * 14, s: 0.25 + rng() * 0.25 });
  }
  if (rocks.length) {
    const rockMesh = new THREE.InstancedMesh(
      new THREE.DodecahedronGeometry(20, 0),
      new THREE.MeshLambertMaterial({ color: th.rock, flatShading: true }),
      rocks.length,
    );
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    rocks.forEach((r, i) => {
      e.set(rng() * 3, rng() * 3, rng() * 3);
      q.setFromEuler(e);
      rockMesh.setMatrixAt(
        i,
        new THREE.Matrix4().compose(new THREE.Vector3(r.x, r.y + 6 * r.s, r.z), q, new THREE.Vector3(r.s * 1.4, r.s * 0.8, r.s)),
      );
      tmpColor.set(th.rock).multiplyScalar(0.85 + rng() * 0.3);
      rockMesh.setColorAt(i, tmpColor);
    });
    rockMesh.castShadow = true;
    rockMesh.receiveShadow = true;
    root.add(rockMesh);
  }

  // Marker posts along the back of the lane every 250 units: they show speed.
  const posts: number[] = [];
  for (let x = 0; x < stage.maxX; x += 250) if (groundAt(stage, x) > PIT_Y && !blocked(x)) posts.push(x);
  if (posts.length) {
    const postMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(6, 34, 6).translate(0, 17, 0),
      new THREE.MeshLambertMaterial(),
      posts.length,
    );
    posts.forEach((x, i) => {
      postMesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, groundAt(stage, x), -LANE - 14));
      postMesh.setColorAt(i, tmpColor.set(i % 4 === 0 ? "#ff6b4a" : "#f7f4ec"));
    });
    postMesh.castShadow = true;
    root.add(postMesh);
  }

  // Grass tufts on the verges.
  const tufts: [number, number, number, number][] = [];
  for (let x = stage.minX; x < stage.maxX; x += 30 + rng() * 60) {
    const y = groundAt(stage, x);
    if (!(y > PIT_Y)) continue;
    const front = rng() < 0.45;
    tufts.push([x, y, front ? 80 + rng() * 26 : -90 - rng() * 400, 0.6 + rng() * 0.8]);
  }
  if (tufts.length) {
    const tuftMesh = new THREE.InstancedMesh(
      new THREE.ConeGeometry(5, 16, 4).translate(0, 7, 0),
      new THREE.MeshLambertMaterial({ flatShading: true }),
      tufts.length,
    );
    tufts.forEach(([x, y, z, s], i) => {
      tuftMesh.setMatrixAt(
        i,
        new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(s, s, s)),
      );
      tuftMesh.setColorAt(i, tmpColor.set(th.leaf).lerp(tmpColor2.set(th.lip), rng() * 0.6));
    });
    root.add(tuftMesh);
  }

  // In front: a dark band of low bushes rising from below the frame, nearest the camera.
  {
    const geo = new Geo();
    const c = col(th.front);
    const z = 640;
    let pt = -1;
    let pb = -1;
    for (let x = x0; x <= x1; x += 50) {
      const clump = Math.max(0, Math.sin(x * 0.0021 + seed) * 1.6 - 0.6);
      const top = p.at(x) - 420 + clump * 90 + Math.sin(x * 0.03 + seed) * 10;
      const t = geo.vert(x, top, z, 0, 0.4, 1, c);
      const b = geo.vert(x, BOTTOM, z, 0, 0, 1, c);
      if (pt >= 0) geo.quad(pt, t, b, pb, 0, 0, 1);
      pt = t;
      pb = b;
    }
    root.add(new THREE.Mesh(geo.build(), new THREE.MeshLambertMaterial({ vertexColors: true })));
    const bushes: [number, number, number][] = [];
    for (let x = x0; x < x1; x += 70 + rng() * 140) {
      const clump = Math.max(0, Math.sin(x * 0.0021 + seed) * 1.6 - 0.6);
      if (clump <= 0.05) continue;
      bushes.push([x, p.at(x) - 420 + clump * 90, 22 + clump * 26 + rng() * 18]);
    }
    if (bushes.length) {
      const bm = new THREE.InstancedMesh(
        new THREE.IcosahedronGeometry(1, 0),
        new THREE.MeshLambertMaterial({ flatShading: true }),
        bushes.length,
      );
      bushes.forEach(([x, y, r], i) => {
        bm.setMatrixAt(
          i,
          new THREE.Matrix4().compose(new THREE.Vector3(x, y, z + 10), new THREE.Quaternion(), new THREE.Vector3(r * 1.3, r, r)),
        );
        bm.setColorAt(i, tmpColor.set(th.front).multiplyScalar(0.9 + rng() * 0.35));
      });
      root.add(bm);
    }
  }

  // Clouds: soft clumps far back, drifting.
  const clouds: Cloud[] = [];
  const cloudMat = new THREE.MeshLambertMaterial({
    color: th.cloud,
    flatShading: true,
    emissive: th.cloud,
    emissiveIntensity: 0.35,
  });
  const puff = new THREE.IcosahedronGeometry(1, 1);
  const span = x1 - x0 + 8000;
  for (let x = x0 - 4000; x < x1 + 4000; x += 1400 + rng() * 2400) {
    const g = new THREE.Group();
    const n = 3 + Math.floor(rng() * 4);
    for (let k = 0; k < n; k++) {
      const r = 70 + rng() * 90;
      const m = new THREE.Mesh(puff, cloudMat);
      m.scale.set(r * 1.4, r * 0.8, r);
      m.position.set(k * 110 - n * 55 + rng() * 40, rng() * 40, rng() * 60);
      g.add(m);
    }
    g.position.set(x, p.at(x) * 0.5 + 1100 + rng() * 800, -3800 - rng() * 600);
    root.add(g);
    clouds.push({ obj: g, speed: 8 + rng() * 14, x0, span });
  }
  return clouds;
}

// ---------------------------------------------------------------------------------------------

/** A stage built in 3D: its root object, movers to pose, gates to light, clouds to drift. */
export class StageWorld {
  readonly root = new THREE.Group();
  readonly theme: Theme;
  readonly movers: MoverView[] = [];
  readonly gates: Gate[];
  readonly clouds: Cloud[];
  private readonly pose = { dx: 0, dy: 0, a: 0 };

  constructor(readonly stage: Stage) {
    this.theme = themeFor(stage.index);
    const seed = stage.index * 7919 + 17;
    const rng = mulberry32(seed);
    this.root.add(buildGround(stage, this.theme, seed % 97));
    const hazard = stripes("#ffcf3f", "#2a2a33");
    for (const m of stage.movers) {
      const mv = buildMover(m, this.theme, hazard);
      this.movers.push(mv);
      this.root.add(mv.group);
      if (m.kind === "seesaw") {
        const fulcrum = new THREE.Mesh(
          new THREE.CylinderGeometry(14, 14, 2 * LANE + 26, 14),
          new THREE.MeshLambertMaterial({ color: this.theme.metal }),
        );
        fulcrum.rotation.x = Math.PI / 2;
        fulcrum.position.set(m.px, m.py - 12, 0);
        this.root.add(fulcrum);
      } else if (m.kind === "gate") this.root.add(gantry(m, this.theme, groundAt(stage, m.px)));
      else if (m.kind === "roof") this.root.add(roofPosts(m, this.theme, stage));
    }
    this.gates = buildGates(stage, this.theme, this.root);
    this.clouds = buildScenery(stage, this.theme, this.root, rng, (seed % 13) * 0.7);
    this.update(0, -1, 0);
  }

  /** Poses the movers for the stage clock (ticks), lights the gates by checkpoint, drifts clouds. */
  update(clock: number, cp: number, seconds: number): void {
    for (const mv of this.movers) {
      const p = moverPose(mv.mover, clock, this.pose);
      mv.group.position.set(mv.mover.px + p.dx, mv.mover.py + p.dy, 0);
      mv.group.rotation.z = p.a;
    }
    const n = this.gates.length;
    for (let i = 0; i < n; i++) {
      const g = this.gates[i];
      // Checkpoint i+1 is gates[i]; the finish is the last gate, passed once finished (cp = -2 marks that).
      const passed = i < n - 1 ? cp >= i + 1 || cp === -2 : cp === -2;
      if (passed !== g.passed) {
        g.passed = passed;
        g.curtain.visible = !passed;
        if (g.flag) {
          const mat = g.flag.material as THREE.MeshLambertMaterial;
          mat.map = passed ? g.passedTex : g.todoTex;
          mat.needsUpdate = true;
        }
      }
    }
    for (const c of this.clouds) {
      const x = c.obj.userData.x0 ?? (c.obj.userData.x0 = c.obj.position.x);
      c.obj.position.x = c.x0 + ((((x - c.x0 + seconds * c.speed) % c.span) + c.span) % c.span);
    }
  }

  dispose(): void {
    const seen = new Set<unknown>();
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry && !seen.has(m.geometry)) {
        seen.add(m.geometry);
        m.geometry.dispose();
      }
      const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
      for (const mat of mats) {
        if (seen.has(mat)) continue;
        seen.add(mat);
        const map = (mat as THREE.MeshLambertMaterial).map;
        if (map) map.dispose();
        mat.dispose();
      }
    });
    for (const g of this.gates) {
      g.passedTex?.dispose();
      g.todoTex?.dispose();
    }
  }
}
