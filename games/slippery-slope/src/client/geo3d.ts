/**
 * Little geometry helpers the screen's models share: shapes painted with vertex colours and merged,
 * so a model is one draw call, not thirty; instanced meshes from a list of transforms; canvas
 * textures. Three's y is up; the sim's x and y are three's x and z.
 */

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

const tmpColor = new THREE.Color();

export const col = (c: string): THREE.Color => new THREE.Color(c);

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

/** A shape placed: turned (Euler, radians) and scaled about its origin, then moved. */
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

/** A transform: moved, turned about y, scaled. */
export const m4 = (x: number, y: number, z: number, ry = 0, sx = 1, sy = sx, sz = sx): THREE.Matrix4 =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry),
    new THREE.Vector3(sx, sy, sz),
  );

export interface Item {
  m: THREE.Matrix4;
  c?: THREE.Color;
}

/** One instanced mesh from a geometry and the transforms (and colours) of its copies. */
export function instanced(geo: THREE.BufferGeometry, mat: THREE.Material, items: Item[], shadow = true): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
  mesh.count = items.length;
  items.forEach((it, i) => {
    mesh.setMatrixAt(i, it.m);
    if (it.c) mesh.setColorAt(i, it.c);
  });
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  mesh.computeBoundingBox();
  return mesh;
}

export function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** A gable roof: a triangular prism, ridge along x, `w` long, `h` high, `d` deep, base at y 0. */
export function prism(w: number, h: number, d: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-d / 2, 0);
  s.lineTo(d / 2, 0);
  s.lineTo(0, h);
  s.closePath();
  return new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: false }).translate(0, 0, -w / 2).rotateY(Math.PI / 2);
}

/** A pine: a trunk and tiers of branches with snow on them, about 1 wide at the bottom tier and `tall` high, base at y 0. */
export function pineGeometry(
  tall: number,
  trunk: string,
  green: string,
  snow: string,
  tiers = 3,
  seg = 7,
  trunkSeg = 6,
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(painted(new THREE.CylinderGeometry(0.12, 0.17, tall * 0.3, trunkSeg, 1, true).translate(0, tall * 0.15, 0), trunk));
  const g = col(green);
  for (let i = 0; i < tiers; i++) {
    const f = i / tiers;
    const r = 1 - f * 0.62;
    const y0 = tall * (0.14 + f * 0.58);
    const h = tall * (0.42 - f * 0.08);
    const shade = g.clone().multiplyScalar(0.92 + f * 0.16);
    parts.push(painted(new THREE.ConeGeometry(r, h, seg, 1, true).translate(0, y0 + h / 2, 0), shade));
    // Snow on the tier: a short pale cone over its top.
    parts.push(painted(new THREE.ConeGeometry(r * 0.48, h * 0.42, seg, 1, true).translate(0, y0 + h * 0.79 + 0.6, 0), snow));
  }
  return merged(parts);
}
