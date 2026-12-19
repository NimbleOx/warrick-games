/**
 * A toy bumper kart, built in code from simple shapes: a fat rubber bumper ring round a round
 * tub in the player's colour, a driver in a helmet, a little steering wheel, four small wheels
 * (the front two steer), head and tail lights (the tail lights brighten on the brake) and a
 * whip with a pennant. Extras show what it's doing: a Nitro flame, an Airbag bubble, flashing
 * while it's safe, a lean into turns and a jolt when it's hit.
 *
 * Three's y is up; the sim's x and y are three's x and z, so a heading `a` is a turn of −a about y.
 */

import * as THREE from "three";
import { IN_BRAKE, IN_GAS, SHIELD, steerOf, TUNE, type Kart } from "../shared/sim";

const R = TUNE.radius;

let shared: ReturnType<typeof makeGeometry> | null = null;

function makeGeometry() {
  return {
    ring: new THREE.TorusGeometry(R - 3.5, 4.6, 8, 28).rotateX(Math.PI / 2),
    band: new THREE.TorusGeometry(R - 3.5, 1.6, 5, 28).rotateX(Math.PI / 2),
    skirt: new THREE.CylinderGeometry(R - 4, R - 3, 5, 24),
    tub: new THREE.CylinderGeometry(R - 7, R - 5, 9, 24),
    rim: new THREE.TorusGeometry(R - 7, 1.4, 6, 24).rotateX(Math.PI / 2),
    seat: new THREE.CylinderGeometry(8, 8, 12, 14, 1, false, Math.PI * 0.5, Math.PI).rotateY(Math.PI),
    cowl: new THREE.SphereGeometry(8, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2),
    torso: new THREE.CylinderGeometry(4.2, 5.2, 8, 10),
    head: new THREE.SphereGeometry(5.6, 16, 12),
    visor: new THREE.SphereGeometry(5.8, 14, 8, -Math.PI * 0.42, Math.PI * 0.84, Math.PI * 0.32, Math.PI * 0.26),
    stripe: new THREE.TorusGeometry(5.65, 0.8, 4, 18, Math.PI).rotateY(Math.PI / 2),
    wheelRim: new THREE.TorusGeometry(3.6, 1.2, 5, 12),
    tyre: new THREE.CylinderGeometry(4.6, 4.6, 3.4, 12).rotateX(Math.PI / 2),
    hub: new THREE.CylinderGeometry(2, 2, 3.8, 6).rotateX(Math.PI / 2),
    steer: new THREE.TorusGeometry(3.4, 0.8, 5, 14),
    lamp: new THREE.BoxGeometry(2, 2.6, 4.2),
    whip: new THREE.CylinderGeometry(0.45, 0.6, 26, 4).translate(0, 13, 0),
    flag: (() => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0, -6, 0, -10, -3, 0], 3));
      g.computeVertexNormals();
      return g;
    })(),
    flame: new THREE.ConeGeometry(4.5, 16, 10).rotateZ(Math.PI / 2).translate(-8, 0, 0),
    bubble: new THREE.SphereGeometry(R + 9, 24, 14),
  };
}

const WHEELS: [number, number, boolean][] = [
  [10, 14, true],
  [10, -14, true],
  [-10, 14, false],
  [-10, -14, false],
];

export class KartModel {
  readonly root = new THREE.Group();
  /** Leans and jolts: inside the root, which only moves and turns. */
  private readonly body = new THREE.Group();
  private readonly paint: THREE.MeshStandardMaterial;
  private readonly helmet: THREE.MeshStandardMaterial;
  private readonly tail: THREE.MeshStandardMaterial;
  private readonly flameMat: THREE.MeshBasicMaterial;
  private readonly bubbleMat: THREE.MeshStandardMaterial;
  private readonly flame: THREE.Mesh;
  private readonly bubble: THREE.Mesh;
  private readonly fronts: THREE.Group[] = [];
  private readonly spinners: THREE.Group[] = [];
  private readonly steerWheel: THREE.Mesh;
  private readonly materials: THREE.Material[] = [];
  private readonly base = new THREE.Color();
  private roll = 0;
  private pitch = 0;
  private spin = 0;
  private hitAt = -10;
  /** For noticing what changed since the last frame drawn: wrecks, comebacks, hits. */
  lastDown = -1;
  lastHearts = -1;
  lastX = 0;
  lastY = 0;
  /** The rear wheels' last skid points (null: not skidding). */
  skid: ({ x: number; z: number } | null)[] = [null, null];

