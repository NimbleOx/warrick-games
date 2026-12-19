/**
 * The 3D screen: one WebGL renderer (moved between the home screen's backdrop and the game screen,
 * so there's only ever one context), the stage, the cars, particles, sky and light, and a camera
 * that follows a car side-on: leading it the way it's going, pulling back with speed and air
 * time, and keeping the ground ahead in view.
 *
 * It only draws. Nothing the game needs happens here: the render loop may stop (a hidden tab)
 * and the game goes on.
 */

import * as THREE from "three";
import { F_AIR, F_FINISHED, F_GAS, F_WRECK, type CarView } from "../shared/protocol";
import { groundAt, type Stage } from "../shared/stages";
import { CarModel } from "./car3d";
import { Particles } from "./particles";
import { StageWorld } from "./world";

export interface DrawCar {
  id: string;
  view: CarView;
  color: string;
  ghost: boolean;
}

export interface DrawInput {
  /** The stage clock (ticks), for the movers. */
  clock: number;
  cars: DrawCar[];
  /** The car the camera follows. */
  focus: CarView | null;
  /** Your checkpoint, to light the gates you've passed (-2: you've finished, -1: none). */
  cp: number;
  /** A slow fly-along, for the home screen. */
  cinematic?: boolean;
}

const FOV = 30;
/** Ghosts drive a little behind your car (further from the camera), so they never hide it. */
const GHOST_Z = [-40, -52, -64];

