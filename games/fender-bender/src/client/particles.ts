/**
 * Puffs, sparks and bits: tyre smoke, sparks off bumps and walls, blasts, wreck debris, rocket
 * trails. One instanced mesh of little low-poly puffs from a fixed pool per material: each one
 * has a colour, grows or shrinks as it lives, and falls or floats. Three's y is up; the sim's x
 * and y are three's x and z.
 */

import * as THREE from "three";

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

export interface PuffOpts {
  grow?: number;
  gravity?: number;
  drag?: number;
}

export class Puffs {
  readonly mesh: THREE.InstancedMesh;
  private readonly ps: P[] = [];
  private next = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();

  constructor(
    material: THREE.Material,
    private readonly max: number,
  ) {
    this.mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), material, max);
    this.mesh.frustumCulled = false;
    for (let i = 0; i < max; i++) {
      this.ps.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 0, size: 0, grow: 0, gravity: 0, drag: 0, spin: 0 });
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
    opts: PuffOpts = {},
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
    this.mesh.setColorAt(i, typeof color === "string" ? this.c.set(color) : color);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  update(dt: number): void {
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
      // Bits bounce off the deck.
      if (p.y < 1 && p.gravity > 0) {
        p.y = 1;
        p.vy = Math.abs(p.vy) * 0.3;
        p.vx *= 0.6;
        p.vz *= 0.6;
      }
      p.size = Math.max(0, p.size + p.grow * dt);
      const f = p.life / p.max;
      const scale = Math.max(0.01, p.size * Math.min(1, f * 3));
      p.spin += dt * 3;
      this.e.set(p.spin, p.spin * 0.7, 0);
      this.q.setFromEuler(this.e);
      this.m.compose(this.v.set(p.x, p.y, p.z), this.q, this.s.set(scale, scale, scale));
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

/**
 * Soft smoke: camera-facing round puffs with a soft edge, which grow, thin out and fade. Never
 * opaque. One instanced quad per puff, turned to face the camera in the vertex shader.
 */
export class Smoke {
  readonly mesh: THREE.Mesh;
  private readonly ps: (P & { alpha: number; r: number; g: number; b: number })[] = [];
  private next = 0;
  private readonly offset: Float32Array;
  private readonly look: Float32Array;
  private readonly color: Float32Array;
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly c = new THREE.Color();

  constructor(private readonly max: number) {
    const geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(2, 2);
    geo.index = quad.index;
    geo.setAttribute("position", quad.getAttribute("position"));
    geo.setAttribute("uv", quad.getAttribute("uv"));
    this.offset = new Float32Array(max * 3);
    this.look = new Float32Array(max * 3); // size, alpha, spin
    this.color = new Float32Array(max * 3);
    geo.setAttribute("offset", new THREE.InstancedBufferAttribute(this.offset, 3));
    geo.setAttribute("look", new THREE.InstancedBufferAttribute(this.look, 3));
    geo.setAttribute("tint", new THREE.InstancedBufferAttribute(this.color, 3));
    geo.instanceCount = 0;
    this.geo = geo;
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: `
        attribute vec3 offset;
        attribute vec3 look;
        attribute vec3 tint;
        varying vec2 vUv;
        varying float vAlpha;
        varying vec3 vTint;
        void main() {
          vUv = uv;
          vAlpha = look.y;
          vTint = tint;
          float c = cos(look.z), s = sin(look.z);
          vec2 p = vec2(c * position.x - s * position.y, s * position.x + c * position.y) * look.x;
          vec4 mv = modelViewMatrix * vec4(offset, 1.0);
          mv.xy += p;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying vec2 vUv;
        varying float vAlpha;
        varying vec3 vTint;
        void main() {
          vec2 d = vUv * 2.0 - 1.0;
          float r = dot(d, d);
          // A soft round puff, a little lumpy so it doesn't read as a disc.
          float lump = 0.88 + 0.12 * sin(atan(d.y, d.x) * 5.0);
          float a = smoothstep(1.0, 0.15, r / lump) * vAlpha;
          if (a < 0.004) discard;
          gl_FragColor = vec4(vTint * (1.0 - 0.18 * r), a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    for (let i = 0; i < max; i++)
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
        alpha: 0,
        r: 1,
        g: 1,
        b: 1,
      });
  }

  /** A puff: where, how it moves, its colour, its size (radius), life (s) and how thick (0..1). */
  add(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    color: string,
    size: number,
    life: number,
    alpha: number,
    opts: PuffOpts = {},
  ): void {
    const p = this.ps[this.next];
    this.next = (this.next + 1) % this.max;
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
    p.spin = Math.random() * 6.28;
    p.alpha = alpha;
    this.c.set(color);
    p.r = this.c.r;
    p.g = this.c.g;
    p.b = this.c.b;
  }

  update(dt: number): void {
    let n = 0;
    for (const p of this.ps) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) continue;
      const d = Math.exp(-p.drag * dt);
      p.vx *= d;
      p.vy = p.vy * d - p.gravity * dt;
      p.vz *= d;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.size += p.grow * dt;
      p.spin += dt * 0.6;
      const t = 1 - p.life / p.max;
      // Comes in quickly, then thins out as it grows.
      const a = p.alpha * Math.min(1, t * 8) * Math.pow(1 - t, 1.4);
      const o = n * 3;
      this.offset[o] = p.x;
      this.offset[o + 1] = p.y;
      this.offset[o + 2] = p.z;
      this.look[o] = p.size;
      this.look[o + 1] = a;
      this.look[o + 2] = p.spin;
      this.color[o] = p.r;
      this.color[o + 1] = p.g;
      this.color[o + 2] = p.b;
      n++;
    }
    this.geo.instanceCount = n;
    for (const name of ["offset", "look", "tint"])
      (this.geo.getAttribute(name) as THREE.InstancedBufferAttribute).needsUpdate = true;
  }

  clear(): void {
    for (const p of this.ps) p.life = 0;
    this.geo.instanceCount = 0;
  }
}

const rnd = (a: number) => (Math.random() - 0.5) * a;

/** The game's effects, on three pools: soft smoke, lit bits (debris) and glowing ones (sparks, fire). */
export class Particles {
  readonly group = new THREE.Group();
  private readonly smokeP = new Puffs(new THREE.MeshLambertMaterial({ flatShading: true }), 520);
  private readonly glowP = new Puffs(new THREE.MeshBasicMaterial({ toneMapped: false }), 360);
  private readonly soft = new Smoke(700);

  constructor() {
    this.group.add(this.smokeP.mesh, this.glowP.mesh, this.soft.mesh);
  }

  /** Tyre smoke from a sliding wheel. */
  tyre(x: number, z: number, amount: number): void {
    this.soft.add(
      x + rnd(4),
      5,
      z + rnd(4),
      rnd(24),
      14 + Math.random() * 16,
      rnd(24),
      Math.random() < 0.5 ? "#e4e6ec" : "#d2d5dd",
      5 + amount * 3,
      0.7 + Math.random() * 0.4,
      0.32 + amount * 0.12,
      {
        grow: 22,
        gravity: -8,
        drag: 2.5,
      },
    );
  }

  /** Sparks where two karts (or a kart and a wall) knock: more and faster the harder. */
  sparks(x: number, z: number, power: number): void {
    const n = Math.round(4 + Math.min(1, power / 700) * 16);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 120 + Math.random() * (180 + power * 0.6);
      this.glowP.add(
        x,
        10,
        z,
        Math.cos(a) * sp,
        80 + Math.random() * 220,
        Math.sin(a) * sp,
        i % 3 ? "#ffd46b" : "#fff6d8",
        1.4 + Math.random() * 1.2,
        0.25 + Math.random() * 0.25,
        {
          gravity: 700,
          drag: 2,
        },
      );
    }
    // And a puff of dust off the rubber.
    for (let i = 0; i < 3; i++) this.soft.add(x, 8, z, rnd(80), 30, rnd(80), "#c9ccd4", 6, 0.5, 0.3, { grow: 26, drag: 3 });
  }

  /** A blast: a fireball, sparks, a ring of smoke and bits flying. */
  blast(x: number, z: number, radius: number, color: string): void {
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * radius * 0.35;
      this.glowP.add(
        x + Math.cos(a) * r,
        12 + Math.random() * 20,
        z + Math.sin(a) * r,
        Math.cos(a) * 140,
        60 + Math.random() * 80,
        Math.sin(a) * 140,
        i % 3 === 0 ? "#fff1a8" : i % 3 === 1 ? "#ffae3d" : "#ff6a2a",
        10 + Math.random() * 8,
        0.28 + Math.random() * 0.18,
        {
          grow: 40,
          drag: 4,
        },
      );
    }
    for (let i = 0; i < 22; i++) {
      const a = (i / 22) * Math.PI * 2 + rnd(0.2);
      const sp = 160 + Math.random() * 140;
      this.soft.add(
        x,
        12 + Math.random() * 16,
        z,
        Math.cos(a) * sp,
        20 + Math.random() * 60,
        Math.sin(a) * sp,
        i % 2 ? "#77737a" : "#9a969c",
        16 + Math.random() * 10,
        1.3 + Math.random() * 0.8,
        0.62,
        {
          grow: 34,
          gravity: -30,
          drag: 2.4,
        },
      );
    }
    for (let i = 0; i < 18; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 200 + Math.random() * 360;
      this.glowP.add(
        x,
        14,
        z,
        Math.cos(a) * sp,
        200 + Math.random() * 300,
        Math.sin(a) * sp,
        i % 2 ? "#ffd46b" : color,
        1.6 + Math.random() * 1.6,
        0.5 + Math.random() * 0.4,
        {
          gravity: 900,
          drag: 1.2,
        },
      );
    }
  }

  /** A kart wrecked: dark smoke and bits of it in its colour. */
  wreck(x: number, z: number, color: string): void {
    for (let i = 0; i < 16; i++) {
      this.soft.add(
        x + rnd(30),
        10 + Math.random() * 20,
        z + rnd(30),
        rnd(90),
        50 + Math.random() * 90,
        rnd(90),
        i % 3 ? "#3a3c44" : "#5c5e67",
        14 + Math.random() * 10,
        1.3 + Math.random() * 0.7,
        0.6,
        {
          grow: 30,
          gravity: -35,
          drag: 1.6,
        },
      );
    }
    for (let i = 0; i < 16; i++) {
      this.smokeP.add(
        x,
        16,
        z,
        rnd(520),
        220 + Math.random() * 380,
        rnd(520),
        i % 3 === 0 ? "#2a2c34" : color,
        2.5 + Math.random() * 3,
        1.3 + Math.random() * 0.6,
        {
          gravity: 1100,
          drag: 0.6,
        },
      );
    }
  }

  /** Smoke rising off a wreck while it waits. */
  smolder(x: number, z: number): void {
    this.soft.add(
      x + rnd(20),
      12,
      z + rnd(20),
      rnd(20),
      40 + Math.random() * 30,
      rnd(20),
      Math.random() < 0.5 ? "#4a4c55" : "#6a6c75",
      8 + Math.random() * 5,
      1.1,
      0.45,
      {
        grow: 16,
        gravity: -20,
        drag: 1.2,
      },
    );
  }

  /** A rocket's smoke trail, and a spark of its flame. */
  trail(x: number, z: number): void {
    this.soft.add(x + rnd(4), 14, z + rnd(4), rnd(20), 10, rnd(20), "#eceef3", 4.5, 0.8, 0.42, {
      grow: 18,
      gravity: -12,
      drag: 2,
    });
    this.glowP.add(x, 14, z, rnd(30), rnd(30), rnd(30), Math.random() < 0.5 ? "#ffc04d" : "#ff7a2f", 2.2, 0.12, {
      grow: -10,
      drag: 1,
    });
  }

  /** A Nitro's flame, out of the back of a kart. */
  flame(x: number, z: number, vx: number, vz: number): void {
    this.glowP.add(
      x,
      12,
      z,
      vx + rnd(40),
      10 + rnd(20),
      vz + rnd(40),
      Math.random() < 0.5 ? "#7fd8ff" : "#ffffff",
      2.6 + Math.random() * 1.5,
      0.16,
      { grow: -8, drag: 3 },
    );
  }

  /** Sparkles where a kart comes back. */
  sparkle(x: number, z: number, color: string): void {
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      this.glowP.add(
        x + Math.cos(a) * 30,
        8,
        z + Math.sin(a) * 30,
        Math.cos(a) * 50,
        90 + Math.random() * 60,
        Math.sin(a) * 50,
        i % 2 ? color : "#ffffff",
        2 + Math.random(),
        0.7,
        { gravity: -20, drag: 2 },
      );
    }
  }

  /** A pickup taken: a little burst in the pad's colour. */
  pop(x: number, z: number, color: string): void {
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      this.glowP.add(
        x,
        18,
        z,
        Math.cos(a) * 140,
        60 + Math.random() * 80,
        Math.sin(a) * 140,
        i % 2 ? color : "#ffffff",
        2,
        0.45,
        { gravity: 300, drag: 3 },
      );
    }
  }

  /** A Banger fizzling out. */
  fizzle(x: number, z: number): void {
    for (let i = 0; i < 6; i++)
      this.soft.add(x + rnd(8), 8, z + rnd(8), rnd(30), 40, rnd(30), "#a3a6ae", 5, 0.9, 0.35, { grow: 14, gravity: -20 });
  }

  update(dt: number): void {
    this.smokeP.update(dt);
    this.glowP.update(dt);
    this.soft.update(dt);
  }

  clear(): void {
    this.smokeP.clear();
    this.glowP.clear();
    this.soft.clear();
  }
}
