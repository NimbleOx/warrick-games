/**
 * The pickups as models and icons: a Gold Top (a milk bottle with a gold foil cap), a Runaway Churn
 * (a steel milk churn, rolled on its side), Spilt Milk (a white splat on the road), Bubble Wrap
 * (drawn on the float, in `float3d.ts`) and the milk crate they come out of. Also the little
 * geometry helpers the screen's models share: shapes are painted with vertex colours and merged,
 * so a model is one or two draw calls, not thirty.
 *
 * Three's y is up; the sim's x and y are three's x and z.
 */

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { CHURN, SPILL } from "../shared/sim";

/** Each pickup's colour (index: the item; 0 none): its card in the HUD, its pop when taken. */
export const ITEM_COLORS = ["#9aa0ad", "#f2c230", "#b9c4cf", "#f4f2ea", "#7fd3ff"];

/** An icon for each pickup in the HUD (inline SVG, viewBox 0 0 40 40), drawn to read on a dark HUD. */
export const ITEM_ICONS: string[] = [
  "",
  // Gold Top: a milk bottle with a gold foil cap.
  `<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M15 9h10v5c0 2 4 4 4 9v11a3 3 0 0 1-3 3H14a3 3 0 0 1-3-3V23c0-5 4-7 4-9z" fill="#fbfaf4"/><path d="M11 25h18v4H11z" fill="#e9e4d4"/><rect x="14.5" y="4" width="11" height="6" rx="2" fill="#f2c230"/><path d="M15 6h10" stroke="#fff3b0" stroke-width="1.4"/><path d="M16 17c-1 2-1.5 4-1.5 7" stroke="#ffffff" stroke-width="2" stroke-linecap="round" fill="none" opacity=".9"/></svg>`,
  // Runaway Churn: a steel churn with a lid and handles.
  `<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M14 9h12l1 5 4 5v14a3 3 0 0 1-3 3H12a3 3 0 0 1-3-3V19l4-5z" fill="#c3ccd6"/><path d="M9 21h22v3H9zM9 30h22v2.5H9z" fill="#8995a3"/><rect x="13" y="5" width="14" height="5" rx="2" fill="#e4e9ef"/><path d="M9 19c-4 0-4 6 0 6M31 19c4 0 4 6 0 6" stroke="#8995a3" stroke-width="2" fill="none"/><path d="M14 19v12" stroke="#eef2f6" stroke-width="2" stroke-linecap="round"/></svg>`,
  // Spilt Milk: a white splat with drops.
  `<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M8 24c-3-5 3-9 7-8 1-5 9-6 11-2 4-2 9 2 7 6 4 2 2 8-3 8-1 4-8 5-10 2-4 3-11 1-10-3-3 0-4-2-2-3z" fill="#f7f6f0"/><circle cx="7" cy="14" r="2" fill="#f7f6f0"/><circle cx="33" cy="12" r="1.6" fill="#f7f6f0"/><circle cx="34" cy="33" r="1.3" fill="#f7f6f0"/><ellipse cx="17" cy="21" rx="4" ry="1.6" fill="#ffffff" opacity=".9"/></svg>`,
  // Bubble Wrap: a sheet of bubbles.
  `<svg viewBox="0 0 40 40" aria-hidden="true"><rect x="5" y="7" width="30" height="26" rx="4" fill="#7fd3ff" opacity=".35"/><g fill="#bfe9ff" stroke="#7fd3ff" stroke-width="1.2"><circle cx="12" cy="14" r="4"/><circle cx="21" cy="14" r="4"/><circle cx="30" cy="14" r="3.4"/><circle cx="16" cy="23" r="4"/><circle cx="25" cy="23" r="4"/><circle cx="12" cy="30.5" r="2.6"/><circle cx="21" cy="30.5" r="2.6"/><circle cx="30" cy="30.5" r="2.6"/></g><g fill="#ffffff"><circle cx="10.5" cy="12.5" r="1.1"/><circle cx="19.5" cy="12.5" r="1.1"/><circle cx="14.5" cy="21.5" r="1.1"/><circle cx="23.5" cy="21.5" r="1.1"/></g></svg>`,
];

// ---------------------------------------------------------------------------------------------
// Geometry helpers.

const tmpColor = new THREE.Color();

/** A geometry made non-indexed, with only position, normal and a vertex colour (for merging). */
export function painted(geo: THREE.BufferGeometry, color: string | THREE.Color): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  for (const name of Object.keys(g.attributes)) if (name !== "position" && name !== "normal") g.deleteAttribute(name);
  if (!g.attributes.normal) g.computeVertexNormals();
  const n = g.attributes.position.count;
  const c = typeof color === "string" ? tmpColor.set(color) : tmpColor.copy(color);
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  return g;
}

/** Painted geometries merged into one (they're disposed). */
export function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return g!;
}

/** A shape placed: translated, then turned (Euler, radians), then scaled. */
export function at(
  geo: THREE.BufferGeometry,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = sx,
  sz = sx,
): THREE.BufferGeometry {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(sx, sy, sz),
  );
  return geo.applyMatrix4(m);
}

/** A triangular prism (a pitched roof): `w` along x, `d` deep along z, `h` high, standing on y = 0. */
export function prism(w: number, h: number, d: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-d / 2, 0);
  s.lineTo(d / 2, 0);
  s.lineTo(0, h);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: false });
  g.translate(0, 0, -w / 2);
  g.rotateY(Math.PI / 2);
  return g;
}

