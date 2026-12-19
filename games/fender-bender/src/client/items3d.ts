/**
 * The pickups as little models: a Bottle Rocket on its stick, a Banger (a fat red firecracker
 * with a fuse and a lamp that blinks once it's armed), an Airbag (a puffy white cushion) and a
 * Nitro bottle. The same models turn on the pads, fly (rockets) and sit on the deck (Bangers).
 * Each faces +x, standing on y = 0.
 */

import * as THREE from "three";
import { ITEM_BOOST, ITEM_MINE, ITEM_ROCKET, ITEM_SHIELD } from "../shared/sim";

/** Each pickup's colour: its pad's glow, its card in the HUD. */
export const ITEM_COLORS = ["#9aa0ad", "#ff5f6b", "#ffb43d", "#5cc8ff", "#b48cff"];

const mats = new Map<string, THREE.Material>();
function mat(key: string, make: () => THREE.Material): THREE.Material {
  let m = mats.get(key);
  if (!m) {
    m = make();
    mats.set(key, m);
  }
  return m;
}
const std = (color: string, rough = 0.5, extra: THREE.MeshStandardMaterialParameters = {}) =>
  mat(`${color}/${rough}/${JSON.stringify(extra)}`, () => new THREE.MeshStandardMaterial({ color, roughness: rough, ...extra }));

function add(parent: THREE.Object3D, geo: THREE.BufferGeometry, m: THREE.Material, shadow = true): THREE.Mesh {
  const o = new THREE.Mesh(geo, m);
  o.castShadow = shadow;
  parent.add(o);
  return o;
}

export function rocketModel(): THREE.Group {
  const g = new THREE.Group();
  const body = add(g, new THREE.CylinderGeometry(2.6, 2.6, 13, 12).rotateZ(Math.PI / 2), std("#ff5f6b", 0.4));
  body.position.set(1, 6, 0);
  const band = add(g, new THREE.CylinderGeometry(2.75, 2.75, 3, 12).rotateZ(Math.PI / 2), std("#f6f1e4", 0.5));
  band.position.set(2, 6, 0);
  const nose = add(g, new THREE.ConeGeometry(2.6, 6, 12).rotateZ(-Math.PI / 2), std("#ffd23d", 0.4));
  nose.position.set(10.5, 6, 0);
  const stick = add(g, new THREE.CylinderGeometry(0.5, 0.5, 20, 5).rotateZ(Math.PI / 2), std("#c79a5c", 0.8));
  stick.position.set(-14, 4, 0);
  const fin = new THREE.BoxGeometry(4, 4.5, 0.6);
  for (const r of [0, Math.PI / 2]) {
    const f = add(g, fin, std("#f6f1e4", 0.5));
    f.position.set(-4, 6, 0);
    f.rotation.x = r;
  }
  return g;
}

export interface BangerModel extends THREE.Group {
  lamp: THREE.Mesh;
}

export function bangerModel(): BangerModel {
  const g = new THREE.Group() as BangerModel;
  add(g, new THREE.CylinderGeometry(6, 6.5, 8, 16), std("#d9333f", 0.55)).position.y = 4;
  add(g, new THREE.CylinderGeometry(6.1, 6.1, 2.2, 16), std("#ffd23d", 0.5)).position.y = 6;
  add(g, new THREE.CylinderGeometry(5.6, 6, 1, 16), std("#2a2c34", 0.6)).position.y = 8.4;
  const fuse = add(g, new THREE.TorusGeometry(2.2, 0.45, 4, 8, Math.PI), std("#3b3324", 0.9));
  fuse.position.set(1.5, 9, 0);
  g.lamp = add(
    g,
    new THREE.SphereGeometry(1.8, 10, 8),
    new THREE.MeshStandardMaterial({ color: "#ff6a5a", emissive: "#ff2a1a", emissiveIntensity: 0.2 }),
    false,
  );
  g.lamp.position.set(-1.5, 9.6, 0);
  return g;
}

export function airbagModel(): THREE.Group {
  const g = new THREE.Group();
  const puff = add(g, new THREE.SphereGeometry(7, 16, 12), std("#f7f8fb", 0.6));
  puff.position.y = 6;
  puff.scale.set(1.15, 0.65, 0.95);
  const seam = add(g, new THREE.TorusGeometry(7.4, 0.7, 4, 20).rotateX(Math.PI / 2), std("#5cc8ff", 0.5));
  seam.position.y = 6;
  seam.scale.set(1.12, 1, 0.92);
  return g;
}

export function nitroModel(): THREE.Group {
  const g = new THREE.Group();
  add(g, new THREE.CylinderGeometry(4, 4, 10, 14), std("#6b5cff", 0.3, { metalness: 0.4 })).position.y = 6;
  add(g, new THREE.SphereGeometry(4, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), std("#6b5cff", 0.3, { metalness: 0.4 })).position.y =
    11;
  add(g, new THREE.CylinderGeometry(1.4, 1.6, 3, 8), std("#dfe3ea", 0.25, { metalness: 0.7 })).position.y = 15.5;
  const bolt = add(g, new THREE.BoxGeometry(1, 6, 2.4), std("#ffd23d", 0.4, { emissive: "#ffb800", emissiveIntensity: 0.4 }));
  bolt.position.set(4, 6, 0);
  bolt.rotation.z = 0.35;
  return g;
}

export function itemModel(item: number): THREE.Group {
  switch (item) {
    case ITEM_ROCKET:
      return rocketModel();
    case ITEM_MINE:
      return bangerModel();
    case ITEM_SHIELD:
      return airbagModel();
    case ITEM_BOOST:
      return nitroModel();
    default:
      return new THREE.Group();
  }
}

/** An icon for each pickup in the HUD (inline SVG), so it reads the same as the model. */
export const ITEM_ICONS: string[] = [
  "",
  `<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M4 22h14" stroke="#c79a5c" stroke-width="2.4" stroke-linecap="round"/><rect x="15" y="16" width="15" height="9" rx="3" fill="#ff5f6b"/><rect x="20" y="16" width="3.5" height="9" fill="#f6f1e4"/><path d="M30 16l7 4.5-7 4.5z" fill="#ffd23d"/><path d="M15 16l-4-4h6zM15 25l-4 4h6z" fill="#f6f1e4"/></svg>`,
  `<svg viewBox="0 0 40 40" aria-hidden="true"><rect x="9" y="14" width="22" height="18" rx="4" fill="#d9333f"/><rect x="9" y="17" width="22" height="5" fill="#ffd23d"/><path d="M24 14c0-4 4-5 6-8" stroke="#3b3324" stroke-width="2" fill="none" stroke-linecap="round"/><circle cx="31" cy="6" r="3" fill="#ffb43d"/><circle cx="15" cy="12" r="2.4" fill="#ff6a5a"/></svg>`,
  `<svg viewBox="0 0 40 40" aria-hidden="true"><ellipse cx="20" cy="22" rx="15" ry="10" fill="#f7f8fb"/><ellipse cx="20" cy="22" rx="15" ry="10" fill="none" stroke="#5cc8ff" stroke-width="2"/><path d="M11 19q9-6 18 0" stroke="#d7dbe4" stroke-width="2" fill="none"/></svg>`,
  `<svg viewBox="0 0 40 40" aria-hidden="true"><rect x="13" y="12" width="14" height="22" rx="5" fill="#6b5cff"/><rect x="17" y="6" width="6" height="7" rx="1.5" fill="#dfe3ea"/><path d="M21 15l-4 8h4l-2 7 6-10h-4l2-5z" fill="#ffd23d"/></svg>`,
];
