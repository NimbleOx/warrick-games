/**
 * Behind the home card: a match of eight CPU nations, drawn by the same renderer as a real one,
 * slowly drifting. It's only for show, so it steps and draws on animation frames, a few times a
 * second (a hidden tab has none, so it just pauses), and does nothing while the home screen isn't
 * up. The pick goes by in a second or two; the battle runs a little faster than a real one; when
 * one match ends, another starts on a new seed.
 */

import { CPU_LEVELS } from "@warrick/kit/shared/constants";
import { MAX_NATIONS, NATION_NAMES, PLAYER_COLORS, TICKS_PER_SEC } from "../shared/constants";
import { newBrain, think, type Brain } from "../shared/ai";
import { MAP_DEFS, getMap } from "../shared/maps";
import type { CpuLevel } from "../shared/protocol";
import { Match } from "../shared/sim";
import { Renderer, type ViewBox } from "./render";

/** Draw at most this often (ms). */
const DRAW_MS = 120;
/** Battle ticks a second: a little faster than a real match. */
const SPEED = 1.6 * TICKS_PER_SEC;
/** Pick ticks per draw, so the spots go down in a second or two. */
const PICK_STEP = 12;
/** The most ticks one draw catches up, so a tab coming back doesn't stall. */
const MAX_STEP = 4;
/** How long a finished match stays up before the next one (ms). */
const LINGER_MS = 6000;
const MINUTES = 6;

export class Attract {
  private readonly box: ViewBox = { x: 0, y: 0, scale: 8, w: 1, h: 1 };
  private readonly renderer: Renderer;
  private match: Match | null = null;
  private brains: Brain[] = [];
  /** The owner grid as last drawn, to tell whose land a changed cell was. */
  private seen = new Uint8Array(0);
  private seed = (Date.now() >>> 0) % 100000;
  private on = false;
  private drawnAt = 0;
  private t0 = 0;
  /** Battle ticks owed (fractions carry over), and when the match ended. */
  private owed = 0;
  private overAt = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new Renderer(canvas, this.box);
    this.renderer.setLooks(Array.from({ length: MAX_NATIONS }, (_, i) => ({ name: NATION_NAMES[i], color: PLAYER_COLORS[i] })));
  }

  setOn(on: boolean): void {
    this.on = on;
    this.drawnAt = 0;
  }

  /** The match on show (for the dev aid). */
  get current(): Match | null {
    return this.match;
  }

  private newMatch(): Match {
    const map = getMap(MAP_DEFS[0].id);
    const seed = (this.seed = (this.seed * 1103515245 + 12345) >>> 0);
    const m = new Match(map, MAX_NATIONS, MINUTES * 60 * TICKS_PER_SEC, seed);
    // Mixed levels: easy, normal and hard in turn, starting somewhere new each match.
    const levels: CpuLevel[] = Array.from({ length: MAX_NATIONS }, (_, i) => CPU_LEVELS[(i + seed) % CPU_LEVELS.length]);
    this.brains = levels.map((l, i) => newBrain(l, (seed * 31 + i * 7919) >>> 0));
    this.seen = m.owner.slice();
    this.owed = 0;
    this.overAt = 0;
    this.renderer.setWorld(m);
    return m;
  }

  /** Step the match `ticks` times, and tell the renderer what changed. */
  private step(m: Match, ticks: number, now: number): void {
    const owners = new Set<number>();
    const cells: number[] = [];
    for (let k = 0; k < ticks && m.stage !== "over"; k++) {
      for (let i = 0; i < this.brains.length; i++) think(m, i, this.brains[i]);
      const f = m.step();
      const c = f.c;
      if (!c) continue;
      for (let i = 0; i < c.length;) {
        const to = c[i];
        const count = c[i + 1];
        owners.add(to);
        for (let j = 0; j < count; j++) {
          const cell = c[i + 2 + j];
          owners.add(this.seen[cell]);
          this.seen[cell] = to;
          cells.push(cell);
        }
        i += 2 + count;
      }
    }
    if (cells.length) this.renderer.changed(owners, cells, now);
  }

  /** Called on every animation frame; steps and draws now and then. */
  frame(now: number): void {
    if (!this.on || now - this.drawnAt < DRAW_MS) return;
    const dt = this.drawnAt ? now - this.drawnAt : DRAW_MS;
    this.drawnAt = now;
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    let m = (this.match ??= this.newMatch());
    if (m.stage === "over") {
      this.overAt ||= now;
      if (now - this.overAt > LINGER_MS) m = this.match = this.newMatch();
    }
    if (m.stage === "pick") this.step(m, PICK_STEP, now);
    else if (m.stage === "battle") {
      this.owed = Math.min(MAX_STEP, this.owed + (dt / 1000) * SPEED);
      const n = Math.floor(this.owed);
      this.owed -= n;
      this.step(m, n, now);
    }

    if (!this.t0) this.t0 = now;
    const map = m.map;
    const b = this.box;
    b.w = r.width;
    b.h = r.height;
    // Close enough that the map fills the screen and some of it is off the edges, drifting in a slow loop.
    b.scale = Math.max(r.width / map.w, r.height / map.h) * 1.15;
    const t = (now - this.t0) / 1000;
    const spanX = Math.max(0, map.w - r.width / b.scale) / 2;
    const spanY = Math.max(0, map.h - r.height / b.scale) / 2;
    b.x = map.w / 2 + Math.sin(t * 0.045) * spanX * 0.9;
    b.y = map.h / 2 + Math.cos(t * 0.031) * spanY * 0.9;
    this.renderer.resize();
    this.renderer.draw(now, { tick: m.n, me: -1, sel: null, plan: null, pickHints: false, attract: true });
  }
}