function gradient(top: string, low: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 4;
  c.height = 256;
  const g = c.getContext("2d")!;
  const grd = g.createLinearGradient(0, 0, 0, 256);
  grd.addColorStop(0, top);
  grd.addColorStop(0.72, low);
  grd.addColorStop(1, low);
  g.fillStyle = grd;
  g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class View {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 20, 30000);
  private readonly sun: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  readonly particles = new Particles();
  private world: StageWorld | null = null;
  private sky: THREE.Texture | null = null;
  private readonly models = new Map<string, CarModel>();
  private readonly cam = { x: 0, y: 0, dist: 1600, lead: 0, vx: 0, air: 0, fx: 0, fy: 0, set: false, halfW: 800 };
  private lastNow = 0;
  private seconds = 0;
  private width = 0;
  private height = 0;
  /** Adaptive resolution: drops on slow devices, never above the screen's own. */
  private ratio: number;
  private readonly maxRatio: number;
  private slowFor = 0;
  private fastFor = 0;
  private frameMs = 16;
  /** Frame time (ms), smoothed, for the dev aid and the adaptive resolution. */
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
    this.renderer = new THREE.WebGLRenderer({ antialias: dpr < 2, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.canvas = this.renderer.domElement;
    this.canvas.className = "view";

    this.hemi = new THREE.HemisphereLight("#cfe8ff", "#6d8a4e", 1.5);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight("#fff3dc", 2.4);
    this.sun.castShadow = true;
    const small = Math.min(screen.width, screen.height) < 600;
    this.sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
    const sc = this.sun.shadow.camera;
    sc.near = 100;
    sc.far = 5000;
    sc.left = sc.bottom = -1000;
    sc.right = sc.top = 1000;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 1.5;
    this.sun.shadow.radius = 3;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);
    this.scene.add(this.particles.mesh);
    this.scene.fog = new THREE.Fog("#ffffff", 4000, 12000);
  }

  /** Puts the canvas in a container (the home backdrop or the game's stage). */
  mount(parent: HTMLElement, before: Element | null = null): void {
    if (this.canvas.parentElement !== parent) parent.insertBefore(this.canvas, before);
    this.resize();
  }

  /** A fixed drawing size (for a capture), or null to follow the canvas' container. */
  private fixed: { w: number; h: number } | null = null;

  setFixedSize(size: { w: number; h: number } | null): void {
    this.fixed = size;
    this.renderer.setPixelRatio(size ? 1 : this.ratio);
    this.width = 0;
    this.resize();
  }

  /** The frame just drawn as an image (call straight after drawing). */
  snapshot(type = "image/jpeg", quality = 0.92): string {
    this.renderer.render(this.scene, this.camera);
    return this.canvas.toDataURL(type, quality);
  }

  /** Reframes the drawn view for a capture: sideways and up by shares of the view's half-width, and closer by `zoom` (0.3: 30% nearer). */
  frameCapture(share: number, lift = 0, zoom = 0): void {
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const target = fwd.clone().multiplyScalar(this.cam.dist).add(this.camera.position);
    const shift = new THREE.Vector3(this.cam.halfW * share, this.cam.halfW * lift, 0);
    target.add(shift);
    this.camera.position.add(shift).addScaledVector(fwd, this.cam.dist * zoom);
    this.camera.lookAt(target);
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

  get stage(): Stage | null {
    return this.world?.stage ?? null;
  }

  /** Shows a stage (built once, kept while it's the same one). */
  setStage(stage: Stage): void {
    if (this.world?.stage === stage) return;
    if (this.world) {
      this.scene.remove(this.world.root);
      this.world.dispose();
    }
    this.world = new StageWorld(stage);
    this.scene.add(this.world.root);
    const th = this.world.theme;
    this.sky?.dispose();
    this.sky = gradient(th.skyTop, th.skyLow);
    this.scene.background = this.sky;
    (this.scene.fog as THREE.Fog).color.set(th.fog);
    this.hemi.color.set(th.hemiSky);
    this.hemi.groundColor.set(th.hemiGround);
    this.sun.color.set(th.sun);
    this.sun.intensity = th.sunStrength;
    this.particles.clear();
    this.cam.set = false;
    for (const m of this.models.values()) m.lastFlags = 0;
  }

  /** Forget the camera's place: the next frame starts on its car. */
  snap(): void {
    this.cam.set = false;
  }

  /** Screen position (CSS px within the canvas) of a world point, or null behind the camera. */
  project(x: number, y: number, z: number, out = new THREE.Vector3()): { x: number; y: number } | null {
    out.set(x, y, z).project(this.camera);
    if (out.z > 1) return null;
    return { x: ((out.x + 1) / 2) * this.width, y: ((1 - out.y) / 2) * this.height };
  }

  private model(id: string, color: string, ghost: boolean, z: number): CarModel {
    let m = this.models.get(id);
    if (m && (m.ghost !== ghost || m.z !== z)) {
      this.scene.remove(m.root);
      m.dispose();
      m = undefined;
    }
    if (!m) {
      m = new CarModel(color, ghost, z);
      this.models.set(id, m);
      this.scene.add(m.root);
    }
    m.setColor(color);
    return m;
  }

  /** Draws a frame. `now` is performance.now(). */
  draw(input: DrawInput, now: number): void {
    const world = this.world;
    if (!world) return;
    this.resize();
    const dt = this.lastNow ? Math.min(0.1, Math.max(0, (now - this.lastNow) / 1000)) : 1 / 60;
    if (this.lastNow) this.adapt(now - this.lastNow);
    this.lastNow = now;
    this.seconds += dt;
    world.update(input.clock, input.cp, this.seconds);

    // Cars.
    const seen = new Set<string>();
    let ghostNo = 0;
    for (const c of input.cars) {
      const z = c.ghost ? GHOST_Z[ghostNo++ % GHOST_Z.length] : 0;
      const m = this.model(c.id, c.color, c.ghost, z);
      seen.add(c.id);
      m.setVisible(true);
      this.effects(m, c, dt);
      m.update(c.view, this.seconds, dt);
    }
    for (const [id, m] of this.models) {
      if (seen.has(id)) continue;
      this.scene.remove(m.root);
      m.dispose();
      this.models.delete(id);
    }

    this.particles.update(dt);
    this.moveCamera(input, dt);
    this.renderer.render(this.scene, this.camera);
  }

  /** Dust, landings, wrecks and comebacks, for any car, from how its flags change. */
  private effects(m: CarModel, c: DrawCar, dt: number): void {
    const v = c.view;
    const th = this.world!.theme;
    const jumped = Math.abs(v.x - m.lastX) > 400 || Math.abs(v.y - m.lastY) > 400;
    const speed = jumped || dt <= 0 ? 0 : Math.hypot(v.x - m.lastX, v.y - m.lastY) / dt;
    const vx = jumped || dt <= 0 ? 0 : (v.x - m.lastX) / dt;
    const was = m.lastFlags;
    const fresh = m.lastX === 0 && m.lastY === 0;
    m.lastX = v.x;
    m.lastY = v.y;
    m.lastFlags = v.flags;
    if (fresh) return;
    const air = (v.flags & F_AIR) !== 0;
    const wreck = (v.flags & F_WRECK) !== 0;
    if (air && !(was & F_AIR)) m.airSince = this.seconds;
    if (!air && was & F_AIR && m.airSince >= 0) {
      const t = this.seconds - m.airSince;
      if (t > 0.3 && !wreck)
        this.particles.landing((v.wx[0] + v.wx[1]) / 2, Math.min(v.wy[0], v.wy[1]) - 17, th.dust, Math.min(1, t / 1.5));
      m.airSince = -1;
    }
    if (wreck && !(was & F_WRECK)) this.particles.wreck(v.x, v.y, m.z, c.color);
    if (!wreck && was & F_WRECK) {
      this.particles.sparkle(v.x, v.y, c.color);
      m.pop(this.seconds);
    }
    if (v.flags & F_FINISHED && !(was & F_FINISHED) && !c.ghost)
      this.particles.confetti(v.x, v.y + 60, ["#ffd166", "#ff6b8b", "#59e6ff", "#7ee081", c.color], 70);
    if (wreck && Math.random() < dt * 14) this.particles.smoke(v.x, v.y, m.z);
    // Dust off the tyres on the ground: more with speed, and a plume when spinning up from still.
    if (!air && !wreck) {
      const spin = v.flags & F_GAS && speed < 160 ? 0.5 : 0;
      const rate = (Math.min(1, speed / 1200) * 26 + spin * 30) * (c.ghost ? 0.4 : 1);
      if (Math.random() < rate * dt) {
        const i = vx >= 0 === v.wx[0] < v.wx[1] ? 0 : 1;
        this.particles.dust(v.wx[i], v.wy[i] - 17, m.z + (Math.random() < 0.5 ? -33 : 33), vx, th.dust, 1 + spin);
      }
    }
  }

  private moveCamera(input: DrawInput, dt: number): void {
    const cam = this.cam;
    const f = input.focus;
    const stage = this.world!.stage;
    const aspect = this.width > 0 && this.height > 0 ? this.width / this.height : 1;
    const tanH = Math.tan(((FOV / 2) * Math.PI) / 180);
    if (!Number.isFinite(cam.dist) || !Number.isFinite(cam.x) || !Number.isFinite(cam.y)) {
      Object.assign(cam, { x: 0, y: 0, dist: 1600, lead: 0, vx: 0, set: false });
    }
    if (f) {
      const jumped = Math.abs(f.x - cam.fx) > 600 || Math.abs(f.y - cam.fy) > 600;
      if (!cam.set || jumped) {
        cam.vx = 0;
        cam.lead = 120;
        cam.air = 0;
      } else if (dt > 0) {
        const vx = (f.x - cam.fx) / dt;
        cam.vx += (vx - cam.vx) * (1 - Math.exp(-dt * 3));
      }
      cam.fx = f.x;
      cam.fy = f.y;
      cam.air = f.flags & F_AIR ? cam.air + dt : Math.max(0, cam.air - dt * 1.5);
      const speed = Math.abs(cam.vx);
      const leadT = Math.max(-260, Math.min(560, cam.vx * 0.45 + 90));
      cam.lead += (leadT - cam.lead) * (1 - Math.exp(-dt * 1.4));
      const air = Math.min(cam.air, 1.4);
      let halfW = 720 + speed * 0.3 + air * 240;
      if (aspect < 1) halfW *= 0.62;
      if (input.cinematic) halfW *= 0.8;
      cam.halfW = halfW;
      const distW = halfW / (tanH * aspect);
      // The ground ahead must stay in view: sample it, skipping pits.
      const dir = cam.lead >= 0 ? 1 : -1;
      let lo = f.y - 80;
      for (const u of [0.2, 0.45, 0.7, 0.95]) {
        const g = groundAt(stage, f.x + dir * u * halfW);
        if (g > f.y - 900) lo = Math.min(lo, g - 40);
      }
      const hi = f.y + 160 + air * 90;
      const distH = (hi - lo) / 2 / 0.76 / tanH;
      const distT = Math.max(distW, distH, 900);
      const tx = f.x + cam.lead;
      const ty = (lo + hi) / 2 + 20;
      if (!cam.set || jumped) {
        cam.x = tx;
        cam.y = ty;
        cam.dist = distT;
        cam.set = true;
      } else {
        cam.x += (tx - cam.x) * (1 - Math.exp(-dt * 5));
        cam.y += (ty - cam.y) * (1 - Math.exp(-dt * 3));
        cam.dist += (distT - cam.dist) * (1 - Math.exp(-dt * (distT > cam.dist ? 2.2 : 0.9)));
      }
    }
    let ox = 0;
    let oy = cam.dist * 0.13;
    if (input.cinematic) {
      ox = Math.sin(this.seconds * 0.11) * cam.dist * 0.35;
      oy = cam.dist * (0.12 + 0.08 * Math.sin(this.seconds * 0.07 + 1));
    }
    this.camera.position.set(cam.x + ox, cam.y + oy, cam.dist);
    this.camera.lookAt(cam.x, cam.y, 0);
    const fog = this.scene.fog as THREE.Fog;
    fog.near = cam.dist + 1800;
    fog.far = cam.dist + 9500;
    // The sun follows the camera, so the shadows are where we're looking.
    const s = Math.max(700, Math.min(1800, Math.round((cam.halfW * 1.15) / 100) * 100));
    const sc = this.sun.shadow.camera;
    if (sc.right !== s) {
      sc.left = sc.bottom = -s;
      sc.right = sc.top = s;
      sc.updateProjectionMatrix();
    }
    this.sun.position.set(cam.x + 600, cam.y + 1500, 1100);
    this.sun.target.position.set(cam.x, cam.y, 0);
  }

  /** Steps the resolution down when frames run slow, and back up when there's room. */
  private adapt(ms: number): void {
    // Long gaps are a hidden or throttled page, not a slow one.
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
      this.slowFor = 0;
    } else if (this.fastFor > 6000 && this.ratio < this.maxRatio) {
      this.ratio = Math.min(this.maxRatio, this.ratio + 0.25);
      this.renderer.setPixelRatio(this.ratio);
      this.fastFor = 0;
    }
  }

  /** What the last frame cost: draw calls and triangles. */
  get info(): { calls: number; triangles: number } {
    const r = this.renderer.info.render;
    return { calls: r.calls, triangles: r.triangles };
  }

  /** Waits for the GPU to finish (reads a pixel back): for measuring. */
  sync(): void {
    const gl = this.renderer.getContext();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  }

  /** The frame time measurement starts again (after a pause in drawing). */
  rest(): void {
    this.lastNow = 0;
  }
}
