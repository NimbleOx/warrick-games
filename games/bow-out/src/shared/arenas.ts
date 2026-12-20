// The arenas. Each has a layout for two, three and four archers: one platform each, left to right,
// and any blocks (solid, fixed, arrows stick in them; nothing in an arena can be destroyed).

/** A platform: its centre x, the y of its top, and its width. Every platform is PLAT_H thick. */
export interface Plat {
  x: number;
  y: number;
  w: number;
}

/** A fixed block: its left, top, width and height. */
export interface Block {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Layout {
  plats: Plat[];
  blocks: Block[];
}

export interface Arena {
  id: string;
  name: string;
  /** Which look the screen gives it (0–3: its sky and scenery). */
  theme: number;
  layouts: Readonly<Record<2 | 3 | 4, Layout>>;
}

export const PLAT_H = 26;

const p = (x: number, y: number, w: number): Plat => ({ x, y, w });
const b = (x: number, y: number, w: number, h: number): Block => ({ x, y, w, h });

/**
 * Three archers stand in a row, so the one in the middle is nearest to both others and gets shot
 * first. The middle platform has a guard wall at each end to make up for it: the walls stop low
 * shots, and its archer can't be shoved off the edge. Four archers stand at the corners of a
 * rectangle instead (two high outside, two low inside), where everyone has one near neighbour.
 * The README has how often each platform wins.
 */
export const GUARD_W = 14;
export const GUARD_H = 76;
const guard = (pl: Plat, h = GUARD_H): Block[] => [
  b(pl.x - pl.w / 2, pl.y - h, GUARD_W, h),
  b(pl.x + pl.w / 2 - GUARD_W, pl.y - h, GUARD_W, h),
];
/** Three in a row, the middle platform guarded. */
function row(plats: Plat[], blocks: Block[] = []): Layout {
  return { plats, blocks: [...blocks, ...guard(plats[1])] };
}

export const ARENAS: readonly Arena[] = [
  {
    id: "stilts",
    name: "Stilts",
    theme: 0,
    layouts: {
      2: { plats: [p(270, 640, 210), p(1330, 640, 210)], blocks: [] },
      3: row([p(220, 650, 200), p(800, 560, 200), p(1380, 650, 200)]),
      4: { plats: [p(280, 420, 190), p(520, 720, 190), p(1080, 720, 190), p(1320, 420, 190)], blocks: [] },
    },
  },
  {
    id: "top-shelf",
    name: "Top Shelf",
    theme: 1,
    layouts: {
      2: { plats: [p(280, 640, 210), p(1320, 570, 210)], blocks: [] },
      3: row([p(220, 665, 200), p(800, 560, 200), p(1380, 625, 200)]),
      4: { plats: [p(280, 400, 190), p(520, 700, 190), p(1080, 740, 190), p(1320, 440, 190)], blocks: [] },
    },
  },
  {
    id: "lintel",
    name: "The Lintel",
    theme: 2,
    layouts: {
      2: { plats: [p(260, 660, 210), p(1340, 660, 210)], blocks: [b(765, 430, 70, 260)] },
      3: row([p(200, 670, 200), p(800, 570, 200), p(1400, 670, 200)], [b(480, 250, 50, 130), b(1070, 250, 50, 130)]),
      4: {
        plats: [p(280, 420, 190), p(520, 720, 190), p(1080, 720, 190), p(1320, 420, 190)],
        blocks: [b(775, 590, 50, 160)],
      },
    },
  },
  {
    id: "tightrope",
    name: "Tightrope",
    theme: 3,
    layouts: {
      2: { plats: [p(300, 620, 136), p(1300, 620, 136)], blocks: [] },
      3: row([p(240, 650, 136), p(800, 540, 136), p(1360, 650, 136)]),
      4: { plats: [p(340, 400, 136), p(520, 720, 136), p(1080, 720, 136), p(1260, 400, 136)], blocks: [] },
    },
  },
];

/** The layout an arena gives `n` archers (2 for fewer, 4 for more). */
export function layoutFor(arena: number, n: number): Layout {
  const count = Math.min(4, Math.max(2, n)) as 2 | 3 | 4;
  return ARENAS[arena % ARENAS.length].layouts[count];
}
