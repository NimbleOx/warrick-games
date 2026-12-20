/**
 * Leg Up's sounds, all synthesized on the kit's audio core: small, soft and round, like wooden
 * toys in a treehouse. Soft sine and triangle tones, with a little filtered noise for feet and
 * thuds. One function per sound, and `playEvents` to turn the sim's events into them.
 *
 * Your own character's sounds play a little louder than your teammates', and the same sound never
 * stacks up within a few milliseconds (four characters landing at once is one soft bump).
 */

import { noiseBurst, tone } from "@warrick/kit/client/audio";
import type { SimEvent } from "../shared/types";
import {
  EV_BACK,
  EV_BUMP,
  EV_CHECKPOINT,
  EV_DONE,
  EV_GRAB,
  EV_HOME,
  EV_JUMP,
  EV_LAND,
  EV_LET_GO,
  EV_MOVER,
  EV_OUT,
  EV_PLATE,
} from "../shared/sim";

/** When each sound last played (performance.now), so a burst of the same one plays once. */
const lastAt = new Map<string, number>();

/** True if `key` may play now: not within `gapMs` of the last time it did. */
function fresh(key: string, gapMs = 45): boolean {
  const now = performance.now();
  const last = lastAt.get(key) ?? -Infinity;
  if (now - last < gapMs) return false;
  lastAt.set(key, now);
  return true;
}

/** Louder for your own character (1), softer for a teammate's. */
const gain = (mine: boolean): number => (mine ? 1 : 0.55);

/** A hop up: a quick rising boop. */
export function jump(mine = true): void {
  if (!fresh(`jump${mine}`)) return;
  const g = gain(mine);
  tone(330, 0.13, 0.07 * g, "sine", 620);
  tone(660, 0.08, 0.02 * g, "triangle", 900);
}

/** Feet back down: a soft pat, fuller for a hard landing (`speed` in units a second). */
export function land(speed = 300, mine = true): void {
  if (!fresh(`land${mine}`, 70)) return;
  const hard = Math.min(1, Math.max(0, (speed - 250) / 600));
  const g = gain(mine);
  noiseBurst(0.07 + hard * 0.05, 380 + hard * 200, (0.05 + hard * 0.06) * g);
  if (hard > 0.3) tone(120, 0.12, 0.06 * hard * g, "sine", 70);
}

/** Hands take hold: a little two-note clasp. */
export function grab(mine = true): void {
  if (!fresh("grab")) return;
  const g = gain(mine);
  tone(440, 0.06, 0.06 * g, "triangle", 520);
  tone(587, 0.08, 0.05 * g, "triangle", 587, 0.04);
}

/** Hands open: the clasp backwards, softer. */
export function letGo(mine = true): void {
  if (!fresh("letGo")) return;
  const g = gain(mine);
  tone(520, 0.07, 0.04 * g, "triangle", 400);
}

/** Something (or someone) thrown: a whoosh and a rising swoop. */
export function toss(mine = true): void {
  if (!fresh("throw", 80)) return;
  const g = gain(mine);
  noiseBurst(0.22, 1800, 0.06 * g, "bandpass");
  tone(260, 0.22, 0.06 * g, "sine", 780);
}

/** A plate pressed down: a low wooden clunk and a click. */
export function plateDown(): void {
  if (!fresh("plateDown", 60)) return;
  tone(180, 0.14, 0.09, "triangle", 120);
  tone(880, 0.05, 0.03, "square", 880, 0.02);
}

/** A plate back up: the click, then a light spring. */
export function plateUp(): void {
  if (!fresh("plateUp", 60)) return;
  tone(700, 0.04, 0.025, "square", 700);
  tone(160, 0.14, 0.05, "triangle", 240, 0.02);
}

/** A door, lift or bridge sets off: a low rising hum. */
export function moverStart(): void {
  if (!fresh("moverStart", 120)) return;
  tone(98, 0.35, 0.05, "triangle", 147);
  noiseBurst(0.3, 300, 0.025);
}

/** It reaches an end: a soft wooden thunk. */
export function moverStop(): void {
  if (!fresh("moverStop", 120)) return;
  tone(110, 0.16, 0.07, "sine", 80);
  noiseBurst(0.08, 600, 0.04);
}

