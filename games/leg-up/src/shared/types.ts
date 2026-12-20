// Leg Up's data. A level as it's written (`LevelDef`), as a number of characters play it
// (`Level`, from `buildLevel`), and the world it becomes (`World`, from `newWorld`). All of it is
// plain data: numbers, strings, arrays and objects, so a world can be copied, packed into a frame
// and stepped the same in the room, the browser and the tests.
//
// Units are about pixels at 1:1. x runs right and y runs DOWN (screen coordinates), so "up" is
// −y and gravity is +y. Angles are radians, positive clockwise on screen. Rectangles in a level
// are written by their left, top, width and height; bodies in a world by their centre and half
// sizes.

// ---------------------------------------------------------------------------------------------
// A level as it's written.

/** How many characters play a level. One player on their own plays the layout for 2 (see solo.ts). */
export type Count = 2 | 3 | 4;
export const COUNTS: readonly Count[] = [2, 3, 4];

/** When a mover is on: a plate's id, or several. */
export type Cond = string | { all: string[] } | { any: string[] } | { not: string };

export type SolidLook = "ground" | "wood" | "stone";
export type BoxLook = "crate" | "plank" | "block";
export type MoverLook = "door" | "lift" | "bridge";
export type HazardLook = "spikes" | "water";

/**
 * One thing in a level. `counts` keeps it to those player counts (left out: all of them), which
 * is how a level differs for 2, 3 and 4: a third plate, a wider gap, a heavier crate.
 */
export type PartDef = (
  | /** Ground, walls, ledges: never moves. `a` tilts it about its centre, in degrees. */ {
      t: "solid";
      x: number;
      y: number;
      w: number;
      h: number;
      a?: number;
      look?: SolidLook;
    }
  | /**
     * A loose box. `carry` (the default for boxes up to 60 across): one character can lift it
     * over their head, carry it and throw it. Without it, it's gripped where it's grabbed and
     * dragged, and takes two to carry (a long plank). `mass` defaults to its area / 1600 (a
     * character weighs 1).
     */ {
      t: "box";
      id?: string;
      x: number;
      y: number;
      w: number;
      h: number;
      mass?: number;
      carry?: boolean;
      look?: BoxLook;
    }
  | /** A plank pinned at its centre, free to tip up to `tilt` degrees either way (default 22). */ {
      t: "seesaw";
      x: number;
      y: number;
      w: number;
      h: number;
      tilt?: number;
      mass?: number;
    }
  | /**
     * A pressure plate on the ground: `x`, `y` is the left end of its top, level with the ground
     * it sits on. It's down while at least `need` (default 1) characters or boxes rest on it;
     * with `latch` it stays down once pressed.
     */ { t: "plate"; id: string; x: number; y: number; w: number; need?: number; latch?: boolean }
  | /**
     * A door, lift or bridge: a solid slab that slides from where it's written to `dx`, `dy`
     * away while `when` holds, and back when it doesn't, at `speed` units a second (default 120).
     */ {
      t: "mover";
      x: number;
      y: number;
      w: number;
      h: number;
      dx: number;
      dy: number;
      when: Cond;
      speed?: number;
      look?: MoverLook;
    }
  | /** A flag: `x`, `y` is the ground under it. A character that touches it comes back here. */ {
      t: "checkpoint";
      x: number;
      y: number;
    }
  | /** The way out. The level is done once every character is inside it at the same time. */ {
      t: "exit";
      x: number;
      y: number;
      w: number;
      h: number;
    }
  | /** Touching it sends a character back to its checkpoint (so does falling out of the level). */ {
      t: "hazard";
      x: number;
      y: number;
      w: number;
      h: number;
      look?: HazardLook;
    }
  | /**
     * Ties characters together, each pair never more than `len` apart (centre to centre).
     * `pairs` are slots; left out, each character is tied to the next (0–1, 1–2, 2–3).
     */ { t: "rope"; len: number; pairs?: [number, number][] }
  | /** Words painted on the backdrop: a hint. `x`, `y` is the middle of the text. */ {
      t: "sign";
      x: number;
      y: number;
      text: string;
    }
) & { counts?: Count[] };

export interface LevelDef {
  /** Never changes once the level is out: best times are kept by it. */
  id: string;
  name: string;
  /** One line: the idea this level teaches, shown under its name. */
  idea: string;
  w: number;
  h: number;
  /** The ground where the characters start: checkpoint 0. */
  spawn: { x: number; y: number };
  parts: PartDef[];
  /** Seconds for three stars and for two, by player count. Finishing at all is one star. */
  stars: Record<Count, [number, number]>;
}

// ---------------------------------------------------------------------------------------------
// A level as a number of characters play it.

