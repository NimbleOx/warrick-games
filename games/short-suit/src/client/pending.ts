// Moves on their way to the server. The screen shows a move as made the moment it's sent (the card
// leaves your hand for the table, the pass goes), and the server's next word settles it: a state
// that shows it, or an error that puts it back. If the server says nothing, it's given up on.
import type { GameState } from "../shared/protocol";

/**
 * A move waiting for its answer, with a value the screen shows meanwhile. It's settled by the
 * caller (`settle`), or after `ms` it's given up on and `onTimeout` runs. Each move has its own
 * timer, so an old move's can't go off while a newer one is waiting.
 */
export class Outbox<T> {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private v: T | null = null;

  constructor(
    private ms: number,
    private onTimeout: (gaveUp: T) => void,
  ) {}

  /** What's waiting, or null. */
  get value(): T | null {
    return this.v;
  }

  get waiting(): boolean {
    return this.v !== null;
  }

  send(v: T): void {
    this.settle();
    this.v = v;
    this.timer = setTimeout(() => {
      this.timer = null;
      const gaveUp = this.v;
      this.v = null;
      if (gaveUp !== null) this.onTimeout(gaveUp);
    }, this.ms);
  }

  /** The server answered (or there's nothing left to wait for). */
  settle(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.v = null;
  }
}

/** A card you played, until the table shows it. */
export interface PlayedCard {
  card: number;
  hand: number;
}

/**
 * Whether a state settles a card you played: it's on the table or in a finished trick, or the
 * table has moved past it (you have a different card in this trick, because the clock ran out and
 * a CPU played for you; or the hand is over). Any other state, from someone else's move that
 * crossed yours on the way, leaves it waiting.
 */
export function playSettled(s: Pick<GameState, "phase" | "hand" | "trick" | "tricks">, me: string, p: PlayedCard): boolean {
  if (s.phase !== "playing" || s.hand !== p.hand) return true;
  if (s.trick.some((t) => t.by === me)) return true;
  return s.tricks.some((t) => t.plays.some((x) => x.by === me && x.card === p.card));
}

/** Three cards you passed, until the server has them. */
export interface SentPass {
  cards: number[];
  hand: number;
}

/** Whether a state settles a pass you sent: it shows you've passed, or passing is over. */
export function passSettled(s: Pick<GameState, "phase" | "hand" | "players">, me: string, p: SentPass): boolean {
  if (s.phase !== "passing" || s.hand !== p.hand) return true;
  return !!s.players.find((q) => q.id === me)?.passed;
}
