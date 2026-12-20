// Solo: one player on their own plays the layout for 2 and moves its two characters (slots 0 and
// 1), one at a time or both together. This module is the rule that turns the player's input bits
// into the two characters' bits, as a pure function. The screen uses it to make its inputs, and
// the solo recordings (test/solutions/*.solo.json) are replayed through it, so a solo recording is
// by construction something one player could do.
//
// The rule, tick by tick:
//
// - The character being played gets the player's bits. In "both", each gets the player's bits.
// - The other one keeps `IN_GRAB` if it had it on the last tick, and nothing else: it stands where
//   it is and goes on holding whatever it held.
// - Grab is latched across a swap. When a character is taken up (swapped to, or brought into
//   "both"), its grab stays exactly as it was (held if it was holding, off if not), and the
//   player's grab key has no say over it until the key is next pressed down. From that press on,
//   the character's grab follows the key again, so it lets go when the key is released.
//
// So swapping to a character that holds a crate never drops the crate, whether or not the player
// happens to hold the grab key, and the player lets go of it the way they let go of anything:
// press grab and release it. Swapping to a character that holds nothing, with the grab key still
// down from the other one, doesn't make it grab whatever is in front of it either: it grabs on
// the next press. Leaving a character never changes its grab.
//
// To do that the function needs a little more than the two characters' bits on the last tick: the
// player's own bits on the last tick (to see a press), the mode on the last tick (to see a swap),
// and which characters' grabs are latched. That is `SoloLast`; `soloBits` returns the next one,
// whose `bits` are the two characters' input for this tick.
import { IN_GRAB } from "./constants";

/** Which character the player is moving: the first (slot 0), the second (slot 1), or both together. */
export type SoloMode = "first" | "second" | "both";

/** What `soloBits` carries from one tick to the next. */
export interface SoloLast {
  /** The mode on the last tick. */
  mode: SoloMode;
  /** The player's own input bits on the last tick. */
  key: number;
  /** Each character's input bits on the last tick (for this tick, once returned by `soloBits`). */
  bits: [number, number];
  /** Each character's grab is latched: held as it was, not following the grab key, until the key is pressed. */
  latch: [boolean, boolean];
}

/** Before the first tick: playing the first character, nothing pressed. */
export const SOLO_START: SoloLast = { mode: "first", key: 0, bits: [0, 0], latch: [false, false] };

/** Whether the player is moving character `slot` (0 or 1) in this mode. */
export const plays = (mode: SoloMode, slot: number): boolean => mode === "both" || (slot === 0) === (mode === "first");

/**
 * The two characters' input for this tick, from the mode and the player's bits on this tick and
 * what was so on the last (see the rule at the top of this file). Pure: the same arguments give
 * the same answer, and `last` isn't changed.
 */
export function soloBits(mode: SoloMode, bits: number, last: SoloLast): SoloLast {
  const pressed = (bits & IN_GRAB) !== 0 && (last.key & IN_GRAB) === 0;
  const out: [number, number] = [0, 0];
  const latch: [boolean, boolean] = [false, false];
  for (let slot = 0; slot < 2; slot++) {
    const had = last.bits[slot] & IN_GRAB;
    if (!plays(mode, slot)) {
      // Left standing: it keeps its grab, and nothing else.
      out[slot] = had;
      latch[slot] = true;
      continue;
    }
    // Just taken up: its grab is latched as it was. A latched grab lets the key take over when
    // the key is pressed down; until then it stays as it was.
    const taken = !plays(last.mode, slot);
    const latched = (taken || last.latch[slot]) && !pressed;
    latch[slot] = latched;
    out[slot] = latched ? (bits & ~IN_GRAB) | had : bits;
  }
  return { mode, key: bits, bits: out, latch };
}

/** Swap: from one character to the other. From "both", to the one that wasn't `was` (see `toggleBoth`). */
export function swap(mode: SoloMode, was: "first" | "second" = "first"): "first" | "second" {
  if (mode === "both") return was === "first" ? "second" : "first";
  return mode === "first" ? "second" : "first";
}

/**
 * Both: into "both" from a single character, and out of it again. Leaving "both" goes back to the
 * character that was being played before it (`was`), so the player's hands go back to the one
 * their eyes were on; the screen keeps `was` as the last single mode.
 */
export function toggleBoth(mode: SoloMode, was: "first" | "second" = "first"): SoloMode {
  return mode === "both" ? was : "both";
}
