/**
 * A dev aid: `?local` races in this page, against CPU floats, with no server. A `LocalRoom` steps
 * on the room's 50 ms beat and its frames reach the screen by the same path as the room's,
 * `&delay=75` ms late each way (inputs too), to try the prediction against latency. `&laps=`,
 * `&track=<id>` and `&karts=` (1 to 8, you included) set the race. When it ends a results state
 * comes, and Play again starts another race. The clock is this page's own.
 */

import type { Shell } from "@warrick/kit/client/shell";
import { CPU_NAMES, MAX_KARTS, PLAYER_COLORS, ROOM_TICK_MS, STEPS_PER_ROOM_TICK, TICK_HZ } from "../shared/constants";
import {
  DEFAULT_SETTINGS,
  type ClientMsg,
  type Frame,
  type GameState,
  type PlayerState,
  type RaceResult,
  type ResultRow,
  type ServerMsg,
} from "../shared/protocol";
import { isOver, progress, type World } from "../shared/sim";
import { trackById } from "../shared/tracks";
import { LocalRoom } from "./loopback";

export class LocalGame {
  /** Each way, in ms. */
  readonly delay: number;
  private readonly laps: number;
  private readonly trackId: string;
  private readonly karts: number;
  private room: LocalRoom | null = null;
  private shell!: Shell<GameState, ClientMsg, ServerMsg>;
  private onFrame!: (f: Frame) => void;
  private state!: GameState;
  private nextStep = 0;
  private toRoom: { at: number; k: number; b: number }[] = [];
  private toPage: { at: number; f: Frame }[] = [];

  constructor() {
    const q = new URLSearchParams(location.search);
    this.delay = Math.max(0, Number(q.get("delay")) || 0);
    this.laps = Math.max(1, Math.min(9, Number(q.get("laps")) || DEFAULT_SETTINGS.laps));
    this.trackId = trackById(q.get("track") ?? DEFAULT_SETTINGS.track).id;
    this.karts = Math.max(1, Math.min(MAX_KARTS, Number(q.get("karts")) || 6));
  }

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
          this.newRace();
        }
      },
      { capture: true },
    );
    this.newRace();
  }

  private newRace(): void {
    const round = (this.state?.round ?? 0) + 1;
    const players: PlayerState[] = [];
    for (let slot = 0; slot < this.karts; slot++) {
      const me = slot === 0;
      const id = me ? "me" : `cpu${slot}`;
      players.push({
        id,
        name: me ? "You (local)" : `CPU ${CPU_NAMES[slot - 1]}`,
        color: PLAYER_COLORS[slot],
        cpu: me ? null : "normal",
        connected: true,
        spectator: false,
        slot,
        wins: this.state?.players.find((p) => p.id === id)?.wins ?? 0,
        filler: !me,
      });
    }
    const settings = { ...DEFAULT_SETTINGS, laps: this.laps, track: this.trackId, fill: this.karts };
    const now = Date.now();
    this.state = {
      code: "LOCAL",
      createdAt: now,
      lastActive: now,
      phase: "playing",
      hostId: "me",
      settings,
      players,
      nextPlayerNum: this.karts + 1,
      round,
      track: this.trackId,
      startAt: now,
      saved: null,
      results: null,
    };
    this.room = new LocalRoom(
      trackById(this.trackId),
      players.map((p) => ({ slot: p.slot, cpu: p.cpu })),
      (Math.random() * 2 ** 32) >>> 0,
      this.laps,
    );
    this.toRoom = [];
    this.toPage = [];
    this.nextStep = now;
    this.shell.applyState(structuredClone(this.state));
  }

  send(msg: ClientMsg): boolean {
    if (msg.t === "in") this.toRoom.push({ at: Date.now() + this.delay, k: msg.k, b: msg.b });
    return true;
  }

  /** Runs the room up to now, and hands out what's arrived. Called from the screen's timer. */
  pump(): void {
    const room = this.room;
    if (!room || this.state.phase !== "playing") return;
    const now = Date.now();
    while (this.toRoom.length && this.toRoom[0].at <= now) {
      const m = this.toRoom.shift()!;
      room.input(0, m.k, m.b);
    }
    if (now >= this.nextStep) {
      this.nextStep = Math.max(this.nextStep + ROOM_TICK_MS, now - ROOM_TICK_MS);
      const target = Math.floor(((now - this.state.startAt!) * TICK_HZ) / 1000);
      let n = 0;
      while (room.world.tick < target && n++ < STEPS_PER_ROOM_TICK * 4 && !isOver(room.world)) room.step();
      this.toPage.push({ at: now + this.delay, f: room.frame() });
    }
    while (this.toPage.length && this.toPage[0].at <= now) this.onFrame(this.toPage.shift()!.f);
    // A moment after the end, as the room does, the results.
    if (isOver(room.world) && now > this.state.startAt! + ((room.world.end + 90) * 1000) / TICK_HZ) this.finish();
  }

  private finish(): void {
    const res = raceResult(this.room!.world, this.state.players, this.state.round, this.trackId);
    this.state = { ...this.state, phase: "results", startAt: null, results: res };
    this.shell.applyState(structuredClone(this.state));
  }
}

/**
 * The results as the room words them: finishers by finish time (the same tick shares a place),
 * then the rest by how far they got. One human here, so it's solo: no win counts.
 */
function raceResult(w: World, players: PlayerState[], round: number, track: string): RaceResult {
  const t = w.track;
  const rows: (ResultRow & { prog: number })[] = [];
  for (const p of players) {
    const k = w.karts[p.slot];
    if (!k) continue;
    const finished = k.fin > 0;
    rows.push({
      id: p.id,
      name: p.name,
      color: p.color,
      cpu: p.cpu,
      filler: p.filler,
      place: 0,
      time: finished ? k.fin : null,
      best: k.best > 0 ? k.best : null,
      laps: finished ? w.laps : Math.max(0, Math.min(w.laps, k.lap - 1)),
      finished,
      prog: progress(k, t),
    });
  }
  rows.sort((a, b) => b.prog - a.prog);
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    r.place = prev && r.finished && prev.finished && prev.time === r.time ? prev.place : i + 1;
  });
  return {
    round,
    track,
    laps: w.laps,
    rows: rows.map(({ prog: _, ...r }) => r),
    winnerId: null,
    solo: true,
  };
}
