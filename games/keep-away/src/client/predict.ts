// One round as this browser sees it. The server sends the whole world every tick; this steps the same
// simulation a few ticks past the newest one, to draw the moment the player's input will land in. Their
// own paddle is moved here straight away, and the server's copy follows it to the same place.
import { turnTo } from "../shared/angles";
import { ARENA, QUARTER, TICK_MS } from "../shared/constants";
import { unpackWorld, type PackedWorld, type RoundSetup } from "../shared/protocol";
import { World, movePaddle, paddleHalf, type Ball, type Seat, type SimEvent, type WorldSnapshot } from "../shared/sim";

/** Quarter turns clockwise that put a seat's corner at the bottom left of the screen. Watchers (−1) see the arena as it is. */
export const turnsFor = (seat: number): number => (seat < 0 ? 0 : (3 - seat) % 4);

/** A point on the arena as it's drawn after `turns` quarter turns clockwise. */
export function toView(turns: number, x: number, y: number): { x: number; y: number } {
  for (let k = 0; k < turns; k++) [x, y] = [ARENA - y, x];
  return { x, y };
}

/** And back: a point as drawn, on the arena. */
export function fromView(turns: number, x: number, y: number): { x: number; y: number } {
  for (let k = 0; k < turns; k++) [x, y] = [y, ARENA - x];
  return { x, y };
}

/**
 * Which server tick is arriving now, from when frames have been arriving: the quickest of the last
 * second's frames says how late "on time" is, and the rest were held up on the way.
 */
export class ServerClock {
  private offsets: number[] = [];
  private offset = 0;

  observe(tick: number, now: number): void {
    this.offsets.push(now - tick * TICK_MS);
    if (this.offsets.length > 30) this.offsets.shift();
    this.offset = Math.min(...this.offsets);
  }

  get ready(): boolean {
    return this.offsets.length > 0;
  }

  tick(now: number): number {
    return (now - this.offset) / TICK_MS;
  }

  reset(): void {
    this.offsets = [];
  }
}

export interface DrawBall {
  id: number;
  x: number;
  y: number;
  h: number;
  wait: number;
  held: number;
  hold: number;
  o: number;
  hot: boolean;
}

export interface DrawState {
  tick: number;
  seats: Seat[];
  balls: DrawBall[];
  /** Half a paddle's width at this tick. */
  half: number;
}

export interface RoundHooks {
  /** Something the simulation did as the drawn moment reached it (for sounds and sparks). */
  event(ev: SimEvent, world: World): void;
}

/** How far past the newest frame the world may be stepped (the server may have paused). */
const MAX_AHEAD = 8;
/** The most ticks of lead: a slower connection than this sees the ball a little late instead. */
const MAX_LEAD = 6;
/** A correction smaller than this is blended away; a bigger one snaps. */
const BLEND_UNITS = 60;
const BLEND_MS = 80;

export class NetRound {
  readonly clock = new ServerClock();
  /** This player's seat, or −1 if they're watching. */
  readonly me: number;
  /** The newest world from the server. */
  base: WorldSnapshot;
  /** This player's controls, as of now. */
  private own = { a: QUARTER / 2, tgt: QUARTER / 2, catch: false };
  /** Where their paddle was on each drawn tick, so a newer frame is stepped forward through the same moves. */
  private hist = new Map<number, { a: number; catch: boolean }>();
  private ownTick = -1;
  /** Whether the round was being played when last drawn, and how many ticks ahead it was drawn. */
  private live = false;
  private lead = 2;
  private eventTick = -1;
  private fresh = false;
  /** Where the last world drawn put each ball on the tick it drew and the next, by tick then ball id. */
  private predicted = new Map<number, Map<number, { x: number; y: number }>>();
  /** How far each ball is drawn from where the world has it, while a correction fades. */
  private offsets = new Map<number, { x: number; y: number }>();
  private lastNow = 0;

  constructor(
    readonly setup: RoundSetup,
    world: PackedWorld,
    myId: string,
    private hooks: RoundHooks,
  ) {
    this.base = unpackWorld(world);
    this.me = setup.seats.indexOf(myId);
    if (this.me >= 0) {
      this.own.a = this.base.seats[this.me].a;
      this.own.tgt = this.base.seats[this.me].tgt;
    }
  }

  get myAlive(): boolean {
    return this.me >= 0 && this.base.seats[this.me].alive;
  }

  get aliveCount(): number {
    return this.base.seats.filter((s) => s.alive).length;
  }

  /**
   * Where this player's paddle is at `now`, as they see it. Worked out for that instant, not read
   * off the last frame drawn: a key coming up stops the paddle here, and a slow or hidden page
   * may not have drawn for a while.
   */
  angleAt(now: number): number {
    if (this.live && this.clock.ready && this.myAlive) this.advanceOwn(Math.floor(this.drawnTick(now)));
    return this.own.a;
  }

  /** The tick to draw at `now`: `lead` ticks past the one arriving, and not too far past the newest frame. */
  private drawnTick(now: number): number {
    const base = this.base;
    return Math.max(base.tick, Math.min(base.tick + MAX_AHEAD, this.clock.tick(now) + this.lead));
  }

