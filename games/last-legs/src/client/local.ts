/**
 * A dev aid: `?local` plays a match in this page against CPU runners, with no server. Each round
 * is a `LocalRoom` stepped on the room's 50 ms beat, and its frames reach the screen by the same
 * path as the room's, `&delay=75` ms late each way (inputs too), to try the prediction against
 * latency. Between rounds it shows the interval as the room does, and at the end the results.
 *
 * - `&ids=stones,belts` picks the sections (ids in `sections.ts`) and `&d=0.5` how hard they are;
 *   otherwise each round's course is planned as the room plans it.
 * - `&runners=4` makes the field smaller (8 by default), `&gap=2000` shortens the interval (ms).
 * - `&watch` leaves you out of the match, to watch the CPUs.
 *
 * Play again and Back to lobby start another match; the clock is this page's own.
 */

import type { Shell } from "@warrick/kit/client/shell";
import {
  CPU_NAMES,
  INTERVAL_MS,
  MAX_RUNNERS,
  PLAYER_COLORS,
  ROOM_TICK_MS,
  STEPS_PER_ROOM_TICK,
  TICK_HZ,
  roundPlan,
} from "../shared/constants";
import { buildCourse, planCourse, type CourseSpec } from "../shared/course";
import {
  DEFAULT_SETTINGS,
  roundRows,
  type ClientMsg,
  type Frame,
  type GameState,
  type MatchRow,
  type PlayerState,
  type ServerMsg,
} from "../shared/protocol";
import { isDone } from "../shared/sim";
import { LocalRoom } from "./loopback";

const params = new URLSearchParams(location.search);

export class LocalGame {
  /** Each way, in ms. */
  readonly delay = Number(params.get("delay")) || 0;
  private readonly runners = Math.max(2, Math.min(MAX_RUNNERS, Number(params.get("runners")) || MAX_RUNNERS));
  private readonly gap = Number(params.get("gap")) || INTERVAL_MS;
  private readonly watch = params.has("watch");
  private room: LocalRoom | null = null;
  private shell!: Shell<GameState, ClientMsg, ServerMsg>;
  private onFrame!: (f: Frame) => void;
  private state!: GameState;
  private nextStep = 0;
  private toRoom: { at: number; run: number; k: number; b: number }[] = [];
  private toPage: { at: number; f: Frame }[] = [];

  now(): number {
    return Date.now();
  }

  begin(shell: Shell<GameState, ClientMsg, ServerMsg>, onFrame: (f: Frame) => void): void {
    this.shell = shell;
    this.onFrame = onFrame;
    shell.me = "me";
    document.addEventListener(
      "click",
      (e) => {
        const b = (e.target as HTMLElement).closest<HTMLElement>("[data-action]");
        if (b?.dataset.action === "start" || b?.dataset.action === "lobby") {
          e.stopPropagation();
          this.newMatch();
        }
      },
      { capture: true },
    );
    this.newMatch();
  }

  private newMatch(): void {
    const old = this.state;
    const players: PlayerState[] = [];
    const me = old?.players.find((p) => p.id === "me");
    players.push({
      id: "me",
      name: "You (local)",
      color: PLAYER_COLORS[0],
      cpu: null,
      connected: true,
      spectator: this.watch,
      slot: this.watch ? -1 : 0,
      out: -1,
      rank: -1,
      wins: me?.wins ?? 0,
      filler: false,
    });
    const cpus = this.watch ? this.runners : this.runners - 1;
    for (let i = 0; i < cpus; i++) {
      players.push({
        id: `cpu${i}`,
        name: `CPU ${CPU_NAMES[i]}`,
        color: PLAYER_COLORS[(i + 1) % PLAYER_COLORS.length],
        cpu: (["easy", "normal", "hard"] as const)[i % 3],
        connected: true,
        spectator: false,
        slot: this.watch ? i : i + 1,
        out: -1,
        rank: -1,
        wins: 0,
        filler: true,
      });
    }
    const now = Date.now();
    this.state = {
      code: "LOCAL",
      createdAt: now,
      lastActive: now,
      phase: "racing",
      hostId: "me",
      settings: { ...DEFAULT_SETTINGS },
      players,
      nextPlayerNum: players.length + 1,
      match: (old?.match ?? 0) + 1,
      round: 0,
      plan: roundPlan(this.runners),
      run: old?.run ?? 0,
      course: null,
      grid: [],
      startAt: null,
      roundResult: null,
      results: null,
      timer: null,
    };
    this.startRound();
  }

  private running(): PlayerState[] {
    return this.state.players.filter((p) => p.slot >= 0 && p.out < 0);
  }

