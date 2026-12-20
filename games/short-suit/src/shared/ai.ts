// The CPU players: pure functions from what one seat may know to a pass or a play.
//
// Three levels:
// - Easy: a beginner. Passes its three highest cards, leads its lowest, ducks under the winning
//   card when it can, dumps the queen or its highest card when void, remembers nothing, and plays
//   a random legal card one time in five.
// - Normal: scores every three-card pass (`passCost`), and plays each card on the points it
//   expects to take in this trick (`expectedTake`) against what a high card is worth getting rid
//   of (`shedValue`). It knows the cards played and who has shown out of a suit, but guesses who
//   holds the rest from counts alone.
// - Hard: Normal, plus seat-by-seat odds (weighted by cards left, voids, and the three cards it
//   passed), moon defence (`moonChance`), points steered onto the game leader, and running the
//   rest of the tricks when every card it holds is a sure winner and it has every point so far.
// The game's CLAUDE.md lists the rules of thumb and the measured strength of each level.
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import type { Rng } from "@warrick/kit/shared/rng";
import { SEATS } from "./constants";
import {
  HAND_POINTS,
  HEARTS,
  QUEEN_OF_SPADES,
  SPADES,
  cardPoints,
  legalPlays,
  rankOf,
  suitOf,
  trickPoints,
  trickWinner,
  type PassDir,
} from "./rules";

/** Everything one seat may know. Seats are numbers 0–3, clockwise. Nothing here is another seat's hidden cards. */
export interface CpuView {
  /** This CPU's seat. */
  seat: number;
  /** Its cards. */
  hand: readonly number[];
  passDir: PassDir;
  /** The three cards it passed this hand (it knows who holds them), or null. */
  passed: readonly number[] | null;
  /** The three cards it was passed this hand, or null. */
  received: readonly number[] | null;
  /** The trick on the table so far, in the order played, and the seat that led it (its own seat when it leads). */
  trick: readonly number[];
  leadSeat: number;
  /** This hand's finished tricks, oldest first: cards in the order played, from `leadSeat`. */
  tricks: readonly { leadSeat: number; cards: readonly number[]; winnerSeat: number }[];
  heartsBroken: boolean;
  /** Points taken so far this hand, by seat. */
  handPoints: readonly number[];
  /** Game scores before this hand, by seat. */
  scores: readonly number[];
  target: number;
}

// ---------------------------------------------------------------- passing

/** The three cards to pass. Always three different cards from `view.hand`. */
export function cpuPass(view: CpuView, level: CpuLevel, rng: Rng): number[] {
  const hand = [...view.hand];
  if (hand.length <= 3) return hand.slice(0, 3);
  if (level === "easy") {
    // The three highest ranks, ties broken at random (the queen of spades counts as a queen).
    const keyed = hand.map((c) => ({ c, k: rankOf(c) + rng() * 0.5 }));
    keyed.sort((a, b) => b.k - a.k);
    return keyed.slice(0, 3).map((x) => x.c);
  }
  // Score every three-card pass by what the ten cards left are like, and keep the best.
  let best: number[] = hand.slice(0, 3);
  let bestCost = Infinity;
  const n = hand.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      for (let k = j + 1; k < n; k++) {
        const keep = hand.filter((_, x) => x !== i && x !== j && x !== k);
        const given = [hand[i], hand[j], hand[k]];
        const cost = passCost(keep, given) + rng() * 0.01;
        if (cost < bestCost) {
          bestCost = cost;
          best = given;
        }
      }
  return best;
}

/**
 * How bad a hand is to play, after passing `given`: a guess at the points it will take.
 * Low spades cover the queen; the ace and king of spades catch her; high hearts and high cards
 * in short suits win tricks late; a void lets the hand dump its trouble.
 */
