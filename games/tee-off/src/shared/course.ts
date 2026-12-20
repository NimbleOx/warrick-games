import { buildHole, circle, poly, rect, type Hole, type HoleDef } from "./hole";

/**
 * The course: its holes in order, as data. Compiled holes are cached, so every world on a hole
 * shares one `Hole`. See CLAUDE.md ("The course") for what each hole is about and the rules a
 * hole keeps to (`test/course.test.ts` enforces them).
 */
export interface Course {
  id: string;
  name: string;
  holes: readonly HoleDef[];
}

/** Puttering Park: nine holes, gentlest first, a third at each difficulty. */
const HOLES: HoleDef[] = [
  // 1. Putting: a long narrow lane with a post standing on the line, so the first putt goes past
  // it, and a bunker behind the cup to catch one that's too strong.
  {
    id: "opening-line",
    name: "Opening Line",
    par: 2,
    strokeLimit: 6,
    seconds: 60,
    difficulty: 1,
    tee: [140, 370],
    cup: [850, 370],
    green: [
      [
        [70, 310],
        [130, 290],
        [1070, 290],
        [1130, 310],
        [1130, 430],
        [1070, 450],
        [130, 450],
        [70, 430],
      ],
    ],
    blocks: [circle(785, 370, 24)],
    features: [{ kind: "sand", shape: poly([905, 300], [985, 300], [1010, 370], [985, 440], [905, 440], [890, 370]) }],
  },
  // 2. Banking: an L of narrow arms whose outer corner is cut at 45°, so a putt along the bottom
  // turns up it.
  {
    id: "bank-holiday",
    name: "Bank Holiday",
    par: 2,
    strokeLimit: 6,
    seconds: 60,
    difficulty: 1,
    tee: [140, 575],
    cup: [690, 135],
    green: [
      [
        [60, 500],
        [760, 500],
        [760, 200],
        [620, 200],
        [620, 70],
        [910, 70],
        [910, 560],
        [820, 650],
        [60, 650],
      ],
    ],
  },
  // 3. Slopes: an S. A ridge across the bottom lane (up, then down), a rise up the bend that rolls
  // a soft putt back, and the cup at the end of the top lane with a bunker behind it.
  {
    id: "over-the-hill",
    name: "Over the Hill",
    par: 3,
    strokeLimit: 7,
    seconds: 75,
    difficulty: 1,
    tee: [140, 530],
    cup: [470, 190],
    green: [
      [
        [60, 480],
        [100, 450],
        [980, 450],
        [980, 270],
        [360, 270],
        [360, 150],
        [400, 110],
        [1100, 110],
        [1140, 150],
        [1140, 570],
        [1100, 610],
        [100, 610],
        [60, 580],
      ],
    ],
    features: [
      { kind: "slope", shape: rect(380, 450, 150, 160), dir: 180, strength: 260 },
      { kind: "slope", shape: rect(530, 450, 150, 160), dir: 0, strength: 260 },
      { kind: "slope", shape: rect(980, 290, 160, 150), dir: 90, strength: 220 },
      { kind: "sand", shape: poly([365, 155], [400, 115], [420, 115], [420, 265], [365, 265]) },
    ],
  },
  // 4. Water: a pond fills the middle with a narrow causeway straight across it, and narrow lanes
  // round it. The cup is on the far bank between two bunkers, with more water just past it.
  {
    id: "walk-the-plank",
    name: "Walk the Plank",
    par: 3,
    strokeLimit: 7,
    seconds: 75,
    difficulty: 2,
    tee: [150, 170],
    cup: [950, 360],
    green: [
      [
        [60, 100],
        [100, 60],
        [1100, 60],
        [1140, 100],
        [1140, 620],
        [1100, 660],
        [100, 660],
        [60, 620],
      ],
    ],
    features: [
      { kind: "water", shape: poly([300, 230], [340, 190], [780, 190], [820, 230], [820, 325], [300, 325]) },
      { kind: "water", shape: poly([300, 395], [820, 395], [820, 490], [780, 530], [340, 530], [300, 490]) },
      { kind: "water", shape: poly([1050, 240], [1140, 240], [1140, 480], [1050, 480], [1030, 360]) },
      { kind: "sand", shape: poly([880, 250], [1020, 250], [1030, 305], [880, 310]) },
      { kind: "sand", shape: poly([880, 410], [1030, 415], [1020, 470], [880, 470]) },
    ],
  },
  // 5. Bumpers and a tunnel: a narrow U. Bumpers stand on the line in the bottom arm, in the bend
  // and in front of the cup; a tunnel through the divider skips the bend.
  {
    id: "bumper-crop",
    name: "Bumper Crop",
    par: 3,
    strokeLimit: 7,
    seconds: 75,
    difficulty: 2,
    tee: [150, 565],
    cup: [150, 155],
    green: [
      [
        [60, 80],
        [1020, 80],
        [1140, 170],
        [1140, 550],
        [1020, 640],
        [60, 640],
        [60, 490],
        [960, 490],
        [960, 230],
        [60, 230],
      ],
    ],
    features: [
      { kind: "bumper", at: [1040, 360] },
      { kind: "bumper", at: [300, 155] },
      { kind: "bumper", at: [462, 528] },
      { kind: "bumper", at: [578, 528] },
      { kind: "tunnel", in: [520, 515], out: [880, 195], dir: 180 },
    ],
  },
  // 6. A boost pad and a slider: the fairway splits round a long block, the top lane a boost pad
  // between bunkers, the bottom lane a sliding gate. The cup is in a pocket of low rails at the
  // far end, open to the left.
  {
    id: "fast-lane",
    name: "Fast Lane",
    par: 3,
    strokeLimit: 7,
    seconds: 75,
    difficulty: 2,
    tee: [150, 360],
    cup: [1060, 360],
    green: [
      [
        [60, 140],
        [240, 80],
        [960, 80],
        [1140, 140],
        [1140, 580],
        [960, 640],
        [240, 640],
        [60, 580],
      ],
    ],
    walls: [
      {
        points: [
          [610, 490],
          [610, 525],
        ],
        width: 16,
        tall: true,
      },
      {
        points: [
          [610, 605],
          [610, 640],
        ],
        width: 16,
        tall: true,
      },
      {
        points: [
          [990, 320],
          [1105, 320],
          [1105, 400],
          [990, 400],
        ],
      },
    ],
    blocks: [rect(320, 230, 580, 260)],
    features: [
      { kind: "boost", shape: rect(380, 130, 360, 50), dir: 0, strength: 1200 },
      { kind: "sand", shape: rect(380, 86, 360, 40) },
      { kind: "sand", shape: rect(380, 185, 360, 40) },
      { kind: "slider", from: [610, 515], to: [610, 615], length: 50, angle: 90, period: 3 },
    ],
  },
  // 7. The jump: a lower corridor cut by a channel of water. Jump it and turn up to the cup, or go
  // the long way round over dry ground. A bunker waits at the corridor's end.
  {
    id: "mind-the-gap",
    name: "Mind the Gap",
    par: 3,
    strokeLimit: 7,
    seconds: 90,
    difficulty: 3,
    tee: [140, 570],
    cup: [1070, 320],
    green: [
      [
        [60, 110],
        [100, 70],
        [1100, 70],
        [1140, 110],
        [1140, 610],
        [1100, 650],
        [100, 650],
        [60, 610],
      ],
    ],
    blocks: [rect(210, 200, 790, 270)],
    features: [
      { kind: "water", shape: rect(530, 470, 140, 190) },
      { kind: "ramp", at: [360, 560], dir: 0, length: 90, width: 100 },
      { kind: "sand", shape: poly([1010, 560], [1135, 560], [1135, 605], [1095, 645], [1010, 645]) },
    ],
  },
  // 8. An island: the cup is on a green of its own across the water, a turning bar in front of it.
  // Round the corner to the ramp and jump, or find the tunnel whose mouth another bar guards.
  {
    id: "castaway",
    name: "Castaway",
    par: 3,
    strokeLimit: 7,
    seconds: 90,
    difficulty: 3,
    tee: [140, 570],
    cup: [1060, 520],
    green: [
      [
        [60, 500],
        [480, 500],
        [480, 120],
        [520, 80],
        [640, 80],
        [680, 120],
        [680, 600],
        [640, 640],
        [60, 640],
      ],
      [
        [820, 160],
        [1100, 140],
        [1140, 180],
        [1140, 580],
        [1100, 610],
        [820, 590],
      ],
    ],
    features: [
      { kind: "water", shape: rect(690, 60, 125, 600) },
      { kind: "ramp", at: [610, 230], dir: 0, length: 90, width: 100 },
      { kind: "tunnel", in: [530, 130], out: [880, 200], dir: 90 },
      { kind: "spinner", at: [980, 420], reach: 75, period: -3 },
    ],
  },
  // 9. Spinners: a ring round a long block, the tee and the cup either side of it. Left, past a
  // swinging gate; or right, past a turning cross. The cup sits on a crown in the top lane.
  {
    id: "long-way-round",
    name: "Long Way Round",
    par: 4,
    strokeLimit: 8,
    seconds: 90,
    difficulty: 3,
    tee: [600, 600],
    cup: [600, 118],
    green: [
      [
        [60, 60],
        [1140, 60],
        [1140, 660],
        [60, 660],
      ],
    ],
    blocks: [rect(230, 175, 740, 355)],
    features: [
      { kind: "spinner", at: [72, 360], reach: 140, arms: 1, angle: 0, swing: 100, period: 2.6 },
      { kind: "spinner", at: [1055, 360], reach: 70, arms: 4, period: 3.2 },
      { kind: "slope", shape: rect(230, 530, 370, 130), dir: 180, strength: 100 },
      { kind: "slope", shape: rect(600, 530, 370, 130), dir: 0, strength: 100 },
      { kind: "slope", shape: rect(300, 60, 290, 115), dir: 180, strength: 120 },
      { kind: "slope", shape: rect(610, 60, 290, 115), dir: 0, strength: 120 },
      { kind: "sand", shape: rect(80, 75, 120, 80) },
      { kind: "sand", shape: rect(1000, 75, 120, 80) },
    ],
  },
];

export const COURSE: Course = { id: "puttering-park", name: "Puttering Park", holes: HOLES };

const cache = new Map<HoleDef, Hole>();

/** The course's hole `i`, compiled (cached). */
export function holeAt(i: number, course: Course = COURSE): Hole {
  const def = course.holes[i];
  if (!def) throw new Error(`No hole ${i}`);
  let h = cache.get(def);
  if (!h) {
    h = buildHole(def, i);
    cache.set(def, h);
  }
  return h;
}

/** The hole with this id, compiled (cached); undefined if there's none. */
export function holeById(id: string, course: Course = COURSE): Hole | undefined {
  const i = course.holes.findIndex((h) => h.id === id);
  return i < 0 ? undefined : holeAt(i, course);
}
