// Tail Spin's pixel art: a vegetable plot at dusk. Every sprite is an 8 by 8 grid of art pixels,
// one character each ("." is see-through), drawn with fillRect at a whole number of screen pixels
// per art pixel. No image files.

/** Every colour drawn on the canvas, for the stylesheet to match. */
export const PALETTE = {
  // The floor: dark soil in a two-tone check, with specks.
  soil: "#2b2024",
  soilAlt: "#30242a",
  speck: "#3d2f33",
  pit: "#1f171a",
  /** Cast by the hedges onto the soil. */
  shadow: "#1a1215",
  // Hedges (the border wall and the blocks inside).
  hedge: "#1d4a2a",
  hedgeDark: "#11331d",
  hedgeMid: "#2a6838",
  hedgeLight: "#3f8b46",
  hedgeHi: "#78c45f",
  bloom: "#f4d9e8",
  // Food: a berry.
  berry: "#ff2e63",
  berryDark: "#a3113a",
  berryHi: "#ffc6d6",
  leaf: "#72d64c",
  // The Ghost Pepper.
  pepper: "#f4efd6",
  pepperShade: "#bfb58f",
  pepperEdge: "#7c7354",
  stem: "#5cbf4a",
  calyx: "#3a8a34",
  // The Snow Cone.
  snow: "#ffffff",
  ice: "#a8e4ff",
  iceDeep: "#5aaee3",
  cone: "#f0e0b2",
  coneShade: "#c49c62",
  // The Shears.
  blade: "#dde6ee",
  bladeDark: "#64717d",
  handle: "#ff8a3c",
  // Marks on snakes.
  you: "#ffffff",
  shield: "#ffe066",
  frost: "#eaf8ff",
  ghost: "#e6eeff",
  eye: "#fffdf2",
  ink: "#140e10",
} as const;

export type Sprite = { rows: string[]; colors: Record<string, string> };

const BERRY_COLORS = { r: PALETTE.berry, d: PALETTE.berryDark, h: PALETTE.berryHi, g: PALETTE.leaf };

/** Food: two berries, so a patch of them doesn't look stamped. */
export const BERRIES: Sprite[] = [
  {
    rows: [
      "........", //
      "....gg..",
      "...gg...",
      "..rrrr..",
      ".rhrrrr.",
      ".rrrrrd.",
      "..rrdd..",
      "........",
    ],
    colors: BERRY_COLORS,
  },
  {
    rows: [
      "........", //
      "...g....",
      "...gg...",
      "..rrrr..",
      ".rrhrrr.",
      ".rrrrrd.",
      "..rddd..",
      "........",
    ],
    colors: BERRY_COLORS,
  },
];

/** The pickups' icons. */
export const PICKUP_ICONS: Record<"ghost" | "freeze" | "shears", Sprite> = {
  // A pale chilli, curling down to its tip.
  ghost: {
    rows: [
      "......g.", //
      ".....gg.",
      "...ooGGo",
      "..ohhcso",
      ".ohccso.",
      ".occso..",
      "ocsoo...",
      "oo......",
    ],
    colors: {
      c: PALETTE.pepper,
      h: PALETTE.snow,
      s: PALETTE.pepperShade,
      o: PALETTE.pepperEdge,
      g: PALETTE.stem,
      G: PALETTE.calyx,
    },
  },
  // A dome of shaved ice in a paper cone.
  freeze: {
    rows: [
      "..wwii..", //
      ".wwiiib.",
      ".wiiiib.",
      ".bbbbbb.",
      ".ctctct.",
      "..tctc..",
      "...ct...",
      "...t....",
    ],
    colors: { w: PALETTE.snow, i: PALETTE.ice, b: PALETTE.iceDeep, c: PALETTE.cone, t: PALETTE.coneShade },
  },
  // Garden shears, blades up.
  shears: {
    rows: [
      ".s....s.", //
      ".ss..ss.",
      "..ssss..",
      "...pp...",
      "..hpph..",
      "hhh..hhh",
      "h.h..h.h",
      "hhh..hhh",
    ],
    colors: { s: PALETTE.blade, p: PALETTE.bladeDark, h: PALETTE.handle },
  },
};

/** Where each pickup's halo and timer are drawn in. */
export const PICKUP_GLOW = { ghost: PALETTE.pepper, freeze: PALETTE.ice, shears: PALETTE.handle } as const;

/**
 * Hedge tiles: clumps of leaves, each lit from the top left. A cell picks one (and may mirror it),
 * so a run of hedge doesn't repeat. "." is the hedge's base green, "f" a rare pale flower.
 */
export const HEDGE_TILES: string[][] = [
  [
    ".lh..lh.", //
    "mmld.mml",
    "dmm.ddmm",
    "..lh.d..",
    ".mmmlh.d",
    "d.dmmml.",
    "lh.ddmm.",
    "mml..d.d",
  ],
  [
    "h.d.lh..", //
    "ml..mmld",
    "mm.d.dm.",
    "d.lh...l",
    ".mmml.dm",
    ".ddm.lhm",
    "l...mmml",
    "md.d.dm.",
  ],
  [
    ".d.lh.d.", //
    "lh.mml..",
    "mmldmm.l",
    ".dm..d.m",
    "d..lf..d",
    ".lhmml.l",
    ".mmldmhm",
    "d.dm.d..",
  ],
];

export const HEDGE_COLORS: Record<string, string> = {
  d: PALETTE.hedgeDark,
  m: PALETTE.hedgeMid,
  l: PALETTE.hedgeLight,
  h: PALETTE.hedgeHi,
  f: PALETTE.bloom,
};

/** Draw a sprite onto a new canvas at `k` screen pixels per art pixel. */
export function bakeSprite(sprite: Sprite, k: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = 8 * k;
  c.height = 8 * k;
  const g = c.getContext("2d")!;
  sprite.rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const col = sprite.colors[row[x]];
      if (!col) continue;
      g.fillStyle = col;
      g.fillRect(x * k, y * k, k, k);
    }
  });
  return c;
}
