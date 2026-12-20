// What the game screen shows, worked out without the DOM: where each seat sits relative to you,
// the line that says what the turn wants, which cards you may play and why not, the pass picker,
// and the score sheet. main.ts turns these into markup; test/client covers them.
import { PASS_COUNT, SEATS } from "../shared/constants";
import type { GameState, HandResult, PassDir, PlayerState, TrickPlay } from "../shared/protocol";
import {
  HEARTS,
  QUEEN_OF_SPADES,
  SUIT_NAMES,
  TWO_OF_CLUBS,
  cardPoints,
  passTarget,
  playError,
  suitOf,
  trickPoints,
  trickWinner,
  type PlayContext,
} from "../shared/rules";

// ---------------------------------------------------------------- seats

/** Where a seat is drawn: you at the bottom, then clockwise: left, top, right. */
export type Pos = "bottom" | "left" | "top" | "right";
export const POSITIONS: readonly Pos[] = ["bottom", "left", "top", "right"];

/** The seat the viewer sees the table from: their own, or seat 0 for anyone watching. */
export function viewerSeat(order: readonly string[], me: string): number {
  const i = order.indexOf(me);
  return i < 0 ? 0 : i;
}

/** The four seats as drawn: bottom (the viewer), left (next clockwise), top, right. */
export function seatsAround(order: readonly string[], me: string): string[] {
  const v = viewerSeat(order, me);
  return order.map((_, k) => order[(v + k) % order.length]);
}

/** Where a player is drawn, or null if they don't have a seat. */
export function posOf(order: readonly string[], me: string, id: string): Pos | null {
  const i = order.indexOf(id);
  if (i < 0) return null;
  return POSITIONS[(i - viewerSeat(order, me) + SEATS) % SEATS];
}

/** Has a seat at this game (not watching). */
export function isSeated(s: Pick<GameState, "order" | "players">, me: string): boolean {
  const p = s.players.find((q) => q.id === me);
  return !!p && !p.spectator && s.order.includes(me);
}

// ---------------------------------------------------------------- playing

export function playContext(s: Pick<GameState, "trick" | "tricks" | "heartsBroken">, hand: readonly number[]): PlayContext {
  return {
    hand,
    trick: s.trick.map((t) => t.card),
    firstTrick: s.tricks.length === 0,
    heartsBroken: s.heartsBroken,
  };
}

/** Each card in the hand, and why it can't be played now (null: it can). */
export function cardErrors(ctx: PlayContext): Map<number, string | null> {
  return new Map(ctx.hand.map((c) => [c, playError(ctx, c)]));
}

const suitWord = (suit: number) => SUIT_NAMES[suit];

/** What your turn asks of you, in a few words. */
export function myTurnPrompt(ctx: PlayContext): string {
  const { hand, trick } = ctx;
  if (trick.length === 0) {
    if (ctx.firstTrick && hand.includes(TWO_OF_CLUBS)) return "The two of clubs leads";
    if (!ctx.heartsBroken) {
      if (hand.length > 0 && hand.every((c) => suitOf(c) === HEARTS)) return "Only hearts left: lead one";
      return "Lead anything but hearts";
    }
    return "Lead any card";
  }
  const led = suitOf(trick[0]);
  if (hand.some((c) => suitOf(c) === led)) return `Follow suit: ${suitWord(led)}`;
  if (ctx.firstTrick) {
    if (hand.some((c) => cardPoints(c) === 0)) return `No ${suitWord(led)}: play anything but points`;
    return "Only point cards left: play any";
  }
  return `No ${suitWord(led)}: play any card`;
}

/** The trick on the table, with whose each card is and where it's drawn. */
export interface TrickCardView {
  card: number;
  by: string;
  pos: Pos;
  /** The card taking the trick so far. */
  high: boolean;
}

export function trickView(
  s: Pick<GameState, "order" | "trick">,
  me: string,
  trick: readonly TrickPlay[] = s.trick,
): TrickCardView[] {
  const high = trick.length ? trickWinner(trick.map((t) => t.card)) : -1;
  return trick.map((t, i) => ({ card: t.card, by: t.by, pos: posOf(s.order, me, t.by) ?? "bottom", high: i === high }));
}

/** Who takes the trick on show, and how many points come with it. */
export function trickTaker(trick: readonly TrickPlay[]): { id: string; points: number; queen: boolean } | null {
  if (trick.length < SEATS) return null;
  const cards = trick.map((t) => t.card);
  return { id: trick[trickWinner(cards)].by, points: trickPoints(cards), queen: cards.includes(QUEEN_OF_SPADES) };
}

type Names = (id: string | null | undefined) => string;

/**
 * The line over your hand: what the turn wants from you, or whose turn it is. Plain text (names
 * are as given; the caller escapes nothing, since it's set as text).
 */
