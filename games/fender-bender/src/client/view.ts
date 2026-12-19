/**
 * The 3D screen: one WebGL renderer (moved between the home screen's backdrop and the game
 * screen, so there's only ever one context), the arena, the karts, the pickups, rockets and
 * Bangers, particles, skid marks, and a camera looking down at a tilt, north up, that follows
 * your kart and stays inside the arena (or shows all of it).
 *
 * It only draws. Nothing the game needs happens here: the render loop may stop (a hidden tab)
 * and the game goes on.
 */

import * as THREE from "three";
import type { Arena } from "../shared/arenas";
import {
  EV_BLAST,
  EV_BUMP,
  EV_FIZZLE,
  EV_HIT,
  EV_KO,
  EV_PICKUP,
  EV_WALL,
  IN_BRAKE,
  steerOf,
  type Kart,
  type Mine,
  type Pad,
  type SimEvent,
} from "../shared/sim";
import { ArenaModel, glowMap } from "./arena3d";
import { ITEM_COLORS, bangerModel, itemModel, rocketModel, type BangerModel } from "./items3d";
import { KartModel } from "./kart3d";
import { Particles } from "./particles";
import type { Pose } from "./predict";

export interface DrawKart {
  slot: number;
  pose: Pose;
  k: Kart;
  color: string;
}

export interface DrawRocket {
  id: number;
  owner: number;
  pose: Pose;
}

export interface DrawFrame {
  karts: DrawKart[];
  rockets: DrawRocket[];
  mines: Mine[];
  pads: Pad[];
  /** What the camera follows; null shows the whole arena. */
  focus: { x: number; y: number; vx: number; vy: number } | null;
  /** The home screen's backdrop: a slow drift over the whole arena. */
  cinematic?: boolean;
}

const FOV = 36;
/** The camera looks down at this angle from the horizontal. */
const PITCH = (57 * Math.PI) / 180;
const SKIDS = 700;
const SKID_LIFE = 7;