/** A character fell out, touched a hazard or was squashed: a gentle falling slide (nobody loses). */
export function out(mine = true): void {
  if (!fresh(`out${mine}`, 120)) return;
  const g = gain(mine);
  tone(523, 0.32, 0.06 * g, "sine", 262);
  tone(392, 0.28, 0.035 * g, "triangle", 196, 0.06);
}

/** Back at the checkpoint: a soft pop in. */
export function back(mine = true): void {
  if (!fresh(`back${mine}`, 120)) return;
  const g = gain(mine);
  tone(392, 0.1, 0.05 * g, "sine", 784);
  tone(784, 0.12, 0.03 * g, "sine", 784, 0.06);
}

/** A new checkpoint reached: a bright little chime. */
export function checkpoint(mine = true): void {
  if (!fresh("checkpoint", 150)) return;
  const g = gain(mine);
  tone(784, 0.18, 0.05 * g, "sine");
  tone(1175, 0.24, 0.04 * g, "sine", 1175, 0.08);
}

/** Someone walked into the exit (`inside`), or back out of it. */
export function home(inside = true, mine = true): void {
  if (!fresh(`home${inside}`, 90)) return;
  const g = gain(mine);
  if (inside) {
    tone(659, 0.14, 0.06 * g, "triangle");
    tone(988, 0.2, 0.05 * g, "triangle", 988, 0.07);
  } else tone(587, 0.14, 0.035 * g, "triangle", 440);
}

/** Everyone's home: the level is done. A warm little fanfare. */
export function done(): void {
  if (!fresh("done", 500)) return;
  [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.3, 0.07, "triangle", f, i * 0.09));
  tone(262, 0.6, 0.05, "sine", 262, 0.27);
}

/** The `n`th star (1 to 3) appearing on the cleared card: each a step higher. */
export function star(n: number): void {
  const f = [784, 988, 1175][Math.max(0, Math.min(2, n - 1))];
  tone(f, 0.22, 0.07, "sine", f * 1.01);
  tone(f * 2, 0.3, 0.025, "sine", f * 2, 0.03);
}

/** "Over here!": two quick bright blips. */
export function ping(mine = false): void {
  if (!fresh("ping", 150)) return;
  const g = mine ? 1 : 0.8;
  tone(1046, 0.08, 0.06 * g, "sine");
  tone(1318, 0.12, 0.06 * g, "sine", 1318, 0.09);
}

/** The level starts again: a soft rewind swoop down and back up. */
export function restart(): void {
  if (!fresh("restart", 400)) return;
  tone(660, 0.18, 0.05, "triangle", 330);
  tone(330, 0.2, 0.05, "triangle", 660, 0.18);
}

/** A box knocking into something hard: a dull wooden knock, by how hard (`speed`). */
export function bump(speed = 300): void {
  if (!fresh("bump", 80)) return;
  const k = Math.min(1, speed / 700);
  tone(140 + k * 40, 0.1, 0.03 + k * 0.05, "sine", 90);
  noiseBurst(0.06, 700, 0.02 + k * 0.04, "bandpass");
}

/**
 * The sounds for a batch of the sim's events (a frame's, or a predicted step's). `mine` says
 * which slots this screen plays (they're louder); without it, every slot counts as yours.
 */
export function playEvents(events: readonly SimEvent[], mine: (slot: number) => boolean = () => true): void {
  for (const e of events) {
    switch (e[0]) {
      case EV_JUMP:
        jump(mine(e[1]));
        break;
      case EV_LAND:
        land(e[2], mine(e[1]));
        break;
      case EV_GRAB:
        grab(mine(e[1]));
        break;
      case EV_LET_GO:
        if (e[3] === 1) toss(mine(e[1]));
        else letGo(mine(e[1]));
        break;
      case EV_PLATE:
        if (e[2] === 1) plateDown();
        else plateUp();
        break;
      case EV_MOVER:
        if (e[2] === 1) moverStart();
        else moverStop();
        break;
      case EV_OUT:
        out(mine(e[1]));
        break;
      case EV_BACK:
        back(mine(e[1]));
        break;
      case EV_CHECKPOINT:
        checkpoint(mine(e[1]));
        break;
      case EV_HOME:
        home(e[2] === 1, mine(e[1]));
        break;
      case EV_DONE:
        done();
        break;
      case EV_BUMP:
        bump(e[3]);
        break;
    }
  }
}
