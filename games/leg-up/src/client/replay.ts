// Recorded solutions (test/solutions/<id>.<2|3|4|solo>.json), played back in the gallery: dev only,
// so the recordings never reach the build. The playing is the tests' own rule (`replay` in
// test/solve/harness.ts), a tick at a time: each character's bits as changes `[world tick, bits]`
// (0 before the first), or for solo the player's `[world tick, bits, mode]` through `soloBits`.
import { INTRO_TICKS, TICK_HZ } from "../shared/constants";
import { buildLevel } from "../shared/level";
import { newWorld, stepWorld } from "../shared/sim";
import { SOLO_START, soloBits, type SoloLast, type SoloMode } from "../shared/solo";
import type { Count, LevelDef, SimEvent, World } from "../shared/types";

export type Who = Count | "solo";
export const WHOS: readonly Who[] = [2, 3, 4, "solo"];

/** A recording, as the tests write it. */
export interface Recording {
  level: string;
  count: Who;
  version: string;
  ticks: number;
  inputs?: [number, number][][];
  player?: [number, number, SoloMode][];
}

/** Every recording file there is, loaded only when asked for (one that's broken breaks only itself). */
const FILES = import.meta.glob("../../test/solutions/*.json", { import: "default" });

const fileOf = (id: string, who: Who) => `../../test/solutions/${id}.${who}.json`;

/** Whether there's a recording for this level and count. */
export function hasRecording(id: string, who: Who): boolean {
  return fileOf(id, who) in FILES;
}

/** Loads a recording: null if there's none, an Error if it can't be read. */
export async function loadRecording(id: string, who: Who): Promise<Recording | null | Error> {
  const load = FILES[fileOf(id, who)];
  if (!load) return null;
  try {
    const rec = (await load()) as Recording;
    if (!rec || (!rec.inputs && !rec.player)) return new Error("it has neither `inputs` nor `player`");
    return rec;
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

/** The same hash as the tests' `levelVersion`: if it differs from the recording's, the level changed since. */
export function levelVersion(def: LevelDef, who: Who): string {
  const l = buildLevel(def, who === "solo" ? 2 : who);
  const text = JSON.stringify({ ...l, name: "", idea: "", signs: [], stars: [] });
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** A recording being played on a world, one tick at a time. */
export class Replay {
  readonly def: LevelDef;
  readonly rec: Recording;
  world!: World;
  /** Solo: the mode the player is in now. */
  mode: SoloMode = "first";
  private cursor: number[] = [];
  private bits: number[] = [];
  private pc = 0;
  private key = 0;
  private solo: SoloLast = SOLO_START;

  constructor(def: LevelDef, rec: Recording) {
    this.def = def;
    this.rec = rec;
    this.reset();
  }

  /** Back to the start. */
  reset(): void {
    const count: Count = this.rec.count === "solo" ? 2 : this.rec.count;
    this.world = newWorld(buildLevel(this.def, count));
    this.cursor = this.world.chars.map(() => 0);
    this.bits = this.world.chars.map(() => 0);
    this.pc = 0;
    this.key = 0;
    this.mode = "first";
    this.solo = SOLO_START;
  }

  /** The world tick after which the tests give up on it: ten seconds past the recording's end. */
  get until(): number {
    return INTRO_TICKS + this.rec.ticks + 10 * TICK_HZ;
  }

  /** Finished, or given up on. */
  get over(): boolean {
    return this.world.done !== null || this.world.tick >= this.until;
  }

  /** The input each character had on the last step. */
  get held(): readonly number[] {
    return this.rec.player ? this.solo.bits : this.bits;
  }

  /** One tick; returns its events (none once it's over). */
  step(): SimEvent[] {
    if (this.over) return [];
    const w = this.world;
    const t = w.tick;
    const rec = this.rec;
    if (rec.player) {
      while (this.pc < rec.player.length && rec.player[this.pc][0] <= t) {
        const [, key, mode] = rec.player[this.pc++];
        this.key = key;
        this.mode = mode;
      }
      this.solo = soloBits(this.mode, this.key, this.solo);
      stepWorld(w, this.solo.bits);
    } else {
      rec.inputs!.forEach((list, slot) => {
        while (this.cursor[slot] < list.length && list[this.cursor[slot]][0] <= t) this.bits[slot] = list[this.cursor[slot]++][1];
      });
      stepWorld(w, this.bits);
    }
    const events = w.events.slice();
    w.events.length = 0;
    return events;
  }
}
