/**
 * What happened, in plain words: each shot's verdict (what went in, every foul and why, groups
 * being given out, who's up next) and the end of a rack. "You" wherever it's this player.
 */

import { esc } from "@warrick/kit/client/dom";
import type { GameState, LastShot } from "../shared/protocol";
import { groupFor } from "../shared/rules";
import { EIGHT, groupOf, otherSide, type Group, type Side } from "../shared/types";

export interface Words {
  kind: "foul" | "good" | "plain" | "end";
  big: string;
  small: string;
}

/** A player's name (escaped), or "you". */
export function nameOf(s: GameState, id: string | null | undefined, me: string, cap = true): string {
  if (id && id === me) return cap ? "You" : "you";
  return esc(s.players.find((p) => p.id === id)?.name ?? "Someone");
}

/** A side's players: "Ana", "Ana &amp; Ben", "You", "You &amp; Ben". */
export function sideName(s: GameState, side: Side, me: string): string {
  const ids = s.sides[side];
  if (!ids.length) return side === 0 ? "Side 1" : "Side 2";
  const mine = ids.indexOf(me);
  const order = mine > 0 ? [me, ...ids.filter((id) => id !== me)] : ids;
  return order.map((id) => nameOf(s, id, me)).join(" &amp; ");
}

/** Whether a side's name takes a plural verb ("Ana &amp; Ben win", "You win"). */
function plural(s: GameState, side: Side, me: string): boolean {
  return s.sides[side].length > 1 || s.sides[side][0] === me;
}

export function sideOf(s: GameState, id: string | null | undefined): Side | null {
  if (!id) return null;
  if (s.sides[0].includes(id)) return 0;
  if (s.sides[1].includes(id)) return 1;
  return null;
}