export function turnPrompt(s: GameState, me: string, hand: readonly number[] | null, name: Names): string {
  const seated = isSeated(s, me);
  switch (s.phase) {
    case "passing": {
      const dir = s.passDir;
      if (!seated) return `Everyone is choosing three cards to pass ${dir}`;
      const mine = s.players.find((p) => p.id === me);
      if (mine?.passed) {
        const waiting = waitingToPass(s).filter((id) => id !== me);
        return waiting.length ? `Waiting for ${listNames(waiting.map((id) => name(id)))} to pass` : "Passing the cards…";
      }
      const to = passTargetId(s, me);
      return `Pick three cards to pass ${dir} to ${name(to)}`;
    }
    case "playing": {
      const taker = trickTaker(s.trick);
      if (taker) {
        const who = taker.id === me ? "You take" : `${name(taker.id)} takes`;
        const pts = taker.points ? ` (+${taker.points})` : "";
        return `${who} the trick${pts}`;
      }
      if (!s.turnId) return "";
      if (s.turnId === me && seated && hand) return myTurnPrompt(playContext(s, hand));
      const who = name(s.turnId);
      if (s.trick.length === 0) return s.tricks.length === 0 ? `${who} leads the two of clubs` : `${who} leads`;
      return `${who} to play`;
    }
    case "handEnd":
      return `Hand ${s.hand} is over`;
    case "gameover":
      return "Game over";
    default:
      return "";
  }
}

// ---------------------------------------------------------------- passing

/** The player your three cards go to (null in a hold hand, or if you're watching). */
export function passTargetId(s: Pick<GameState, "order" | "passDir">, me: string): string | null {
  const seat = s.order.indexOf(me);
  if (seat < 0 || s.passDir === "hold") return null;
  return s.order[passTarget(seat, s.passDir)] ?? null;
}

/** Seats that haven't handed over their cards yet. */
export function waitingToPass(s: Pick<GameState, "order" | "players">): string[] {
  return s.order.filter((id) => !s.players.find((p) => p.id === id)?.passed);
}

/** Tap a card while choosing a pass: in, or out again. Past three, it says why not. */
export function togglePick(picked: readonly number[], c: number, max = PASS_COUNT): { picked: number[]; error: string | null } {
  if (picked.includes(c)) return { picked: picked.filter((x) => x !== c), error: null };
  if (picked.length >= max) return { picked: [...picked], error: `That's ${max} already: tap one to put it back` };
  return { picked: [...picked, c].sort((a, b) => a - b), error: null };
}

/** The pass button: how many more to pick, or what it does. */
export function passButtonText(count: number, dir: PassDir, to: string): string {
  if (count >= PASS_COUNT) return `Pass ${PASS_COUNT} ${dir} to ${to}`;
  if (count === 0) return `Pick ${PASS_COUNT} cards to pass ${dir}`;
  return `Pick ${PASS_COUNT - count} more`;
}

/** "Passing left", "Hold: no passing". */
export function passDirText(dir: PassDir): string {
  return dir === "hold" ? "Hold hand: no passing" : `Passing ${dir}`;
}

export const PASS_ARROWS: Record<PassDir, string> = { left: "←", right: "→", across: "↑", hold: "·" };

// ---------------------------------------------------------------- hand end and scores

/** Humans here who haven't said they're ready for the next hand. */
export function waitingReady(s: Pick<GameState, "order" | "players">): string[] {
  return s.order.filter((id) => {
    const p = s.players.find((q) => q.id === id);
    return !!p && !p.cpu && p.connected && !p.ready;
  });
}

export interface SheetCell {
  id: string;
  /** Points scored this hand (after any moon). */
  points: number;
  /** Points taken this hand (before the moon). */
  taken: number;
  /** This player shot the moon. */
  moon: boolean;
  /** Their score after this hand. */
  total: number;
}

export interface SheetRow {
  hand: number;
  passDir: PassDir;
  moonId: string | null;
  cells: SheetCell[];
}

/** The score sheet: one row per finished hand, a cell per player (in `ids` order), with running totals. */
export function scoreSheet(results: readonly HandResult[], ids: readonly string[]): SheetRow[] {
  const totals = new Map(ids.map((id) => [id, 0]));
  return results.map((r) => ({
    hand: r.hand,
    passDir: r.passDir,
    moonId: r.moonId,
    cells: ids.map((id) => {
      const points = r.points[id] ?? 0;
      const total = (totals.get(id) ?? 0) + points;
      totals.set(id, total);
      return { id, points, taken: r.taken[id] ?? 0, moon: r.moonId === id, total };
    }),
  }));
}

/** "Ann", "Ann and Bo", "Ann, Bo and Cy". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The seated players, lowest score first, as the final standings show them. */
export function standings(
  s: Pick<GameState, "order" | "players">,
  rank: (a: PlayerState, b: PlayerState) => number,
): PlayerState[] {
  return s.players.filter((p) => !p.spectator && s.order.includes(p.id)).sort(rank);
}
