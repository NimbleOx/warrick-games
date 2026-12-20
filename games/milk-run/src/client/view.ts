/**
 * The 3D screen: one WebGL renderer (moved between the home screen's backdrop and the game
 * screen, so there's only ever one context), the track and its village (`track3d.ts`), the floats
 * (`float3d.ts`), churns and puddles (`items3d.ts`), particles and skid marks, under a dawn sky,
 * seen by a chase camera behind the float it follows (or from above the whole track, or circling
 * one float on the home screen).
 *
 * It only draws. Nothing the game needs happens here: the render loop may stop (a hidden tab)
 * and the game goes on.
 *
 * Three's y is up; the sim's x and y are three's x and z.
 */

import * as THREE from "three";
import {
  CHURN,
  EV_BUMP,
  EV_CHURN_GONE,
  EV_FINISH,
  EV_HIT,
  EV_PICKUP,
  EV_SPILL_GONE,
  EV_WALL,
  IN_BRAKE,
  ITEM_SPILL,
  steerOf,
  type Kart,
  type Pad,
  type SimEvent,
  type Spill,
} from "../shared/sim";
import { locate, type Located, type Track } from "../shared/tracks";
import { FloatModel } from "./float3d";
import { ITEM_COLORS, churnModel, puddleModel, type PuddleModel } from "./items3d";
import { Particles } from "./particles";
import type { Pose } from "./predict";
import { TrackModel } from "./track3d";

export interface DrawKart {
  slot: number;
  pose: Pose;
  k: Kart;
  color: string;
  /** Finished: drawn see-through. */
  ghost: boolean;
}

export interface DrawChurn {
  id: number;
  owner: number;
  pose: Pose;
}

export interface DrawFrame {
  karts: DrawKart[];
  churns: DrawChurn[];
  spills: Spill[];
  /** The crates, in the track's order. */
  crates: Pad[];
  /** The slot the camera follows; −1 for none: an overview of the whole track. */
  focus: number;
  /** 0–1: how far through the countdown's swing from in front of the grid round to behind the float (1). */
  intro: number;
  /** The home screen's backdrop: the camera circles the focused float slowly. */
  cinematic?: boolean;
}

/** The chase camera: this far back and up, looking this far ahead. */
const BACK = 150;
const UP = 70;
const AHEAD = 190;
const FOV = 60;
/** Its heading catches up with the float's at this rate (per second): a moment late, so slides show. */
const YAW_RATE = 5;
const SKIDS = 700;
const SKID_LIFE = 7;

/** Dark marks on the road where tyres slid, fading. One mesh of quads, reused in a ring. */
class Skids {
  readonly mesh: THREE.Mesh;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly born = new Float32Array(SKIDS).fill(-100);
  private next = 0;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;