/** "the 3", "the 3 and the 11", "the 3, the 5 and the 11". */
export function ballList(ids: number[]): string {
  const names = ids.map((id) => `the ${id}`);
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** What a side's next shot looks like: "Ana's shot", "Your shot", "Ana has ball in hand". */
function nextUp(s: GameState, me: string): string {
  const id = s.shooterId;
  if (!id || !s.rack) return "";
  const n = nameOf(s, id, me);
  if (s.rack.ballInHand) return id === me ? "You have ball in hand." : `${n} has ball in hand.`;
  return id === me ? "Your shot." : `${n}'s shot.`;
}

/** Why a shot was a foul, for the shooter. */
function foulReason(s: GameState, last: LastShot, firstHit: number | null, me: string): string {
  const v = last.verdict;
  const who = nameOf(s, last.by, me);
  const you = last.by === me;
  switch (v.foul) {
    case "scratch":
      return "the cue ball went in";
    case "noHit":
      return "the cue ball didn't touch a ball";
    case "noRail":
      return "nothing went in and no ball reached a cushion after the hit";
    case "timeout":
      return "the shot clock ran out";
    case "wrongBall": {
      const hit = firstHit === null ? "the wrong ball" : `the ${firstHit}`;
      const group = s.rack ? groupFor(s.rack, v.side) : null;
      const theirs = group ? (last.from.some((b, id) => b.on && groupOf(id) === group) ? group : null) : null;
      if (firstHit === EIGHT && !group) return `${who} hit the 8 first, and it can't be hit first while the table is open`;
      if (group && !theirs) return `${who} hit ${hit} first, but ${you ? "you were" : "they were"} on the 8`;
      if (group) return `${who} hit ${hit} first, but ${you ? "you're" : `${who}'s`} on ${group}`;
      return `${who} hit ${hit} first`;
    }
    default:
      return "a foul";
  }
}

/** The words for a shot (or a shot clock running out), once it has played out on screen. */
export function shotWords(s: GameState, last: LastShot, firstHit: number | null, me: string): Words {
  const v = last.verdict;
  const who = nameOf(s, last.by, me);
  const you = last.by === me;

  if (v.winner !== null) return endWords(s, me, last, firstHit);

  if (!last.shot) {
    return {
      kind: "foul",
      big: you ? "Your shot clock ran out" : `${who}'s shot clock ran out`,
      small: nextUp(s, me),
    };
  }

  const potted = v.potted;
  if (v.foul) {
    const down = potted.length ? ` ${cap(ballList(potted))} ${potted.length > 1 ? "stay" : "stays"} down.` : "";
    return { kind: "foul", big: `Foul: ${foulReason(s, last, firstHit, me)}`, small: `${nextUp(s, me)}${down}`.trim() };
  }

  const respot = v.respotted ? " The 8 dropped, so it goes back on its spot." : "";
  if (v.wasBreak) {
    if (!potted.length && !v.respotted) return { kind: "plain", big: `${who} broke. Nothing went in.`, small: nextUp(s, me) };
    const what = potted.length ? `potted ${ballList(potted)}` : "dropped the 8";
    return {
      kind: "good",
      big: `${who} broke and ${what}`,
      small: `${respot.trim()} ${v.keepsTurn ? (you ? "You shoot again." : `${who} shoots again.`) : nextUp(s, me)}`.trim(),
    };
  }

  if (v.assigned) {
    const side = v.side;
    const mine = sideOf(s, me);
    const other = otherSide(side);
    let groups: string;
    if (mine === side)
      groups = `You're ${v.assigned}. ${sideName(s, other, me)} ${plural(s, other, me) ? "have" : "has"} ${otherGroupOf(v.assigned)}.`;
    else if (mine === other)
      groups = `${sideName(s, side, me)} ${plural(s, side, me) ? "take" : "takes"} ${v.assigned}, so you have ${otherGroupOf(v.assigned)}.`;
    else groups = `${sideName(s, side, me)} ${plural(s, side, me) ? "take" : "takes"} ${v.assigned}.`;
    return {
      kind: "good",
      big: `${who} potted ${ballList(potted)}`,
      small: `${groups} ${you ? "Shoot again." : `${who} shoots again.`}`,
    };
  }

  if (potted.length) {
    return {
      kind: v.keepsTurn ? "good" : "plain",
      big: `${who} potted ${ballList(potted)}`,
      small: v.keepsTurn ? (you ? "You shoot again." : `${who} shoots again.`) : nextUp(s, me),
    };
  }
  return { kind: "plain", big: "Nothing went in", small: nextUp(s, me) };
}

const otherGroupOf = (g: Group): Group => (g === "solids" ? "stripes" : "solids");

function cap(t: string): string {
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** The end of the rack: who won, and why. */
export function endWords(s: GameState, me: string, last: LastShot | null = s.last, firstHit: number | null = null): Words {
  const rack = s.rack;
  const winner = rack?.winner ?? last?.verdict.winner ?? null;
  const reason = rack?.reason ?? last?.verdict.reason ?? null;
  if (winner === null) return { kind: "end", big: "The rack is over", small: "" };
  const loser = otherSide(winner);
  const won = `${sideName(s, winner, me)} ${plural(s, winner, me) ? "win" : "wins"}!`;
  const shooter = last ? nameOf(s, last.by, me) : sideName(s, loser, me);
  let why = "";
  switch (reason) {
    case "eight":
      why = `${shooter} potted the 8.`;
      break;
    case "eightEarly":
      why = `${shooter} potted the 8 too early.`;
      break;
    case "eightFoul": {
      const f = last?.verdict.foul;
      why =
        f === "scratch"
          ? `${shooter} potted the 8, but the cue ball went in too.`
          : f === "wrongBall"
            ? `${shooter} potted the 8 off a foul: ${firstHit === null ? "the wrong ball" : `the ${firstHit}`} was hit first.`
            : `${shooter} potted the 8 on a foul.`;
      break;
    }
    case "forfeit":
      // The players who left are no longer on their side, so it usually has no names left.
      why = s.sides[loser].length
        ? `${sideName(s, loser, me)} left the game.`
        : sideOf(s, me) === null
          ? `Side ${loser + 1} left the game.`
          : s.settings.mode === "2v2"
            ? "Your opponents left the game."
            : "Your opponent left the game.";
      break;
  }
  return { kind: "end", big: won, small: why };
}

/** A side's group as the HUD says it. */
export function groupLabel(s: GameState, side: Side): string {
  const g = s.rack ? groupFor(s.rack, side) : null;
  if (!s.rack) return "";
  if (s.rack.breaking) return s.rack.turn === side ? "To break" : "";
  if (!g) return "Open table";
  return cap(g);
}