// ---------------------------------------------------------------------------------------------
// The milk crate.

let crateTex: THREE.CanvasTexture | null = null;

/** A crate side: plastic with a grid of holes, tinted by the instance's colour. */
function crateTexture(): THREE.CanvasTexture {
  if (crateTex) return crateTex;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = "#4a4a4a";
  for (let r = 0; r < 3; r++) for (let k = 0; k < 4; k++) g.fillRect(6 + k * 14, 14 + r * 15, 9, 10);
  g.fillStyle = "#dcdcdc";
  g.fillRect(0, 0, 64, 7);
  crateTex = new THREE.CanvasTexture(c);
  crateTex.colorSpace = THREE.SRGBColorSpace;
  return crateTex;
}

/** The crate's colours, round the rows. */
export const CRATE_COLORS = ["#e8413c", "#2f7fe0", "#2fa84f", "#f5b52a"];

/** A milk crate, about 26 across and 18 high, standing on y = 0: one geometry (with uvs) and its material. */
export function crateParts(): { geo: THREE.BufferGeometry; mat: THREE.MeshStandardMaterial; tops: THREE.BufferGeometry } {
  const geo = new THREE.BoxGeometry(26, 18, 26).translate(0, 9, 0);
  const mat = new THREE.MeshStandardMaterial({ map: crateTexture(), roughness: 0.55 });
  // The bottles' foil caps peeping over the top: a 2 × 2 of them.
  const parts: THREE.BufferGeometry[] = [];
  for (const x of [-6, 6])
    for (const z of [-6, 6]) {
      parts.push(painted(at(new THREE.CylinderGeometry(4.2, 4.2, 6, 8), x, 18, z), "#fbfaf4"));
      parts.push(painted(at(new THREE.CylinderGeometry(3, 3.6, 2, 8), x, 22, z), "#f2c230"));
    }
  return { geo, mat, tops: merged(parts) };
}

// ---------------------------------------------------------------------------------------------
// The Runaway Churn: lies on its side, its axis across the way it rolls (three's z), centred.

let churnGeo: THREE.BufferGeometry | null = null;
let churnMat: THREE.MeshStandardMaterial | null = null;

export function churnModel(): THREE.Mesh {
  const R = CHURN.radius;
  if (!churnGeo) {
    const steel = "#c6cfd8";
    const band = "#8d99a6";
    const parts = [
      painted(new THREE.CylinderGeometry(R, R, 22, 14), steel),
      painted(at(new THREE.CylinderGeometry(R + 0.8, R + 0.8, 2.4, 14), 0, -6, 0), band),
      painted(at(new THREE.CylinderGeometry(R + 0.8, R + 0.8, 2.4, 14), 0, 8, 0), band),
      painted(at(new THREE.CylinderGeometry(R * 0.55, R, 5, 14), 0, 13.5, 0), steel),
      painted(at(new THREE.CylinderGeometry(R * 0.55, R * 0.55, 4, 12), 0, 18, 0), steel),
      painted(at(new THREE.CylinderGeometry(R * 0.68, R * 0.68, 2, 12), 0, 20.5, 0), "#e6ebf0"),
      painted(at(new THREE.TorusGeometry(3, 0.9, 4, 8), R + 1, 8, 0, 0, Math.PI / 2), band),
      painted(at(new THREE.TorusGeometry(3, 0.9, 4, 8), -R - 1, 8, 0, 0, Math.PI / 2), band),
    ];
    // Stand it on its side: the axis along z, centred on its middle.
    churnGeo = merged(parts)
      .translate(0, -4, 0)
      .rotateX(Math.PI / 2);
    churnMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.25 });
  }
  const m = new THREE.Mesh(churnGeo, churnMat!);
  m.castShadow = true;
  return m;
}

// ---------------------------------------------------------------------------------------------
// Spilt Milk: an irregular white splat, a little glossy. Each puddle has its own shape (from its id).

export interface PuddleModel {
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
}

export function puddleModel(id: number): PuddleModel {
  let s = (id * 2654435761) >>> 0;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const R = SPILL.radius;
  const shape = new THREE.Shape();
  const N = 20;
  const radii: number[] = [];
  for (let i = 0; i < N; i++) radii.push(R * (0.85 + rnd() * 0.55) * (i % 3 === 0 ? 1.15 : 1));
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    const r = radii[i % N];
    if (i === 0) shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else {
      const am = ((i - 0.5) / N) * Math.PI * 2;
      const rm = (radii[i - 1] + r) * 0.5 * 0.92;
      shape.quadraticCurveTo(Math.cos(am) * rm, Math.sin(am) * rm, Math.cos(a) * r, Math.sin(a) * r);
    }
  }
  // A few drops round it.
  const shapes = [shape];
  for (let i = 0; i < 4; i++) {
    const a = rnd() * Math.PI * 2;
    const r = R * (1.6 + rnd() * 0.5);
    const h = new THREE.Shape();
    h.absarc(Math.cos(a) * r, Math.sin(a) * r, 2 + rnd() * 3, 0, Math.PI * 2, false);
    shapes.push(h);
  }
  const geo = new THREE.ShapeGeometry(shapes, 3).rotateX(-Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({
    color: "#fbfbf6",
    roughness: 0.12,
    metalness: 0,
    emissive: "#ffffff",
    emissiveIntensity: 0.22,
    transparent: true,
    opacity: 0.96,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.renderOrder = 1;
  return { mesh, mat };
}