export function passCost(keep: readonly number[], given: readonly number[]): number {
  const bySuit: number[][] = [[], [], [], []];
  for (const c of keep) bySuit[suitOf(c)].push(rankOf(c));
  let cost = 0;
  // Spades.
  const spades = bySuit[SPADES];
  const hasQ = keep.includes(QUEEN_OF_SPADES);
  const low = spades.filter((r) => r < 10).length;
  const highs = spades.filter((r) => r > 10).length;
  if (hasQ) cost += low >= 4 ? 2 : low === 3 ? 4 : low === 2 ? 8 : low === 1 ? 12 : 15;
  if (hasQ) cost += highs * 1.5;
  else cost += highs * (low >= 4 ? 0.5 : low === 3 ? 2 : low === 2 ? 4 : 5.5);
  // Passing the queen hands her to a known seat: a little risk she comes back on a spade lead.
  if (given.includes(QUEEN_OF_SPADES)) cost += 1;
  // Hearts: the high ones take tricks, and low ones are safe exits.
  const hearts = bySuit[HEARTS];
  const lowHearts = hearts.filter((r) => r <= 4).length;
  for (const r of hearts) if (r >= 7) cost += (r - 6) * (lowHearts >= 2 ? 0.25 : 0.4);
  // Clubs and diamonds: high cards in short suits; voids are worth having.
  for (const s of [0, 1]) {
    const ranks = bySuit[s];
    if (ranks.length === 0) {
      cost -= 3;
      continue;
    }
    const lows = ranks.filter((r) => r <= 4).length;
    const shortness = ranks.length <= 2 ? 1.3 : ranks.length <= 4 ? 1 : 0.7;
    for (const r of ranks) if (r >= 7) cost += (r - 6) * 0.3 * shortness * (lows > 0 ? 0.7 : 1);
  }
  // A spade void with the queen gone is handy too, but a spade void invites her if passed to us.
  if (spades.length === 0 && !hasQ) cost -= 1;
  return cost;
}

// ---------------------------------------------------------------- what a seat knows

/** What a seat can work out from the cards it has seen. */
export interface Knowledge {
  seat: number;
  /** Cards nobody has played that aren't in this seat's hand. */
  unseen: boolean[];
  /** `voids[seat][suit]`: that seat has shown out of the suit. */
  voids: boolean[][];
  /** A card this seat knows another seat holds (it passed it to them), or -1. */
  holder: number[];
  /** Cards left in each seat's hand. */
  left: number[];
  /** How many cards of each suit are unseen. */
  unseenBySuit: number[];
}

export function knowledge(view: CpuView, usePasses: boolean): Knowledge {
  const unseen = Array.from({ length: 52 }, () => true);
  for (const c of view.hand) unseen[c] = false;
  const voids = Array.from({ length: SEATS }, () => [false, false, false, false]);
  const left = Array.from({ length: SEATS }, () => 13 - view.tricks.length);
  let broken = false;
  const see = (leadSeat: number, cards: readonly number[]) => {
    const led = cards.length ? suitOf(cards[0]) : -1;
    // Leading a heart before they're broken means nothing else is left.
    if (led === HEARTS && !broken) voids[leadSeat][0] = voids[leadSeat][1] = voids[leadSeat][2] = true;
    cards.forEach((c, i) => {
      unseen[c] = false;
      if (suitOf(c) !== led) voids[(leadSeat + i) % SEATS][led] = true;
      if (suitOf(c) === HEARTS) broken = true;
    });
  };
  for (const t of view.tricks) see(t.leadSeat, t.cards);
  see(view.leadSeat, view.trick);
  view.trick.forEach((_, i) => left[(view.leadSeat + i) % SEATS]--);
  const holder = Array.from({ length: 52 }, () => -1);
  if (usePasses && view.passed && view.passDir !== "hold") {
    const to = (view.seat + (view.passDir === "left" ? 1 : view.passDir === "across" ? 2 : 3)) % SEATS;
    for (const c of view.passed) if (unseen[c]) holder[c] = to;
  }
  const unseenBySuit = [0, 0, 0, 0];
  for (let c = 0; c < 52; c++) if (unseen[c]) unseenBySuit[suitOf(c)]++;
  return { seat: view.seat, unseen, voids, holder, left, unseenBySuit };
}