  private startRound(): void {
    const s = this.state;
    const seed = (Math.random() * 2 ** 32) >>> 0;
    const ids = params.get("ids");
    const d = params.get("d");
    const spec: CourseSpec = ids
      ? { seed, ids: ids.split(","), d: d === null ? 0.5 : Number(d) }
      : planCourse(seed, s.round, s.plan.length);
    if (!ids && d !== null) spec.d = Number(d);
    const running = this.running();
    const grid = running.map((p) => p.slot).sort(() => Math.random() - 0.5);
    const quota = Math.max(1, Math.min(s.plan[s.round] ?? 1, grid.length - 1));
    const run = s.run + 1;
    const bySlot = new Map(running.map((p) => [p.slot, p]));
    this.room = new LocalRoom(
      buildCourse(spec),
      grid.map((slot) => ({ slot, cpu: bySlot.get(slot)!.cpu })),
      seed,
      quota,
      run,
    );
    const now = Date.now();
    this.state = { ...s, phase: "racing", run, course: spec, grid, startAt: now, timer: null };
    this.toRoom = [];
    this.toPage = [];
    this.nextStep = now;
    this.apply();
  }

  send(msg: ClientMsg): boolean {
    if (msg.t === "in") this.toRoom.push({ at: Date.now() + this.delay, run: msg.run, k: msg.k, b: msg.b });
    return true;
  }

  /** Runs the room up to now, and hands out what's arrived. Called from the screen's timer. */
  pump(): void {
    const s = this.state;
    const now = Date.now();
    if (s.phase === "interval" && s.timer && now >= s.timer.at) {
      this.state = { ...s, round: s.round + 1 };
      this.startRound();
      return;
    }
    const room = this.room;
    if (!room || s.phase !== "racing" || s.startAt === null) return;
    while (this.toRoom.length && this.toRoom[0].at <= now) {
      const m = this.toRoom.shift()!;
      const me = s.players.find((p) => p.id === "me")!;
      if (m.run === room.run && me.slot >= 0) room.input(me.slot, m.k, m.b);
    }
    if (now >= this.nextStep) {
      this.nextStep = Math.max(this.nextStep + ROOM_TICK_MS, now - ROOM_TICK_MS);
      const target = Math.floor(((now - s.startAt) * TICK_HZ) / 1000);
      let n = 0;
      while (room.world.tick < target && n++ < STEPS_PER_ROOM_TICK * 4 && !isDone(room.world)) room.step();
      this.toPage.push({ at: now + this.delay, f: room.frame() });
    }
    while (this.toPage.length && this.toPage[0].at <= now) this.onFrame(this.toPage.shift()!.f);
    if (isDone(room.world) && !this.toPage.length) this.roundOver();
  }

  private roundOver(): void {
    const s = this.state;
    const world = this.room!.world;
    const bySlot = Array<PlayerState | null>(MAX_RUNNERS).fill(null);
    for (const p of this.running()) bySlot[p.slot] = p;
    const rows = roundRows(world, bySlot);
    const players = s.players.map((p) => {
      const row = rows.find((r) => r.id === p.id);
      if (!row || row.through) return p;
      return { ...p, out: s.round, rank: row.rank };
    });
    const through = rows.filter((r) => r.through);
    const last = s.round >= s.plan.length - 1 || through.length <= 1;
    this.room = null;
    const roundResult = { round: s.round, of: s.plan.length, rows };
    if (!last) {
      this.state = {
        ...s,
        players,
        roundResult,
        phase: "interval",
        startAt: null,
        timer: { kind: "next", at: Date.now() + this.gap },
      };
      this.apply();
      return;
    }
    const winner = players.find((p) => p.id === through[0]?.id) ?? players[0];
    const others = players.filter((p) => p.slot >= 0 && p.id !== winner.id);
    others.sort((a, b) => b.out - a.out || a.rank - b.rank || a.slot - b.slot);
    const row = (p: PlayerState, place: number, round: number): MatchRow => ({
      id: p.id,
      name: p.name,
      color: p.color,
      cpu: p.cpu,
      filler: p.filler,
      place,
      round,
    });
    const matchRows = [row(winner, 1, s.round), ...others.map((p, i) => row(p, i + 2, p.out))];
    const solo = !this.watch;
    this.state = {
      ...s,
      players: players.filter((p) => !p.filler).map((p) => ({ ...p, slot: -1, out: -1, rank: -1, spectator: false })),
      roundResult,
      phase: "results",
      startAt: null,
      course: null,
      grid: [],
      timer: null,
      results: { match: s.match, rows: matchRows, winnerId: winner.id, solo },
    };
    this.apply();
  }

  private apply(): void {
    this.shell.applyState(structuredClone(this.state));
  }
}
