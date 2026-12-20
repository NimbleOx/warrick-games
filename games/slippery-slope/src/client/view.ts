/**
 * The 3D screen: one WebGL renderer (moved between the home screen's backdrop and the game screen,
 * so there's only ever one context), the mountain (`course3d.ts`), the sleds (`sled3d.ts`), their
 * shadows and runner tracks, particles (`particles.ts`) and falling snow, under the course's sky,
 * seen by a chase camera behind the sled it follows (or from above and to one side of the whole
 * run, or circling one sled on the home screen).
 *
 * It only draws. Nothing the game needs happens here: the render loop may stop (a hidden tab) and
 * the game goes on. Nothing here waits on an animation: every effect is driven by `draw`'s clock.
 *
 * Three's y is up; the sim's x and y are three's x and z, and three's y is the ground's height.
 */

import * as THREE from "three";
import { gradeAt, iceAt, locate, rampAt, type Course, type Located } from "../shared/courses";
import {
  EV_BANK,
  EV_BUMP,
  EV_FINISH,
  EV_GATE,
  EV_LAND,
  EV_TAKEOFF,
  EV_WIPEOUT,
  IN_BRAKE,
  LAND_STRAIGHT,
  steerOf,
  TAKEOFF_KICKER,
  type SimEvent,
  type Sled,
} from "../shared/sim";
import { CourseModel } from "./course3d";
import { Particles, type Floor } from "./particles";
import { SledModel, type Footing } from "./sled3d";

/** Where a sled is drawn: its place in plan, heading, and height above the snow. */
export interface DrawPose {
  x: number;
  y: number;
  a: number;
  z: number;
}

export interface DrawSled {
  slot: number;
  pose: DrawPose;
  s: Sled;
  color: string;
  /** Finished: drawn see-through. */
  ghost: boolean;
}

export interface DrawFrame {
  sleds: DrawSled[];
  /** The slot the camera follows; −1 for the overview of the whole run. */
  focus: number;
  /** 0–1 through the countdown's swing from in front of the gate round to behind the sled (1). */
  intro: number;
  /** The home screen's backdrop: the camera circles the focused sled slowly. */
  cinematic?: boolean;
}

/** The chase camera: this far back and up (more with speed), looking this far ahead. */
const BACK = 150;
const UP = 86;
const AHEAD = 230;
const FOV = 62;
/** Its heading catches up with the sled's at this rate (per second): a moment late, so slides show. */
const YAW_RATE = 4.5;
/** The camera never goes nearer the snow than this. */
const CLEAR = 22;
const TRACKS = 1400;
const TRACK_LIFE = 9;
const FLAKES = 1400;
/** Falling snow fills a box this big round the camera. */
const FLAKE_BOX = 1400;

/** Runner marks in the snow, fading. One mesh of quads, reused in a ring. */
class Tracks {
  readonly mesh: THREE.Mesh;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly born = new Float32Array(TRACKS).fill(-100);
  private next = 0;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;

