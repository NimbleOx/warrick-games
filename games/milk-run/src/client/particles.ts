/**
 * Puffs, sparks and bits: tyre smoke, dust and grass off the verge, sparks off bumps and walls,
 * milk splashes, bubbles, crate slats, a Gold Top's sparkles, confetti. Each pool is one instanced
 * mesh from a fixed pool (four draw calls in all): each bit has a colour, grows or shrinks as it
 * lives, and falls or floats. Three's y is up; the sim's x and y are three's x and z.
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
    geometry: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, 0),
  ) {
    this.mesh = new THREE.InstancedMesh(geometry, material, max);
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

const CONFETTI = ["#e8413c", "#2f7fe0", "#f5c52a", "#8e4fd6", "#ff8c2e", "#1fb8b0", "#e85aa8", "#ffffff"];

/** The game's effects, on four pools: soft smoke, lit bits, glowing bits (sparks), and flat bits (slats, confetti). */
export class Particles {
  readonly group = new THREE.Group();
  private readonly bits = new Puffs(new THREE.MeshLambertMaterial({ flatShading: true }), 420);
  private readonly glow = new Puffs(new THREE.MeshBasicMaterial({ toneMapped: false }), 360);
  private readonly flat = new Puffs(
    new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }),
    320,
    new THREE.BoxGeometry(2, 0.25, 1.2),
  );
  private readonly soft = new Smoke(600);

  constructor() {
    this.group.add(this.bits.mesh, this.glow.mesh, this.flat.mesh, this.soft.mesh);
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
      6 + amount * 4,
      0.8 + Math.random() * 0.4,
      0.3 + amount * 0.14,
      { grow: 26, gravity: -8, drag: 2.5 },
    );
  }

  /** Grass and dust thrown up by a wheel on the verge. */
  verge(x: number, z: number, vx: number, vz: number, grass: string): void {
    this.bits.add(
      x + rnd(6),
      3,
      z + rnd(6),
      vx * 0.3 + rnd(60),
      60 + Math.random() * 90,
      vz * 0.3 + rnd(60),
      grass,
      1 + Math.random() * 1.2,
      0.5 + Math.random() * 0.3,
      {
        gravity: 500,
        drag: 2,
      },
    );
    if (Math.random() < 0.5)
      this.soft.add(x + rnd(6), 4, z + rnd(6), rnd(20), 16, rnd(20), "#c8b48e", 6, 0.9, 0.28, {
        grow: 22,
        gravity: -6,
        drag: 2.5,
      });
  }

  /** Sparks where two floats (or a float and a wall) knock: more and faster the harder. */
  sparks(x: number, z: number, power: number): void {
    const n = Math.round(4 + Math.min(1, power / 700) * 16);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 120 + Math.random() * (180 + power * 0.6);
      this.glow.add(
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
    for (let i = 0; i < 3; i++) this.soft.add(x, 8, z, rnd(80), 30, rnd(80), "#d8d2c4", 7, 0.5, 0.3, { grow: 26, drag: 3 });
  }

  /** A wall knock on a hedge or stone: leaves or grit, besides the sparks. */
  debris(x: number, z: number, color: string, power: number): void {
    const n = Math.round(3 + Math.min(1, power / 500) * 9);
    for (let i = 0; i < n; i++)
      this.bits.add(
        x + rnd(10),
        12 + Math.random() * 10,
        z + rnd(10),
        rnd(240),
        80 + Math.random() * 160,
        rnd(240),
        color,
        1.5 + Math.random() * 1.5,
        0.7,
        {
          gravity: 600,
          drag: 1.5,
        },
      );
  }

  /** Milk splashed: droplets and a white mist. `big` for a hit, small for driving through. */
  splash(x: number, z: number, big: boolean): void {
    const n = big ? 26 : 12;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 60 + Math.random() * (big ? 240 : 140);
      this.glow.add(
        x,
        4,
        z,
        Math.cos(a) * sp,
        120 + Math.random() * (big ? 280 : 160),
        Math.sin(a) * sp,
        i % 4 ? "#f4f2ea" : "#dcd8cc",
        1.2 + Math.random() * (big ? 1.6 : 1),
        0.5 + Math.random() * 0.4,
        {
          gravity: 800,
          drag: 1.2,
        },
      );
    }
    for (let i = 0; i < (big ? 8 : 3); i++)
      this.soft.add(x + rnd(20), 8, z + rnd(20), rnd(80), 30 + Math.random() * 30, rnd(80), "#ffffff", big ? 12 : 8, 0.7, 0.5, {
        grow: 30,
        drag: 3,
      });
  }

  /** Bubble Wrap took a hit: bubbles fly off and pop. */
  bubbles(x: number, z: number): void {
    for (let i = 0; i < 22; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 80 + Math.random() * 160;
      this.glow.add(
        x + Math.cos(a) * 20,
        10 + Math.random() * 25,
        z + Math.sin(a) * 20,
        Math.cos(a) * sp,
        40 + Math.random() * 120,
        Math.sin(a) * sp,
        i % 3 ? "#bfe9ff" : "#ffffff",
        1.2 + Math.random() * 1.4,
        0.35 + Math.random() * 0.3,
        {
          grow: 2,
          gravity: 60,
          drag: 3,
        },
      );
    }
    for (let i = 0; i < 5; i++)
      this.soft.add(x + rnd(30), 18, z + rnd(30), rnd(60), 20, rnd(60), "#d8f2ff", 12, 0.5, 0.4, { grow: 40, drag: 3 });
  }

  /** A crate taken: its slats fly apart, with a pop of the pickup's colour. */
  slats(x: number, z: number, crate: string, color: string): void {
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 100 + Math.random() * 180;
      this.flat.add(
        x,
        12,
        z,
        Math.cos(a) * sp,
        160 + Math.random() * 200,
        Math.sin(a) * sp,
        crate,
        4 + Math.random() * 2,
        0.9 + Math.random() * 0.3,
        {
          gravity: 900,
          drag: 1,
        },
      );
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      this.glow.add(x, 18, z, Math.cos(a) * 140, 60 + Math.random() * 80, Math.sin(a) * 140, i % 2 ? color : "#ffffff", 2, 0.45, {
        gravity: 300,
        drag: 3,
      });
    }
  }

  /** A Gold Top's stream of sparkles out of the back. */
  sparkle(x: number, z: number, vx: number, vz: number): void {
    this.glow.add(
      x + rnd(14),
      12 + Math.random() * 22,
      z + rnd(14),
      vx + rnd(50),
      10 + rnd(40),
      vz + rnd(50),
      Math.random() < 0.6 ? "#ffcf3a" : "#fff3b8",
      1.1 + Math.random() * 1.3,
      0.3 + Math.random() * 0.2,
      {
        grow: -3,
        drag: 3,
      },
    );
  }

  /** A churn clattering: a few sparks low on the road. */
  clatter(x: number, z: number): void {
    for (let i = 0; i < 2; i++)
      this.glow.add(
        x + rnd(10),
        3,
        z + rnd(10),
        rnd(160),
        60 + Math.random() * 120,
        rnd(160),
        i ? "#ffe39a" : "#ffffff",
        1 + Math.random(),
        0.25,
        {
          gravity: 800,
          drag: 1.5,
        },
      );
  }

  /** A churn gone: a puff and a scatter of sparks. */
  thud(x: number, z: number): void {
    this.sparks(x, z, 300);
  }

  /** Confetti over the line: a shower across the road at (x, z), `across` wide, along `ax`, `az`. */
  confetti(x: number, z: number, ax: number, az: number, across: number): void {
    for (let i = 0; i < 90; i++) {
      const s = (Math.random() - 0.5) * across;
      this.flat.add(
        x + ax * s,
        100 + Math.random() * 50,
        z + az * s,
        rnd(140),
        40 + Math.random() * 120,
        rnd(140),
        CONFETTI[i % CONFETTI.length],
        2 + Math.random() * 1.5,
        2.6 + Math.random() * 1.4,
        {
          gravity: 120,
          drag: 2.2,
        },
      );
    }
  }

  update(dt: number): void {
    this.bits.update(dt);
    this.glow.update(dt);
    this.flat.update(dt);
    this.soft.update(dt);
  }

  clear(): void {
    this.bits.clear();
    this.glow.clear();
    this.flat.clear();
    this.soft.clear();
  }
}