  constructor(color: string) {
    shared ??= makeGeometry();
    const g = shared;
    const mat = <T extends THREE.Material>(m: T): T => {
      this.materials.push(m);
      return m;
    };
    this.base.set(color);
    this.paint = mat(new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.05 }));
    this.helmet = mat(
      new THREE.MeshStandardMaterial({ color: this.base.clone().lerp(new THREE.Color("#ffffff"), 0.45), roughness: 0.25 }),
    );
    const rubber = mat(new THREE.MeshStandardMaterial({ color: "#2a2c34", roughness: 0.92 }));
    const bumper = mat(new THREE.MeshStandardMaterial({ color: "#555a68", roughness: 0.75 }));
    const dark = mat(new THREE.MeshStandardMaterial({ color: "#3b3e48", roughness: 0.7 }));
    const chrome = mat(new THREE.MeshStandardMaterial({ color: "#dfe3ea", roughness: 0.25, metalness: 0.7 }));
    const suit = mat(new THREE.MeshStandardMaterial({ color: "#f3efe4", roughness: 0.75 }));
    const glass = mat(new THREE.MeshStandardMaterial({ color: "#151b29", roughness: 0.1, metalness: 0.5 }));
    const head = mat(new THREE.MeshStandardMaterial({ color: "#fff7d6", emissive: "#ffe9a3", emissiveIntensity: 0.9 }));
    this.tail = mat(new THREE.MeshStandardMaterial({ color: "#ff4050", emissive: "#ff2030", emissiveIntensity: 0.5 }));
    this.flameMat = mat(
      new THREE.MeshBasicMaterial({ color: "#8fe3ff", transparent: true, opacity: 0.9, toneMapped: false, depthWrite: false }),
    );
    this.bubbleMat = mat(
      new THREE.MeshStandardMaterial({
        color: "#bfe8ff",
        emissive: "#4fb8ff",
        emissiveIntensity: 0.35,
        transparent: true,
        opacity: 0.32,
        roughness: 0.1,
        depthWrite: false,
      }),
    );
    const mesh = (geo: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D = this.body, shadow = true) => {
      const o = new THREE.Mesh(geo, m);
      o.castShadow = shadow;
      parent.add(o);
      return o;
    };

    mesh(g.skirt, dark).position.y = 4.5;
    mesh(g.ring, bumper).position.y = 9;
    // A band of paint round the top of the bumper, so the kart's colour reads from above.
    const band = mesh(g.band, this.paint);
    band.position.y = 13.2;
    const tub = mesh(g.tub, this.paint);
    tub.position.y = 13;
    mesh(g.rim, this.paint).position.y = 17.5;
    // The seat back and a rounded engine cowl behind it.
    const seat = mesh(g.seat, this.paint);
    seat.position.set(-4, 21, 0);
    seat.scale.set(0.8, 1, 1.15);
    const cowl = mesh(g.cowl, dark);
    cowl.position.set(-11, 16, 0);
    cowl.scale.set(0.8, 0.7, 1.1);
    // The driver.
    mesh(g.torso, suit).position.set(-1, 22, 0);
    const helm = mesh(g.head, this.helmet);
    helm.position.set(-0.5, 30, 0);
    const visor = mesh(g.visor, glass);
    visor.position.copy(helm.position);
    const stripe = mesh(g.stripe, this.paint);
    stripe.position.copy(helm.position);
    this.steerWheel = mesh(g.steer, dark);
    this.steerWheel.position.set(7, 22, 0);
    this.steerWheel.rotation.y = Math.PI / 2;
    this.steerWheel.rotation.x = 0;
    // Lights.
    for (const z of [-7, 7]) {
      mesh(g.lamp, head, this.body, false).position.set(R - 2.5, 13, z);
      mesh(g.lamp, this.tail, this.body, false).position.set(-R + 2.5, 13, z);
    }
    // The whip and its pennant.
    const whip = mesh(g.whip, chrome);
    whip.position.set(-12, 18, 8);
    const flag = mesh(g.flag, this.paint);
    flag.position.set(-12, 44, 8);
    (flag.material as THREE.Material).side = THREE.DoubleSide;
    // Wheels.
    for (const [x, z, front] of WHEELS) {
      const mount = new THREE.Group();
      mount.position.set(x, 4.6, z);
      const spinner = new THREE.Group();
      mesh(g.tyre, rubber, spinner);
      mesh(g.hub, chrome, spinner, false);
      mount.add(spinner);
      this.body.add(mount);
      this.spinners.push(spinner);
      if (front) this.fronts.push(mount);
    }
    this.flame = mesh(g.flame, this.flameMat, this.body, false);
    this.flame.position.set(-R, 11, 0);
    this.flame.visible = false;
    this.bubble = mesh(g.bubble, this.bubbleMat, this.root, false);
    this.bubble.position.y = 12;
    this.bubble.scale.set(1, 0.72, 1);
    this.bubble.visible = false;
    this.root.add(this.body);
  }

  setColor(color: string): void {
    const c = new THREE.Color(color);
    if (c.equals(this.base)) return;
    this.base.copy(c);
    this.paint.color.copy(c);
    this.helmet.color.copy(c).lerp(new THREE.Color("#ffffff"), 0.45);
  }

  /** A hit landed: a jolt. */
  jolt(seconds: number): void {
    this.hitAt = seconds;
  }

  /**
   * Poses the kart at (x, y) heading `a`, from its state `k`. `seconds` is a clock for the
   * animations, `dt` the frame's step.
   */
  update(x: number, y: number, a: number, k: Kart, seconds: number, dt: number): void {
    this.root.position.set(x, 0, y);
    this.root.rotation.y = -a;
    const down = k.down > 0;
    this.root.visible = !down && (k.safe <= 0 || Math.floor(seconds * 12) % 3 !== 0);
    if (down) return;

    const fx = Math.cos(a);
    const fy = Math.sin(a);
    const fwd = k.vx * fx + k.vy * fy;
    const side = -k.vx * fy + k.vy * fx;
    const steer = steerOf(k.last);
    const brake = (k.last & IN_BRAKE) !== 0;
    const gas = (k.last & IN_GAS) !== 0;
    // Lean out of the turn and into the slide; nose down on the brake, up on the gas.
    const ease = 1 - Math.exp(-dt * 10);
    const rollT = Math.max(-0.22, Math.min(0.22, side / 900 + steer * Math.min(1, Math.abs(fwd) / 500) * 0.1));
    const pitchT = brake && fwd > 30 ? -0.08 : gas && fwd < 300 ? 0.05 : 0;
    this.roll += (rollT - this.roll) * ease;
    this.pitch += (pitchT - this.pitch) * ease;
    // A jolt when hit: a quick hop and a wobble.
    const t = seconds - this.hitAt;
    const hop = t >= 0 && t < 0.45 ? Math.sin((t / 0.45) * Math.PI) * (1 - t / 0.45) : 0;
    this.body.position.y = hop * 10;
    this.body.rotation.set(this.roll + hop * 0.3 * Math.sin(t * 40), 0, this.pitch);
    this.body.scale.set(1 + hop * 0.12, 1 - hop * 0.15, 1 + hop * 0.12);

    for (const m of this.fronts) m.rotation.y = -steer * 0.5;
    this.steerWheel.rotation.x = steer * 0.9;
    this.spin -= (fwd / 4.6) * dt;
    for (const s of this.spinners) s.rotation.z = this.spin;
    this.tail.emissiveIntensity = brake ? 3.2 : 0.5;

    // Nitro: a flickering flame.
    this.flame.visible = k.boost > 0;
    if (k.boost > 0) {
      const f = 0.8 + Math.random() * 0.5;
      this.flame.scale.set(f, 0.8 + Math.random() * 0.3, 0.8 + Math.random() * 0.3);
      this.flameMat.color.set(Math.random() < 0.5 ? "#8fe3ff" : "#e6fbff");
    }
    // Airbag: a pulsing bubble that flickers in its last second.
    const shield = k.shield > 0;
    const ending = k.shield < 60 && Math.floor(seconds * 10) % 2 === 0;
    this.bubble.visible = shield && !ending;
    if (shield) {
      const p = 1 + Math.sin(seconds * 7) * 0.035;
      this.bubble.scale.set(p, 0.72 * p, p);
      this.bubbleMat.opacity = 0.22 + 0.12 * (k.shield / SHIELD.ticks);
    }
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
  }
}
