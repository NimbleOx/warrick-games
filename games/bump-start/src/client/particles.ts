/**
 * Puffs and bits: dust off the tyres, landings, wreck smoke and debris, confetti at checkpoints
 * and the finish. One instanced mesh of little low-poly puffs, from a fixed pool: each one has a
 * colour, grows or shrinks as it lives, and falls (or floats) as it's told.
 */

import * as THREE from "three";

const MAX = 420;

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
}

export class Particles {
  readonly mesh: THREE.InstancedMesh;
  private readonly ps: P[] = [];
  private next = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();

  constructor() {
    this.mesh = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 0),
      new THREE.MeshLambertMaterial({ flatShading: true }),
      MAX,
    );
    this.mesh.frustumCulled = false;
    for (let i = 0; i < MAX; i++) {
      this.ps.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 0, size: 0, grow: 0, gravity: 0, drag: 0, spin: 0 });
      this.mesh.setColorAt(i, this.c.set("#ffffff"));
      this.hide(i);
    }
    this.mesh.count = 0;
  }

  /** One particle. */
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
    opts: { grow?: number; gravity?: number; drag?: number } = {},
  ): void {
    const i = this.next;
    this.next = (this.next + 1) % MAX;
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
    this.mesh.setColorAt(i, typeof color === "string" ? this.c.set(color) : color);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  /** A puff of dust from a tyre. */
  dust(x: number, y: number, z: number, vx: number, color: string, amount = 1): void {
    this.add(
      x,
      y + 4,
      z + (Math.random() - 0.5) * 20,
      -vx * 0.15 + (Math.random() - 0.5) * 40,
      20 + Math.random() * 50,
      (Math.random() - 0.5) * 30,
      color,
      4 + Math.random() * 4 * amount,
      0.5 + Math.random() * 0.4,
      { grow: 14, gravity: -20, drag: 2.5 },
    );
  }

  /** Wheels back down after a jump: a ring of dust either side. */
  landing(x: number, y: number, color: string, strength: number): void {
    const n = Math.round(6 + strength * 14);
    for (let k = 0; k < n; k++) {
      const dir = k % 2 ? 1 : -1;
      this.add(
        x,
        y + 3,
        (Math.random() - 0.5) * 90,
        dir * (80 + Math.random() * 160) * (0.5 + strength),
        30 + Math.random() * 70,
        (Math.random() - 0.5) * 120,
        color,
        5 + Math.random() * 5,
        0.6 + Math.random() * 0.5,
        { grow: 18, gravity: -10, drag: 3 },
      );
    }
  }

  /** A wreck: dark smoke and bits of the car. */
  wreck(x: number, y: number, z: number, color: string): void {
    for (let k = 0; k < 14; k++) {
      this.add(
        x + (Math.random() - 0.5) * 50,
        y + Math.random() * 20,
        z + (Math.random() - 0.5) * 50,
        (Math.random() - 0.5) * 120,
        60 + Math.random() * 120,
        (Math.random() - 0.5) * 80,
        k % 3 ? "#4a4a52" : "#77777f",
        8 + Math.random() * 8,
        1 + Math.random() * 0.6,
        { grow: 22, gravity: -40, drag: 1.6 },
      );
    }
    for (let k = 0; k < 12; k++) {
      this.add(
        x,
        y + 10,
        z,
        (Math.random() - 0.5) * 520,
        200 + Math.random() * 380,
        (Math.random() - 0.5) * 300,
        k % 2 ? color : "#2a2c34",
        2.5 + Math.random() * 3,
        1.2 + Math.random() * 0.5,
        { gravity: 1200, drag: 0.4 },
      );
    }
  }

  /** Smoke trailing from a wrecked car. */
  smoke(x: number, y: number, z: number): void {
    this.add(
      x + (Math.random() - 0.5) * 30,
      y + 10,
      z + (Math.random() - 0.5) * 30,
      (Math.random() - 0.5) * 30,
      50 + Math.random() * 40,
      0,
      Math.random() < 0.5 ? "#55555e" : "#6e6e78",
      6 + Math.random() * 5,
      0.9,
      { grow: 20, gravity: -30, drag: 1.2 },
    );
  }

  /** Confetti: a checkpoint (a little) or the finish (a lot). */
  confetti(x: number, y: number, colors: string[], n: number): void {
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI;
      const sp = 250 + Math.random() * 450;
      this.add(
        x,
        y,
        (Math.random() - 0.5) * 120,
        Math.cos(a) * sp,
        Math.sin(a) * sp,
        (Math.random() - 0.5) * 200,
        colors[k % colors.length],
        2.5 + Math.random() * 2.5,
        1.4 + Math.random() * 0.8,
        { gravity: 520, drag: 1.4 },
      );
    }
  }

  /** Sparkles where a car comes back. */
  sparkle(x: number, y: number, color: string): void {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      this.add(
        x + Math.cos(a) * 50,
        y + 20 + Math.sin(a) * 30,
        Math.sin(a) * 40,
        Math.cos(a) * 60,
        90 + Math.random() * 60,
        0,
        k % 2 ? color : "#ffffff",
        3 + Math.random() * 2,
        0.7,
        { gravity: -40, drag: 2 },
      );
    }
  }

  update(dt: number): void {
    let n = 0;
    const mesh = this.mesh;
    for (let i = 0; i < MAX; i++) {
      const p = this.ps[i];
      if (p.life <= 0) {
        continue;
      }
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
      p.size += p.grow * dt;
      const f = p.life / p.max;
      // Shrink away over the last third.
      const scale = Math.max(0.01, p.size * Math.min(1, f * 3));
      p.spin += dt * 3;
      this.e.set(p.spin, p.spin * 0.7, 0);
      this.q.setFromEuler(this.e);
      this.m.compose(this.v.set(p.x, p.y, p.z), this.q, this.s.set(scale, scale, scale));
      mesh.setMatrixAt(i, this.m);
      n = i + 1;
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
  }

  private hide(i: number): void {
    this.m.makeScale(0, 0, 0);
    this.mesh.setMatrixAt(i, this.m);
  }

  clear(): void {
    for (let i = 0; i < MAX; i++) {
      this.ps[i].life = 0;
      this.hide(i);
    }
    this.mesh.count = 0;
  }
}