/**
 * The chance seat `s` holds unseen card `c`. Known from a pass, impossible after a void,
 * otherwise shared by the other seats that might, weighted by the cards they have left.
 */
export function holds(k: Knowledge, s: number, c: number): number {
  if (!k.unseen[c] || s === k.seat) return 0;
  if (k.holder[c] >= 0) return k.holder[c] === s ? 1 : 0;
  const suit = suitOf(c);
  if (k.voids[s][suit] || k.left[s] <= 0) return 0;
  let total = 0;
  for (let o = 0; o < SEATS; o++) {
    if (o === k.seat || k.voids[o][suit] || k.left[o] <= 0) continue;
    total += k.left[o] - knownCount(k, o);
  }
  const mine = k.left[s] - knownCount(k, s);
  return total > 0 ? Math.max(0, mine) / total : 0;
}

function knownCount(k: Knowledge, s: number): number {
  let n = 0;
  for (let c = 0; c < 52; c++) if (k.unseen[c] && k.holder[c] === s) n++;
  return n;
}

/** The chance seat `s` holds no card of `suit`. */
function voidChance(k: Knowledge, s: number, suit: number): number {
  if (k.voids[s][suit]) return 1;
  let p = 1;
  for (let c = suit * 13; c < suit * 13 + 13; c++) {
    if (!k.unseen[c]) continue;
    if (k.holder[c] === s) return 0;
    p *= 1 - holds(k, s, c);
  }
  return p;
}

// ---------------------------------------------------------------- playing

// Weights, tuned over CPU-only games (see the game's CLAUDE.md for the numbers).
/** Getting rid of a high card while following suit is worth a quarter of its `shedValue`; leading it, a fifth; discarding it, 1.4 times. */
const SHED_FOLLOW = 0.25;
const SHED_LEAD = 0.2;
const SHED_DISCARD = 1.4;
/** Leading a spade under the queen while someone else holds her. */
const FLUSH_BONUS = 1.2;
/** Hard starts defending against a moon once `moonChance` reaches this. */
const MOON_MIN = 0.1;

interface Ctx {
  view: CpuView;
  level: CpuLevel;
  k: Knowledge;
  legal: number[];
  /** Seats still to play after this one in the current trick. */
  after: number[];
  /** A seat that has taken every point so far and might take them all, or -1 (Hard only). */
  moon: number;
  /** The chance it does. */
  moonP: number;
  /** The seat with the best game score (not this one), or -1. */
  leader: number;
}

/** The card to play. Always a legal one (see `legalPlays`). */
export function cpuPlay(view: CpuView, level: CpuLevel, rng: Rng): number {
  const legal = legalPlays({
    hand: view.hand,
    trick: view.trick,
    firstTrick: view.tricks.length === 0,
    heartsBroken: view.heartsBroken,
  });
  if (legal.length === 0) return view.hand[0];
  if (legal.length === 1) return legal[0];
  if (level === "easy") return easyPlay(view, legal, rng);

  const k = knowledge(view, level === "hard");
  const after: number[] = [];
  for (let i = view.trick.length + 1; i < SEATS; i++) after.push((view.leadSeat + i) % SEATS);
  const ctx: Ctx = { view, level, k, legal, after, moon: -1, moonP: 0, leader: -1 };
  if (level === "hard") {
    const m = moonChance(view);
    if (m.p >= MOON_MIN) {
      ctx.moon = m.seat;
      ctx.moonP = m.p;
    }
    ctx.leader = gameLeader(view);
    if (shooting(view, k)) return shootPlay(ctx);
  }
  let best = legal[0];
  let bestCost = Infinity;
  for (const c of legal) {
    const cost = playCost(ctx, c) + rng() * 0.02;
    if (cost < bestCost) {
      bestCost = cost;
      best = c;
    }
  }
  return best;
}

