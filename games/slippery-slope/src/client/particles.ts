/**
 * Snow in the air, and bits: spray off the runners, powder thrown up, a puff on landing, a burst on
 * a wipeout, ice glitter, streaks in a speed burst, confetti at the line. Four pools, each one
 * instanced mesh (four draw calls in all): each bit has a colour, grows or shrinks as it lives,
 * falls or floats, and settles on the slope under where it started (`Floor`: the snow's plane
 * there, so a bit thrown down a steep pitch lands on it, not in the air).
 *
 * Three's y is up; the sim's x and y are three's x and z.
 */

import * as THREE from "three";

/** The snow's plane where a bit starts: height y at (x, z), falling gx per unit of x and gz per unit of z. */
export interface Floor {
  x: number;
  y: number;
  z: number;
  gx: number;
  gz: number;
}

interface P {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  max: number;
  size: number;
  grow: number;
  gravity: number;
  drag: number;
  spin: number;
  /** The floor: none if fy is −Infinity. */
  fx: number;
  fy: number;
  fz: number;
  fgx: number;
  fgz: number;
}

interface Opts {
  grow?: number;
  gravity?: number;
  drag?: number;
  floor?: Floor | null;
}

class Pool {
  readonly mesh: THREE.InstancedMesh;
  private readonly ps: P[] = [];
  private next = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly dir = new THREE.Vector3();

  constructor(
    material: THREE.Material,
    private readonly max: number,
    geometry: THREE.BufferGeometry,
    /** Stretched along its velocity (a streak) rather than tumbling. */
    private readonly stretch = 0,
    /** Always facing the camera (a soft sprite). */
    private readonly billboard = false,
  ) {
    this.mesh = new THREE.InstancedMesh(geometry, material, max);
    this.mesh.frustumCulled = false;
    for (let i = 0; i < max; i++) {
      this.ps.push({
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        max: 0,
        size: 0,
        grow: 0,
        gravity: 0,
        drag: 0,
        spin: 0,
        fx: 0,
        fy: -Infinity,
        fz: 0,
        fgx: 0,
        fgz: 0,
      });
      this.mesh.setColorAt(i, this.c.set("#ffffff"));
      this.hide(i);
    }
    this.mesh.count = 0;
  }

