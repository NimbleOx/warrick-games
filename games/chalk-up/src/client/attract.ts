/**
 * Behind the home screen: a table quietly playing itself. Two CPUs take turns with the shared
 * sim and rules, and it racks again when one wins. It's only for show: it steps on animation
 * frames, and a hidden tab just pauses it.
 */

import { mulberry32, randomSeed } from "@warrick/kit/shared/rng";
import { TICK_HZ } from "../shared/constants";
import { chooseCpuShot } from "../shared/ai";
import { applyShot, canPlaceCue, nearestCuePlace, newRack } from "../shared/rules";
import { ShotSim, rackBalls } from "../shared/sim";
import { CUE, type Rack, type Shot } from "../shared/types";
import { Orientations } from "./balls";
import { POCKET_LIST } from "./geometry";
import { TableView, pullFor, type Sink } from "./table";

export class Attract {
  readonly view: TableView;
  private readonly orient = new Orientations();
  private rack!: Rack;
  private sim: ShotSim | null = null;
  private prevRoll: number[] = [];
  private sinks: Sink[] = [];
  /** When the next shot is taken, and the shot being lined up. */
  private nextAt = 0;
  private aim: { angle: number; power: number } | null = null;
  private simStart = 0;
  private lastNow = 0;
  private rng = mulberry32(randomSeed());
  private pendingShot: Shot | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.view = new TableView(canvas);
    this.newRack(0);
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.view.layout(r.width, r.height, { top: 0, right: 0, bottom: 0, left: 0 }, { turn: true, cover: true, zoom: 1.04 });
  }

  private newRack(now: number): void {
    this.rack = newRack(rackBalls(this.rng), 0);
    this.orient.randomize();
    this.sim = null;
    this.sinks = [];
    this.nextAt = now + 1500;
    this.aim = null;
  }

  frame(now: number): void {
    if (!this.view.fit.s || this.canvas.width < 2) this.resize();
    // The tab was hidden: carry on from where it was rather than racing to catch up.
    if (this.lastNow && now - this.lastNow > 400) {
      this.nextAt += now - this.lastNow;
      this.simStart += now - this.lastNow;
    }
    this.lastNow = now;
    const rack = this.rack;

    if (this.sim) {
      const target = Math.floor(((now - this.simStart) * TICK_HZ) / 1000);
      let steps = 0;
      while (!this.sim.done && this.sim.tick < target && steps++ < 40) {
        this.sim.step();
        const v = this.sim.view();
        v.forEach((b, i) => {
          const px = this.prevRoll[i * 2] ?? 0;
          const py = this.prevRoll[i * 2 + 1] ?? 0;
          this.orient.roll(i, b.rollX - px, b.rollY - py, 13);
          this.prevRoll[i * 2] = b.rollX;
          this.prevRoll[i * 2 + 1] = b.rollY;
        });
        for (const e of this.sim.events) {
          if (e.kind === "pot") {
            const b = v[e.a];
            this.sinks.push({ id: e.a, from: { x: b.x, y: b.y }, pocket: POCKET_LIST[e.b], at: now });
          }
        }
        rack.balls = this.sim.balls();
      }
      if (this.sim.done) {
        applyShot(rack, this.sim.outcome());
        this.sim = null;
        this.nextAt = now + 900 + this.rng() * 900;
        if (rack.winner !== null) this.nextAt = now + 2500;
      }
    } else if (now >= this.nextAt) {
      if (rack.winner !== null || rack.shots > 60) {
        this.newRack(now);
      } else if (!this.aim) {
        // Line up for a moment, then strike.
        const cpu = chooseCpuShot(structuredClone(rack), "normal", this.rng);
        if (rack.ballInHand) {
          const want = cpu.cue ?? rack.balls[CUE];
          const at = canPlaceCue(rack, want) ? want : nearestCuePlace(rack, want);
          rack.balls[CUE] = { x: at.x, y: at.y, on: true };
        }
        this.aim = { angle: cpu.shot.angle, power: cpu.shot.power };
        this.pendingShot = cpu.shot;
        this.nextAt = now + 900;
      } else {
        this.sim = new ShotSim(rack.balls, this.pendingShot!);
        this.prevRoll = [];
        this.simStart = now;
        this.aim = null;
      }
    }
    this.sinks = this.sinks.filter((s) => now - s.at < 400);
    const lining = this.aim ? Math.min(1, 1 - (this.nextAt - now) / 900) : 0;
    this.view.draw(
      {
        balls: rack.balls,
        orient: this.orient,
        sinks: this.sinks,
        cue: this.aim
          ? {
              angle: this.aim.angle,
              pull:
                pullFor(this.aim.power * Math.min(1, lining * 1.6)) * (lining > 0.9 ? Math.max(0, 1 - (lining - 0.9) * 10) : 1),
              alpha: Math.min(1, lining * 3),
            }
          : null,
        guide: null,
        inHand: null,
        spin: null,
      },
      now,
    );
  }
}