  constructor() {
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(SKIDS * 4 * 3);
    this.col = new Float32Array(SKIDS * 4 * 4);
    const idx: number[] = [];
    for (let i = 0; i < SKIDS; i++) {
      const b = i * 4;
      idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
    this.posAttr = new THREE.BufferAttribute(this.pos, 3);
    this.colAttr = new THREE.BufferAttribute(this.col, 4);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("position", this.posAttr);
    geo.setAttribute("color", this.colAttr);
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        side: THREE.DoubleSide,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  add(x0: number, z0: number, x1: number, z1: number, now: number, strength: number): void {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.5 || len > 80) return;
    const w = 2.6;
    const nx = (-dz / len) * w;
    const nz = (dx / len) * w;
    const i = this.next;
    this.next = (i + 1) % SKIDS;
    const b = i * 12;
    const y = 0.2;
    this.pos.set([x0 + nx, y, z0 + nz, x0 - nx, y, z0 - nz, x1 + nx, y, z1 + nz, x1 - nx, y, z1 - nz], b);
    this.born[i] = now;
    const a = 0.42 * strength;
    for (let v = 0; v < 4; v++) this.col.set([0.07, 0.07, 0.08, a], i * 16 + v * 4);
    this.posAttr.needsUpdate = true;
  }

  update(now: number): void {
    for (let i = 0; i < SKIDS; i++) {
      const age = now - this.born[i];
      if (age > SKID_LIFE + 1) continue;
      const f = Math.max(0, 1 - age / SKID_LIFE);
      const b = i * 16;
      const a0 = this.col[b + 3];
      if (a0 === 0) continue;
      const a = Math.min(a0, 0.42 * f);
      for (let v = 0; v < 4; v++) this.col[b + v * 4 + 3] = a;
    }
    this.colAttr.needsUpdate = true;
  }

  clear(): void {
    this.col.fill(0);
    this.born.fill(-100);
    this.colAttr.needsUpdate = true;
  }
}

/** A dawn sky: a gradient from the haze at the horizon up to a cool blue, with a low warm sun. */
function skyDome(): { mesh: THREE.Mesh; uniforms: Record<string, THREE.IUniform> } {
  const uniforms = {
    top: { value: new THREE.Color("#86a6d4") },
    mid: { value: new THREE.Color("#f6c9a0") },
    horizon: { value: new THREE.Color("#e9d6c4") },
    sunCol: { value: new THREE.Color("#ffd9a0") },
    sunDir: { value: new THREE.Vector3(1, 0.1, 0).normalize() },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 top, mid, horizon, sunCol, sunDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 c = mix(horizon, mid, smoothstep(0.0, 0.12, h));
        c = mix(c, top, smoothstep(0.1, 0.65, h));
        float s = max(dot(d, normalize(sunDir)), 0.0);
        c += sunCol * (pow(s, 6.0) * 0.28 + pow(s, 60.0) * 0.45);
        c = mix(c, vec3(1.0, 0.97, 0.88), smoothstep(0.9990, 0.9994, s));
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return { mesh, uniforms };
}

interface ChurnShown {
  group: THREE.Group;
  mesh: THREE.Mesh;
  roll: number;
  x: number;
  y: number;
}

interface PuddleShown extends PuddleModel {
  born: number;
}

const smooth = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

const wrapPi = (a: number) => {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
};

export class View {
  readonly canvas: HTMLCanvasElement;
  readonly particles = new Particles();
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 6, 14000);
  private readonly sun: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  private readonly sky = skyDome();
  private readonly skids = new Skids();
  private model: TrackModel | null = null;
  private readonly floats = new Map<number, FloatModel>();
  private readonly where = new Map<number, { x: number; y: number }>();
  private readonly churns = new Map<number, ChurnShown>();
  private readonly puddles = new Map<number, PuddleShown>();
  private readonly cam = {
    set: false,
    /** Where it is and where it looks, from the thing it follows. */
    ox: 0,
    oy: 0,
    oz: 0,
    lx: 0,
    ly: 0,
    lz: 0,
    /** The heading it looks along (chasing), and the boost's share of the pull back. */
    yaw: 0,
    wide: 0,
    fov: FOV,
    shake: 0,
    /** What it followed last: a slot, or −1. */
    focus: -1,
    mode: "",
    /** Where the float it follows was last drawn. */
    px: 0,
    pz: 0,
  };
  private readonly loc: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };
  private lastNow = 0;
  private seconds = 0;
  private width = 0;
  private height = 0;
  private ratio: number;
  private readonly maxRatio: number;
  private slowFor = 0;
  private fastFor = 0;
  private frameMs = 16;
  private fixed: { w: number; h: number } | null = null;
  private readonly v = new THREE.Vector3();

  get frameTime(): number {
    return this.frameMs;
  }
  get pixelRatio(): number {
    return this.ratio;
  }

