/**
 * Your own car, on your own screen: it's stepped here first, so the car answers the keys at once,
 * and the room steps the same car from the inputs this sends (see `DriveMsg`). Both get the same
 * car bit for bit; the room's hashes in its frames check that, and if they ever differ this takes
 * the room's car and drives on from there with its own inputs (`adopt`).
 *
 * It keeps a snapshot every SNAP_EVERY ticks for a few seconds, and every input change, so it can
 * go back to a tick and drive forwards again (`rewind`): for anything that should have happened
 * at a tick that has already passed here (nothing does in v1, but trouble between cars would).
 *
 * No DOM here, so the tests can drive it against the real room.
 */

import { HASH_EVERY } from "./constants";
import type { DriveMsg, InputEvent } from "./protocol";
import { Car, carFromNumbers, carHash32, carNumbers, startCar, stepCar } from "./sim";
import type { Stage } from "./stages";

/** How long hashes are kept for checking, in ticks. */
const KEEP_HASHES = 20 * HASH_EVERY;
/** A snapshot every this many ticks, kept for this many, to go back to. */
const SNAP_EVERY = 30;
const KEEP_SNAPS = 16;

export class LocalCar {
  readonly car: Car;
  /** The car a tick ago, for drawing between ticks. */
  readonly prev = new Car();
  /** Every input change this run, by tick, from the start (or from where a snapshot took over). */
  log: InputEvent[] = [];
  /** The first tick the next message covers. */
  private sendFrom: number;
  private readonly hashes = new Map<number, number>();
  private snaps: number[][] = [];

  constructor(
    readonly stage: Stage,
    readonly run: number,
    snapshot?: { car: readonly number[]; bits: number },
  ) {
    this.car = snapshot ? carFromNumbers(snapshot.car) : startCar(stage);
    this.log.push([this.car.tick, snapshot?.bits ?? 0]);
    this.prev.copyFrom(this.car);
    this.sendFrom = this.car.tick;
  }

  /** Steps the car up to `target`. `read` gives the input bits for each tick (logged when they change). */
  advance(target: number, read: () => number, onStep?: (c: Car) => void): void {
    while (this.car.tick < target) {
      const bits = read();
      const last = this.log[this.log.length - 1];
      if (last[1] !== bits) {
        if (last[0] === this.car.tick) this.log[this.log.length - 1] = [this.car.tick, bits];
        else this.log.push([this.car.tick, bits]);
      }
      this.step(bits);
      onStep?.(this.car);
    }
  }

  private step(bits: number): void {
    const c = this.car;
    this.prev.copyFrom(c);
    stepCar(c, bits, this.stage);
    const t = c.tick;
    if (t % HASH_EVERY === 0) {
      this.hashes.set(t, carHash32(c));
      this.hashes.delete(t - KEEP_HASHES);
    }
    if (t % SNAP_EVERY === 0) {
      this.snaps.push(carNumbers(c));
      if (this.snaps.length > KEEP_SNAPS) this.snaps.shift();
    }
  }

  /** The input bits in effect at a tick. */
  inputAt(tick: number): number {
    let bits = this.log[0][1];
    for (const e of this.log) {
      if (e[0] > tick) break;
      bits = e[1];
    }
    return bits;
  }

  /**
   * Goes back to the newest snapshot at or before `tick` and drives forwards again to where the
   * car was, with the logged inputs. False if there's no snapshot that old (ask the room).
   */
  rewind(tick: number): boolean {
    let snap: number[] | null = null;
    for (const s of this.snaps) if (s[0] <= tick) snap = s;
    if (!snap) return false;
    const was = this.car.tick;
    const from = snap[0];
    this.snaps = this.snaps.filter((s) => s[0] <= from);
    carFromNumbers(snap, this.car);
    this.replayTo(was);
    return true;
  }

  /**
   * The message to send now: the input in effect where the last one sent left off, every change
   * since, and how far we are. Call `sent` once it's gone (a message that couldn't go is covered
   * by the next one).
   */
  message(): DriveMsg {
    const from = this.sendFrom;
    const ev: InputEvent[] = [[from, this.inputAt(from)], ...this.log.filter((e) => e[0] > from)];
    return { t: "drive", run: this.run, ev, upTo: this.car.tick };
  }

  sent(msg: DriveMsg): void {
    this.sendFrom = Math.max(this.sendFrom, msg.upTo);
  }

  /** Whether the room's hash of our car at `tick` matches ours (true if we can't tell). */
  check(tick: number, hash: number): boolean {
    const ours = this.hashes.get(tick);
    return ours === undefined || ours === hash;
  }

  /**
   * Take the room's car (from a sync or a snapshot) and drive it on to where we were, with our
   * own inputs from its tick: what the room will do with the inputs we've sent. The next message
   * restates everything from its tick, in case some of ours never arrived.
   */
  adopt(nums: readonly number[], bits: number): void {
    const was = this.car.tick;
    carFromNumbers(nums, this.car);
    const t = this.car.tick;
    // Ours from its tick on stay after the room's: the room will apply them too.
    this.log = [...this.log.filter((e) => e[0] < t), [t, bits], ...this.log.filter((e) => e[0] >= t)];
    // Hashes and snapshots from before are of the car we just dropped.
    this.hashes.clear();
    this.snaps = [];
    if (t % HASH_EVERY === 0) this.hashes.set(t, carHash32(this.car));
    this.sendFrom = t;
    this.replayTo(was);
  }

  /** Steps on to `tick` with the logged inputs, as the room will with the inputs it has. */
  private replayTo(tick: number): void {
    const c = this.car;
    let next = this.log.findIndex((e) => e[0] > c.tick);
    if (next < 0) next = this.log.length;
    let bits = this.inputAt(c.tick);
    while (c.tick < tick) {
      while (next < this.log.length && this.log[next][0] <= c.tick) bits = this.log[next++][1];
      this.step(bits);
    }
    this.prev.copyFrom(c);
  }
}
