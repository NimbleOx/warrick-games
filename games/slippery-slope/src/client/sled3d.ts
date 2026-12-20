/**
 * A sled and its rider, as primitives in the player's colour: a toboggan with a curled front on two
 * steel runners, and a rider in a bobble hat who sits on it, leans into the steering, folds forward
 * in a tuck, sits back with heels dug in on the brake, lifts off in the air and tumbles over in a
 * wipeout. Four meshes a sled (the sled, the rider's body, each leg), one material.
 *
 * The model faces +x (the sim's heading 0) with its right side towards +z, and sits with its
 * runners on y = 0; the view puts it on the snow and gives it the slope's tilt.
 */

import * as THREE from "three";
import { IN_BRAKE, IN_TUCK, steerOf, WIPE, type Sled } from "../shared/sim";
import { at, col, merged, painted } from "./geo3d";

const smooth = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

/** How fast the rider's pose follows the input (per second). */
const POSE_RATE = 9;
/** The tumble turns about a point this high (the middle of sled and rider). */
const CORE = 13;

/** What the view knows of the ground under a sled. */
export interface Footing {
  /** Height (three's y) of the sled's runners. */
  y: number;
  /** How much the snow drops per unit travelled along the sled's heading and to its right (positive: down). */
  pitch: number;
  roll: number;
}

function sledGeometry(color: string): THREE.BufferGeometry {
  const c = col(color);
  const dark = c.clone().multiplyScalar(0.72);
  const steel = "#3a404c";
  const parts: THREE.BufferGeometry[] = [];
  for (const z of [-9, 9]) {
    parts.push(painted(at(new THREE.BoxGeometry(36, 2, 2.4), -3, 1.2, z), steel));
    // The runner's curl up at the front.
    parts.push(painted(at(new THREE.BoxGeometry(11, 2, 2.4), 18, 4.6, z, 0, 0, 0.75), steel));
    parts.push(painted(at(new THREE.BoxGeometry(5, 2, 2.4), 22.5, 9.2, z, 0, 0, 1.45), steel));
    for (const x of [-14, 4]) parts.push(painted(at(new THREE.BoxGeometry(2.4, 5, 2.4), x, 4.4, z), steel));
  }
  // The deck and its front cowl, in the player's colour.
  parts.push(painted(at(new THREE.BoxGeometry(38, 3, 24), -2, 7.6, 0), c));
  parts.push(painted(at(new THREE.BoxGeometry(12, 3, 24), 19, 11.5, 0, 0, 0, 0.75), c));
  parts.push(painted(at(new THREE.BoxGeometry(4, 3, 24.4), 23, 16, 0, 0, 0, 1.3), dark));
  // A pale stripe along each side of the deck.
  for (const z of [-12.3, 12.3]) parts.push(painted(at(new THREE.BoxGeometry(38, 1.2, 0.6), -2, 8.1, z), "#ffffff"));
  return merged(parts);
}

/** The rider's body from the hips up (pivot at the hips): jacket, arms, head, goggles, bobble hat. */
function bodyGeometry(color: string): THREE.BufferGeometry {
  const c = col(color);
  const parts: THREE.BufferGeometry[] = [];
  parts.push(painted(at(new THREE.CapsuleGeometry(7.2, 9, 3, 8), 0, 9, 0, 0, 0, 0, 1, 1, 1.05), c));
  // Scarf.
  parts.push(painted(at(new THREE.CylinderGeometry(5.6, 6, 3, 8), 0.5, 18.5, 0), "#fbfbf7"));
  parts.push(painted(at(new THREE.BoxGeometry(2.6, 9, 3), -5, 15, -4, 0.2, 0, 0.3), "#fbfbf7"));
  // Head, goggles, hat.
  parts.push(painted(at(new THREE.SphereGeometry(6.2, 10, 8), 0.8, 25, 0), "#f2c9a6"));
  parts.push(painted(at(new THREE.BoxGeometry(3, 3.2, 10.5), 5.6, 25.8, 0), "#2a3140"));
  parts.push(painted(at(new THREE.SphereGeometry(6.6, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), 0.6, 26.6, 0), c));
  parts.push(painted(at(new THREE.CylinderGeometry(6.7, 6.7, 2.2, 10), 0.6, 26.8, 0), "#fbfbf7"));
  parts.push(painted(at(new THREE.SphereGeometry(2.8, 8, 6), 0, 34, 0), "#fbfbf7"));
  // Arms reaching forward to the sled's sides, mittens dark.
  for (const z of [-1, 1]) {
    parts.push(
      painted(at(new THREE.CapsuleGeometry(2.4, 11, 2, 6), 6, 11, z * 8.5, z * 0.25, 0, -1.05), c.clone().multiplyScalar(0.9)),
    );
    parts.push(painted(at(new THREE.SphereGeometry(2.8, 6, 5), 12.5, 6.6, z * 9.8), "#2a3140"));
  }
  return merged(parts);
}

/** One leg (pivot at the hip): thigh forward, shin down to the boot. */
function legGeometry(): THREE.BufferGeometry {
  return merged([
    painted(at(new THREE.CapsuleGeometry(3, 10, 2, 6), 6, 1, 0, 0, 0, -Math.PI / 2 + 0.15), "#2b3550"),
    painted(at(new THREE.CapsuleGeometry(2.7, 7, 2, 6), 14, -2.5, 0, 0, 0, -0.5), "#2b3550"),
    painted(at(new THREE.BoxGeometry(7, 4, 4.6), 18.5, -6, 0), "#1d2230"),
  ]);
}

