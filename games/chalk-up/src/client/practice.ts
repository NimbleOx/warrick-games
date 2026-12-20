/**
 * A dev aid: a table with no room behind it (`?practice` on the dev server). It racks the balls
 * and plays both sides' shots here with the shared sim and rules, and hands this screen the same
 * messages a room would: a `shot` with the state after it, and a plain state once it settles. So
 * aiming, the replay, the HUD and the shot clock can all be tried without a server.
 */

import { mulberry32, randomSeed } from "@warrick/kit/shared/rng";
import { TICK_HZ } from "../shared/constants";
import { DEFAULT_SETTINGS, type ClientMsg, type GameState, type ServerMsg } from "../shared/protocol";
import { applyShot, applyTimeout, newRack, placeCue } from "../shared/rules";
import { rackBalls, runShot } from "../shared/sim";
import { otherSide, type Side } from "../shared/types";

const ME = "me";
const PARTNER = "p2";

export class Practice {
  s: GameState;
  private timer = 0;

  constructor(private readonly deliver: (msg: ServerMsg) => void) {
    const now = Date.now();
    this.s = {
      code: "PRACT",
      createdAt: now,
      lastActive: now,
      phase: "playing",
      hostId: ME,
      settings: { ...DEFAULT_SETTINGS },
      players: [
        { id: ME, name: "You", color: "#4da6ff", cpu: null, connected: true, spectator: false, side: 0, wins: 0 },
        { id: PARTNER, name: "Practice", color: "#ff9a3c", cpu: null, connected: true, spectator: false, side: 1, wins: 0 },
      ],
      nextPlayerNum: 3,
      rack: null,
      sides: [[ME], [PARTNER]],
      upNext: [0, 0],
      shooterId: ME,
      resolving: false,
      settleAt: null,
      last: null,
      shotCount: 0,
      breaker: 0,
      rackNo: 0,
      clockEnd: null,
      turnDeadline: null,
      timer: null,
    };
    this.rack();
  }

  get me(): string {
    return ME;
  }

  private rack(): void {
    const s = this.s;
    s.rackNo++;
    s.breaker = s.rackNo % 2 === 1 ? 0 : 1;
    s.rack = newRack(rackBalls(mulberry32(randomSeed())), s.breaker);
    s.phase = "playing";
    s.last = null;
    this.turn();
  }

  private turn(): void {
    const s = this.s;
    s.resolving = false;
    s.settleAt = null;
    s.shooterId = s.sides[s.rack!.turn][0];
    s.clockEnd = s.turnDeadline = Date.now() + s.settings.shotSeconds * 1000;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.timeout(), s.settings.shotSeconds * 1000);
  }

  private send(kind: "state" | "shot"): void {
    const state = structuredClone(this.s);
    this.deliver(kind === "shot" ? { t: "shot", state, now: Date.now() } : { t: "state", state, now: Date.now() });
  }

  start(): void {
    this.send("state");
  }

  handle(msg: ClientMsg): void {
    const s = this.s;
    if (msg.t === "start" || msg.t === "lobby") {
      this.rack();
      this.send("state");
      return;
    }
    if (msg.t !== "shoot" || !s.rack || s.resolving || s.phase !== "playing") return;
    const rack = s.rack;
    if (msg.cue && rack.ballInHand && !placeCue(rack, msg.cue)) {
      this.deliver({ t: "error", message: "The cue ball can't go there" });
      return;
    }
    const from = structuredClone(rack.balls);
    const outcome = runShot(from, msg.shot);
    const by = s.shooterId!;
    const verdict = applyShot(rack, outcome);
    const now = Date.now();
    s.last = { n: s.shotCount++, by, at: now, shot: msg.shot, from, ticks: outcome.ticks, verdict };
    s.resolving = true;
    s.settleAt = now + Math.ceil((outcome.ticks * 1000) / TICK_HZ) + 900;
    s.shooterId = rack.winner === null ? s.sides[rack.turn][0] : null;
    s.clockEnd = s.turnDeadline = null;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.settle(), s.settleAt - now);
    this.send("shot");
  }

  private settle(): void {
    const s = this.s;
    if (s.rack?.winner !== null && s.rack?.winner !== undefined) {
      s.phase = "gameover";
      s.resolving = false;
      s.settleAt = null;
      const w: Side = s.rack.winner;
      for (const id of s.sides[w]) {
        const p = s.players.find((q) => q.id === id);
        if (p) p.wins++;
      }
    } else this.turn();
    this.send("state");
  }

  private timeout(): void {
    const s = this.s;
    if (!s.rack || s.resolving || s.phase !== "playing") return;
    const by = s.shooterId!;
    const from = structuredClone(s.rack.balls);
    const verdict = applyTimeout(s.rack);
    const now = Date.now();
    s.last = { n: s.shotCount++, by, at: now, shot: null, from, ticks: 0, verdict };
    s.resolving = true;
    s.settleAt = now + 1500;
    s.shooterId = s.sides[otherSide(verdict.side)][0];
    s.clockEnd = s.turnDeadline = null;
    this.timer = window.setTimeout(() => this.settle(), 1500);
    this.send("state");
  }
}
