/**
 * The look of a stage, picked by its index so every stage (and every stage still to come) gets one
 * without being named: sky, light, the driving surface, the earth's layers and the scenery.
 */

export type Tree = "round" | "pine" | "cactus" | "palm";
export type Ridge = "hills" | "peaks" | "mesas" | "dunes";

export interface Theme {
  name: string;
  /** Sky, top to horizon. */
  skyTop: string;
  skyLow: string;
  /** Haze over the distance (matches the horizon). */
  fog: string;
  sun: string;
  sunStrength: number;
  hemiSky: string;
  hemiGround: string;
  /** The driving lane, its ruts, the verges either side and the lip at the front. */
  lane: string;
  rut: string;
  verge: string;
  vergeBack: string;
  lip: string;
  /** The earth in the cut face, top layer first. */
  strata: string[];
  /** Distant ridge and the nearer hills behind the track. */
  far: string;
  farRidge: Ridge;
  mid: string;
  midRidge: Ridge;
  tree: Tree;
  leaf: string;
  leaf2: string;
  trunk: string;
  rock: string;
  /** Low things in front of the cut face, nearest the camera. */
  front: string;
  dust: string;
  cloud: string;
  /** Movers: the plank's top and sides, and the metal. */
  wood: string;
  metal: string;
}

export const THEMES: Theme[] = [
  {
    name: "meadow",
    skyTop: "#5fb4ec",
    skyLow: "#fbe7c6",
    fog: "#e9e5d0",
    sun: "#fff3dc",
    sunStrength: 2.4,
    hemiSky: "#cfe8ff",
    hemiGround: "#6d8a4e",
    lane: "#e4c48c",
    rut: "#cfa96f",
    verge: "#79c25f",
    vergeBack: "#5fae52",
    lip: "#8fd06a",
    strata: ["#5b3b25", "#a5744a", "#8e5f3b", "#74492d", "#583624"],
    far: "#9db6d6",
    farRidge: "hills",
    mid: "#6aa86e",
    midRidge: "hills",
    tree: "round",
    leaf: "#3f9a52",
    leaf2: "#5cb85a",
    trunk: "#7a5236",
    rock: "#a8a29a",
    front: "#3b7a3e",
    dust: "#e8d3a8",
    cloud: "#ffffff",
    wood: "#d79a52",
    metal: "#58657a",
  },
  {
    name: "canyon",
    skyTop: "#f08a5d",
    skyLow: "#ffe0a8",
    fog: "#f6c997",
    sun: "#ffe2b8",
    sunStrength: 2.6,
    hemiSky: "#ffd7b0",
    hemiGround: "#9a5a3a",
    lane: "#e8b27f",
    rut: "#d39963",
    verge: "#c98455",
    vergeBack: "#b8734a",
    lip: "#d9935e",
    strata: ["#7a3d26", "#c4704a", "#ad5c3b", "#d08a5c", "#8c4a30"],
    far: "#d99b82",
    farRidge: "mesas",
    mid: "#b9694c",
    midRidge: "mesas",
    tree: "cactus",
    leaf: "#4f8f56",
    leaf2: "#6aa863",
    trunk: "#4f8f56",
    rock: "#b06a4c",
    front: "#7c3e28",
    dust: "#f0c79a",
    cloud: "#fff1e2",
    wood: "#b9824e",
    metal: "#5a4c58",
  },
  {
    name: "alpine",
    skyTop: "#3d5ea8",
    skyLow: "#f6c2b0",
    fog: "#d9c7cc",
    sun: "#ffe7d6",
    sunStrength: 2.2,
    hemiSky: "#c4d2ff",
    hemiGround: "#4d6b62",
    lane: "#ddd6c8",
    rut: "#c4bba9",
    verge: "#6fb28e",
    vergeBack: "#559a78",
    lip: "#86c39f",
    strata: ["#3d3a3c", "#8a8790", "#76727c", "#9b98a1", "#5e5a64"],
    far: "#a9b4d8",
    farRidge: "peaks",
    mid: "#5b8a83",
    midRidge: "peaks",
    tree: "pine",
    leaf: "#2f6f5a",
    leaf2: "#3f8a6c",
    trunk: "#5c4636",
    rock: "#9098a6",
    front: "#284f47",
    dust: "#ece8de",
    cloud: "#fff4f0",
    wood: "#c98b5a",
    metal: "#4a5470",
  },
  {
    name: "seaside",
    skyTop: "#33b2e6",
    skyLow: "#e6fbff",
    fog: "#d5f1f6",
    sun: "#fffbea",
    sunStrength: 2.5,
    hemiSky: "#d9f6ff",
    hemiGround: "#b59a62",
    lane: "#f2dca2",
    rut: "#e0c483",
    verge: "#9ccf62",
    vergeBack: "#86bd55",
    lip: "#b4dd74",
    strata: ["#6e5232", "#e9cf94", "#dcb878", "#c99e62", "#a98049"],
    far: "#7fcbe0",
    farRidge: "dunes",
    mid: "#8fc37a",
    midRidge: "dunes",
    tree: "palm",
    leaf: "#3fa267",
    leaf2: "#5cbc6e",
    trunk: "#a67b4f",
    rock: "#c9b9a0",
    front: "#4d8a4a",
    dust: "#f6e5b9",
    cloud: "#ffffff",
    wood: "#e0a35c",
    metal: "#3f6b86",
  },
];

export function themeFor(index: number): Theme {
  return THEMES[((index % THEMES.length) + THEMES.length) % THEMES.length];
}
