/**
 * A dev aid: `?local` races in this page, against CPU sleds, with no server. A `LocalRoom` steps
 * on the room's 50 ms beat and its frames reach the screen by the same path as the room's,
 * `&delay=75` ms late each way (inputs too), to try the prediction against latency.
 * `&course=<id>` and `&sleds=` (1 to 8, you included) set the race. When it ends a results state
 * comes, and Play again starts another race. The clock is this page's own.
 */

import type { Shell } from "@warrick/kit/client/shell";
import { CPU_NAMES, MAX_SLEDS, PLAYER_COLORS, ROOM_TICK_MS, STEPS_PER_ROOM_TICK, TICK_HZ } from "../shared/constants";
import { courseById, runShare } from "../shared/courses";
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
import { isOver, type World } from "../shared/sim";
import { LocalRoom } from "./loopback";

export class LocalGame {
  /** Each way, in ms. */
  readonly delay: number;
  private readonly courseId: string;
  private readonly sleds: number;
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
    this.courseId = courseById(q.get("course") ?? DEFAULT_SETTINGS.course).id;
    this.sleds = Math.max(1, Math.min(MAX_SLEDS, Number(q.get("sleds")) || 6));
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
    for (let slot = 0; slot < this.sleds; slot++) {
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
    const settings = { ...DEFAULT_SETTINGS, course: this.courseId, fill: this.sleds };
    const now = Date.now();
    this.state = {
      code: "LOCAL",
      createdAt: now,
      lastActive: now,
      phase: "playing",
      hostId: "me",
      settings,
      players,
      nextPlayerNum: this.sleds + 1,
      round,
      course: this.courseId,
      startAt: now,
      saved: null,
      results: null,
    };
    this.room = new LocalRoom(
      courseById(this.courseId),
      players.map((p) => ({ slot: p.slot, cpu: p.cpu })),
      (Math.random() * 2 ** 32) >>> 0,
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
    const res = raceResult(this.room!.world, this.state.players, this.state.round, this.courseId);
    this.state = { ...this.state, phase: "results", startAt: null, results: res };
    this.shell.applyState(structuredClone(this.state));
  }
}

/**
 * The results as the room words them: finishers by finish time (the same tick shares a place),
 * then the rest by how far down they got. One human here, so it's solo: no win counts.
 */
function raceResult(w: World, players: PlayerState[], round: number, course: string): RaceResult {
  const rows: (ResultRow & { along: number })[] = [];
  for (const p of players) {
    const s = w.sleds[p.slot];
    if (!s) continue;
    const finished = s.fin > 0;
    rows.push({
      id: p.id,
      name: p.name,
      color: p.color,
      cpu: p.cpu,
      filler: p.filler,
      place: 0,
      time: finished ? s.fin : null,
      down: finished ? 1 : runShare(w.course, s.along),
      top: Math.round(s.top),
      falls: s.falls,
      finished,
      along: s.along,
    });
  }
  rows.sort((a, b) =>
    a.finished && b.finished ? a.time! - b.time! : a.finished !== b.finished ? (a.finished ? -1 : 1) : b.along - a.along,
  );
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    r.place = prev && r.finished && prev.finished && prev.time === r.time ? prev.place : i + 1;
  });
  return { round, course, rows: rows.map(({ along: _, ...r }) => r), winnerId: null, solo: true };
}
