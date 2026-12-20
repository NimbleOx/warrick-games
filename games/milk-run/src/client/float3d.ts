/**
 * A souped-up milk float, built in code from simple shapes: a rounded white cab with a windscreen,
 * a flat bed under a canopy roof on four posts, stacked milk crates, small wheels (the fronts
 * steer), head and tail lights (the tails brighten on the brake), and the player's colour on the
 * roofs, the side boards and the tailboard, so it reads from behind and above, with a number on
 * the canopy. About 46 long and 30 wide: it sits inside the sim's circle of radius 20 well enough
 * that bumps look right.
 *
 * It's a handful of draw calls, not dozens: the shapes are painted with vertex colours and
 * merged into a body, a paint, a crate stack, two steering wheels, the tail lights and the number.
 *
 * It shows what the float is doing: a lean out of turns, a pitch on the gas and brake, crates
 * rattling with speed, a wobble while spun out, flashing while it can't be hit, a stretch on a
 * Gold Top, a Bubble Wrap bubble (flickering in its last second), see-through once finished.
 *
 * The model faces +x with its right at +z. The sim's x and y are three's x and z, so a heading
 * `a` is a turn of −a about y.
 */

import * as THREE from "three";
import { HIT, IN_BRAKE, IN_GAS, SHIELD, steerOf, type Kart } from "../shared/sim";
import { CRATE_COLORS, at, merged, painted } from "./items3d";

const WHITE = "#f6f5ef";
const TRIM = "#3a3e48";
const STEEL = "#b8bec8";
const GLASS = "#1d2a3e";

interface Shared {
  body: THREE.BufferGeometry;
  paint: THREE.BufferGeometry;
  crates: THREE.BufferGeometry;
  wheel: THREE.BufferGeometry;
  tails: THREE.BufferGeometry;
  number: THREE.BufferGeometry;
  bubble: THREE.BufferGeometry;
  bubbleTex: THREE.CanvasTexture;
}

let shared: Shared | null = null;

function box(w: number, h: number, d: number, x: number, y: number, z: number, color: string, rz = 0): THREE.BufferGeometry {
  return painted(at(new THREE.BoxGeometry(w, h, d), x, y, z, 0, 0, rz), color);
}