  add(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    color: string | THREE.Color,
    size: number,
    life: number,
    opts: Opts = {},
  ): void {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    const p = this.ps[i];
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.life = life;
    p.max = life;
    p.size = size;
    p.grow = opts.grow ?? 0;
    p.gravity = opts.gravity ?? 0;
    p.drag = opts.drag ?? 1.5;
    p.spin = Math.random() * 6;
    const f = opts.floor;
    if (f) {
      p.fx = f.x;
      p.fy = f.y;
      p.fz = f.z;
      p.fgx = f.gx;
      p.fgz = f.gz;
    } else p.fy = -Infinity;
    this.mesh.setColorAt(i, typeof color === "string" ? this.c.set(color) : color);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  update(dt: number, facing?: THREE.Quaternion): void {
    let n = 0;
    for (let i = 0; i < this.max; i++) {
      const p = this.ps[i];
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        this.hide(i);
        continue;
      }
      const d = Math.exp(-p.drag * dt);
      p.vx *= d;
      p.vy = p.vy * d - p.gravity * dt;
      p.vz *= d;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.fy > -Infinity) {
        const floor = p.fy - p.fgx * (p.x - p.fx) - p.fgz * (p.z - p.fz) + p.size * 0.4;
        if (p.y < floor) {
          p.y = floor;
          p.vy = Math.abs(p.vy) * 0.2;
          p.vx *= 0.5;
          p.vz *= 0.5;
        }
      }
      p.size = Math.max(0, p.size + p.grow * dt);
      const f = p.life / p.max;
      const scale = Math.max(0.01, p.size * Math.min(1, f * 3));
      if (this.stretch) {
        const sp = Math.hypot(p.vx, p.vy, p.vz);
        this.dir.set(p.vx, p.vy, p.vz).multiplyScalar(1 / Math.max(1e-3, sp));
        this.q.setFromUnitVectors(this.up, this.dir);
        this.s.set(scale, scale * (1 + sp * this.stretch), scale);
      } else if (this.billboard && facing) {
        this.q.copy(facing);
        this.s.set(scale, scale, scale);
      } else {
        p.spin += dt * 3;
        this.e.set(p.spin, p.spin * 0.7, 0);
        this.q.setFromEuler(this.e);
        this.s.set(scale, scale, scale);
      }
      this.m.compose(this.v.set(p.x, p.y, p.z), this.q, this.s);
      this.mesh.setMatrixAt(i, this.m);
      n = i + 1;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  private hide(i: number): void {
    this.m.makeScale(0, 0, 0);
    this.mesh.setMatrixAt(i, this.m);
  }

  clear(): void {
    for (let i = 0; i < this.max; i++) {
      this.ps[i].life = 0;
      this.hide(i);
    }
    this.mesh.count = 0;
  }
}

const SNOW = ["#ffffff", "#f4f8ff", "#e6eef9", "#fbfdff"];

/** A soft round puff, bright in the middle, with a faint cool edge so it reads on white snow. */
function puffTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const gr = g.createRadialGradient(28, 26, 0, 32, 32, 32);
  gr.addColorStop(0, "rgba(255,255,255,1)");
  gr.addColorStop(0.45, "rgba(246,250,255,0.75)");
  gr.addColorStop(0.8, "rgba(190,208,232,0.5)");
  gr.addColorStop(1, "rgba(190,208,232,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const CONFETTI = ["#e8413c", "#ffd21f", "#2f6fe0", "#2ea35a", "#ff2f9a", "#7a5cff", "#ff8a1f"];

export class Particles {
  readonly group = new THREE.Group();
  /** Snow: spray, powder, puffs, bursts. Lit, so they read against the white. */
  private readonly snow: Pool;
  /** Bright glints: ice glitter, a clean landing's sparkle. */
  private readonly glints: Pool;
  private readonly confettiP: Pool;
  private readonly streaks: Pool;
  private readonly cc = new THREE.Color();

  constructor() {
    this.snow = new Pool(
      new THREE.MeshBasicMaterial({ color: "#ffffff", map: puffTexture(), transparent: true, depthWrite: false }),
      1100,
      new THREE.PlaneGeometry(1.9, 1.9),
      0,
      true,
    );
    this.glints = new Pool(
      new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      360,
      new THREE.OctahedronGeometry(1, 0),
    );
    this.confettiP = new Pool(
      new THREE.MeshLambertMaterial({ color: "#ffffff", side: THREE.DoubleSide }),
      420,
      new THREE.PlaneGeometry(1.6, 1),
    );
    this.streaks = new Pool(
      new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.85, depthWrite: false }),
      220,
      new THREE.CylinderGeometry(0.22, 0.22, 1, 4, 1, true),
      0.035,
    );
    this.group.add(this.snow.mesh, this.glints.mesh, this.confettiP.mesh, this.streaks.mesh);
  }

  private snowColor(shade = 0): THREE.Color {
    return this.cc.set(SNOW[Math.floor(Math.random() * SNOW.length)]).multiplyScalar(1 - shade * Math.random());
  }

  /** Spray off a runner: thrown out with a velocity, falling back. */
  spray(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, floor: Floor): void {
    const j = 40;
    this.snow.add(
      x,
      y,
      z,
      vx + (Math.random() - 0.5) * j,
      vy + Math.random() * j,
      vz + (Math.random() - 0.5) * j,
      this.snowColor(0.06),
      size * (0.5 + Math.random() * 0.6),
      0.35 + Math.random() * 0.35,
      { gravity: 420, drag: 2.2, grow: -size * 0.5, floor },
    );
  }

  /** Powder thrown up: big soft puffs that hang a moment. */
  powder(x: number, y: number, z: number, vx: number, vz: number, floor: Floor): void {
    this.snow.add(
      x + (Math.random() - 0.5) * 16,
      y + 2,
      z + (Math.random() - 0.5) * 16,
      vx + (Math.random() - 0.5) * 60,
      60 + Math.random() * 90,
      vz + (Math.random() - 0.5) * 60,
      this.snowColor(0.08),
      4 + Math.random() * 4,
      0.7 + Math.random() * 0.5,
      { gravity: 160, drag: 2.6, grow: 9, floor },
    );
  }