export class SledModel {
  readonly root = new THREE.Group();
  /** The slope's tilt. */
  private readonly tilt = new THREE.Group();
  /** The tumble and the air's pitch. */
  private readonly body = new THREE.Group();
  private readonly sled: THREE.Mesh;
  private readonly torso: THREE.Mesh;
  private readonly legs: THREE.Mesh[];
  private readonly mat: THREE.MeshLambertMaterial;
  private color = "";
  /** Eased pose: lean, tuck, brake, flight pitch, slope pitch and roll. */
  private lean = 0;
  private tuck = 0;
  private brake = 0;
  private fly = 0;
  private pitch = 0;
  private roll = 0;
  private tumble = 0;
  private wasSpun = false;
  /** A jolt on landing: a squash that springs back. */
  private squash = 0;

  constructor(color: string) {
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.sled = new THREE.Mesh(new THREE.BufferGeometry(), this.mat);
    this.torso = new THREE.Mesh(new THREE.BufferGeometry(), this.mat);
    this.sled.position.y = -CORE;
    this.torso.position.set(-8, 10 - CORE, 0);
    const legGeo = legGeometry();
    this.legs = [-1, 1].map((z) => {
      const m = new THREE.Mesh(legGeo, this.mat);
      m.position.set(-6, 11 - CORE, z * 4.6);
      return m;
    });
    this.body.add(this.sled, this.torso, ...this.legs);
    this.tilt.add(this.body);
    this.root.add(this.tilt);
    this.root.scale.setScalar(1.15);
    this.setColor(color);
  }

  setColor(color: string): void {
    if (color === this.color) return;
    this.color = color;
    this.sled.geometry.dispose();
    this.torso.geometry.dispose();
    this.sled.geometry = sledGeometry(color);
    this.torso.geometry = bodyGeometry(color);
  }

  /** A landing: the rider squashes down a moment. */
  land(power: number): void {
    this.squash = Math.max(this.squash, Math.min(1, power));
  }

  /** Puts it at a pose on the ground (`foot`), posed by the sled's state. */
  update(x: number, z: number, a: number, height: number, s: Sled, foot: Footing, ghost: boolean, t: number, dt: number): void {
    const e = 1 - Math.exp(-dt * POSE_RATE);
    const bits = s.last;
    const spun = s.spun > 0;
    const air = height > 0.5;
    const steer = spun || s.fin > 0 ? 0 : steerOf(bits);
    this.lean += (steer * 0.42 - this.lean) * e;
    this.tuck += ((bits & IN_TUCK && !air && !spun ? 1 : 0) - this.tuck) * e;
    this.brake += ((bits & IN_BRAKE || s.fin > 0) && !air && !spun ? 1 - this.brake : -this.brake) * e;
    this.fly += ((air ? 1 : 0) - this.fly) * (1 - Math.exp(-dt * 6));
    // Pitch in the air: nose up rising, down falling.
    const speed = Math.hypot(s.vx, s.vy);
    const flight = air ? Math.atan2(s.vz, Math.max(200, speed)) * 0.9 : 0;
    const slopeP = -Math.atan(foot.pitch);
    const slopeR = Math.atan(foot.roll);
    const pe = 1 - Math.exp(-dt * (air ? 4 : 14));
    this.pitch += (slopeP + flight - this.pitch) * pe;
    this.roll += ((air ? slopeR * 0.4 : slopeR) - this.roll) * pe;
    this.squash *= Math.exp(-dt * 7);

    // The tumble: a turn and a bit over the second of a wipeout, bouncing.
    let lift = 0;
    if (spun) {
      const p = 1 - s.spun / WIPE.spun;
      if (!this.wasSpun) this.tumble = 0;
      this.tumble = smooth(p) * Math.PI * 2 * (s.w >= 0 ? 1 : -1);
      lift = Math.sin(Math.min(1, p) * Math.PI) * 22;
    } else this.tumble *= Math.exp(-dt * 10);
    this.wasSpun = spun;

    this.root.position.set(x, foot.y + height, z);
    this.root.rotation.y = -a;
    this.tilt.rotation.set(this.roll, 0, this.pitch, "YXZ");
    this.body.rotation.set(this.tumble, 0, spun ? Math.sin(this.tumble * 0.5) * 0.6 : 0);
    this.body.position.y = CORE + lift - this.squash * 3;

    // The rider.
    const tk = this.tuck;
    const bk = this.brake;
    this.torso.rotation.set(this.lean * (1 - tk * 0.4), 0, -tk * 0.95 + bk * 0.32 + this.fly * 0.18 - this.squash * 0.3);
    this.torso.position.set(-8 + tk * 3, 10 - CORE - tk * 1.5 - this.squash * 2, 0);
    const flail = spun ? Math.sin(t * 22) * 0.6 : 0;
    this.legs.forEach((leg, i) => {
      const side = i ? 1 : -1;
      // Brake: legs out to the sides and down, heels in the snow. Air: knees up a little.
      leg.rotation.set(0, -side * bk * 0.55, -bk * 0.38 + this.fly * 0.22 + flail * side + tk * 0.1, "YXZ");
    });

    // Finished: see-through. Flashing: blinks.
    const want = ghost ? 0.38 : 1;
    if (this.mat.opacity !== want) {
      this.mat.opacity = want;
      this.mat.transparent = want < 1;
      this.mat.depthWrite = want >= 1;
      this.mat.needsUpdate = true;
    }
    this.root.visible = !(s.safe > 0 && !spun && Math.floor(t * 12) % 2 === 1);
  }

  dispose(): void {
    this.sled.geometry.dispose();
    this.torso.geometry.dispose();
    this.legs[0].geometry.dispose();
    this.mat.dispose();
  }
}
