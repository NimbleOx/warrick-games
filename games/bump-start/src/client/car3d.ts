/**
 * The car, built in code from simple shapes: a stubby, round-nosed buggy with a bubble canopy, a
 * roll hoop and a little rear wing, on four chunky wheels with visible struts. Its body takes the
 * player's colour. It's posed from a `CarView`: the chassis where the sim has it, each wheel at
 * the sim's wheel centre (so the struts stretch and squash as the suspension travels), turning
 * as the sim turns it.
 */

import * as THREE from "three";
import { F_WRECK, type CarView } from "../shared/protocol";
import { TUNE } from "../shared/sim";

const R = TUNE.wheelR;
const WHEEL_Z = 33;
const WHEEL_W = 15;

/** Shared geometry: every car uses the same. */
let shared: ReturnType<typeof makeGeometry> | null = null;

function rounded(points: [number, number][], radius: number): THREE.Shape {
  // A closed outline with its corners rounded off.
  const s = new THREE.Shape();
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const [px, py] = points[(i + n - 1) % n];
    const [cx, cy] = points[i];
    const [nx, ny] = points[(i + 1) % n];
    const l1 = Math.hypot(cx - px, cy - py);
    const l2 = Math.hypot(nx - cx, ny - cy);
    const r = Math.min(radius, l1 / 2, l2 / 2);
    const ax = cx + ((px - cx) / l1) * r;
    const ay = cy + ((py - cy) / l1) * r;
    const bx = cx + ((nx - cx) / l2) * r;
    const by = cy + ((ny - cy) / l2) * r;
    if (i === 0) s.moveTo(ax, ay);
    else s.lineTo(ax, ay);
    s.quadraticCurveTo(cx, cy, bx, by);
  }
  s.closePath();
  return s;
}

function makeGeometry() {
  const extrude = (shape: THREE.Shape, depth: number, bevel: number) => {
    const g = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: 3,
      curveSegments: 6,
    });
    g.translate(0, 0, -depth / 2);
    g.computeVertexNormals();
    return g;
  };
  // The tub: a low rear, a deck, and a big round nose.
  const body = extrude(
    rounded(
      [
        [-53, -9],
        [-54, 10],
        [-30, 14],
        [22, 14],
        [46, 8],
        [56, -1],
        [52, -11],
        [-40, -12],
      ],
      10,
    ),
    44,
    5,
  );
  // The canopy, set back a little.
  const canopy = extrude(
    rounded(
      [
        [-34, 12],
        [-27, 30],
        [-6, 35],
        [12, 33],
        [28, 12],
      ],
      9,
    ),
    34,
    3,
  );
  // Fenders: a half-ring over each wheel.
  const fender = new THREE.TorusGeometry(R + 6, 3.2, 6, 14, Math.PI);
  // Wheel: tyre, rim, and two crossed spokes (so the spin shows).
  const tyre = new THREE.CylinderGeometry(R, R, WHEEL_W, 22).rotateX(Math.PI / 2);
  const tread = new THREE.TorusGeometry(R - 1, 2.2, 5, 22);
  const rim = new THREE.CylinderGeometry(R * 0.55, R * 0.55, WHEEL_W + 1.5, 16).rotateX(Math.PI / 2);
  const spoke = new THREE.BoxGeometry(R * 1.3, 3.4, WHEEL_W + 2.5);
  const hub = new THREE.CylinderGeometry(3.2, 3.2, WHEEL_W + 4, 8).rotateX(Math.PI / 2);
  // Struts: a damper rod (unit length, scaled) and a coil around its top.
  const rod = new THREE.CylinderGeometry(1.8, 1.8, 1, 6).translate(0, -0.5, 0);
  const coil = new THREE.CylinderGeometry(4, 4, 1, 8, 1, true).translate(0, -0.5, 0);
  const hoop = new THREE.TorusGeometry(15, 2.2, 6, 16, Math.PI);
  const wing = new THREE.BoxGeometry(16, 3, 52);
  const wingPost = new THREE.BoxGeometry(3, 12, 3);
  const bumper = new THREE.CapsuleGeometry(4, 40, 3, 8).rotateX(Math.PI / 2);
  const lamp = new THREE.CylinderGeometry(4.5, 4.5, 3, 12).rotateZ(Math.PI / 2);
  const decal = new THREE.CircleGeometry(8, 20);
  const stripe = new THREE.BoxGeometry(70, 1, 9);
  const pipe = new THREE.CylinderGeometry(2.6, 2.6, 10, 8).rotateZ(Math.PI / 2);
  return {
    body,
    canopy,
    fender,
    tyre,
    tread,
    rim,
    spoke,
    hub,
    rod,
    coil,
    hoop,
    wing,
    wingPost,
    bumper,
    lamp,
    decal,
    stripe,
    pipe,
  };
}

