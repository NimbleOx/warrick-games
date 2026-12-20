import { MAX_BALLS } from "./constants";
import { newBall, type Ball, type SimEvent, type World } from "./sim";

/**
 * The frame: the whole hole as numbers, sent every room tick. Positions and speeds are rounded to
 * 0.01, which a ball survives well enough to be stepped on from.
 */
export interface Frame {
  t: "f";
  /** The world's tick, and its `go` and `end`. */
  k: number;
  go: number;
  end: number;
  /** Balls, `BALL_FIELDS` numbers each (see `ballToNumbers`), slot first. */
  b: number[];
  /** What happened since the last frame (the sim's events). */
  e: SimEvent[];
}

/** A frame without its events: what the room keeps to build the world again after a restart. */
export type Checkpoint = Omit<Frame, "e">;

export const BALL_FIELDS = 18;

const r2 = (v: number): number => Math.round(v * 100) / 100;

/** A ball as numbers: the order `ballFromNumbers` reads. */
export function ballToNumbers(b: Ball, out: number[] = []): number[] {
  out.push(
    b.slot,
    r2(b.x),
    r2(b.y),
    r2(b.z),
    r2(b.vx),
    r2(b.vy),
    r2(b.vz),
    b.state,
    b.strokes,
    r2(b.sx),
    r2(b.sy),
    b.own,
    b.t,
    b.tunnel,
    b.done,
    b.why,
    b.lip,
    b.on,
  );
  return out;
}

/** Read a ball from numbers at `at`, into `into` if given. */
export function ballFromNumbers(n: readonly number[], at = 0, into?: Ball): Ball {
  const b = into ?? newBall(0, 0, 0);
  b.slot = n[at];
  b.x = n[at + 1];
  b.y = n[at + 2];
  b.z = n[at + 3];
  b.vx = n[at + 4];
  b.vy = n[at + 5];
  b.vz = n[at + 6];
  b.state = n[at + 7];
  b.strokes = n[at + 8];
  b.sx = n[at + 9];
  b.sy = n[at + 10];
  b.own = n[at + 11];
  b.t = n[at + 12];
  b.tunnel = n[at + 13];
  b.done = n[at + 14];
  b.why = n[at + 15];
  b.lip = n[at + 16];
  b.on = n[at + 17];
  return b;
}

/** Pack the world into a frame, with a copy of its events. It doesn't clear them: the room does, after sending. */
export function frameOf(w: World): Frame {
  return { ...checkpointOf(w), e: w.events.slice() };
}

/** The world without its events. */
export function checkpointOf(w: World): Checkpoint {
  const b: number[] = [];
  for (const ball of w.balls) if (ball) ballToNumbers(ball, b);
  return { t: "f", k: w.tick, go: w.go, end: w.end, b };
}

/**
 * Write a frame into `w` (a world made with `newWorld` for the same hole), adding and removing
 * balls to match and reusing the ones it has. Its events become the frame's.
 */
export function readFrame(frame: Frame | Checkpoint, w: World): World {
  w.tick = frame.k;
  w.go = frame.go;
  w.end = frame.end;
  let seen = 0;
  for (let at = 0; at + BALL_FIELDS <= frame.b.length; at += BALL_FIELDS) {
    const slot = frame.b[at];
    if (!(slot >= 0 && slot < MAX_BALLS)) continue;
    w.balls[slot] = ballFromNumbers(frame.b, at, w.balls[slot] ?? undefined);
    seen |= 1 << slot;
  }
  for (let s = 0; s < MAX_BALLS; s++) if (!(seen & (1 << s))) w.balls[s] = null;
  w.events.length = 0;
  if ("e" in frame) for (const e of frame.e) w.events.push(e);
  return w;
}

/** Build the world again from a checkpoint (into a world made with `newWorld` for the same hole). */
export const restore = (cp: Checkpoint, w: World): World => readFrame(cp, w);