  /** A puff of snow round a landing, by how hard. */
  puff(x: number, y: number, z: number, power: number, floor: Floor): void {
    const n = Math.round(8 + power * 16);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.3;
      const sp = 70 + Math.random() * 110 * (0.5 + power);
      this.snow.add(
        x + Math.cos(a) * 10,
        y + 2,
        z + Math.sin(a) * 10,
        Math.cos(a) * sp,
        40 + Math.random() * 80 * power,
        Math.sin(a) * sp,
        this.snowColor(0.1),
        3 + Math.random() * 4,
        0.5 + Math.random() * 0.4,
        { gravity: 260, drag: 3, grow: 8, floor },
      );
    }
  }

  /** A wipeout: a burst of snow and a few clumps, thrown along the way it was going. */
  burst(x: number, y: number, z: number, vx: number, vz: number, floor: Floor): void {
    for (let i = 0; i < 42; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 60 + Math.random() * 200;
      this.snow.add(
        x,
        y + 6 + Math.random() * 10,
        z,
        Math.cos(a) * sp + vx * 0.6,
        90 + Math.random() * 220,
        Math.sin(a) * sp + vz * 0.6,
        this.snowColor(0.15),
        3 + Math.random() * 6,
        0.7 + Math.random() * 0.6,
        { gravity: 420, drag: 1.8, grow: 5, floor },
      );
    }
  }

  /** Bright glints: on ice, a clean landing, a gate. */
  glint(x: number, y: number, z: number, vx: number, vy: number, vz: number, color = "#bfe8ff", size = 2.2): void {
    this.glints.add(x, y, z, vx, vy, vz, color, size * (0.6 + Math.random() * 0.6), 0.35 + Math.random() * 0.35, {
      drag: 2.5,
      grow: -size,
    });
  }

  /** A sparkle ring: a clean landing or a speed gate. */
  sparkle(x: number, y: number, z: number, color: string, n = 18): void {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const sp = 90 + Math.random() * 60;
      this.glints.add(
        x,
        y + 10,
        z,
        Math.cos(a) * sp,
        30 + Math.random() * 90,
        Math.sin(a) * sp,
        color,
        3,
        0.55 + Math.random() * 0.3,
        {
          drag: 2.2,
          grow: -3,
        },
      );
    }
  }

  /** A streak: a speed burst's lines, streaming back past the sled. */
  streak(x: number, y: number, z: number, vx: number, vy: number, vz: number, color: string): void {
    this.streaks.add(x, y, z, vx, vy, vz, color, 1 + Math.random() * 0.8, 0.22 + Math.random() * 0.12, { drag: 0.5 });
  }

  /** Confetti over the finish line: (x, y, z) its middle, (ax, az) across it, `width` wide. */
  confetti(x: number, y: number, z: number, ax: number, az: number, width: number): void {
    for (let i = 0; i < 110; i++) {
      const f = (Math.random() - 0.5) * width;
      this.confettiP.add(
        x + ax * f,
        y + 150 + Math.random() * 60,
        z + az * f,
        (Math.random() - 0.5) * 140,
        40 + Math.random() * 120,
        (Math.random() - 0.5) * 140,
        CONFETTI[Math.floor(Math.random() * CONFETTI.length)],
        4 + Math.random() * 3,
        2.4 + Math.random() * 1.6,
        { gravity: 90, drag: 1.6 },
      );
    }
  }

  /** Moves every bit on; `facing` is the camera's turn (the snow's puffs face it). */
  update(dt: number, facing?: THREE.Quaternion): void {
    this.snow.update(dt, facing);
    this.glints.update(dt);
    this.confettiP.update(dt);
    this.streaks.update(dt);
  }

  clear(): void {
    this.snow.clear();
    this.glints.clear();
    this.confettiP.clear();
    this.streaks.clear();
  }
}
