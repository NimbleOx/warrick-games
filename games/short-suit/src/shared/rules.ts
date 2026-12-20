// The rules of Short Suit as pure functions: the deck, passing, which cards may be played and
// why not, who takes a trick, and scoring. The server, the client and the CPUs all use these.
//
// A card is a number 0–51: suit * 13 + rank. Suits are clubs 0, diamonds 1, spades 2, hearts 3.
// Ranks run 0 (the two) to 12 (the ace). Sorting the numbers sorts a hand by suit, then rank.
import { shuffle, type Rng } from "@warrick/kit/shared/rng";
import { HAND_SIZE, PASS_COUNT, SEATS } from "./constants";

export const CLUBS = 0;
export const DIAMONDS = 1;
export const SPADES = 2;
export const HEARTS = 3;

export const TWO_OF_CLUBS = 0;
export const QUEEN_OF_SPADES = SPADES * 13 + 10;
/** Points in a hand: thirteen hearts and the queen of spades. */
export const HAND_POINTS = 26;
export const QUEEN_POINTS = 13;

export const SUIT_NAMES = ["clubs", "diamonds", "spades", "hearts"] as const;
export const SUIT_SYMBOLS = ["♣", "♦", "♠", "♥"] as const;
export const RANK_LABELS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"] as const;
const RANK_NAMES = ["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "jack", "queen", "king", "ace"];

export function card(suit: number, rank: number): number {
  return suit * 13 + rank;
}

export function suitOf(c: number): number {
  return Math.floor(c / 13);
}

export function rankOf(c: number): number {
  return c % 13;
}

export function isCard(c: unknown): c is number {
  return typeof c === "number" && Number.isInteger(c) && c >= 0 && c < 52;
}

/** "Q♠" */
export function cardLabel(c: number): string {
  return RANK_LABELS[rankOf(c)] + SUIT_SYMBOLS[suitOf(c)];
}

/** "queen of spades" */
export function cardName(c: number): string {
  return `${RANK_NAMES[rankOf(c)]} of ${SUIT_NAMES[suitOf(c)]}`;
}

/** Each heart is 1, the queen of spades 13, everything else nothing. */
export function cardPoints(c: number): number {
  if (c === QUEEN_OF_SPADES) return QUEEN_POINTS;
  return suitOf(c) === HEARTS ? 1 : 0;
}

export function sortHand(cards: readonly number[]): number[] {
  return [...cards].sort((a, b) => a - b);
}

/** Four sorted hands of thirteen, by seat. */
export function deal(rng: Rng): number[][] {
  const deck = shuffle(
    rng,
    Array.from({ length: 52 }, (_, i) => i),
  );
  return Array.from({ length: SEATS }, (_, seat) => sortHand(deck.slice(seat * HAND_SIZE, (seat + 1) * HAND_SIZE)));
}

// ---------------------------------------------------------------- passing

export type PassDir = "left" | "right" | "across" | "hold";
const PASS_CYCLE: PassDir[] = ["left", "right", "across", "hold"];

/** Hand 1 passes left, 2 right, 3 across, 4 holds, then round again. */
export function passDirection(hand: number): PassDir {
  return PASS_CYCLE[(((hand - 1) % 4) + 4) % 4];
}

/** The seat that gets `seat`'s cards. Seats run clockwise, and left is the next seat clockwise. */
export function passTarget(seat: number, dir: PassDir): number {
  const step = dir === "left" ? 1 : dir === "across" ? 2 : dir === "right" ? 3 : 0;
  return (seat + step) % SEATS;
}

/** The seat whose cards `seat` gets. */
export function passSource(seat: number, dir: PassDir): number {
  const step = dir === "left" ? 3 : dir === "across" ? 2 : dir === "right" ? 1 : 0;
  return (seat + step) % SEATS;
}

/** Why these can't be passed from this hand, or null if they can. */
export function passError(hand: readonly number[], cards: unknown): string | null {
  if (!Array.isArray(cards) || cards.length !== PASS_COUNT) return `Pick ${PASS_COUNT} cards to pass`;
  if (new Set(cards).size !== PASS_COUNT) return `Pick ${PASS_COUNT} different cards`;
  if (!cards.every((c) => isCard(c) && hand.includes(c))) return "You can only pass cards from your hand";
  return null;
}

/** Every seat's hand after the passes change hands (sorted), and what each seat was passed. */
export function exchange(
  hands: readonly (readonly number[])[],
  passes: readonly (readonly number[])[],
  dir: PassDir,
): { hands: number[][]; received: number[][] } {
  if (dir === "hold") return { hands: hands.map(sortHand), received: hands.map(() => []) };
  const received = hands.map((_, seat) => sortHand(passes[passSource(seat, dir)]));
  const next = hands.map((hand, seat) => sortHand([...hand.filter((c) => !passes[seat].includes(c)), ...received[seat]]));
  return { hands: next, received };
}

// ---------------------------------------------------------------- playing

/** What decides whether a card may be played. */
export interface PlayContext {
  /** The player's cards. */
  hand: readonly number[];
  /** The cards on the table in this trick so far, in the order played. Empty: the player leads. */
  trick: readonly number[];
  /** This is the hand's first trick. */
  firstTrick: boolean;
  /** A heart has been played this hand. */
  heartsBroken: boolean;
}

/**
 * Why this card can't be played now, in words for the player, or null if it can.
 *
 * - The two of clubs leads the first trick.
 * - Follow the suit led if you hold any of it.
 * - No point cards (hearts, the queen of spades) on the first trick, unless that's all you hold.
 * - No leading a heart until one has been played, unless hearts are all you hold.
 */
export function playError(ctx: PlayContext, c: number): string | null {
  const { hand, trick } = ctx;
  if (!hand.includes(c)) return "That card isn't in your hand";
  if (trick.length === 0) {
    if (ctx.firstTrick && hand.includes(TWO_OF_CLUBS))
      return c === TWO_OF_CLUBS ? null : "The two of clubs leads the first trick";
    if (suitOf(c) === HEARTS && !ctx.heartsBroken && hand.some((h) => suitOf(h) !== HEARTS))
      return "Hearts can't be led until one has been played";
    return null;
  }
  const led = suitOf(trick[0]);
  if (suitOf(c) !== led && hand.some((h) => suitOf(h) === led))
    return `You must follow suit: play a ${SUIT_NAMES[led].slice(0, -1)}`;
  if (ctx.firstTrick && cardPoints(c) > 0 && hand.some((h) => cardPoints(h) === 0)) return "No point cards on the first trick";
  return null;
}

export function legalPlays(ctx: PlayContext): number[] {
  return ctx.hand.filter((c) => playError(ctx, c) === null);
}

/** The index in the trick of the card that takes it: the highest of the suit led. */
export function trickWinner(trick: readonly number[]): number {
  let best = 0;
  for (let i = 1; i < trick.length; i++) {
    if (suitOf(trick[i]) === suitOf(trick[0]) && trick[i] > trick[best]) best = i;
  }
  return best;
}

export function trickPoints(trick: readonly number[]): number {
  return trick.reduce((n, c) => n + cardPoints(c), 0);
}

// ---------------------------------------------------------------- scoring

/**
 * A hand's scores from the points each seat took. Whoever takes all 26 shoots the moon: they
 * score nothing and everyone else scores 26.
 */
export function scoreHand(taken: readonly number[]): { points: number[]; moon: number | null } {
  const moon = taken.findIndex((t) => t === HAND_POINTS);
  if (moon < 0) return { points: [...taken], moon: null };
  return { points: taken.map((_, seat) => (seat === moon ? 0 : HAND_POINTS)), moon };
}

/** The game ends after the hand in which someone reaches the target. */
export function gameOver(scores: readonly number[], target: number): boolean {
  return scores.some((s) => s >= target);
}

/** Places by score, lowest first: 1 for the lowest, and equal scores share a place (1, 2, 2, 4). */
export function places(scores: readonly number[]): number[] {
  return scores.map((s) => 1 + scores.filter((o) => o < s).length);
}