  constructor() {
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(TRACKS * 4 * 3);
    this.col = new Float32Array(TRACKS * 4 * 4);
    const idx: number[] = [];
    for (let i = 0; i < TRACKS; i++) {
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
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -4,
        side: THREE.DoubleSide,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  add(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    now: number,
    strength: number,
    color: THREE.Color,
  ): void {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.5 || len > 90) return;
    const w = 1.5;
    const nx = (-dz / len) * w;
    const nz = (dx / len) * w;
    const i = this.next;
    this.next = (i + 1) % TRACKS;
    this.pos.set([x0 + nx, y0, z0 + nz, x0 - nx, y0, z0 - nz, x1 + nx, y1, z1 + nz, x1 - nx, y1, z1 - nz], i * 12);
    this.born[i] = now;
    const a = 0.5 * strength;
    for (let v = 0; v < 4; v++) this.col.set([color.r, color.g, color.b, a], i * 16 + v * 4);
    this.posAttr.needsUpdate = true;
  }

  update(now: number): void {
    for (let i = 0; i < TRACKS; i++) {
      const age = now - this.born[i];
      if (age > TRACK_LIFE + 1) continue;
      const b = i * 16;
      const a0 = this.col[b + 3];
      if (a0 === 0) continue;
      const f = Math.max(0, 1 - age / TRACK_LIFE);
      const a = Math.min(a0, 0.5 * f);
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

/** The sky: a gradient from the haze at the horizon up to the course's sky, with its sun. */
function skyDome(): { mesh: THREE.Mesh; uniforms: Record<string, THREE.IUniform> } {
  const uniforms = {
    top: { value: new THREE.Color("#5a9ad6") },
    horizon: { value: new THREE.Color("#dcefff") },
    sunCol: { value: new THREE.Color("#fff2d6") },
    sunDir: { value: new THREE.Vector3(1, 0.3, 0).normalize() },
    glow: { value: 0.3 },
    below: { value: new THREE.Color("#e3eef8") },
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
      uniform vec3 top, horizon, sunCol, sunDir, below;
      uniform float glow;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 c = mix(horizon, top, smoothstep(-0.02, 0.55, h));
        c = mix(c, below, smoothstep(-0.02, -0.25, h));
        float s = max(dot(d, normalize(sunDir)), 0.0);
        c += sunCol * (pow(s, 5.0) * glow + pow(s, 48.0) * 0.4);
        c = mix(c, vec3(1.0, 0.98, 0.92), smoothstep(0.9988, 0.9993, s));
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -2;
  return { mesh, uniforms };
}

/** A soft round flake. */
function flakeTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 32;
  const g = c.getContext("2d")!;
  const gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  gr.addColorStop(0, "rgba(255,255,255,1)");
  gr.addColorStop(0.45, "rgba(255,255,255,0.85)");
  gr.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 32, 32);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Falling snow in a box round the camera, wrapping as it moves. */
class Snowfall {
  readonly points: THREE.Points;
  private readonly base: Float32Array;
  private readonly pos: Float32Array;
  private readonly attr: THREE.BufferAttribute;
  private t = 0;

  constructor() {
    this.base = new Float32Array(FLAKES * 3);
    this.pos = new Float32Array(FLAKES * 3);
    for (let i = 0; i < FLAKES * 3; i++) this.base[i] = Math.random() * FLAKE_BOX;
    const g = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(this.pos, 3);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("position", this.attr);
    this.points = new THREE.Points(
      g,
      new THREE.PointsMaterial({
        size: 3.6,
        map: flakeTexture(),
        transparent: true,
        depthWrite: false,
        sizeAttenuation: true,
        color: "#ffffff",
      }),
    );
    this.points.frustumCulled = false;
  }

  update(cam: THREE.Vector3, dt: number): void {
    this.t += dt;
    const B = FLAKE_BOX;
    const fall = this.t * 55;
    for (let i = 0; i < FLAKES; i++) {
      const k = i * 3;
      const drift = Math.sin(this.t * 0.7 + i) * 12;
      const wrap = (v: number) => ((v % B) + B) % B;
      this.pos[k] = cam.x + wrap(this.base[k] + drift - cam.x) - B / 2;
      this.pos[k + 1] = cam.y + wrap(this.base[k + 1] - fall * (0.7 + (i % 5) * 0.12) - cam.y) - B / 2;
      this.pos[k + 2] = cam.z + wrap(this.base[k + 2] - cam.z) - B / 2;
    }
    this.attr.needsUpdate = true;
  }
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

/** What the view keeps of a sled between frames: where it was drawn, for effects and events. */
interface Shown {
  model: SledModel;
  x: number;
  y: number;
  z: number;
  seg: number;
  along: number;
  /** Where each runner last left a mark (null: none). */
  runs: [THREE.Vector3 | null, THREE.Vector3 | null];
  floor: Floor;
}

export class View {
  readonly canvas: HTMLCanvasElement;
  readonly particles = new Particles();
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 4, 20000);
  private readonly sun: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  private readonly sky = skyDome();
  private readonly tracks = new Tracks();
  private readonly snow = new Snowfall();
  private readonly blobs: THREE.InstancedMesh;
  private model: CourseModel | null = null;
  private readonly shown = new Map<number, Shown>();
  private readonly cam = {
    set: false,
    /** Where it is, from the sled it follows, and where it looks. */
    ox: 0,
    oy: 0,
    oz: 0,
    lx: 0,
    ly: 0,
    lz: 0,
    yaw: 0,
    fov: FOV,
    shake: 0,
    /** Its height, eased (so a jump reads). */
    y: 0,
    focus: -1,
    mode: "",
    px: 0,
    pz: 0,
  };
  private readonly loc: Located = { seg: 0, t: 0, along: 0, d: 0, x: 0, y: 0 };
  private readonly trackColor = new THREE.Color();
  private lastNow = 0;
  /** How much bigger sleds are drawn in the overview. */
  private markerScale = 1;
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
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly yawQ = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly n = new THREE.Vector3();
  private readonly sc = new THREE.Vector3();
  private readonly pv = new THREE.Vector3();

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
    this.renderer.toneMappingExposure = 1.0;
    this.canvas = this.renderer.domElement;
    this.canvas.className = "view";

    this.hemi = new THREE.HemisphereLight("#cfe3ff", "#9fb2d0", 1.2);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight("#fff2d6", 2);
    this.sun.castShadow = true;
    const small = Math.min(screen.width, screen.height) < 600;
    this.sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
    const sc = this.sun.shadow.camera;
    sc.near = 100;
    sc.far = 8000;
    this.sun.shadow.bias = -0.0008;
    this.sun.shadow.normalBias = 1.5;
    this.scene.add(this.sun, this.sun.target);

    // Sled shadows: soft dark ovals on the snow, one instanced mesh.
    const blobTex = (() => {
      const c = document.createElement("canvas");
      c.width = c.height = 64;
      const g = c.getContext("2d")!;
      const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, "rgba(30,45,80,0.55)");
      gr.addColorStop(0.6, "rgba(30,45,80,0.35)");
      gr.addColorStop(1, "rgba(30,45,80,0)");
      g.fillStyle = gr;
      g.fillRect(0, 0, 64, 64);
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      return t;
    })();
    this.blobs = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        map: blobTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -6,
      }),
      8,
    );
    this.blobs.count = 0;
    this.blobs.frustumCulled = false;
    this.blobs.renderOrder = 2;