function easyPlay(view: CpuView, legal: number[], rng: Rng): number {
  if (rng() < 0.2) return legal[Math.floor(rng() * legal.length)];
  const byRank = (a: number, b: number) => rankOf(a) - rankOf(b) || a - b;
  const sorted = [...legal].sort(byRank);
  if (view.trick.length === 0) {
    // Lead its lowest card; a coin flip between equal ranks.
    const lowest = sorted.filter((c) => rankOf(c) === rankOf(sorted[0]));
    return lowest[Math.floor(rng() * lowest.length)];
  }
  const led = suitOf(view.trick[0]);
  if (suitOf(legal[0]) === led) {
    const top = view.trick[trickWinner(view.trick)];
    const under = sorted.filter((c) => c < top);
    return under.length ? under[under.length - 1] : sorted[0];
  }
  // Void: the queen if it has her, else its highest card, a heart on equal ranks.
  if (legal.includes(QUEEN_OF_SPADES)) return QUEEN_OF_SPADES;
  return [...legal].sort((a, b) => rankOf(b) - rankOf(a) || suitOf(b) - suitOf(a))[0];
}

/**
 * Hard's moon watch: the chance a seat other than this one takes all 26, when it has taken
 * every point so far. Fitted to CPU games: it climbs with the hearts taken (about 5% at three,
 * 15% at five, 50% or more at eight), a little more with the queen, more with five tricks or
 * fewer left. 0 when two seats have points, or none has.
 */
export function moonChance(view: CpuView): { seat: number; p: number } {
  const total = view.handPoints.reduce((a, b) => a + b, 0);
  if (total === 0 || total >= HAND_POINTS) return { seat: -1, p: 0 };
  const s = view.handPoints.findIndex((p) => p === total);
  if (s < 0 || s === view.seat) return { seat: -1, p: 0 };
  const queen = tookQueen(view, s);
  const hearts = total - (queen ? 13 : 0);
  const left = 13 - view.tricks.length;
  const p = Math.min(0.95, 0.02 * 1.45 ** hearts * (queen ? 1.3 : 1) * (left <= 5 ? 1.6 : 1));
  return { seat: s, p };
}

/** The seat Hard defends against: one whose `moonChance` is at least 10%, or -1. */
export function moonThreat(view: CpuView): number {
  const m = moonChance(view);
  return m.p >= MOON_MIN ? m.seat : -1;
}

function tookQueen(view: CpuView, s: number): boolean {
  return view.tricks.some((t) => t.winnerSeat === s && t.cards.includes(QUEEN_OF_SPADES));
}

/** The seat (not this one) with the lowest score counting this hand so far, if it's ahead of this one. */
function gameLeader(view: CpuView): number {
  const total = (s: number) => view.scores[s] + view.handPoints[s];
  let best = -1;
  for (let s = 0; s < SEATS; s++) {
    if (s === view.seat) continue;
    if (best < 0 || total(s) < total(best)) best = s;
  }
  return best >= 0 && total(best) <= total(view.seat) ? best : -1;
}

/** How much getting rid of a card is worth: a high card held is a trick waiting to be won. */
function shedValue(ctx: Ctx, c: number): number {
  const { k } = ctx;
  const s = suitOf(c);
  const r = rankOf(c);
  if (c === QUEEN_OF_SPADES) return 9;
  // Unseen cards below it: the more there are, the more tricks it can win later.
  let below = 0;
  for (let x = s * 13; x < c; x++) if (k.unseen[x]) below++;
  if (s === SPADES && c > QUEEN_OF_SPADES && k.unseen[QUEEN_OF_SPADES]) return 3 + 0.15 * r;
  if (s === HEARTS) return 0.1 * r + 0.12 * below;
  return 0.05 * r + 0.08 * below;
}

function playCost(ctx: Ctx, c: number): number {
  const { view } = ctx;
  if (view.trick.length === 0) return leadCost(ctx, c);
  const led = suitOf(view.trick[0]);
  if (suitOf(c) !== led) return discardCost(ctx, c);
  return followCost(ctx, c);
}

/**
 * The points this seat expects to take in this trick by playing `c` now, given who is still to
 * play: those who might beat it, those who might be void and dump points on it.
 */
