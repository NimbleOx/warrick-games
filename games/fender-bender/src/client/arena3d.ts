/**
 * The arena, built from its data: the roof slab with its paint (bays, arrows, hatching and the
 * arena's name, on one canvas texture), the parapet walls, the obstacles by their `look`, the
 * pickup pads, and the town far below so it reads as a rooftop. Only drawing: the sim sees the
 * arena's shapes, not this.
 */

import * as THREE from "three";
import type { Arena, Obstacle } from "../shared/arenas";
import { PAD } from "../shared/sim";

/** The deck is drawn this far up from the street. */
const DROP = 760;
const WALL_T = 26;
const WALL_H = 30;

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!];
}

function texture(c: HTMLCanvasElement, repeat = false): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** A seeded random, so the town and the deck's grime look the same every time. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The deck's paint, at `S` pixels a unit. */
function deckTexture(arena: Arena): THREE.CanvasTexture {
  const S = 0.8;
  const W = arena.w;
  const H = arena.h;
  const [c, g] = canvas(Math.round(W * S), Math.round(H * S));
  const th = arena.theme;
  const rnd = seeded(7);
  g.scale(S, S);
  g.fillStyle = th.floor;
  g.fillRect(0, 0, W, H);
  // Grime and patches: soft blotches, then a speckle.
  for (let i = 0; i < 90; i++) {
    const x = rnd() * W;
    const y = rnd() * H;
    const r = 40 + rnd() * 160;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    const dark = rnd() < 0.6;
    grd.addColorStop(0, dark ? "rgba(0,0,0,0.10)" : "rgba(255,255,255,0.05)");
    grd.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grd;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = rnd() < 0.5 ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.08)";
    g.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 3, 2 + rnd() * 3);
  }
  // Expansion joints between the slabs.
  g.strokeStyle = "rgba(0,0,0,0.28)";
  g.lineWidth = 3;
  for (let x = 300; x < W; x += 300) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, H);
    g.stroke();
  }
  for (let y = 250; y < H; y += 250) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(W, y);
    g.stroke();
  }

  // Parking bays along the long walls: a row of white lines, with a dash across their ends.
  g.strokeStyle = th.lines;
  g.globalAlpha = 0.72;
  g.lineWidth = 7;
  const bayD = 210;
  for (let x = 170; x <= W - 170; x += 115) {
    for (const [y0, y1] of [
      [0, bayD],
      [H - bayD, H],
    ]) {
      g.beginPath();
      g.moveTo(x, y0);
      g.lineTo(x, y1);
      g.stroke();
    }
  }
  g.setLineDash([36, 26]);
  g.lineWidth = 5;
  for (const y of [bayD + 26, H - bayD - 26]) {
    g.beginPath();
    g.moveTo(170, y);
    g.lineTo(W - 170, y);
    g.stroke();
  }
  g.setLineDash([]);
  g.globalAlpha = 1;

  // Lane arrows going round: east along the top, west along the bottom, and round the ends.
  const arrow = (x: number, y: number, a: number) => {
    g.save();
    g.translate(x, y);
    g.rotate(a);
    g.fillStyle = th.lines;
    g.globalAlpha = 0.55;
    g.beginPath();
    g.moveTo(-60, -11);
    g.lineTo(10, -11);
    g.lineTo(10, -30);
    g.lineTo(58, 0);
    g.lineTo(10, 30);
    g.lineTo(10, 11);
    g.lineTo(-60, 11);
    g.closePath();
    g.fill();
    g.restore();
  };
  for (const x of [W * 0.3, W * 0.7]) {
    arrow(x, bayD + 90, 0);
    arrow(x, H - bayD - 90, Math.PI);
  }
  arrow(130, H * 0.3, -Math.PI / 2);
  arrow(W - 130, H * 0.7, Math.PI / 2);

  // Hatching round the obstacles: yellow chevrons on the dome's apron, a ring at the pillars.
  for (const o of arena.obstacles) {
    if (o.kind !== "circle") continue;
    const apron = o.look === "dome" ? 46 : 16;
    g.save();
    g.beginPath();
    g.arc(o.x, o.y, o.r + apron, 0, Math.PI * 2);
    g.arc(o.x, o.y, o.r, 0, Math.PI * 2, true);
    g.clip();
    g.fillStyle = "rgba(20,20,24,0.55)";
    g.fillRect(o.x - o.r - apron, o.y - o.r - apron, (o.r + apron) * 2, (o.r + apron) * 2);
    g.strokeStyle = th.wall;
    g.lineWidth = 12;
    g.globalAlpha = 0.85;
    for (let d = -o.r * 3; d < o.r * 3; d += 34) {
      g.beginPath();
      g.moveTo(o.x + d - o.r * 2, o.y - o.r * 2);
      g.lineTo(o.x + d + o.r * 2, o.y + o.r * 2);
      g.stroke();
    }
    g.restore();
  }

  // Pads: a painted circle under each, with a plus.
  for (const p of arena.pads) {
    g.strokeStyle = th.accent;
    g.globalAlpha = 0.6;
    g.lineWidth = 6;
    g.beginPath();
    g.arc(p.x, p.y, PAD.reach + 14, 0, Math.PI * 2);
    g.stroke();
    g.globalAlpha = 1;
  }

  // The arena's name, big, at both ends; a level number on the deck.
  g.fillStyle = th.lines;
  g.globalAlpha = 0.3;
  g.font = `800 150px Nunito, "Arial Rounded MT Bold", sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  for (const [x, a] of [
    [W * 0.135, -Math.PI / 2],
    [W * 0.865, Math.PI / 2],
  ] as const) {
    g.save();
    g.translate(x, H / 2);
    g.rotate(a);
    g.fillText(arena.name.toUpperCase(), 0, 0);
    g.restore();
  }
  g.globalAlpha = 0.42;
  g.font = `800 64px Nunito, sans-serif`;
  for (const [x, y] of [
    [W * 0.5, 110],
    [W * 0.5, H - 110],
  ]) {
    g.beginPath();
    g.arc(x, y, 52, 0, Math.PI * 2);
    g.lineWidth = 8;
    g.strokeStyle = th.lines;
    g.stroke();
    g.fillText("P6", x, y + 4);
  }
  g.globalAlpha = 1;
  return texture(c);
}

/** Yellow and black hazard stripes. */
function hazardTexture(yellow: string): THREE.CanvasTexture {
  const [c, g] = canvas(128, 32);
  g.fillStyle = yellow;
  g.fillRect(0, 0, 128, 32);
  g.fillStyle = "#23242a";
  for (let x = -32; x < 160; x += 32) {
    g.beginPath();
    g.moveTo(x, 32);
    g.lineTo(x + 16, 32);
    g.lineTo(x + 32, 0);
    g.lineTo(x + 16, 0);
    g.closePath();
    g.fill();
  }
  return texture(c, true);
}

/** The building's side: concrete bands and rows of windows, some lit. */
function facadeTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(256, 256);
  const rnd = seeded(11);
  g.fillStyle = "#7c8191";
  g.fillRect(0, 0, 256, 256);
  for (let row = 0; row < 4; row++) {
    const y = row * 64;
    g.fillStyle = "#6a6f7e";
    g.fillRect(0, y + 44, 256, 20);
    for (let x = 6; x < 256; x += 32) {
      g.fillStyle = rnd() < 0.25 ? "#ffe6a6" : rnd() < 0.5 ? "#3a4256" : "#2e3546";
      g.fillRect(x, y + 10, 22, 28);
    }
  }
  return texture(c, true);
}

/** A soft round glow, for pads. */
function glowTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(128, 128);
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, "rgba(255,255,255,0.9)");
  grd.addColorStop(0.45, "rgba(255,255,255,0.35)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  return texture(c);
}

let glow: THREE.CanvasTexture | null = null;
export function glowMap(): THREE.CanvasTexture {
  return (glow ??= glowTexture());
}

/** A pad on the deck: a glow and a ring in the colour of what's on it, and a ring that fills while it refills. */
export class PadModel {
  readonly root = new THREE.Group();
  readonly glow: THREE.Mesh;
  readonly ring: THREE.Mesh;
  readonly fill: THREE.Mesh;
  private readonly glowMat: THREE.MeshBasicMaterial;
  private readonly ringMat: THREE.MeshBasicMaterial;
  /** The model on it, and which item it shows. */
  item: THREE.Group | null = null;
  shown = -1;

  constructor(x: number, y: number) {
    this.root.position.set(x, 0, y);
    this.glowMat = new THREE.MeshBasicMaterial({
      map: glowMap(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.glow = new THREE.Mesh(new THREE.PlaneGeometry(96, 96).rotateX(-Math.PI / 2), this.glowMat);
    this.glow.position.y = 1.2;
    this.ringMat = new THREE.MeshBasicMaterial({ color: "#ffffff", toneMapped: false });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(PAD.reach - 4, PAD.reach + 2, 40).rotateX(-Math.PI / 2), this.ringMat);
    this.ring.position.y = 1.4;
    this.fill = new THREE.Mesh(
      new THREE.RingGeometry(PAD.reach - 4, PAD.reach + 2, 40, 1, 0, Math.PI * 2),
      new THREE.MeshBasicMaterial({ color: "#d7dbe4", toneMapped: false, transparent: true, opacity: 0.8 }),
    );
    this.fill.rotation.x = -Math.PI / 2;
    this.fill.position.y = 1.6;
    this.root.add(this.glow, this.ring, this.fill);
  }

  /** Shows `color` glowing (something's on it), or the refill's progress (0 to 1). */
  set(color: string | null, progress: number, seconds: number): void {
    if (color) {
      this.glowMat.color.set(color);
      this.glowMat.opacity = 0.75 + Math.sin(seconds * 4) * 0.2;
      this.ringMat.color.set(color);
      this.glow.visible = true;
      this.fill.visible = false;
    } else {
      this.glow.visible = false;
      this.ringMat.color.set("#4a4f5e");
      this.fill.visible = true;
      const p = Math.max(0.001, Math.min(1, progress));
      this.fill.scale.set(1, 1, 1);
      // Rebuilt rarely: only the arc's length changes, in steps.
      const step = Math.round(p * 40) / 40;
      if (this.fill.userData.step !== step) {
        this.fill.userData.step = step;
        this.fill.geometry.dispose();
        this.fill.geometry = new THREE.RingGeometry(
          PAD.reach - 4,
          PAD.reach + 2,
          40,
          1,
          Math.PI / 2,
          -Math.max(0.001, step) * Math.PI * 2,
        );
      }
    }
  }
}

/** The whole arena. */
export class ArenaModel {
  readonly root = new THREE.Group();
  readonly pads: PadModel[];
  private readonly disposables: { dispose(): void }[] = [];

  constructor(readonly arena: Arena) {
    const th = arena.theme;
    const W = arena.w;
    const H = arena.h;
    const keep = <T extends { dispose(): void }>(x: T): T => {
      this.disposables.push(x);
      return x;
    };
    const std = (p: THREE.MeshStandardMaterialParameters) => keep(new THREE.MeshStandardMaterial(p));
    const add = (geo: THREE.BufferGeometry, m: THREE.Material, cast = true, receive = true) => {
      const o = new THREE.Mesh(keep(geo), m);
      o.castShadow = cast;
      o.receiveShadow = receive;
      this.root.add(o);
      return o;
    };

    // The deck.
    const deck = add(
      new THREE.PlaneGeometry(W, H).rotateX(-Math.PI / 2),
      std({ map: keep(deckTexture(arena)), roughness: 0.92 }),
      false,
    );
    deck.position.set(W / 2, 0, H / 2);
    // The slab under the parapet, and the building's sides down to the street.
    const facade = keep(facadeTexture());
    facade.repeat.set((W + 2 * WALL_T) / 256, DROP / 256);
    const sideMat = std({ map: facade, roughness: 0.9 });
    const facadeZ = facade.clone();
    keep(facadeZ);
    facadeZ.repeat.set((H + 2 * WALL_T) / 256, DROP / 256);
    const sideMatZ = std({ map: facadeZ, roughness: 0.9 });
    const bw = W + WALL_T * 2;
    const bh = H + WALL_T * 2;
    const body = add(
      new THREE.BoxGeometry(bw, DROP, bh),
      [sideMatZ, sideMatZ, std({ color: "#5b606e" }), std({ color: "#5b606e" }), sideMat, sideMat] as unknown as THREE.Material,
      false,
      false,
    );
    body.position.set(W / 2, -DROP / 2 - 0.5, H / 2);

    // Parapet walls: concrete, a hazard stripe on the inside, a cap in the wall colour.
    const concrete = std({ color: "#9aa0ae", roughness: 0.85 });
    const cap = std({ color: th.wall, roughness: 0.55 });
    const haz = keep(hazardTexture(th.wall));
    const walls: [number, number, number, number][] = [
      [W / 2, -WALL_T / 2, bw, WALL_T],
      [W / 2, H + WALL_T / 2, bw, WALL_T],
      [-WALL_T / 2, H / 2, WALL_T, H],
      [W + WALL_T / 2, H / 2, WALL_T, H],
    ];
    for (const [x, y, w, d] of walls) {
      const m = add(new THREE.BoxGeometry(w, WALL_H, d), concrete);
      m.position.set(x, WALL_H / 2, y);
      const c = add(new THREE.BoxGeometry(w + 4, 6, d + 4), cap);
      c.position.set(x, WALL_H + 3, y);
      // The stripe along the inner face.
      const along = w > d;
      const len = along ? w - WALL_T * 2 : d;
      const t = haz.clone();
      keep(t);
      t.repeat.set(len / 64, 1);
      t.needsUpdate = true;
      const s = add(new THREE.PlaneGeometry(len, 12), std({ map: t, roughness: 0.6 }), false);
      s.position.set(x, 10, y);
      if (along) {
        s.position.z = y < H / 2 ? 0.6 : H - 0.6;
        if (y > H / 2) s.rotation.y = Math.PI;
      } else {
        s.position.x = x < W / 2 ? 0.6 : W - 0.6;
        s.rotation.y = x < W / 2 ? Math.PI / 2 : -Math.PI / 2;
      }
    }

    // Lamp posts on the parapet.
    const pole = keep(new THREE.CylinderGeometry(2.5, 3.2, 110, 6));
    const head = keep(new THREE.BoxGeometry(26, 5, 9));
    const lampMat = std({ color: "#fff4cf", emissive: "#ffe9a3", emissiveIntensity: 1.2 });
    const poleMat = std({ color: "#4a4f5e", roughness: 0.6 });
    for (const [x, y, a] of [
      [W * 0.25, -WALL_T / 2, Math.PI / 2],
      [W * 0.75, -WALL_T / 2, Math.PI / 2],
      [W * 0.25, H + WALL_T / 2, -Math.PI / 2],
      [W * 0.75, H + WALL_T / 2, -Math.PI / 2],
    ]) {
      const p = new THREE.Mesh(pole, poleMat);
      p.position.set(x, WALL_H + 55, y);
      p.castShadow = true;
      const h = new THREE.Mesh(head, lampMat);
      h.position.set(x + Math.cos(a) * 0, WALL_H + 110, y + Math.sin(a) * 10);
      h.rotation.y = Math.PI / 2;
      this.root.add(p, h);
    }

    for (const o of arena.obstacles) this.obstacle(o, keep, std);

    this.pads = arena.pads.map((p) => {
      const pad = new PadModel(p.x, p.y);
      this.root.add(pad.root);
      return pad;
    });

    this.town(keep, std);
  }

  private obstacle(
    o: Obstacle,
    keep: <T extends { dispose(): void }>(x: T) => T,
    std: (p: THREE.MeshStandardMaterialParameters) => THREE.MeshStandardMaterial,
  ): void {
    const th = this.arena.theme;
    const mesh = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => {
      const o = new THREE.Mesh(keep(geo), m);
      o.position.set(x, y, z);
      o.castShadow = true;
      o.receiveShadow = true;
      this.root.add(o);
      return o;
    };
    if (o.kind === "circle" && o.look === "dome") {
      mesh(new THREE.CylinderGeometry(o.r, o.r + 6, 18, 48), std({ color: th.obstacle, roughness: 0.8 }), o.x, 9, o.y);
      const glass = std({
        color: "#9fd4f2",
        roughness: 0.08,
        metalness: 0.3,
        transparent: true,
        opacity: 0.55,
        emissive: "#3a6b8a",
        emissiveIntensity: 0.25,
      });
      const dome = mesh(new THREE.SphereGeometry(o.r - 4, 40, 16, 0, Math.PI * 2, 0, Math.PI / 2), glass, o.x, 18, o.y);
      dome.scale.y = 0.5;
      dome.castShadow = false;
      const frame = std({ color: "#e8ecf2", roughness: 0.4, metalness: 0.5 });
      const ribs = new THREE.Group();
      ribs.position.set(o.x, 18, o.y);
      ribs.scale.y = 0.5;
      for (let i = 0; i < 6; i++) {
        const rib = new THREE.Mesh(keep(new THREE.TorusGeometry(o.r - 3, 2.2, 5, 32, Math.PI)), frame);
        rib.rotation.y = (i / 6) * Math.PI;
        ribs.add(rib);
      }
      for (const f of [0.45, 0.8]) {
        const hoop = new THREE.Mesh(
          keep(new THREE.TorusGeometry((o.r - 3) * Math.cos(Math.asin(f)), 2, 5, 40).rotateX(Math.PI / 2)),
          frame,
        );
        hoop.position.y = (o.r - 3) * f;
        ribs.add(hoop);
      }
      this.root.add(ribs);
      return;
    }
    if (o.kind === "circle" && o.look === "pillar") {
      const haz = keep(hazardTexture(th.wall));
      haz.repeat.set(4, 1);
      // A squat column, banded, with a vent cowl on top: low, so a kart behind it still shows.
      mesh(new THREE.CylinderGeometry(o.r, o.r, 14, 28), std({ map: haz, roughness: 0.6 }), o.x, 7, o.y);
      mesh(new THREE.CylinderGeometry(o.r - 3, o.r, 12, 28), std({ color: th.obstacle, roughness: 0.8 }), o.x, 20, o.y);
      mesh(new THREE.CylinderGeometry(o.r + 2, o.r - 3, 4, 28), std({ color: "#8a90a0", roughness: 0.7 }), o.x, 28, o.y);
      mesh(new THREE.CylinderGeometry(9, 11, 10, 10), std({ color: "#c9ced8", roughness: 0.4, metalness: 0.6 }), o.x, 35, o.y);
      mesh(new THREE.ConeGeometry(15, 7, 10), std({ color: "#c9ced8", roughness: 0.4, metalness: 0.6 }), o.x, 43, o.y);
      return;
    }
    if (o.kind === "circle") {
      mesh(new THREE.CylinderGeometry(o.r, o.r, 40, 24), std({ color: th.obstacle }), o.x, 20, o.y);
      return;
    }
    const w = o.hx * 2;
    const d = o.hy * 2;
    if (o.look === "planter") {
      mesh(new THREE.BoxGeometry(w, 26, d), std({ color: th.obstacle, roughness: 0.85 }), o.x, 13, o.y);
      mesh(new THREE.BoxGeometry(w + 6, 4, d + 6), std({ color: "#8d93a3", roughness: 0.7 }), o.x, 27, o.y);
      mesh(new THREE.BoxGeometry(w - 10, 2, d - 10), std({ color: "#4a3a2c", roughness: 1 }), o.x, 28.5, o.y);
      // Shrubs: a row of round bushes, and a little tree in the middle.
      const rnd = seeded(Math.round(o.x * 7 + o.y));
      const leaf = [
        std({ color: "#3f9a5a", roughness: 0.9, flatShading: true }),
        std({ color: "#57b86d", roughness: 0.9, flatShading: true }),
      ];
      const bush = keep(new THREE.IcosahedronGeometry(1, 1));
      const n = Math.max(3, Math.round(w / 34));
      for (let i = 0; i < n; i++) {
        const b = new THREE.Mesh(bush, leaf[i % 2]);
        const s = 12 + rnd() * 6;
        b.scale.set(s, s * 0.6, s);
        b.position.set(o.x - w / 2 + 16 + (i * (w - 32)) / (n - 1), 30 + rnd() * 3, o.y + (rnd() - 0.5) * (d - 34));
        b.castShadow = true;
        this.root.add(b);
      }
      return;
    }
    if (o.look === "crate") {
      mesh(new THREE.BoxGeometry(w, 40, d), std({ color: "#b98a52", roughness: 0.9 }), o.x, 20, o.y);
      return;
    }
    const haz = keep(hazardTexture(th.wall));
    haz.repeat.set(Math.max(1, w / 60), 1);
    mesh(new THREE.BoxGeometry(w, 26, d), std({ map: haz, roughness: 0.6 }), o.x, 13, o.y);
  }

  /** The town below: streets and blocks of every height, lower in front so the deck stays in view. */
  private town(
    keep: <T extends { dispose(): void }>(x: T) => T,
    std: (p: THREE.MeshStandardMaterialParameters) => THREE.MeshStandardMaterial,
  ): void {
    const W = this.arena.w;
    const H = this.arena.h;
    const street = new THREE.Mesh(
      keep(new THREE.PlaneGeometry(W * 8, H * 10).rotateX(-Math.PI / 2)),
      std({ color: "#55606b", roughness: 1 }),
    );
    street.position.set(W / 2, -DROP, H / 2 + H);
    this.root.add(street);
    const rnd = seeded(3);
    const box = keep(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0));
    const colors = ["#c9b8a6", "#a9b4c2", "#d8cdb8", "#8f9cb0", "#b7a6c4", "#9fb7a8", "#d2a98e"];
    const roofs = ["#6d7482", "#5e6573", "#7d8491"];
    const n = 220;
    const walls = new THREE.InstancedMesh(box, std({ color: "#ffffff", roughness: 0.9 }), n);
    const tops = new THREE.InstancedMesh(box, std({ color: "#ffffff", roughness: 0.95 }), n);
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    let i = 0;
    const margin = 260;
    for (let tries = 0; i < n && tries < 4000; tries++) {
      const x = -W * 1.5 + rnd() * W * 4;
      const z = -H * 2 + rnd() * H * 5;
      const bw = 140 + rnd() * 260;
      const bd = 140 + rnd() * 260;
      // Not on the car park itself, nor the street around it.
      if (x + bw / 2 > -margin && x - bw / 2 < W + margin && z + bd / 2 > -margin && z - bd / 2 < H + margin) continue;
      // Taller behind (north), low in front, so nothing stands between the camera and the deck.
      const north = z < -margin;
      const h = north ? 200 + rnd() * 1000 : 100 + rnd() * (DROP - 260);
      m.makeScale(bw, h, bd).setPosition(x, -DROP, z);
      walls.setMatrixAt(i, m);
      walls.setColorAt(i, c.set(colors[Math.floor(rnd() * colors.length)]));
      m.makeScale(bw + 8, 6, bd + 8).setPosition(x, -DROP + h, z);
      tops.setMatrixAt(i, m);
      tops.setColorAt(i, c.set(roofs[Math.floor(rnd() * roofs.length)]));
      i++;
    }
    walls.count = tops.count = i;
    this.root.add(walls, tops);
    // Trees along the streets.
    const tree = new THREE.InstancedMesh(
      keep(new THREE.IcosahedronGeometry(1, 0)),
      std({ color: "#4f9a5e", flatShading: true, roughness: 1 }),
      80,
    );
    let t = 0;
    for (let k = 0; k < 80; k++) {
      const side = k % 4;
      const u = rnd();
      const x = side < 2 ? -W * 0.5 + u * W * 2 : side === 2 ? -130 : W + 130;
      const z = side === 0 ? -130 : side === 1 ? H + 130 : -H * 0.3 + u * H * 1.6;
      const s = 34 + rnd() * 20;
      m.makeScale(s, s * 1.1, s).setPosition(x, -DROP + s, z);
      tree.setMatrixAt(t++, m);
    }
    tree.count = t;
    this.root.add(tree);
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}