  constructor() {
    const dpr = window.devicePixelRatio || 1;
    this.maxRatio = Math.min(dpr, 2);
    this.ratio = this.maxRatio;
    this.renderer = new THREE.WebGLRenderer({
      antialias: dpr < 2,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.canvas = this.renderer.domElement;
    this.canvas.className = "view";

    this.hemi = new THREE.HemisphereLight("#ffe6d2", "#55603f", 1.35);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight("#ffd7a8", 2.5);
    this.sun.castShadow = true;
    const small = Math.min(screen.width, screen.height) < 600;
    this.sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
    const sc = this.sun.shadow.camera;
    sc.near = 100;
    sc.far = 7000;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 1.2;
    this.scene.add(this.sun, this.sun.target);
    this.scene.add(this.sky.mesh, this.particles.group, this.skids.mesh);
    this.scene.fog = new THREE.Fog("#e9d6c4", 1400, 9000);
  }

  mount(parent: HTMLElement, before: Element | null = null): void {
    if (this.canvas.parentElement !== parent) parent.insertBefore(this.canvas, before);
    this.resize();
  }

  setFixedSize(size: { w: number; h: number } | null): void {
    this.fixed = size;
    this.renderer.setPixelRatio(size ? 1 : this.ratio);
    this.width = 0;
    this.resize();
  }

  snapshot(type = "image/jpeg", quality = 0.92): string {
    this.renderer.render(this.scene, this.camera);
    return this.canvas.toDataURL(type, quality);
  }

  resize(): void {
    const p = this.canvas.parentElement;
    if (!p) return;
    const w = this.fixed ? this.fixed.w : Math.max(1, p.clientWidth);
    const h = this.fixed ? this.fixed.h : Math.max(1, p.clientHeight);
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  get current(): Track | null {
    return this.model?.track ?? null;
  }

  /** Shows a track (built once, kept while it's the same one). */
  setTrack(track: Track): void {
    if (this.model?.track === track) return;
    if (this.model) {
      this.scene.remove(this.model.root);
      this.model.dispose();
    }
    const m = new TrackModel(track);
    this.model = m;
    this.scene.add(m.root);
    const th = track.theme;
    const u = this.sky.uniforms;
    (u.horizon.value as THREE.Color).set(th.fog);
    (u.mid.value as THREE.Color).set(th.sky);
    (u.sunDir.value as THREE.Vector3).set(m.sunDir.x, 0.09, m.sunDir.z).normalize();
    (this.scene.fog as THREE.Fog).color.set(th.fog);
    this.scene.background = new THREE.Color(th.fog);
    for (const [, c] of this.churns) this.scene.remove(c.group);
    this.churns.clear();
    for (const [, p] of this.puddles) this.dropPuddle(p);
    this.puddles.clear();
    this.clearEffects();
    this.cam.set = false;
  }

  /** Forget what was drawn: a new race (particles, skids, the camera's place). */
  clearEffects(): void {
    this.particles.clear();
    this.skids.clear();
    for (const [, m] of this.floats) m.skid = [null, null];
  }

  snap(): void {
    this.cam.set = false;
  }

  /** Screen position (CSS px within the canvas) of a sim point at height h, or null if behind the camera or off screen. */
  project(x: number, y: number, h: number, out = new THREE.Vector3()): { x: number; y: number } | null {
    out.set(x, h, y).project(this.camera);
    if (out.z > 1 || out.z < -1 || out.x < -1.1 || out.x > 1.1 || out.y < -1.1 || out.y > 1.1) return null;
    return { x: ((out.x + 1) / 2) * this.width, y: ((1 - out.y) / 2) * this.height };
  }

  /** What happened in a frame: sparks, splashes, crates taken, hits, a finish. */
  events(events: SimEvent[], colorOf: (slot: number) => string): void {
    void colorOf;
    const model = this.model;
    const focus = this.cam.focus;
    const shake = (amount: number) => (this.cam.shake = Math.max(this.cam.shake, amount));
    for (const e of events) {
      switch (e[0]) {
        case EV_BUMP: {
          const [, a, b, power, x, y] = e;
          if (power > 120) this.particles.sparks(x, y, power);
          if (focus >= 0 && (a === focus || b === focus)) shake(Math.min(7, power / 90));
          break;
        }
        case EV_WALL: {
          const [, slot, power, x, y] = e;
          const wall = model?.track.theme.wall;
          if (power > 150) {
            if (wall === "hedge") this.particles.debris(x, y, "#5f8f40", power);
            else this.particles.sparks(x, y, power * 0.7);
            if (wall === "stone") this.particles.debris(x, y, "#d8cdb8", power * 0.5);
          }
          if (slot === focus) shake(Math.min(9, power / 70));
          break;
        }
        case EV_HIT: {
          const [, victim, , cause, shielded] = e;
          const at = this.where.get(victim);
          if (at) {
            if (shielded) this.particles.bubbles(at.x, at.y);
            else if (cause === ITEM_SPILL) this.particles.splash(at.x, at.y, true);
            else {
              this.particles.sparks(at.x, at.y, 500);
              this.particles.splash(at.x, at.y, false);
            }
          }
          if (!shielded) this.floats.get(victim)?.jolt(this.seconds);
          if (victim === focus) shake(shielded ? 4 : 12);
          break;
        }
        case EV_PICKUP: {
          const c = model?.track.crates[e[3]];
          if (c) this.particles.slats(c.x, c.y, model!.crateColor(e[3]), ITEM_COLORS[e[2]] ?? "#ffffff");
          break;
        }
        case EV_SPILL_GONE:
          if (e[4] === 1) this.particles.splash(e[2], e[3], false);
          break;
        case EV_CHURN_GONE:
          this.particles.thud(e[2], e[3]);
          break;
        case EV_FINISH:
          if (model) {
            const l = model.line;
            this.particles.confetti(l.x, l.z, l.ax, l.az, model.track.half * 2);
          }
          break;
      }
    }
  }

  private float(slot: number, color: string): FloatModel {
    let m = this.floats.get(slot);
    if (!m) {
      m = new FloatModel(color, slot);
      this.floats.set(slot, m);
      this.scene.add(m.root);
    }
    m.setColor(color);
    return m;
  }

  private dropPuddle(p: PuddleShown): void {
    this.scene.remove(p.mesh);
    p.mesh.geometry.dispose();
    p.mat.dispose();
  }

  /** Draws a frame. `now` is performance.now(). */
  draw(f: DrawFrame, now: number): void {
    const model = this.model;
    if (!model) return;
    this.resize();
    const dt = this.lastNow ? Math.min(0.1, Math.max(0, (now - this.lastNow) / 1000)) : 1 / 60;
    if (this.lastNow) this.adapt(now - this.lastNow);
    this.lastNow = now;
    this.seconds += dt;
    const t = this.seconds;

    // Floats.
    const seen = new Set<number>();
    for (const d of f.karts) {
      seen.add(d.slot);
      const m = this.float(d.slot, d.color);
      this.floatEffects(m, d, dt);
      // Another float right in front of the chase camera goes see-through, so it doesn't hide yours.
      const cp = this.camera.position;
      const close = this.cam.mode === "chase" && d.slot !== this.cam.focus && Math.hypot(cp.x - d.pose.x, cp.z - d.pose.y) < 125;
      m.update(d.pose.x, d.pose.y, d.pose.a, d.k, d.ghost || close, t, dt);
      const w = this.where.get(d.slot);
      if (w) {
        w.x = d.pose.x;
        w.y = d.pose.y;
      } else this.where.set(d.slot, { x: d.pose.x, y: d.pose.y });
    }
    for (const [slot, m] of this.floats) {
      if (seen.has(slot)) continue;
      this.scene.remove(m.root);
      m.dispose();
      this.floats.delete(slot);
      this.where.delete(slot);
    }

    // Churns roll along their heading, clattering.
    const live = new Set<number>();
    for (const c of f.churns) {
      live.add(c.id);
      let s = this.churns.get(c.id);
      if (!s) {
        const group = new THREE.Group();
        const mesh = churnModel();
        group.add(mesh);
        this.scene.add(group);
        s = { group, mesh, roll: 0, x: c.pose.x, y: c.pose.y };
        this.churns.set(c.id, s);
      }
      const moved = Math.hypot(c.pose.x - s.x, c.pose.y - s.y);
      s.roll += Math.min(moved, 80) / CHURN.radius;
      s.x = c.pose.x;
      s.y = c.pose.y;
      s.group.position.set(c.pose.x, CHURN.radius, c.pose.y);
      s.group.rotation.y = -c.pose.a;
      s.mesh.rotation.z = -s.roll;
      if (Math.random() < dt * 14) this.particles.clatter(c.pose.x, c.pose.y);
    }
    for (const [id, s] of this.churns) {
      if (live.has(id)) continue;
      this.scene.remove(s.group);
      this.churns.delete(id);
    }

    // Puddles: spread out when dropped, fade as they dry up.
    const wet = new Set<number>();
    for (const sp of f.spills) {
      wet.add(sp.id);
      let p = this.puddles.get(sp.id);
      if (!p) {
        p = { ...puddleModel(sp.id), born: t };
        p.mesh.rotation.y = (sp.id * 2.39996) % (Math.PI * 2);
        this.scene.add(p.mesh);
        this.puddles.set(sp.id, p);
      }
      const grow = smooth((t - p.born) / 0.3);
      p.mesh.position.set(sp.x, 0.25, sp.y);
      p.mesh.scale.setScalar(0.3 + 0.7 * grow);
      p.mat.opacity = 0.95 * Math.min(1, sp.life / 180);
    }
    for (const [id, p] of this.puddles) {
      if (wet.has(id)) continue;
      this.dropPuddle(p);
      this.puddles.delete(id);
    }

    model.update(f.crates, t, dt);
    this.particles.update(dt);
    this.skids.update(t);
    this.moveCamera(f, dt);
    this.renderer.render(this.scene, this.camera);
  }

  /** Tyre smoke and skids when sliding, grass and dust on the verge, a Gold Top's sparkles. */
  private floatEffects(m: FloatModel, d: DrawKart, dt: number): void {
    const k = d.k;
    const { x, y, a } = d.pose;
    const fx = Math.cos(a);
    const fy = Math.sin(a);
    const fwd = k.vx * fx + k.vy * fy;
    const side = -k.vx * fy + k.vy * fx;
    const speed = Math.hypot(k.vx, k.vy);
    if (d.ghost) {
      m.skid = [null, null];
      return;
    }
    const brakeSlide = (k.last & IN_BRAKE) !== 0 && steerOf(k.last) !== 0 && fwd > 160;
    const sliding = (Math.abs(side) > 110 || (k.slip > 0 && speed > 120) || brakeSlide) && speed > 60;
    const verge = Math.abs(k.d) > (this.model?.track.half ?? 110) - 4;
    for (let w = 0; w < 2; w++) {
      const sx = x - fx * 14 + -fy * (w ? 13 : -13);
      const sy = y - fy * 14 + fx * (w ? 13 : -13);
      if (sliding && !verge) {
        const last = m.skid[w];
        if (last) this.skids.add(last.x, last.z, sx, sy, this.seconds, Math.min(1, Math.abs(side) / 300 + 0.4));
        m.skid[w] = { x: sx, z: sy };
        if (Math.random() < dt * 26) this.particles.tyre(sx, sy, Math.min(1, Math.abs(side) / 400));
      } else m.skid[w] = null;
      if (verge && speed > 120 && Math.random() < dt * 30 * Math.min(1, speed / 400))
        this.particles.verge(sx, sy, -k.vx * 0.4, -k.vy * 0.4, this.model?.track.theme.grass ?? "#6fae4c");
    }
    if (k.boost > 0) {
      const n = Math.max(1, Math.round(dt * 110));
      for (let i = 0; i < n; i++)
        this.particles.sparkle(x - fx * 26, y - fy * 26, -fx * 90 + k.vx * 0.85, -fy * 90 + k.vy * 0.85);
    }
  }

  private moveCamera(f: DrawFrame, dt: number): void {
    const cam = this.cam;
    const model = this.model!;
    const track = model.track;
    const aspect = this.width > 0 && this.height > 0 ? this.width / this.height : 1.6;
    const d = f.focus >= 0 ? f.karts.find((k) => k.slot === f.focus) : undefined;
    const mode = !d ? "over" : f.cinematic ? "circle" : "chase";
    if (mode !== cam.mode || f.focus !== cam.focus) {
      // A new subject: a cut, unless it's the same float.
      if (mode !== cam.mode) cam.set = false;
      cam.mode = mode;
    }
    cam.focus = d ? d.slot : -1;
    const ease = (rate: number) => (cam.set ? 1 - Math.exp(-dt * rate) : 1);
    // On a narrow (portrait) screen, open the view a little so the road's width still shows.
    const narrow = aspect < 1 ? Math.min(1, (1 - aspect) * 1.6) : 0;
    let fovT = FOV + narrow * 22;
    let px = 0;
    let pz = 0;
    let far = 9000;
    let near = 1400;

    if (d) {
      const p = d.pose;
      const k = d.k;
      // A jump (a recovery, a long pause): cut rather than swing.
      if (Math.hypot(p.x - cam.px, p.y - cam.pz) > 400) cam.set = false;
      px = cam.px = p.x;
      pz = cam.pz = p.y;
      if (!cam.set) cam.yaw = p.a;
      // Its heading follows the float's, a moment late; while spun out, the way it's sliding.
      let want = p.a;
      const speed = Math.hypot(k.vx, k.vy);
      if (k.spun > 0 && speed > 60) want = Math.atan2(k.vy, k.vx);
      cam.yaw = wrapPi(cam.yaw + wrapPi(want - cam.yaw) * ease(mode === "circle" ? 1.5 : YAW_RATE));
      cam.wide += ((k.boost > 0 ? 1 : 0) - cam.wide) * ease(3);
      let ox: number;
      let oy: number;
      let oz: number;
      let lx: number;
      let ly: number;
      let lz: number;
      if (mode === "circle") {
        const th = this.seconds * 0.16;
        const dist = 240;
        ox = Math.cos(th) * dist;
        oz = Math.sin(th) * dist;
        oy = 95;
        lx = Math.cos(cam.yaw) * 40;
        lz = Math.sin(cam.yaw) * 40;
        ly = 18;
      } else {
        const s = smooth(f.intro);
        const back = BACK + cam.wide * 45 + narrow * 50 + (1 - s) * 110;
        const up = UP + cam.wide * 8 + narrow * 60 + (1 - s) * 25;
        const ang = cam.yaw + Math.PI * (1 - s);
        ox = -Math.cos(ang) * back;
        oz = -Math.sin(ang) * back;
        oy = up;
        const ahead = AHEAD * s * (1 - narrow * 0.35);
        lx = Math.cos(cam.yaw) * ahead;
        lz = Math.sin(cam.yaw) * ahead;
        ly = 18;
        fovT += cam.wide * 9;
      }
      // Never out over the scenery: keep within a little of the wall's top.
      locate(track, px + ox, pz + oz, k.seg, this.loc);
      const lim = track.wall + 16;
      if (Math.abs(this.loc.d) > lim) {
        const pull = (Math.abs(this.loc.d) - lim) * Math.sign(this.loc.d);
        const nx = -track.ty[this.loc.seg];
        const nz = track.tx[this.loc.seg];
        ox -= nx * pull;
        oz -= nz * pull;
      }
      const e = ease(mode === "circle" ? 2 : 10);
      cam.ox += (ox - cam.ox) * e;
      cam.oy += (oy - cam.oy) * e;
      cam.oz += (oz - cam.oz) * e;
      cam.lx += (lx - cam.lx) * e;
      cam.ly += (ly - cam.ly) * e;
      cam.lz += (lz - cam.lz) * e;
    } else {
      // Over the whole track, drifting a little.
      const mid = model.middle;
      const tanV = Math.tan(((fovT / 2) * Math.PI) / 180);
      const h = (mid.r / Math.min(tanV, tanV * aspect)) * 0.66;
      px = mid.x + Math.sin(this.seconds * 0.05) * mid.r * 0.04;
      pz = mid.z;
      const e = ease(2);
      cam.ox += (0 - cam.ox) * e;
      cam.oy += (h * 0.92 - cam.oy) * e;
      cam.oz += (h * 0.4 - cam.oz) * e;
      cam.lx += (0 - cam.lx) * e;
      cam.ly += (0 - cam.ly) * e;
      cam.lz += (0 - cam.lz) * e;
      near = h * 1.05;
      far = h * 2.2;
    }
    cam.fov += (fovT - cam.fov) * ease(4);
    cam.set = true;

    let sx = 0;
    let sy = 0;
    let sz = 0;
    if (cam.shake > 0.05) {
      sx = (Math.random() - 0.5) * cam.shake;
      sy = (Math.random() - 0.5) * cam.shake * 0.6;
      sz = (Math.random() - 0.5) * cam.shake;
      cam.shake *= Math.exp(-dt * 8);
    } else cam.shake = 0;
    const c = this.camera;
    c.position.set(px + cam.ox + sx, cam.oy + sy, pz + cam.oz + sz);
    c.lookAt(px + cam.lx + sx * 0.5, cam.ly, pz + cam.lz + sz * 0.5);
    c.fov = cam.fov;
    c.far = far + 3000;
    c.updateProjectionMatrix();
    const fog = this.scene.fog as THREE.Fog;
    fog.near = near;
    fog.far = far;
    this.sky.mesh.position.copy(c.position);
    this.sky.mesh.scale.setScalar(far + 1500);

    // The sun's shadows cover what's ahead of the camera.
    const fwd = this.v.set(cam.lx - cam.ox, 0, cam.lz - cam.oz);
    if (fwd.lengthSq() > 1) fwd.normalize();
    const reach = mode === "over" ? 0 : 380;
    const tx = px + fwd.x * reach;
    const tz = pz + fwd.z * reach;
    const size = mode === "over" ? Math.min(2600, model.middle.r) : 720;
    const sc = this.sun.shadow.camera;
    if (sc.right !== size) {
      sc.left = sc.bottom = -size;
      sc.right = sc.top = size;
      sc.updateProjectionMatrix();
    }
    const sd = model.sunDir;
    this.sun.position.set(tx + sd.x * 3000, sd.y * 3000, tz + sd.z * 3000);
    this.sun.target.position.set(tx, 0, tz);
  }

  /** Steps the resolution down when frames run slow, and back up when there's room. */
  private adapt(ms: number): void {
    if (ms > 70 || document.visibilityState !== "visible") return;
    this.frameMs += (ms - this.frameMs) * 0.05;
    if (this.frameMs > 21) {
      this.slowFor += ms;
      this.fastFor = 0;
    } else if (this.frameMs < 17.5) {
      this.fastFor += ms;
      this.slowFor = 0;
    }
    if (this.slowFor > 1500 && this.ratio > 0.75) {
      this.ratio = Math.max(0.75, this.ratio - 0.25);
      this.renderer.setPixelRatio(this.ratio);
      this.width = 0;
      this.slowFor = 0;
    } else if (this.fastFor > 6000 && this.ratio < this.maxRatio) {
      this.ratio = Math.min(this.maxRatio, this.ratio + 0.25);
      this.renderer.setPixelRatio(this.ratio);
      this.width = 0;
      this.fastFor = 0;
    }
  }

  get info(): { calls: number; triangles: number } {
    const r = this.renderer.info.render;
    return { calls: r.calls, triangles: r.triangles };
  }

  /** Waits for the GPU to finish (for timing). */
  sync(): void {
    const gl = this.renderer.getContext();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  }

  rest(): void {
    this.lastNow = 0;
  }
}