function sky(top: string, low: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 4;
  c.height = 256;
  const g = c.getContext("2d")!;
  const grd = g.createLinearGradient(0, 0, 0, 256);
  grd.addColorStop(0, top);
  grd.addColorStop(1, low);
  g.fillStyle = grd;
  g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Dark marks on the deck where tyres slid, fading. One mesh of quads, reused in a ring. */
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
      idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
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
    const w = 2.4;
    const nx = (-dz / len) * w;
    const nz = (dx / len) * w;
    const i = this.next;
    this.next = (i + 1) % SKIDS;
    const p = this.pos;
    const b = i * 12;
    const y = 0.4;
    p.set([x0 + nx, y, z0 + nz, x0 - nx, y, z0 - nz, x1 + nx, y, z1 + nz, x1 - nx, y, z1 - nz], b);
    this.born[i] = now;
    const a = 0.45 * strength;
    for (let v = 0; v < 4; v++) this.col.set([0.06, 0.06, 0.08, a], i * 16 + v * 4);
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
      const a = Math.min(a0, 0.45 * f);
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

/** A blast's flat shock ring and its scorch mark. */
interface Ring {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  born: number;
  r: number;
}

export class View {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 20, 9000);
  private readonly sun: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  private readonly flash = new THREE.PointLight("#ffb050", 0, 520, 1.4);
  readonly particles = new Particles();
  private readonly skids = new Skids();
  private arena: ArenaModel | null = null;
  private readonly karts = new Map<number, KartModel>();
  private readonly rockets = new Map<number, THREE.Group>();
  private readonly mines = new Map<number, BangerModel>();
  private readonly rings: Ring[] = [];
  private readonly scorches: Ring[] = [];
  private readonly cam = { x: 0, y: 0, dist: 3000, set: false, shake: 0, wide: 1 };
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
    this.renderer.toneMappingExposure = 1.15;
    this.canvas = this.renderer.domElement;
    this.canvas.className = "view";

    this.hemi = new THREE.HemisphereLight("#dfeeff", "#6a6f80", 1.6);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight("#fff1d8", 2.3);
    this.sun.castShadow = true;
    const small = Math.min(screen.width, screen.height) < 600;
    this.sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
    const sc = this.sun.shadow.camera;
    sc.near = 50;
    sc.far = 4000;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 1;
    this.scene.add(this.sun, this.sun.target, this.flash);
    this.scene.add(this.particles.group, this.skids.mesh);
    this.scene.fog = new THREE.Fog("#b9d4ea", 3000, 9000);

    const ringGeo = new THREE.RingGeometry(0.82, 1, 40).rotateX(-Math.PI / 2);
    const scorchGeo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    for (let i = 0; i < 6; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: "#fff0c8",
        transparent: true,
        opacity: 0,
        depthWrite: false,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.position.y = 3;
      mesh.visible = false;
      this.scene.add(mesh);
      this.rings.push({ mesh, mat, born: -10, r: 0 });
    }
    for (let i = 0; i < 12; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: glowMap(),
        color: "#000000",
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(scorchGeo, mat);
      mesh.position.y = 0.3;
      mesh.visible = false;
      mesh.renderOrder = 1;
      this.scene.add(mesh);
      this.scorches.push({ mesh, mat, born: -100, r: 0 });
    }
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

  get current(): Arena | null {
    return this.arena?.arena ?? null;
  }

  /** Shows an arena (built once, kept while it's the same one). */
  setArena(arena: Arena): void {
    if (this.arena?.arena === arena) return;
    if (this.arena) {
      this.scene.remove(this.arena.root);
      this.arena.dispose();
    }
    this.arena = new ArenaModel(arena);
    this.scene.add(this.arena.root);
    this.scene.background = sky(arena.theme.sky, "#e8f1f8");
    (this.scene.fog as THREE.Fog).color.set("#cfe0ee");
    this.clearEffects();
    this.cam.set = false;
  }

  /** Forget what was drawn: a new round (particles, skids, models, the camera's place). */
  clearEffects(): void {
    this.particles.clear();
    this.skids.clear();
    for (const [, m] of this.karts) {
      m.lastDown = -1;
      m.lastHearts = -1;
    }
  }

  snap(): void {
    this.cam.set = false;
  }

  /** Screen position (CSS px within the canvas) of a sim point at height h, or null if off screen. */
  project(x: number, y: number, h: number, out = new THREE.Vector3()): { x: number; y: number } | null {
    out.set(x, h, y).project(this.camera);
    if (out.z > 1 || out.x < -1.2 || out.x > 1.2 || out.y < -1.2 || out.y > 1.2) return null;
    return { x: ((out.x + 1) / 2) * this.width, y: ((1 - out.y) / 2) * this.height };
  }

  /** What happened in a frame: sparks, blasts, pickups taken, hits. `near` is where the camera looks (for shake). */
  events(events: SimEvent[], colorOf: (slot: number) => string): void {
    const pads = this.arena?.arena.pads ?? [];
    for (const e of events) {
      switch (e[0]) {
        case EV_BUMP:
          if (e[3] > 90) this.particles.sparks(e[4], e[5], e[3]);
          break;
        case EV_WALL:
          if (e[2] > 200) this.particles.sparks(e[3], e[4], e[2] * 0.6);
          break;
        case EV_BLAST: {
          const [, x, y, owner, , radius] = e;
          this.blast(x, y, radius, owner >= 0 ? colorOf(owner) : "#ffd46b");
          break;
        }
        case EV_PICKUP: {
          const pad = pads[e[3]];
          if (pad) this.particles.pop(pad.x, pad.y, ITEM_COLORS[e[2]] ?? "#ffffff");
          break;
        }
        case EV_FIZZLE:
          this.particles.fizzle(e[1], e[2]);
          break;
        case EV_HIT:
          this.karts.get(e[1])?.jolt(this.seconds);
          break;
        case EV_KO:
          break;
      }
    }
  }

  private blast(x: number, y: number, radius: number, color: string): void {
    this.particles.blast(x, y, radius, color);
    this.flash.position.set(x, 60, y);
    this.flash.intensity = 6e4;
    const ring = this.rings.reduce((a, b) => (b.born < a.born ? b : a));
    ring.born = this.seconds;
    ring.r = radius + 20;
    ring.mesh.position.set(x, 3, y);
    ring.mesh.visible = true;
    const sc = this.scorches.reduce((a, b) => (b.born < a.born ? b : a));
    sc.born = this.seconds;
    sc.r = radius * 0.75;
    sc.mesh.position.set(x, 0.3, y);
    sc.mesh.scale.set(sc.r, 1, sc.r);
    sc.mesh.visible = true;
    // Shake, more the nearer it is to what the camera looks at.
    const d = Math.hypot(x - this.cam.x, y - this.cam.y);
    this.cam.shake = Math.max(this.cam.shake, Math.max(0, 1 - d / 700) * 14);
  }

  private kart(slot: number, color: string): KartModel {
    let m = this.karts.get(slot);
    if (!m) {
      m = new KartModel(color);
      this.karts.set(slot, m);
      this.scene.add(m.root);
    }
    m.setColor(color);
    return m;
  }

  /** Draws a frame. `now` is performance.now(). */
  draw(f: DrawFrame, now: number): void {
    const arena = this.arena;
    if (!arena) return;
    this.resize();
    const dt = this.lastNow ? Math.min(0.1, Math.max(0, (now - this.lastNow) / 1000)) : 1 / 60;
    if (this.lastNow) this.adapt(now - this.lastNow);
    this.lastNow = now;
    this.seconds += dt;
    const t = this.seconds;

    // Karts.
    const seen = new Set<number>();
    for (const d of f.karts) {
      seen.add(d.slot);
      const m = this.kart(d.slot, d.color);
      this.kartEffects(m, d, dt);
      m.update(d.pose.x, d.pose.y, d.pose.a, d.k, t, dt);
    }
    for (const [slot, m] of this.karts) {
      if (seen.has(slot)) continue;
      this.scene.remove(m.root);
      m.dispose();
      this.karts.delete(slot);
    }

    // Rockets, with their trails.
    const live = new Set<number>();
    for (const r of f.rockets) {
      live.add(r.id);
      let g = this.rockets.get(r.id);
      if (!g) {
        g = rocketModel();
        g.scale.setScalar(1.5);
        this.rockets.set(r.id, g);
        this.scene.add(g);
      }
      g.position.set(r.pose.x, 4, r.pose.y);
      g.rotation.set(0, -r.pose.a, 0);
      g.children.forEach((c, i) => {
        if (i === 0) c.rotation.x = t * 20;
      });
      const n = Math.max(1, Math.round(dt * 70));
      for (let i = 0; i < n; i++) {
        const back = 14 + i * 4;
        this.particles.trail(r.pose.x - Math.cos(r.pose.a) * back, r.pose.y - Math.sin(r.pose.a) * back);
      }
    }
    for (const [id, g] of this.rockets) {
      if (live.has(id)) continue;
      this.scene.remove(g);
      this.rockets.delete(id);
    }

    // Bangers: the lamp blinks once it's armed.
    const mines = new Set<number>();
    for (const mi of f.mines) {
      mines.add(mi.id);
      let g = this.mines.get(mi.id);
      if (!g) {
        g = bangerModel();
        g.scale.setScalar(1.3);
        g.rotation.y = Math.random() * Math.PI * 2;
        g.position.set(mi.x, 0, mi.y);
        this.mines.set(mi.id, g);
        this.scene.add(g);
      }
      const mat = g.lamp.material as THREE.MeshStandardMaterial;
      const armed = mi.arm <= 0;
      const blink = armed ? Math.floor(t * (mi.life < 180 ? 8 : 3)) % 2 === 0 : false;
      mat.emissiveIntensity = blink ? 4 : armed ? 0.3 : 0.1;
      mat.color.set(armed ? "#ff6a5a" : "#7a5a55");
    }
    for (const [id, g] of this.mines) {
      if (mines.has(id)) continue;
      this.scene.remove(g);
      this.mines.delete(id);
    }

    // Pads: what's on them, turning, or the refill filling.
    arena.pads.forEach((pm, i) => {
      const p = f.pads[i];
      const item = p?.item ?? 0;
      if (pm.shown !== item) {
        if (pm.item) pm.root.remove(pm.item);
        pm.item = item ? itemModel(item) : null;
        if (pm.item) {
          pm.item.scale.setScalar(2.3);
          pm.root.add(pm.item);
        }
        pm.shown = item;
      }
      if (pm.item) {
        pm.item.rotation.y = t * 1.6 + i;
        pm.item.position.y = 8 + Math.sin(t * 2.4 + i) * 3;
      }
      pm.set(item ? ITEM_COLORS[item] : null, p ? 1 - p.refill / 390 : 0, t + i * 0.4);
    });

    // Blast rings and scorch marks fade; the flash dies away.
    for (const r of this.rings) {
      if (!r.mesh.visible) continue;
      const age = t - r.born;
      if (age > 0.4) {
        r.mesh.visible = false;
        continue;
      }
      const s = r.r * (0.3 + (age / 0.4) * 0.9);
      r.mesh.scale.set(s, 1, s);
      r.mat.opacity = 0.8 * (1 - age / 0.4);
    }
    for (const s of this.scorches) {
      if (!s.mesh.visible) continue;
      const age = t - s.born;
      s.mat.opacity = Math.max(0, 0.55 * (1 - age / 10));
      if (age > 10) s.mesh.visible = false;
    }
    this.flash.intensity *= Math.exp(-dt * 14);

    this.particles.update(dt);
    this.skids.update(t);
    this.moveCamera(f, dt);
    this.renderer.render(this.scene, this.camera);
  }

  /** Smoke and skids when sliding, a Nitro's flame, a wreck's burst and smoke, a comeback's sparkle. */
  private kartEffects(m: KartModel, d: DrawKart, dt: number): void {
    const k = d.k;
    const { x, y, a } = d.pose;
    const down = k.down > 0;
    if (m.lastDown >= 0) {
      if (down && m.lastDown === 0) this.particles.wreck(x, y, d.color);
      if (!down && m.lastDown > 0) this.particles.sparkle(x, y, d.color);
    }
    m.lastDown = down ? 1 : 0;
    if (down) {
      m.skid = [null, null];
      if (Math.random() < dt * 12) this.particles.smolder(x, y);
      return;
    }
    const fx = Math.cos(a);
    const fy = Math.sin(a);
    const fwd = k.vx * fx + k.vy * fy;
    const side = -k.vx * fy + k.vy * fx;
    const brakeSlide = (k.last & IN_BRAKE) !== 0 && steerOf(k.last) !== 0 && fwd > 160;
    const sliding = Math.abs(side) > 110 || (k.slip > 0 && Math.hypot(k.vx, k.vy) > 120) || brakeSlide;
    for (let w = 0; w < 2; w++) {
      const sx = x - fx * 10 + -fy * (w ? 14 : -14);
      const sy = y - fy * 10 + fx * (w ? 14 : -14);
      if (sliding) {
        const last = m.skid[w];
        if (last) this.skids.add(last.x, last.z, sx, sy, this.seconds, Math.min(1, Math.abs(side) / 300 + 0.4));
        m.skid[w] = { x: sx, z: sy };
        if (Math.random() < dt * 30) this.particles.tyre(sx, sy, Math.min(1, Math.abs(side) / 400));
      } else m.skid[w] = null;
    }
    if (k.boost > 0 && Math.random() < dt * 50)
      this.particles.flame(x - fx * 24, y - fy * 24, -fx * 200 + k.vx * 0.5, -fy * 200 + k.vy * 0.5);
  }

  private moveCamera(f: DrawFrame, dt: number): void {
    const cam = this.cam;
    const arena = this.arena!.arena;
    const aspect = this.width > 0 && this.height > 0 ? this.width / this.height : 1.6;
    const tanV = Math.tan(((FOV / 2) * Math.PI) / 180);
    const tanH = tanV * aspect;
    // How far back the camera sits to show a ground area `hw` wide (half) and `hh` deep (half).
    const distFor = (hw: number, hh: number) => Math.max(hw / tanH, (hh * Math.sin(PITCH)) / tanV);
    const follow = !!f.focus && !f.cinematic;
    cam.wide += ((follow ? 0 : 1) - cam.wide) * (1 - Math.exp(-dt * 3.2));
    // Following: close enough that the karts are the subject. About 770 units across on a 4:3
    // screen, up to 840 on a wide one, and about 600 across a portrait phone.
    const near = aspect >= 1 ? distFor(Math.min(420, 250 + aspect * 100), 220) : distFor(Math.min(385, 240 + aspect * 130), 330);
    const all = distFor(arena.w / 2 + 120, arena.h / 2 + 130) * (f.cinematic ? 0.92 : 1);
    const distT = near + (all - near) * cam.wide;
    // Where it looks: your kart (a little ahead of it), kept inside the arena; or the middle.
    let tx = arena.w / 2;
    let ty = arena.h / 2 + 20;
    if (f.focus && follow) {
      // Leading the kart, so there's room to see what's coming (a rocket at 900 a second).
      const lead = 0.26;
      tx = f.focus.x + Math.max(-150, Math.min(150, f.focus.vx * lead));
      ty = f.focus.y + Math.max(-120, Math.min(120, f.focus.vy * lead));
      const hw = distT * tanH;
      const hh = (distT * tanV) / Math.sin(PITCH);
      // A little past the walls is fine (the parapet and the drop show it's a roof).
      const mx = hw * 0.36;
      const top = hh * 0.45;
      const bottom = hh * 0.4;
      tx = arena.w + 2 * mx <= 2 * hw ? arena.w / 2 : Math.max(hw - mx, Math.min(arena.w - hw + mx, tx));
      ty = arena.h + top + bottom <= 2 * hh ? arena.h / 2 : Math.max(hh - top, Math.min(arena.h - hh + bottom, ty));
    }
    tx = tx + (arena.w / 2 - tx) * cam.wide;
    ty = ty + (arena.h / 2 + 20 - ty) * cam.wide;
    if (!cam.set) {
      cam.x = tx;
      cam.y = ty;
      cam.dist = distT;
      cam.set = true;
    } else {
      const k = 1 - Math.exp(-dt * 7);
      cam.x += (tx - cam.x) * k;
      cam.y += (ty - cam.y) * k;
      cam.dist += (distT - cam.dist) * (1 - Math.exp(-dt * 4));
    }
    let ox = 0;
    let oz = 0;
    if (f.cinematic) {
      ox = Math.sin(this.seconds * 0.09) * 260;
      oz = Math.cos(this.seconds * 0.07) * 120;
    }
    if (cam.shake > 0.05) {
      ox += (Math.random() - 0.5) * cam.shake;
      oz += (Math.random() - 0.5) * cam.shake;
      cam.shake *= Math.exp(-dt * 9);
    } else cam.shake = 0;
    const cx = cam.x + ox;
    const cz = cam.y + oz;
    this.camera.position.set(cx, Math.sin(PITCH) * cam.dist, cz + Math.cos(PITCH) * cam.dist);
    this.camera.lookAt(cx, 0, cz);
    const fog = this.scene.fog as THREE.Fog;
    fog.near = cam.dist + 600;
    fog.far = cam.dist + 5200;
    this.camera.far = cam.dist + 6000;
    this.camera.updateProjectionMatrix();
    // The sun follows the view, so the shadows are where we're looking.
    const hw = cam.dist * tanH;
    const s = Math.max(500, Math.min(1700, Math.round((hw * 1.25) / 100) * 100));
    const sc = this.sun.shadow.camera;
    if (sc.right !== s) {
      sc.left = sc.bottom = -s;
      sc.right = sc.top = s;
      sc.updateProjectionMatrix();
    }
    this.sun.position.set(cam.x - 500, 1400, cam.y + 700);
    this.sun.target.position.set(cam.x, 0, cam.y);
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

  sync(): void {
    const gl = this.renderer.getContext();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  }

  rest(): void {
    this.lastNow = 0;
  }
}
