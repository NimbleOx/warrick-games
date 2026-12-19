/**
 * A dev aid: `?local` plays a round in this page, against CPU karts, with no server. A
 * `LocalRoom` steps on the room's 50 ms beat and its frames reach the screen by the same path as
 * the room's, `&delay=75` ms late each way (inputs too), to try the prediction against latency.
 * Play again starts another round; the clock is this page's own.
 */

import type { Shell } from "@warrick/kit/client/shell";
import { ARENAS } from "../shared/arenas";
import { CPU_NAMES, PLAYER_COLORS, ROOM_TICK_MS, STEPS_PER_ROOM_TICK, TICK_HZ } from "../shared/constants";
import {
  DEFAULT_SETTINGS,
  roundTicks,
  type ClientMsg,
  type Frame,
  type GameState,
  type PlayerState,
  type ServerMsg,
} from "../shared/protocol";
import { compareScores, isOver } from "../shared/sim";
import { LocalRoom } from "./loopback";

const KARTS = 6;

export class LocalGame {
  /** Each way, in ms. */
  readonly delay: number;
  private room: LocalRoom | null = null;
  private shell!: Shell<GameState, ClientMsg, ServerMsg>;
  private onFrame!: (f: Frame) => void;
  private state!: GameState;
  private nextStep = 0;
  private toRoom: { at: number; k: number; b: number }[] = [];
  private toPage: { at: number; f: Frame }[] = [];

  constructor() {
    this.delay = Number(new URLSearchParams(location.search).get("delay")) || 0;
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
          this.newRound();
        }
      },
      { capture: true },
    );
    this.newRound();
  }

  private newRound(): void {
    const round = (this.state?.round ?? 0) + 1;
    const players: PlayerState[] = [];
    for (let slot = 0; slot < KARTS; slot++) {
      const me = slot === 0;
      players.push({
        id: me ? "me" : `cpu${slot}`,
        name: me ? "You (local)" : `CPU ${CPU_NAMES[slot - 1]}`,
        color: PLAYER_COLORS[slot],
        cpu: me ? null : "normal",
        connected: true,
        spectator: false,
        slot,
        wins: this.state?.players.find((p) => p.id === (me ? "me" : `cpu${slot}`))?.wins ?? 0,
        filler: !me,
      });
    }
    const settings = { ...DEFAULT_SETTINGS, roundSeconds: Number(new URLSearchParams(location.search).get("secs")) || 120 };
    const now = Date.now();
    this.state = {
      code: "LOCAL",
      createdAt: now,
      lastActive: now,
      phase: "playing",
      hostId: "me",
      settings,
      players,
      nextPlayerNum: KARTS + 1,
      round,
      arena: ARENAS[0].id,
      startAt: now,
      saved: null,
      results: null,
    };
    this.room = new LocalRoom(
      ARENAS[0],
      players.map((p) => ({ slot: p.slot, cpu: p.cpu })),
      (Math.random() * 2 ** 32) >>> 0,
      roundTicks(settings),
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
    if (isOver(room.world) && now > this.state.startAt! + ((room.world.end + 90) * 1000) / TICK_HZ) this.finish();
  }

  private finish(): void {
    const w = this.room!.world;
    const rows = this.state.players
      .map((p) => {
        const k = w.karts[p.slot]!;
        return { id: p.id, name: p.name, color: p.color, cpu: p.cpu, filler: p.filler, kos: k.kos, wrecks: k.wrecks, place: 0 };
      })
      .sort(compareScores);
    rows.forEach((r, i) => (r.place = i && compareScores(rows[i - 1], r) === 0 ? rows[i - 1].place : i + 1));
    this.state = {
      ...this.state,
      phase: "results",
      startAt: null,
      results: { round: this.state.round, arena: this.state.arena, rows, winnerId: null, solo: true },
    };
    this.shell.applyState(structuredClone(this.state));
  }
}