    this.scene.add(this.sky.mesh, this.particles.group, this.tracks.mesh, this.snow.points, this.blobs);
    this.scene.fog = new THREE.Fog("#e3eef8", 2500, 12000);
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

  get current(): Course | null {
    return this.model?.course ?? null;
  }

  /** Shows a course (built once, kept while it's the same one). */
  setCourse(course: Course): void {
    if (this.model?.course === course) return;
    if (this.model) {
      this.scene.remove(this.model.root, this.model.backdrop);
      this.model.dispose();
    }
    const m = new CourseModel(course);
    this.model = m;
    this.scene.add(m.root, m.backdrop);
    const th = course.theme;
    const u = this.sky.uniforms;
    (u.top.value as THREE.Color).set(th.sky);
    (u.horizon.value as THREE.Color).set(th.horizon);
    (u.sunCol.value as THREE.Color).set(th.sun.color);
    (u.sunDir.value as THREE.Vector3).copy(m.sunDir);
    u.glow.value = th.time === "dusk" ? 0.75 : 0.3;
    (u.below.value as THREE.Color).set(th.fog);
    (this.scene.fog as THREE.Fog).color.set(th.fog);
    this.scene.background = new THREE.Color(th.fog);
    this.sun.color.set(th.sun.color);
    this.sun.intensity = th.sun.intensity * 1.55;
    this.hemi.color.set(th.ambient.color);
    this.hemi.groundColor.set(th.ambient.color).multiplyScalar(0.75);
    this.hemi.intensity = th.ambient.intensity * 1.45;
    // Dusk's low sun lights little of the slope: open the exposure so the snow stays bright.
    this.renderer.toneMappingExposure = th.time === "dusk" ? 1.22 : 1;
    this.trackColor.set(th.ambient.color).multiplyScalar(0.62);
    for (const [, s] of this.shown) {
      this.scene.remove(s.model.root);
      s.model.dispose();
    }
    this.shown.clear();
    this.clearEffects();
    this.cam.set = false;
  }

  /** Forget what was drawn: a new race (particles, tracks, the camera's place). */
  clearEffects(): void {
    this.particles.clear();
    this.tracks.clear();
    for (const [, s] of this.shown) s.runs = [null, null];
  }

  snap(): void {
    this.cam.set = false;
  }

  /** Screen position (CSS px within the canvas) of a point `up` above the snow at sim (x, y), or null if behind the camera or off screen. */
  project(x: number, y: number, up: number): { x: number; y: number } | null {
    const model = this.model;
    if (!model) return null;
    // A hint for where on the run it is: the nearest sled drawn.
    let hint = -1;
    let best = 160;
    for (const [, s] of this.shown) {
      const d = Math.hypot(s.x - x, s.z - y);
      if (d < best) {
        best = d;
        hint = s.seg;
      }
    }
    const l = locate(model.course, x, y, hint, this.loc);
    const out = this.pv.set(x, model.surfaceY(l.along, l.d) + up, y).project(this.camera);
    if (out.z > 1 || out.z < -1 || out.x < -1.1 || out.x > 1.1 || out.y < -1.1 || out.y > 1.1) return null;
    return { x: ((out.x + 1) / 2) * this.width, y: ((1 - out.y) / 2) * this.height };
  }