function makeShared(): Shared {
  // The body: chassis, cab, glass, bumpers, lights, the bed and its posts, the rear wheels.
  const body: THREE.BufferGeometry[] = [
    box(44, 5, 24, 0, 8, 0, TRIM),
    // The cab: a lower box, an upper box, and a rounded nose over the windscreen.
    box(17, 13, 28, 14.5, 16.5, 0, WHITE),
    box(14, 11, 27, 13, 28, 0, WHITE),
    painted(at(new THREE.CylinderGeometry(3.5, 3.5, 27, 8, 1, false, 0, Math.PI), 18.5, 30, 0, Math.PI / 2, 0, 0), WHITE),
    // Windscreen and side windows.
    box(1, 8.5, 23, 20.4, 27.2, 0, GLASS, 0.12),
    box(8, 7, 27.4, 12.5, 28.5, 0, GLASS),
    // Bumpers.
    box(3, 4, 30, 23.5, 9, 0, TRIM),
    box(2.5, 4, 30, -23.2, 9, 0, TRIM),
    // Headlamps.
    painted(at(new THREE.CylinderGeometry(2.6, 2.6, 1.6, 10), 23.6, 15, -9.5, 0, 0, Math.PI / 2), "#fff4c8"),
    painted(at(new THREE.CylinderGeometry(2.6, 2.6, 1.6, 10), 23.6, 15, 9.5, 0, 0, Math.PI / 2), "#fff4c8"),
    // The bed and the canopy's posts.
    box(30, 2, 29, -8, 11, 0, "#8d9099"),
    ...[
      [-21.5, -13],
      [-21.5, 13],
      [5, -13],
      [5, 13],
    ].map(([x, z]) => painted(at(new THREE.CylinderGeometry(1.1, 1.1, 23, 6), x, 23, z), STEEL)),
    // Rear wheels (the fronts are their own meshes: they steer).
    painted(at(new THREE.CylinderGeometry(6, 6, 4, 12), -14, 6, -13, Math.PI / 2), "#26282e"),
    painted(at(new THREE.CylinderGeometry(6, 6, 4, 12), -14, 6, 13, Math.PI / 2), "#26282e"),
    painted(at(new THREE.CylinderGeometry(2.6, 2.6, 4.4, 8), -14, 6, -13, Math.PI / 2), STEEL),
    painted(at(new THREE.CylinderGeometry(2.6, 2.6, 4.4, 8), -14, 6, 13, Math.PI / 2), STEEL),
  ];
  // The paint: the cab's roof, the canopy, the side boards and the tailboard, a stripe on the cab.
  const paint: THREE.BufferGeometry[] = [
    box(16, 2.4, 29, 13.5, 34.6, 0, "#ffffff"),
    box(33, 2.4, 32, -7.5, 35.4, 0, "#ffffff"),
    box(30, 4.5, 1, -8, 14, -14.6, "#ffffff"),
    box(30, 4.5, 1, -8, 14, 14.6, "#ffffff"),
    box(1.2, 7, 29, -23, 14.5, 0, "#ffffff"),
    box(17.2, 3, 28.4, 14.5, 19, 0, "#ffffff"),
  ];
  // Crates: three along, two across, two high, with the bottles' caps showing on top.
  const crates: THREE.BufferGeometry[] = [];
  let c = 0;
  for (let layer = 0; layer < 2; layer++)
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 2; j++) {
        const x = -19 + i * 9.6;
        const z = j ? 6.6 : -6.6;
        const y = 16 + layer * 8.4;
        crates.push(box(9, 8, 12.6, x, y, z, CRATE_COLORS[c++ % CRATE_COLORS.length]));
        if (layer === 1) crates.push(box(7, 1.4, 10.6, x, y + 4.4, z, "#fbfaf4"));
      }
  const tails = merged([box(1, 3.5, 4.5, -23.8, 15.5, -10.5, "#ffffff"), box(1, 3.5, 4.5, -23.8, 15.5, 10.5, "#ffffff")]);
  const wheel = merged([
    painted(new THREE.CylinderGeometry(6, 6, 4, 12).rotateX(Math.PI / 2), "#26282e"),
    painted(new THREE.CylinderGeometry(2.6, 2.6, 4.4, 8).rotateX(Math.PI / 2), STEEL),
  ]);
  // The number on the canopy, reading from behind: its up is the float's forward.
  const number = new THREE.PlaneGeometry(20, 20)
    .rotateX(-Math.PI / 2)
    .rotateY(-Math.PI / 2)
    .translate(-8, 36.7, 0);
  const bubble = new THREE.SphereGeometry(1, 24, 14);
  return {
    body: merged(body),
    paint: merged(paint),
    crates: merged(crates),
    wheel,
    tails,
    number,
    bubble,
    bubbleTex: bubbleTexture(),
  };
}

