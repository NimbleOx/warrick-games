// The map is a grid of square cells. A cell is addressed by its row-major index, y * w + x, with
// y counting down from the top. Each cell is sea or land, and each land cell has an owner: a
// nation's slot (0–7) or NONE.

/** Server simulation rate. */
export const TICKS_PER_SEC = 10;
export const TICK_MS = 1000 / TICKS_PER_SEC;

/** Most nations on a map: players and CPU nations together. */
export const MAX_NATIONS = 8;
/** A cell's owner when nobody holds it (unclaimed land, and all sea). Also "unclaimed land" as an attack's target. */
export const NONE = 255;

/** How long everyone has to pick a starting spot, in ticks. */
export const PICK_TICKS = 15 * TICKS_PER_SEC;
/** Once every nation has a spot, the match starts this many ticks later (time to change your mind). */
export const PICK_SETTLE_TICKS = 3 * TICKS_PER_SEC;
/** Hold this share of the land to win at once. */
export const WIN_SHARE = 0.7;

/** Every this many ticks a frame carries a checksum of the owner grid, so clients can spot drift. */
export const CHECKSUM_EVERY = 50;
/** The room saves the match this often (in ticks), so a restart loses a few seconds, not the match. */
export const SAVE_EVERY = 50;
/** The server answers each socket's requests for a fresh snapshot at most this often, in ms. */
export const RESYNC_MS = 1000;

/** The smallest and largest share of your people one order can send. */
export const MIN_SEND = 0.05;
export const MAX_SEND = 1;

/**
 * Every number the rules run on. People are counted as fractions inside the simulation and shown
 * rounded down. "Per second" numbers are divided by TICKS_PER_SEC each tick.
 */
export const TUNE = {
  // ---- starting out
  /** A starting patch is every land cell within this many cells of the spot. */
  startRadius: 2.6,
  startPop: 60,
  /** Starting spots are at least this many cells apart. */
  spawnGap: 12,
  /** A landmass smaller than this (in cells) can't be started on. */
  minSpawnRegion: 40,

  // ---- people
  /** The most people a nation can hold: capBase + capPerCell for each cell + city.cap for each city. */
  capBase: 120,
  capPerCell: 6,
  /** People gained per second: (growBase + growPerCell × (cells + city.growCells × cities)) × (1 − people / cap). */
  growBase: 1.5,
  growPerCell: 0.045,
  /** Over the cap (after losing land), this share of the excess goes each tick. */
  overCapDecay: 0.004,

  // ---- taking land
  /** What an unclaimed cell costs the attack, in people. */
  neutralCost: 1,
  /** Hills cost this many times more to take, whoever holds them. */
  hillMult: 2,
  /** A rival's cell costs enemyBase + their people per cell × defK; they lose their people per cell × defLoss. */
  enemyBase: 1,
  defK: 1.25,
  defLoss: 1,
  /**
   * Each tick, each cell on an attack's front is taken with chance speed × (0.4 + 0.3 × how many
   * of its four neighbours the attacker holds), if the attack can pay for it.
   */
  neutralSpeed: 0.28,
  enemySpeed: 0.16,

  // ---- buildings
  /** A building costs cost + step for each one of its kind the nation already has. */
  city: { cost: 150, step: 100, cap: 350, growCells: 30 },
  fort: { cost: 100, step: 50 },
  port: { cost: 120, step: 60 },
  /** A fort makes its owner's cells within this many cells cost fortMult times more to take. */
  fortRadius: 5.5,
  fortMult: 2.5,
  /** Buildings are at least this many cells apart. */
  buildGap: 3,

  // ---- boats
  /** Cells of sea a boat crosses per tick. */
  boatSpeed: 0.8,
  /** Boats one nation can have at sea at once. */
  maxBoats: 3,
  /** The fewest people a boat carries. */
  minBoat: 10,
  /** A boat lands on the nearest reachable coast within this many cells of where it was aimed. */
  landReach: 8,

  // ---- truces
  /** An offer stands this long (ticks). */
  offerTicks: 20 * TICKS_PER_SEC,
  /** From breaking a truce to it being over (ticks): the warning the other side gets. */
  breakTicks: 10 * TICKS_PER_SEC,
  /** After an offer is turned down or runs out, the same nation can't be asked again for this long (ticks). */
  reofferTicks: 15 * TICKS_PER_SEC,
} as const;

/** Land Grab's nation colours: eight that stand apart on a map of sand and sea. */
export const PLAYER_COLORS = [
  "#f0625d", // coral
  "#5aa9f5", // sky
  "#6fcf73", // leaf
  "#f4c84a", // sunflower
  "#f58ac4", // pink
  "#2fc4b2", // teal
  "#f2933b", // amber
  "#a78bfa", // violet
] as const;

/** Names for the CPU nations that fill the empty seats. */
export const NATION_NAMES = ["Tarn", "Mirefold", "Ashvale", "Quillmark", "Dunmere", "Saltreach", "Brindle", "Hollowick"] as const;