  /** The snow's plane at sim (x, y) near segment `hint`. */
  private floorAt(x: number, y: number, hint: number, out: Floor): Floor {
    const model = this.model!;
    const c = model.course;
    const l = locate(c, x, y, hint, this.loc);
    const g = gradeAt(c, l.along);
    out.x = x;
    out.z = y;
    out.y = model.surfaceY(l.along, l.d);
    out.gx = g * c.tx[l.seg];
    out.gz = g * c.ty[l.seg];
    return out;
  }

  /** What happened in a frame: bursts, puffs, sparkles, confetti. */
  events(events: SimEvent[], colorOf: (slot: number) => string): void {
    const model = this.model;
    if (!model) return;
    const focus = this.cam.focus;
    const shake = (amount: number) => (this.cam.shake = Math.max(this.cam.shake, amount));
    const fl: Floor = { x: 0, y: 0, z: 0, gx: 0, gz: 0 };
    for (const e of events) {
      switch (e[0]) {
        case EV_WIPEOUT: {
          const [, slot, , x, y] = e;
          const s = this.shown.get(slot);
          this.floorAt(x, y, s?.seg ?? -1, fl);
          this.particles.burst(x, fl.y, y, 0, 0, fl);
          if (slot === focus) shake(13);
          break;
        }
        case EV_TAKEOFF: {
          const [, slot, how] = e;
          const s = this.shown.get(slot);
          if (s) this.particles.puff(s.x, s.floor.y, s.z, how === TAKEOFF_KICKER ? 0.5 : 0.15, s.floor);
          break;
        }
        case EV_LAND: {
          const [, slot, air, how] = e;
          const s = this.shown.get(slot);
          const power = Math.min(1, air / 60);
          if (s) {
            this.particles.puff(s.x, s.floor.y, s.z, power, s.floor);
            if (how === LAND_STRAIGHT && air >= 30) this.particles.sparkle(s.x, s.floor.y, s.z, "#ffd84a", 22);
            s.model.land(power);
          }
          if (slot === focus) shake(2 + power * 6);
          break;
        }
        case EV_GATE: {
          const s = this.shown.get(e[1]);
          if (s) {
            this.particles.sparkle(s.x, s.y, s.z, "#ff5fb8", 26);
            this.particles.sparkle(s.x, s.y, s.z, "#ffe066", 14);
          }
          break;
        }
        case EV_BANK: {
          const [, slot, power, x, y] = e;
          const s = this.shown.get(slot);
          if (power > 80) {
            this.floorAt(x, y, s?.seg ?? -1, fl);
            for (let i = 0; i < Math.min(30, power / 12); i++)
              this.particles.spray(
                x,
                fl.y + 8,
                y,
                (Math.random() - 0.5) * 160,
                60 + Math.random() * 120,
                (Math.random() - 0.5) * 160,
                4,
                fl,
              );
          }
          if (slot === focus) shake(Math.min(8, power / 70));
          break;
        }
        case EV_BUMP: {
          const [, a, b, power, x, y] = e;
          if (power > 80) {
            const s = this.shown.get(a);
            this.floorAt(x, y, s?.seg ?? -1, fl);
            for (let i = 0; i < 8; i++)
              this.particles.spray(
                x,
                fl.y + 10,
                y,
                (Math.random() - 0.5) * 120,
                40 + Math.random() * 60,
                (Math.random() - 0.5) * 120,
                3,
                fl,
              );
          }
          if (focus >= 0 && (a === focus || b === focus)) shake(Math.min(6, power / 80));
          break;
        }
        case EV_FINISH: {
          const l = model.line;
          this.particles.confetti(l.x, l.y, l.z, l.ax, l.az, model.course.half * 2);
          const s = this.shown.get(e[1]);
          if (s) this.particles.sparkle(s.x, s.y, s.z, colorOf(e[1]), 20);
          break;
        }
      }
    }
  }

  private sledShown(slot: number, color: string): Shown {
    let s = this.shown.get(slot);
    if (!s) {
      const model = new SledModel(color);
      this.scene.add(model.root);
      s = { model, x: 0, y: 0, z: 0, seg: -1, along: 0, runs: [null, null], floor: { x: 0, y: 0, z: 0, gx: 0, gz: 0 } };
      this.shown.set(slot, s);
    }
    s.model.setColor(color);
    return s;
  }