function expectedTake(ctx: Ctx, c: number, onTable: readonly number[]): { pWin: number; points: number } {
  const { k, after, level } = ctx;
  const led = onTable.length ? suitOf(onTable[0]) : suitOf(c);
  const trick = [...onTable, c];
  if (trickWinner(trick) !== trick.length - 1) return { pWin: 0, points: 0 };
  // Normal guesses from counts (each unseen card a third likely with each other seat, voids only
  // once shown); Hard works out, seat by seat, who can hold what.
  const exact = level === "hard";
  // The chance nobody after takes it over: each higher unseen card of the suit might be behind.
  let pHold = 1;
  for (let x = c + 1; x < led * 13 + 13; x++) {
    if (!k.unseen[x]) continue;
    let pAfter = 0;
    for (const s of after) pAfter += exact ? holds(k, s, x) : 1 / 3;
    pHold *= 1 - Math.min(1, pAfter) * (exact ? 0.85 : 0.8);
  }
  if (onTable.length === 0 && after.length === 3) {
    // Leading: the others duck under it when they can, so only higher cards held alone beat it.
    pHold = Math.max(pHold, leadHoldChance(k, c));
  }
  // Points expected on it: what's there, what this card adds, and what the others add.
  let points = trickPoints(trick);
  const qsOut = k.unseen[QUEEN_OF_SPADES];
  for (const s of after) {
    const pv = exact ? voidChance(k, s, led) : k.voids[s][led] ? 1 : 0;
    const pQ = qsOut ? (exact ? holds(k, s, QUEEN_OF_SPADES) : 1 / 3) : 0;
    const heartsOut = k.unseenBySuit[HEARTS] > 0 ? 1 : 0;
    // Void: dump the queen if held, else most likely a heart.
    points += pv * (pQ * 13 + (1 - pQ) * heartsOut * 0.75);
    if (!(pv < 1)) continue;
    if (led === HEARTS) points += (1 - pv) * 1;
    // The queen falls under a higher spade.
    if (led === SPADES && c > QUEEN_OF_SPADES && qsOut) points += (1 - pv) * pQ * 13 * 0.9;
  }
  return { pWin: pHold, points };
}

/** Leading `c`: the chance no other seat is forced (or chooses) to go over it. */
function leadHoldChance(k: Knowledge, c: number): number {
  const s = suitOf(c);
  let higher = 0;
  let lower = 0;
  for (let x = s * 13; x < s * 13 + 13; x++) {
    if (!k.unseen[x]) continue;
    if (x > c) higher++;
    else lower++;
  }
  if (higher === 0) return 1;
  if (lower === 0) return 0;
  const f = lower / (lower + higher);
  return f * f;
}

function followCost(ctx: Ctx, c: number): number {
  const { view, level, moon } = ctx;
  const t = expectedTake(ctx, c, view.trick);
  let cost = t.pWin * t.points;
  // Getting rid of high cards now saves trouble later.
  cost -= shedValue(ctx, c) * (t.pWin > 0.5 ? 0.6 : 1) * SHED_FOLLOW;
  // The queen played under a higher spade lands on someone else.
  if (c === QUEEN_OF_SPADES && t.pWin === 0) cost -= 6;
  if (level === "hard" && moon >= 0) cost += moonFollowAdjust(ctx, c, t.pWin, t.points);
  if (level === "hard" && moon < 0) cost += leaderAdjust(ctx, c, t.pWin);
  return cost;
}

function discardCost(ctx: Ctx, c: number): number {
  const { view, level, moon } = ctx;
  const pts = cardPoints(c);
  const s = suitOf(c);
  // Dump the queen first, then the spades that catch her, then high hearts, then high cards
  // from short suits (to make a void).
  let cost = -shedValue(ctx, c) * SHED_DISCARD;
  if (c === QUEEN_OF_SPADES) cost -= 20;
  else if (pts > 0) cost -= 1.5;
  let mine = 0;
  for (const x of view.hand) if (suitOf(x) === s) mine++;
  if (s !== HEARTS && mine <= 2) cost -= (3 - mine) * 0.4;
  if (level === "hard") {
    const winner = (view.leadSeat + trickWinner(view.trick)) % SEATS;
    if (moon >= 0) {
      // Points on the shooter's trick help them; on anyone else's they end the moon.
      const stake = ctx.moonP * HAND_POINTS;
      if (pts > 0 && winner === moon) cost += stake * 0.5;
      if (pts > 0 && winner !== moon) cost -= stake * (ctx.after.includes(moon) ? 0.4 : 0.9);
    } else if (pts > 0 && ctx.leader >= 0 && winner === ctx.leader) {
      cost -= 1 + pts * 0.1;
    }
  }
  return cost;
}