const WRECKED = new THREE.Color("#3a3a40");

export class CarModel {
  readonly root = new THREE.Group();
  /** The chassis: in the sim's frame, at the car's position and angle. */
  private readonly chassis = new THREE.Group();
  private readonly wheels: THREE.Group[] = [];
  private readonly rods: THREE.Mesh[] = [];
  private readonly coils: THREE.Mesh[] = [];
  private readonly paint: THREE.MeshStandardMaterial;
  private readonly rimMat: THREE.MeshStandardMaterial;
  private readonly materials: THREE.Material[] = [];
  private readonly base = new THREE.Color();
  private wreckMix = 0;
  /** When it popped back in (for a little bounce), in seconds. */
  private popAt = -10;
  /** Flags last drawn: to notice wrecks, landings and respawns on any car. */
  lastFlags = 0;
  airSince = -1;
  lastX = 0;
  lastY = 0;

  constructor(
    color: string,
    readonly ghost: boolean,
    readonly z: number,
  ) {
    shared ??= makeGeometry();
    const g = shared;
    const mat = <T extends THREE.Material>(m: T): T => {
      if (ghost) {
        m.transparent = true;
        m.opacity = 0.5;
        m.depthWrite = false;
      }
      this.materials.push(m);
      return m;
    };
    this.base.set(color);
    this.paint = mat(new THREE.MeshStandardMaterial({ color, roughness: 0.38, metalness: 0.08 }));
    const glass = mat(new THREE.MeshStandardMaterial({ color: "#1b2638", roughness: 0.12, metalness: 0.4 }));
    const dark = mat(new THREE.MeshStandardMaterial({ color: "#23252e", roughness: 0.85 }));
    const steel = mat(new THREE.MeshStandardMaterial({ color: "#c7ccd6", roughness: 0.35, metalness: 0.6 }));
    const white = mat(new THREE.MeshStandardMaterial({ color: "#fbf8f0", roughness: 0.5 }));
    const springMat = mat(new THREE.MeshStandardMaterial({ color: "#ffcf3f", roughness: 0.5, side: THREE.DoubleSide }));
    const light = mat(new THREE.MeshStandardMaterial({ color: "#fff6c8", emissive: "#ffe68a", emissiveIntensity: 0.8 }));
    this.rimMat = mat(
      new THREE.MeshStandardMaterial({
        color: this.base.clone().lerp(new THREE.Color("#ffffff"), 0.35),
        roughness: 0.4,
        metalness: 0.3,
      }),
    );
    const mesh = (geo: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D = this.chassis) => {
      const o = new THREE.Mesh(geo, m);
      o.castShadow = !ghost;
      parent.add(o);
      return o;
    };

    mesh(g.body, this.paint);
    const canopy = mesh(g.canopy, glass);
    canopy.position.y = 1;
    for (const z of [-21, 21]) {
      const hoop = mesh(g.hoop, dark);
      hoop.position.set(-10, 18, z);
    }
    const st = mesh(g.stripe, white);
    st.position.set(0, 14.6, 0);
    st.scale.x = 0.62;
    st.position.x = 18;
    for (const z of [-27.8, 27.8]) {
      const d = mesh(g.decal, white);
      d.position.set(-4, 1, z);
      if (z < 0) d.rotation.y = Math.PI;
    }
    const wing = mesh(g.wing, this.paint);
    wing.position.set(-49, 26, 0);
    wing.rotation.z = 0.12;
    for (const z of [-16, 16]) {
      const p = mesh(g.wingPost, dark);
      p.position.set(-48, 19, z);
    }
    const bump = mesh(g.bumper, dark);
    bump.position.set(56, -6, 0);
    const rearBump = mesh(g.bumper, dark);
    rearBump.position.set(-55, -4, 0);
    for (const z of [-15, 15]) {
      const l = mesh(g.lamp, light);
      l.position.set(56, 4, z);
    }
    const pipe = mesh(g.pipe, steel);
    pipe.position.set(-56, -9, 12);
    for (const x of TUNE.mountX) {
      for (const z of [-WHEEL_Z + 3, WHEEL_Z - 3]) {
        const f = mesh(g.fender, this.paint);
        f.position.set(x, -14, z);
      }
    }
    // Struts: hung from the mounts, stretched to each wheel every frame.
    for (let i = 0; i < 2; i++) {
      for (const z of [-WHEEL_Z + 8, WHEEL_Z - 8]) {
        const rod = mesh(g.rod, steel);
        rod.position.set(TUNE.mountX[i], TUNE.mountY, z);
        this.rods.push(rod);
        const coil = mesh(g.coil, springMat);
        coil.position.copy(rod.position);
        this.coils.push(coil);
      }
    }
    // Wheels: four, two each side.
    for (let i = 0; i < 4; i++) {
      const w = new THREE.Group();
      mesh(g.tyre, dark, w);
      mesh(g.tread, dark, w).position.z = i % 2 ? WHEEL_W / 2 - 1 : -WHEEL_W / 2 + 1;
      mesh(g.rim, this.rimMat, w);
      mesh(g.spoke, white, w);
      mesh(g.spoke, white, w).rotation.z = Math.PI / 2;
      mesh(g.hub, steel, w);
      w.position.z = i % 2 ? WHEEL_Z : -WHEEL_Z;
      this.chassis.add(w);
      this.wheels.push(w);
    }
    this.root.add(this.chassis);
  }