  /** Move this player's own paddle on to tick `whole`, remembering where it was at each tick on the way. */
  private advanceOwn(whole: number): void {
    // Lost track (just went live, or the tab slept): start again from where the server has the paddle.
    if (this.ownTick < 0 || whole < this.ownTick || whole - this.ownTick > 12) {
      this.own.a = this.base.seats[this.me].a;
      this.ownTick = whole;
      this.hist.clear();
      this.hist.set(whole, { a: this.own.a, catch: this.own.catch });
    }
    while (this.ownTick < whole) {
      this.ownTick++;
      movePaddle(this.own, paddleHalf(this.ownTick));
      this.hist.set(this.ownTick, { a: this.own.a, catch: this.own.catch });
      this.hist.delete(this.ownTick - 40);
    }
  }

  frame(f: PackedWorld, now: number): void {
    if (f.n < this.base.tick) return;
    this.clock.observe(f.n, now);
    this.base = unpackWorld(f);
    this.fresh = true;
  }

  setInput(tgt: number, hold: boolean): void {
    this.own.tgt = tgt;
    this.own.catch = hold;
  }

  /**
   * The world to draw at `now`. While the round is `live` that's `rttMs` ahead of the frames arriving
   * (when an input sent now reaches the room); otherwise it's the newest frame as it stands.
   */
  view(now: number, live: boolean, rttMs: number | null): DrawState {
    const base = this.base;
    this.live = live;
    if (!live || !this.clock.ready) {
      this.ownTick = -1;
      this.predicted.clear();
      this.offsets.clear();
      if (this.me >= 0) this.own.a = base.seats[this.me].a;
      return { tick: base.tick, seats: base.seats, balls: base.balls, half: paddleHalf(base.tick) };
    }
    this.lead = Math.max(0, Math.min(MAX_LEAD, (rttMs ?? 60) / TICK_MS));
    const r = this.drawnTick(now);
    const whole = Math.floor(r);
    const frac = r - whole;
    const mine = this.me >= 0 && base.seats[this.me].alive;
    if (mine) this.advanceOwn(whole);

    // Step the newest frame forward to the tick being drawn, and one more to draw between the two.
    const w = new World(base);
    let at: WorldSnapshot | null = w.tick === whole ? w.snapshot() : null;
    while (w.tick <= whole) {
      if (mine && w.seats[this.me].alive) {
        const seat = w.seats[this.me];
        const past = this.hist.get(w.tick + 1);
        if (past) {
          // Before the step: put it where it stood a tick ago, so the step lands it where it was drawn.
          const before = this.hist.get(w.tick);
          if (before) seat.a = before.a;
          seat.tgt = past.a;
          seat.catch = past.catch;
        } else {
          seat.tgt = this.own.tgt;
          seat.catch = this.own.catch;
        }
      }
      const events = w.step();
      if (w.tick <= whole && w.tick > this.eventTick) {
        this.eventTick = w.tick;
        for (const ev of events) this.hooks.event(ev, w);
      }
      if (w.tick === whole) at = w.snapshot();
    }
    const from = at ?? base;

    // What the last frame's world said these two ticks would look like, against what this one says:
    // the difference is a correction (another player moved, or our input landed a tick off).
    const before = this.fresh ? this.predicted.get(whole) : undefined;
    const dt = this.lastNow ? now - this.lastNow : 0;
    this.lastNow = now;
    const fade = Math.exp(-dt / BLEND_MS);
    const seen = new Set<number>();
    const balls: DrawBall[] = [];
    for (const a of from.balls) {
      const b = w.balls.find((o) => o.id === a.id) ?? a;
      seen.add(a.id);
      let ox = (this.offsets.get(a.id)?.x ?? 0) * fade;
      let oy = (this.offsets.get(a.id)?.y ?? 0) * fade;
      const was = before?.get(a.id);
      if (was) {
        // Carry the difference over and let it fade, so a small correction slides rather than jumps.
        ox += was.x - a.x;
        oy += was.y - a.y;
        if (ox * ox + oy * oy > BLEND_UNITS * BLEND_UNITS) ox = oy = 0;
      }
      this.offsets.set(a.id, { x: ox, y: oy });
      balls.push({
        id: a.id,
        x: a.x + (b.x - a.x) * frac + ox,
        y: a.y + (b.y - a.y) * frac + oy,
        h: a.h,
        wait: a.wait,
        held: a.held,
        hold: a.hold,
        o: a.o,
        hot: a.hot,
      });
    }
    for (const id of this.offsets.keys()) if (!seen.has(id)) this.offsets.delete(id);
    this.fresh = false;
    this.predicted.clear();
    this.predicted.set(whole, positions(from.balls));
    this.predicted.set(whole + 1, positions(w.balls));

    const seats = from.seats.map((s, i) => {
      const next = w.seats[i];
      return s.alive && next.alive ? { ...s, a: s.a + turnTo(s.a, next.a) * frac } : s;
    });
    return { tick: whole, seats, balls, half: paddleHalf(whole) };
  }
}

function positions(balls: Ball[]): Map<number, { x: number; y: number }> {
  return new Map(balls.map((b) => [b.id, { x: b.x, y: b.y }]));
}