/** Bubble wrap: rings of little bubbles, for the shield's sphere. */
function bubbleTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 64, 64);
  g.fillStyle = "rgba(200,236,255,0.12)";
  g.fillRect(0, 0, 64, 64);
  for (const [x, y] of [
    [16, 16],
    [48, 16],
    [0, 48],
    [32, 48],
    [64, 48],
  ]) {
    g.beginPath();
    g.arc(x, y, 12, 0, Math.PI * 2);
    g.fillStyle = "rgba(225,246,255,0.3)";
    g.fill();
    g.lineWidth = 2.5;
    g.strokeStyle = "rgba(255,255,255,0.75)";
    g.stroke();
    g.beginPath();
    g.arc(x - 4, y - 4, 3, 0, Math.PI * 2);
    g.fillStyle = "rgba(255,255,255,0.95)";
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(10, 5);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const numberTex = new Map<number, THREE.CanvasTexture>();

function numberTexture(n: number): THREE.CanvasTexture {
  let t = numberTex.get(n);
  if (t) return t;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  g.beginPath();
  g.arc(32, 32, 30, 0, Math.PI * 2);
  g.fillStyle = "#fbfaf4";
  g.fill();
  g.fillStyle = "#1d2330";
  g.font = "800 42px Nunito, system-ui, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(String(n), 32, 35);
  t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  numberTex.set(n, t);
  return t;
}

export class FloatModel {
  readonly root = new THREE.Group();
  /** Leans, pitches, hops and stretches: inside the root, which only moves and turns. */
  private readonly body = new THREE.Group();
  private readonly crates: THREE.Mesh;
  private readonly fronts: THREE.Mesh[] = [];
  private readonly bubble: THREE.Mesh;
  private readonly paintMat: THREE.MeshStandardMaterial;
  private readonly tailMat: THREE.MeshStandardMaterial;
  private readonly bubbleMat: THREE.MeshStandardMaterial;
  private readonly numberMat: THREE.MeshBasicMaterial;
  private readonly materials: THREE.Material[] = [];
  private readonly casters: THREE.Mesh[] = [];
  private readonly base = new THREE.Color();
  private ghost = false;
  private roll = 0;
  private pitch = 0;
  private lastA: number | null = null;
  private yawRate = 0;
  private hitAt = -10;
  /** The rear wheels' last skid points (null: not skidding). */
  skid: ({ x: number; z: number } | null)[] = [null, null];
  /** Whether it was spun out last frame (for the view's effects). */
  wasSpun = false;

  constructor(color: string, slot: number) {
    shared ??= makeShared();
    const g = shared;
    const mat = <T extends THREE.Material>(m: T): T => {
      this.materials.push(m);
      return m;
    };
    this.base.set(color);
    const bodyMat = mat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.05 }));
    this.paintMat = mat(new THREE.MeshStandardMaterial({ color, roughness: 0.38, metalness: 0.05 }));
    const crateMat = mat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }));
    this.tailMat = mat(new THREE.MeshStandardMaterial({ color: "#ff4050", emissive: "#ff2030", emissiveIntensity: 0.5 }));
    this.numberMat = mat(new THREE.MeshBasicMaterial({ map: numberTexture(slot + 1), transparent: true, depthWrite: false }));
    this.bubbleMat = mat(
      new THREE.MeshStandardMaterial({
        map: g.bubbleTex,
        color: "#d8f2ff",
        emissive: "#5cc2ff",
        emissiveIntensity: 0.25,
        transparent: true,
        opacity: 0.85,
        roughness: 0.08,
        depthWrite: false,
      }),
    );
    const mesh = (geo: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, cast = false) => {
      const o = new THREE.Mesh(geo, m);
      o.castShadow = cast;
      if (cast) this.casters.push(o);
      parent.add(o);
      return o;
    };
    mesh(g.body, bodyMat, this.body, true);
    mesh(g.paint, this.paintMat, this.body, true);
    this.crates = mesh(g.crates, crateMat, this.body);
    mesh(g.tails, this.tailMat, this.body);
    const num = mesh(g.number, this.numberMat, this.body);
    num.renderOrder = 1;
    for (const z of [-13, 13]) {
      const w = mesh(g.wheel, bodyMat, this.body);
      w.position.set(15, 6, z);
      this.fronts.push(w);
    }
    this.bubble = mesh(g.bubble, this.bubbleMat, this.root);
    this.bubble.position.y = 18;
    this.bubble.visible = false;
    this.bubble.renderOrder = 3;
    this.root.add(this.body);
  }

  setColor(color: string): void {
    const c = new THREE.Color(color);
    if (c.equals(this.base)) return;
    this.base.copy(c);
    this.paintMat.color.copy(c);
  }

  /** A hit landed: a hop. */
  jolt(seconds: number): void {
    this.hitAt = seconds;
  }

  /** See-through, casting no shadow: a finished float. */
  private setGhost(on: boolean): void {
    if (on === this.ghost) return;
    this.ghost = on;
    for (const m of this.materials) {
      if (m === this.bubbleMat) continue;
      m.transparent = on || m === this.numberMat;
      m.opacity = on ? 0.38 : 1;
      m.depthWrite = !on && m !== this.numberMat;
      m.needsUpdate = true;
    }
    for (const c of this.casters) c.castShadow = !on;
  }

  /**
   * Poses the float at (x, y) heading `a`, from its state `k`. `seconds` is a clock for the
   * animations, `dt` the frame's step.
   */
  update(x: number, y: number, a: number, k: Kart, ghost: boolean, seconds: number, dt: number): void {
    this.setGhost(ghost);
    this.root.position.set(x, 0, y);
    this.root.rotation.y = -a;
    // Flashing while it can't be hit.
    this.body.visible = k.safe <= 0 || ghost || Math.floor(seconds * 12) % 3 !== 0;

    const fx = Math.cos(a);
    const fy = Math.sin(a);
    const fwd = k.vx * fx + k.vy * fy;
    const side = -k.vx * fy + k.vy * fx;
    const speed = Math.hypot(k.vx, k.vy);
    const steer = k.spun > 0 ? 0 : steerOf(k.last);
    const brake = (k.last & IN_BRAKE) !== 0;
    const gas = (k.last & IN_GAS) !== 0;
    if (dt > 0) {
      let da = this.lastA === null ? 0 : a - this.lastA;
      if (da > Math.PI) da -= Math.PI * 2;
      if (da < -Math.PI) da += Math.PI * 2;
      const rate = Math.max(-6, Math.min(6, da / dt));
      this.yawRate += (rate - this.yawRate) * (1 - Math.exp(-dt * 8));
    }
    this.lastA = a;

    // Lean out of the turn (and with a slide); nose down on the brake, up on the gas.
    const ease = 1 - Math.exp(-dt * 9);
    const lateral = fwd * this.yawRate + side * 2;
    const rollT = Math.max(-0.16, Math.min(0.16, -lateral / 9000));
    const pitchT = brake && fwd > 40 ? -0.07 : gas && fwd < 350 && fwd >= 0 ? 0.045 : 0;
    this.roll += (rollT - this.roll) * ease;
    this.pitch += (pitchT - this.pitch) * ease;
    // A hop when hit; a wobble while spun out.
    const t = seconds - this.hitAt;
    const hop = t >= 0 && t < 0.5 ? Math.sin((t / 0.5) * Math.PI) * (1 - t / 0.5) : 0;
    const wobble = k.spun > 0 ? Math.sin(seconds * 34) * 0.07 * Math.min(1, k.spun / HIT.spun + 0.3) : 0;
    this.body.position.y = hop * 16;
    this.body.rotation.set(this.roll + wobble + hop * 0.25 * Math.sin(t * 40), 0, this.pitch + wobble * 0.5);
    // A Gold Top stretches it.
    const boost = k.boost > 0 ? 1 : 0;
    const sx = 1 + boost * (0.1 + Math.sin(seconds * 40) * 0.015) + hop * 0.1;
    this.body.scale.set(sx, 1 - boost * 0.05 - hop * 0.12, 1 + hop * 0.1);

    for (const w of this.fronts) w.rotation.y = -steer * 0.45;
    // Crates rattle with speed.
    const r = Math.min(1, speed / 600) * (ghost ? 0 : 1);
    this.crates.position.set((Math.random() - 0.5) * r * 0.6, Math.random() * r * 1.1, (Math.random() - 0.5) * r * 0.6);
    this.crates.rotation.x = (Math.random() - 0.5) * r * 0.025;
    this.tailMat.emissiveIntensity = brake ? 3.2 : 0.6;

    // Bubble Wrap: a wobbling bubble that flickers in its last second.
    const shield = k.shield > 0 && !ghost;
    const ending = k.shield < 60 && Math.floor(seconds * 10) % 2 === 0;
    this.bubble.visible = shield && !ending;
    if (shield) {
      const p = 1 + Math.sin(seconds * 6) * 0.03;
      this.bubble.scale.set(31 * p, 24 / p, 24 * p);
      this.bubble.rotation.y = seconds * 0.4;
      this.bubbleMat.opacity = 0.6 + 0.3 * Math.min(1, k.shield / (SHIELD.ticks * 0.3));
    }
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
  }
}