function leadCost(ctx: Ctx, c: number): number {
  const { k, level, moon } = ctx;
  const s = suitOf(c);
  const t = expectedTake(ctx, c, []);
  let cost = t.pWin * t.points;
  cost -= shedValue(ctx, c) * SHED_LEAD;
  // Flush the queen: lead spades under her when someone else holds her.
  if (s === SPADES && k.unseen[QUEEN_OF_SPADES] && c < QUEEN_OF_SPADES) cost -= FLUSH_BONUS;
  if (c === QUEEN_OF_SPADES) cost += 10;
  // A suit nobody else holds: everyone dumps on it.
  if (k.unseenBySuit[s] === 0) cost += 6;
  if (level === "hard" && moon >= 0) cost += moonFollowAdjust(ctx, c, t.pWin, t.points);
  return cost;
}

/** Hard, with a moon on: taking a point itself is worth the shooter's chance times 26. */
function moonFollowAdjust(ctx: Ctx, c: number, pWin: number, points: number): number {
  const { view } = ctx;
  const willHavePoints = points > 0.5 || trickPoints([...view.trick, c]) > 0;
  if (!willHavePoints) return 0;
  // Winning a trick with points on it ends the moon: worth the shooter's chance times 26.
  return -pWin * ctx.moonP * HAND_POINTS;
}

/** Hard: when it can't help winning anyway, it prefers tricks that cost the leader. Small nudges only. */
function leaderAdjust(ctx: Ctx, c: number, pWin: number): number {
  const { view, leader } = ctx;
  if (leader < 0 || pWin > 0) return 0;
  // Losing the trick to the leader with points on it: good.
  const trick = [...view.trick, c];
  const winner = (view.leadSeat + trickWinner(trick)) % SEATS;
  if (winner === leader && cardPoints(c) > 0) return -0.5;
  return 0;
}

/**
 * Hard runs the rest of the tricks for the moon when it has taken every point so far (at least
 * one) and every card it holds is a sure winner (no unseen card of its suit is higher). Leading,
 * that can't fail; following, it plays to win and keeps its points.
 */
export function shooting(view: CpuView, k: Knowledge): boolean {
  const total = view.handPoints.reduce((a, b) => a + b, 0);
  if (total === 0 || view.handPoints[view.seat] !== total) return false;
  return view.hand.every((c) => sureWinner(k, c));
}

/** No unseen card of its suit is higher. */
function sureWinner(k: Knowledge, c: number): boolean {
  const s = suitOf(c);
  for (let x = c + 1; x < s * 13 + 13; x++) if (k.unseen[x]) return false;
  return true;
}

/** Shooting: lead sure winners, hearts last; follow with the highest; discard the lowest non-point. */
function shootPlay(ctx: Ctx): number {
  const { view, legal, k } = ctx;
  if (view.trick.length === 0) {
    const winners = legal.filter((c) => sureWinner(k, c));
    const pool = winners.length ? winners : legal;
    return [...pool].sort((a, b) => (suitOf(a) === HEARTS ? 1 : 0) - (suitOf(b) === HEARTS ? 1 : 0) || rankOf(b) - rankOf(a))[0];
  }
  const led = suitOf(view.trick[0]);
  if (suitOf(legal[0]) === led) return legal.reduce((a, b) => (b > a ? b : a));
  const plain = legal.filter((c) => cardPoints(c) === 0);
  const pool = plain.length ? plain : legal;
  return pool.reduce((a, b) => (rankOf(b) < rankOf(a) ? b : a));
}