  setColor(color: string): void {
    if (this.base.getHexString() === new THREE.Color(color).getHexString()) return;
    this.base.set(color);
    this.paint.color.copy(this.base);
    this.rimMat.color.copy(this.base).lerp(new THREE.Color("#ffffff"), 0.35);
  }

  /** It came back after a wreck: a little pop. */
  pop(seconds: number): void {
    this.popAt = seconds;
  }

  /** Poses the car from a view. `seconds` is a clock for the animations, `dt` the frame's step. */
  update(v: CarView, seconds: number, dt: number): void {
    this.chassis.position.set(v.x, v.y, this.z);
    this.chassis.rotation.z = v.a;
    const cos = Math.cos(v.a);
    const sin = Math.sin(v.a);
    for (let i = 0; i < 2; i++) {
      // The wheel centre in the chassis' frame.
      const dx = v.wx[i] - v.x;
      const dy = v.wy[i] - v.y;
      const lx = dx * cos + dy * sin;
      const ly = -dx * sin + dy * cos;
      for (const k of [0, 1]) {
        const w = this.wheels[i * 2 + k];
        w.position.x = lx;
        w.position.y = ly;
        // The sim turns wheels clockwise; this frame turns with the chassis.
        w.rotation.z = -v.wr[i] - v.a;
        const j = i * 2 + k;
        const rod = this.rods[j];
        const mx = rod.position.x;
        const my = rod.position.y;
        const sx = lx - mx;
        const sy = ly - my;
        const len = Math.max(1, Math.hypot(sx, sy));
        const ang = Math.atan2(sx, -sy);
        rod.scale.y = len;
        rod.rotation.z = ang;
        const coil = this.coils[j];
        coil.scale.y = len * 0.62;
        coil.rotation.z = ang;
      }
    }
    // Wrecked: the paint goes dark while it tumbles, and comes back.
    const target = v.flags & F_WRECK ? 1 : 0;
    this.wreckMix += (target - this.wreckMix) * Math.min(1, dt * (target ? 6 : 3));
    this.paint.color.copy(this.base).lerp(WRECKED, this.wreckMix * 0.75);
    // A little bounce on coming back.
    const t = seconds - this.popAt;
    const s = t < 0.4 ? 1 - 0.35 * Math.sin((t / 0.4) * Math.PI) * (1 - t / 0.4) : 1;
    this.chassis.scale.setScalar(t < 0 ? 1 : s);
  }

  setVisible(v: boolean): void {
    this.root.visible = v;
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
  }
}