export interface Pt {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Solid extends Rect {
  /** Radians, about its centre. */
  a: number;
  look: SolidLook;
}

export interface BoxDef extends Rect {
  id: string;
  mass: number;
  carry: boolean;
  look: BoxLook;
  /** A seesaw: pinned to the world at its centre, tipping at most `tilt` radians. */
  pivot: boolean;
  tilt: number;
}

export interface PlateDef {
  id: string;
  x: number;
  y: number;
  w: number;
  need: number;
  latch: boolean;
}

export interface MoverDef extends Rect {
  dx: number;
  dy: number;
  when: Cond;
  /** Units a second. */
  speed: number;
  look: MoverLook;
}

export interface RopeDef {
  a: number;
  b: number;
  len: number;
}

export interface Level {
  id: string;
  name: string;
  idea: string;
  count: Count;
  w: number;
  h: number;
  solids: Solid[];
  /** Loose boxes and seesaws: `world.boxes[i]` is `boxes[i]`. */
  boxes: BoxDef[];
  plates: PlateDef[];
  movers: MoverDef[];
  /** The ground under each: 0 is the spawn. */
  checkpoints: Pt[];
  exit: Rect;
  hazards: (Rect & { look: HazardLook })[];
  ropes: RopeDef[];
  signs: { x: number; y: number; text: string }[];
  /** Play ticks for three stars and for two. */
  stars: [number, number];
}

// ---------------------------------------------------------------------------------------------
// The world: a level being played.

/** A box in the physics: every solid thing is one. */
export interface Body {
  /** Centre. */
  x: number;
  y: number;
  /** Angle, radians. */
  a: number;
  vx: number;
  vy: number;
  /** Spin, radians a second. */
  w: number;
  /** Half width and half height. */
  hw: number;
  hh: number;
  /** One over its mass, and one over its moment of inertia. 0: nothing can move it, or turn it. */
  im: number;
  ii: number;
  /** Friction (0 to 1 and a bit) and bounce (0 to 1). */
  fr: number;
  re: number;
  /**
   * Set on characters only (the sim sets them every step; nothing else need). `grip`: the
   * friction of its feet on a floor (on a wall or a ceiling it has none). `run`: the speed it
   * drives its feet at, relative to what it stands on (the physics' friction does the running).
   */
  grip?: number;
  run?: number;
}

/** What a character's hands hold (`Char.hk`). */
export const H_NONE = 0;
/** A box: over their head if it's one they can carry, else gripped at `hx`, `hy` on it. `hi` is the box. */
export const H_BOX = 1;
/** A teammate, carried over their head. `hi` is the teammate's slot. */
export const H_CHAR = 2;
/** The lip of a ledge, hanging from it. `hx`, `hy` is the lip, in the world. */
export const H_LEDGE = 3;
/** A teammate, hanging from them. `hi` is the teammate's slot; `hx`, `hy` the grip, on them. */
export const H_HANG = 4;

export interface Char extends Body {
  slot: number;
  /** Which way they face: −1 left, 1 right. */
  face: number;
  /** The input in effect on the last step, and the one before (a press is a bit in `bits` and not in `prev`). */
  bits: number;
  prev: number;
  /** Ticks since their feet were last on something. 0: standing. */
  air: number;
  /** What the hands hold (`H_*`), which one, and where the grip is. */
  hk: number;
  hi: number;
  hx: number;
  hy: number;
  /** The slot of the teammate carrying them over their head, or −1. */
  by: number;
  /** The last checkpoint they touched (0: the spawn). */
  cp: number;
  /** Ticks until they're back at their checkpoint. 0: here. */
  dead: number;
  /** Inside the exit. */
  home: boolean;
  // The sim's own, carried by packState (left out, they count as their defaults).
  /** Ticks since jump was last pressed (a jump pressed just before landing counts). Default 99. */
  jb?: number;
  /** 1 while a jump is rising with the button still held (it goes higher). */
  jp?: number;
  /** Ticks it has been squeezed into something fixed (squashed after a few). */
  sq?: number;
  /** The physics body (see `bodyOf` in sim.ts) it passes through until they're apart: what it just let go of. −1: none. */
  gi?: number;
  /** Ticks left of putting down what it carries (down held as it let go). 0: not putting down. */
  pt?: number;
  /** Ticks before it can catch a ledge or a teammate again (after a drop or a climb). */
  gc?: number;
  /** The physics body it stands on, −1 for none. */
  on?: number;
}

export interface Box extends Body {
  /** `level.boxes[def]`. */
  def: number;
  /** Ticks until it's back where the level has it, after falling out or being squashed. 0 or left out: here. */
  dead?: number;
  /** Ticks it has been squeezed into something fixed. */
  sq?: number;
}

export interface Mover extends Body {
  /** How far along: 0 as written, 1 at its `dx`, `dy`. */
  p: number;
}

export interface PlateState {
  /** Down (or latched down). */
  on: boolean;
  /** How many characters and boxes rest on it now. */
  load: number;
}

/** Something that happened on a step: its kind (`EV_*` in sim.ts) and that kind's numbers. */
export type SimEvent = number[];

/**
 * A level being played. Everything that changes is here, so `packState` and `unpackState`
 * (sim.ts) can carry it in a frame. The sim may keep more of its own (its solver's memory), as
 * long as a world unpacked from a frame steps on sensibly without it.
 */
export interface World {
  level: Level;
  /** Steps taken. The level's clock is `tick − INTRO_TICKS`, and nobody moves before that. */
  tick: number;
  /** By slot. */
  chars: Char[];
  boxes: Box[];
  movers: Mover[];
  plates: PlateState[];
  /** The tick on which everyone was home, or null. Nothing moves from then on. */
  done: number | null;
  /** What happened, oldest first. Whoever steps the world reads them and empties the list. */
  events: SimEvent[];
}