  /** Draws a frame. `now` is performance.now() (or any clock in ms). */
  draw(f: DrawFrame, now: number): void {
    const model = this.model;
    if (!model) return;
    this.resize();
    const dt = this.lastNow ? Math.min(0.1, Math.max(0, (now - this.lastNow) / 1000)) : 1 / 60;
    if (this.lastNow) this.adapt(now - this.lastNow);
    this.lastNow = now;
    this.seconds += dt;
    const t = this.seconds;
    const c = model.course;

    // Sleds.
    const seen = new Set<number>();
    let blobs = 0;
    const foot: Footing = { y: 0, pitch: 0, roll: 0 };
    for (const d of f.sleds) {
      seen.add(d.slot);
      const sh = this.sledShown(d.slot, d.color);
      const p = d.pose;
      const s = d.s;
      const l = locate(c, p.x, p.y, sh.seg >= 0 && Math.hypot(p.x - sh.x, p.y - sh.z) < 300 ? sh.seg : s.seg, this.loc);
      const g = gradeAt(c, l.along);
      const tx = c.tx[l.seg];
      const tz = c.ty[l.seg];
      const ground = model.surfaceY(l.along, l.d);
      const ramp = rampAt(c, l.along, l.d);
      const z = Math.max(0, p.z);
      const air = z > 0.5;
      const fx = Math.cos(p.a);
      const fz = Math.sin(p.a);
      // The snow drops g per unit along the run; a ramp rises 30 in its 150.
      const rs = !air && ramp > 0 ? 0.2 : 0;
      const along = fx * tx + fz * tz;
      const across = -fz * tx + fx * tz;
      foot.y = ground + (air ? 0 : ramp);
      foot.pitch = (g - rs) * along;
      foot.roll = (g - rs) * across;
      const height = air ? z : 0;
      // Another sled right in front of the chase camera goes see-through, so it doesn't hide yours.
      const cp = this.camera.position;
      const close = this.cam.mode === "chase" && d.slot !== this.cam.focus && Math.hypot(cp.x - p.x, cp.z - p.y) < 110;
      sh.model.update(p.x, p.y, p.a, height, s, foot, d.ghost || close, t, dt);
      // In the overview a sled would be a speck: draw it big, as a marker.
      sh.model.root.scale.setScalar(this.cam.mode === "over" ? 1.15 * this.markerScale : 1.15);
      sh.x = p.x;
      sh.z = p.y;
      sh.y = foot.y + height;
      sh.seg = l.seg;
      sh.along = l.along;
      const fl = sh.floor;
      fl.x = p.x;
      fl.z = p.y;
      fl.y = ground;
      fl.gx = g * tx;
      fl.gz = g * tz;

      // Its shadow: on the snow under it, tilted to the slope, smaller and fainter the higher it is.
      if (blobs < 8) {
        const k = 1 / (1 + height / 90);
        this.n.set(fl.gx, 1, fl.gz).normalize();
        this.q.setFromUnitVectors(this.up, this.n);
        this.q.multiply(this.yawQ.setFromAxisAngle(this.up, -p.a));
        this.m.compose(this.v.set(p.x, ground + ramp + 0.8, p.y), this.q, this.sc.set(62 * k, 1, 40 * k));
        this.blobs.setMatrixAt(blobs++, this.m);
      }
      this.sledEffects(sh, d, l.d, l.along, ground + ramp, air || ramp > 0, dt);
    }
    this.blobs.count = this.cam.mode === "over" ? 0 : blobs;
    this.blobs.instanceMatrix.needsUpdate = true;
    for (const [slot, s] of this.shown) {
      if (seen.has(slot)) continue;
      this.scene.remove(s.model.root);
      s.model.dispose();
      this.shown.delete(slot);
    }

    this.tracks.update(t);
    this.moveCamera(f, dt);
    this.particles.update(dt, this.camera.quaternion);
    this.snow.update(this.camera.position, dt);
    this.renderer.render(this.scene, this.camera);
  }

  /** Spray when carving and braking, powder off the piste, ice glitter, a burst's streaks, runner tracks. */
  private sledEffects(
    sh: Shown,
    d: DrawSled,
    off: number,
    along: number,
    groundY: number,
    off_ground: boolean,
    dt: number,
  ): void {
    const s = d.s;
    const model = this.model!;
    const c = model.course;
    const { x, y, a } = d.pose;
    const fx = Math.cos(a);
    const fz = Math.sin(a);
    const fwd = s.vx * fx + s.vy * fz;
    const side = -s.vx * fz + s.vy * fx;
    const speed = Math.hypot(s.vx, s.vy);
    const steer = steerOf(s.last);
    const braking = (s.last & IN_BRAKE) !== 0 || s.fin > 0;
    const fl = sh.floor;
    const rate = (r: number) => Math.random() < r * dt;
    const powder = Math.abs(off) > c.half;
    const ice = iceAt(c, along, off) >= 0;

    // Runner tracks.
    for (let w = 0; w < 2; w++) {
      const sgn = w ? 1 : -1;
      const rx = x - fx * 14 - fz * sgn * 10;
      const rz = y - fz * 14 + fx * sgn * 10;
      if (off_ground || speed < 20 || s.spun > 0) {
        sh.runs[w] = null;
        continue;
      }
      const ry = groundY + 0.35 + (powder ? 2 : 0);
      const last = sh.runs[w];
      if (last && Math.hypot(rx - last.x, rz - last.z) < 14) continue;
      if (last) this.tracks.add(last.x, last.y, last.z, rx, ry, rz, this.seconds, powder ? 1 : ice ? 0.4 : 0.75, this.trackColor);
      if (last) last.set(rx, ry, rz);
      else sh.runs[w] = new THREE.Vector3(rx, ry, rz);
    }
    if (off_ground || speed < 40) return;

    const back = -1;
    // Carving: snow thrown out from the runners on the outside of the turn.
    const carve = Math.min(1, Math.abs(side) / 200 + (Math.abs(steer) * speed) / 900);
    if (carve > 0.15 && !ice) {
      const n = Math.min(3, Math.round(dt * 45 * carve + Math.random() * 0.6));
      const out = side > 0 ? -1 : steer > 0 ? -1 : 1;
      for (let i = 0; i < n; i++) {
        const px = x + fx * back * 10 - fz * out * 12;
        const pz = y + fz * back * 10 + fx * out * 12;
        const k = 0.35 + carve * 0.4;
        this.particles.spray(
          px,
          groundY + 3,
          pz,
          s.vx * 0.55 - fz * out * 120 * k,
          40 + 70 * carve,
          s.vy * 0.55 + fx * out * 120 * k,
          1.8 + carve * 1.6,
          fl,
        );
      }
    }
    // Braking: heels dug in, a fan of snow either side.
    if (braking && speed > 60) {
      const n = Math.min(3, Math.round(dt * 40 * Math.min(1, speed / 400) + Math.random() * 0.6));
      for (let i = 0; i < n; i++) {
        const sgn = Math.random() < 0.5 ? -1 : 1;
        const px = x - fx * 4 - fz * sgn * 18;
        const pz = y - fz * 4 + fx * sgn * 18;
        this.particles.spray(
          px,
          groundY + 2,
          pz,
          s.vx * 0.7 - fz * sgn * 50,
          50 + Math.random() * 50,
          s.vy * 0.7 + fx * sgn * 50,
          2.6,
          fl,
        );
      }
    }
    // Powder: big soft puffs.
    if (powder && rate(16 * Math.min(1, speed / 250)))
      this.particles.powder(x - fx * 16, groundY, y - fz * 16, s.vx * 0.3, s.vy * 0.3, fl);
    // A little fine spray behind at speed on the piste.
    if (!powder && !ice && rate(18 * Math.min(1, speed / 700)))
      this.particles.spray(x - fx * 22, groundY + 1, y - fz * 22, s.vx * 0.6, 25, s.vy * 0.6, 1.6, fl);
    // Ice: glitter.
    if (ice && rate(50)) {
      const sgn = Math.random() < 0.5 ? -1 : 1;
      this.particles.glint(
        x - fx * 12 - fz * sgn * 10,
        groundY + 2,
        y - fz * 12 + fx * sgn * 10,
        s.vx * 0.5,
        30 + Math.random() * 40,
        s.vy * 0.5,
      );
    }
    // A speed burst: streaks streaming back past it.
    if (s.boost > 0) {
      const n = Math.max(1, Math.round(dt * 40));
      for (let i = 0; i < n; i++) {
        const ox = (Math.random() - 0.5) * 50;
        const oy = 6 + Math.random() * 34;
        this.particles.streak(
          x + fx * 20 - fz * ox,
          groundY + oy,
          y + fz * 20 + fx * ox,
          s.vx - fx * 420,
          0,
          s.vy - fz * 420,
          Math.random() < 0.5 ? "#fff1a8" : "#ffffff",
        );
      }
    }
    void fwd;
  }

  private moveCamera(f: DrawFrame, dt: number): void {
    const cam = this.cam;
    const model = this.model!;
    const c = model.course;
    const th = c.theme;
    const aspect = this.width > 0 && this.height > 0 ? this.width / this.height : 1.6;
    const d = f.focus >= 0 ? f.sleds.find((k) => k.slot === f.focus) : undefined;
    const mode = !d ? "over" : f.cinematic ? "circle" : "chase";
    if (mode !== cam.mode) {
      cam.set = false;
      cam.mode = mode;
    }
    if (d && d.slot !== cam.focus) cam.set = false;
    cam.focus = d ? d.slot : -1;
    const ease = (rate: number) => (cam.set ? 1 - Math.exp(-dt * rate) : 1);
    // On a narrow (portrait) screen, open the view a little so the run's width still shows.
    const narrow = aspect < 1 ? Math.min(1, (1 - aspect) * 1.6) : 0;
    let fovT = FOV + narrow * 20;
    let fogNear = th.fogNear;
    let fogFar = th.fogFar;
    let near = 4;
    let far = fogFar * 1.25;
    let px = 0;
    let py = 0;
    let pz = 0;

    if (d) {
      const sh = this.shown.get(d.slot)!;
      const p = d.pose;
      const s = d.s;
      if (Math.hypot(p.x - cam.px, p.y - cam.pz) > 600) cam.set = false;
      px = cam.px = p.x;
      pz = cam.pz = p.y;
      const groundY = sh.floor.y;
      const height = sh.y - groundY;
      if (!cam.set) {
        cam.yaw = p.a;
        cam.y = sh.y;
      }
      // Its heading follows the sled's, a moment late; while tumbling, the way it's sliding.
      const speed = Math.hypot(s.vx, s.vy);
      let want = p.a;
      if (s.spun > 0 && speed > 60) want = Math.atan2(s.vy, s.vx);
      // Before GO in the countdown, and stopped, look down the run.
      if (speed < 30 && s.fin === 0) want = c.heading[Math.max(0, Math.min(c.n - 1, sh.seg))];
      cam.yaw = wrapPi(cam.yaw + wrapPi(want - cam.yaw) * ease(mode === "circle" ? 1.5 : YAW_RATE));
      // Following a jump a little late, so the air reads: the camera's height lags the sled's.
      cam.y += (groundY + height * 0.55 - cam.y) * ease(height > 1 ? 3.2 : 9);
      py = cam.y;
      const sp = Math.min(1, speed / 900);
      let ox: number;
      let oy: number;
      let oz: number;
      let lx: number;
      let ly: number;
      let lz: number;
      // Heights are from the slope, not the level: the snow behind is higher on a steep pitch,
      // and the point it looks at, ahead, lower. So the hill falls away in front.
      const g = gradeAt(c, sh.along);
      const tx = c.tx[Math.max(0, sh.seg)];
      const tz = c.ty[Math.max(0, sh.seg)];
      if (mode === "circle") {
        const ang = this.seconds * 0.16;
        const dist = 210;
        ox = Math.cos(ang) * dist;
        oz = Math.sin(ang) * dist;
        oy = 110 - g * (ox * tx + oz * tz);
        lx = Math.cos(cam.yaw) * 60;
        lz = Math.sin(cam.yaw) * 60;
        ly = 10;
      } else {
        const sIn = smooth(f.intro);
        const back = BACK + sp * 40 + narrow * 50 + (1 - sIn) * 150;
        const up = UP + sp * 12 + narrow * 40 + (1 - sIn) * 30;
        const ang = cam.yaw + Math.PI * (1 - sIn);
        ox = -Math.cos(ang) * back;
        oz = -Math.sin(ang) * back;
        oy = up - g * (ox * tx + oz * tz);
        const ahead = AHEAD * (0.25 + 0.75 * sIn) * (1 - narrow * 0.3) + sp * 80;
        lx = Math.cos(cam.yaw) * ahead;
        lz = Math.sin(cam.yaw) * ahead;
        ly = -g * (lx * tx + lz * tz) + 8 + height * 0.35;
        fovT += sp * 16;
      }
      // Never out over the trees: keep within a little of the bank.
      locate(c, px + ox, pz + oz, sh.seg, this.loc);
      const lim = mode === "circle" ? c.half : c.wall + 10;
      if (Math.abs(this.loc.d) > lim) {
        const pull = (Math.abs(this.loc.d) - lim) * Math.sign(this.loc.d);
        ox -= -c.ty[this.loc.seg] * pull;
        oz -= c.tx[this.loc.seg] * pull;
      }
      const e = ease(mode === "circle" ? 2 : 10);
      cam.ox += (ox - cam.ox) * e;
      cam.oz += (oz - cam.oz) * e;
      cam.oy += (oy - cam.oy) * e;
      cam.lx += (lx - cam.lx) * e;
      cam.ly += (ly - cam.ly) * e;
      cam.lz += (lz - cam.lz) * e;
      // Never into the snow: above the ground under the camera (higher behind, on a slope).
      const under = model.groundAtXZ(px + cam.ox, pz + cam.oz, sh.seg);
      if (py + cam.oy < under + CLEAR) cam.oy = under + CLEAR - py;
    } else {
      // Above and to one side of the whole run, looking across it.
      const sx = c.px[c.n - 1] - c.px[0];
      const sz = c.py[c.n - 1] - c.py[0];
      const sl = Math.hypot(sx, sz) || 1;
      // The side: to the right of the run's way down, swaying a little.
      const sway = Math.sin(this.seconds * 0.04) * 0.15;
      const nx = (-sz / sl) * Math.cos(sway) + (sx / sl) * Math.sin(sway);
      const nz = (sx / sl) * Math.cos(sway) + (sz / sl) * Math.sin(sway);
      // Back far enough that the whole run, gate to line, is in the frame (with a margin).
      const o = model.outline;
      let x0 = Infinity,
        x1 = -Infinity,
        y0 = Infinity,
        y1 = -Infinity,
        z0 = Infinity,
        z1 = -Infinity;
      for (let i = 0; i < o.length; i += 3) {
        x0 = Math.min(x0, o[i]);
        x1 = Math.max(x1, o[i]);
        y0 = Math.min(y0, o[i + 1]);
        y1 = Math.max(y1, o[i + 1]);
        z0 = Math.min(z0, o[i + 2]);
        z1 = Math.max(z1, o[i + 2]);
      }
      px = (x0 + x1) / 2;
      py = (y0 + y1) / 2;
      pz = (z0 + z1) / 2;
      const dl = Math.hypot(0.72, 0.62);
      const dx = (nx * 0.72) / dl;
      const dy = 0.62 / dl;
      const dz = (nz * 0.72) / dl;
      // Right = forward × up (forward = −dir), up' = right × forward.
      const rl = Math.hypot(dz, dx) || 1;
      const rx = dz / rl;
      const rz = -dx / rl;
      const ux = -(rz * dy);
      const uy = rz * dx - rx * dz;
      const uz = rx * dy;
      const tanV = Math.tan(((fovT / 2) * Math.PI) / 180) / 1.06;
      const tanH = tanV * aspect;
      let dist = 0;
      for (let i = 0; i < o.length; i += 3) {
        const vx = o[i] - px;
        const vy = o[i + 1] - py;
        const vz = o[i + 2] - pz;
        const along = vx * dx + vy * dy + vz * dz;
        dist = Math.max(dist, along + Math.abs(vx * rx + vz * rz) / tanH, along + Math.abs(vx * ux + vy * uy + vz * uz) / tanV);
      }
      const e = ease(2);
      cam.ox += (dx * dist - cam.ox) * e;
      cam.oy += (dy * dist - cam.oy) * e;
      cam.oz += (dz * dist - cam.oz) * e;
      cam.lx += (0 - cam.lx) * e;
      cam.ly += (0 - cam.ly) * e;
      cam.lz += (0 - cam.lz) * e;
      this.markerScale = dist / 2200;
      near = dist * 0.05;
      far = dist * 3;
      fogNear = dist * 1.2;
      fogFar = dist * 2.6;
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
    const cm = this.camera;
    cm.position.set(px + cam.ox + sx, py + cam.oy + sy, pz + cam.oz + sz);
    cm.lookAt(px + cam.lx + sx * 0.5, py + cam.ly, pz + cam.lz + sz * 0.5);
    cm.fov = cam.fov;
    cm.near = near;
    cm.far = far;
    cm.updateProjectionMatrix();
    const fog = this.scene.fog as THREE.Fog;
    fog.near = fogNear;
    fog.far = fogFar;
    this.sky.mesh.position.copy(cm.position);
    this.sky.mesh.scale.setScalar(far * 0.9);
    const bd = model.backdrop;
    bd.position.set(cm.position.x, cm.position.y - far * 0.02, cm.position.z);
    bd.scale.setScalar(far * 0.85);
    model.update(cm.position.x, cm.position.y, cm.position.z, fogFar * 1.05, mode === "over");
    this.snow.points.visible = mode !== "over";

    // The sun's shadows cover what's ahead of the camera.
    const fwd = this.v.set(cam.lx - cam.ox, 0, cam.lz - cam.oz);
    if (fwd.lengthSq() > 1) fwd.normalize();
    const over = mode === "over";
    const reach = over ? 0 : 420;
    const tx = px + fwd.x * reach;
    const tz = pz + fwd.z * reach;
    const ty = over ? py : py + cam.ly * 0.5;
    const size = over ? Math.min(6000, model.middle.r) : 760;
    const shc = this.sun.shadow.camera;
    if (shc.right !== size) {
      shc.left = shc.bottom = -size;
      shc.right = shc.top = size;
      shc.far = over ? 60000 : 8000;
      shc.updateProjectionMatrix();
    }
    const sd = model.sunDir;
    const back = over ? 20000 : 3000;
    this.sun.position.set(tx + sd.x * back, ty + sd.y * back, tz + sd.z * back);
    this.sun.target.position.set(tx, ty, tz);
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
