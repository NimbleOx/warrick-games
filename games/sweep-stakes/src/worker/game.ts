import { MAX_PLAYERS } from "@warrick/kit/shared/constants";
import type { BasePlayer, CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32, randomSeed } from "@warrick/kit/shared/rng";
import { Lobby, baseState } from "@warrick/kit/worker/lobby";
import {
  BETWEEN_MS,
  BOARDS,
  COUNTDOWN_MS,
  RECOVER_COUNTDOWN_MS,
  PLAYER_COLORS,
  ROUNDS,
  ROUND_CAP_MS,
  SOLO_RIVALS,
  mineCount,
} from "../shared/constants";
import { generate } from "../shared/gen";
import type { Field } from "../shared/grid";
import {
  DEFAULT_SETTINGS,
  SETTING_CHOICES,
  type BoardMsg,
  type GameState,
  type PlayerState,
  type RoundResult,
  type RoundSnap,
  type ServerMsg,
  type Standing,
} from "../shared/protocol";
import { scoreRound } from "../shared/scoring";
import type { RoundApi, RoundOptions } from "./api";
import { Round } from "./round";

export { GameError, type GameIO } from "@warrick/kit/worker/lobby";

/**
 * The round being played. It holds the minefield and every board's cells, so it lives in memory
 * only: never in `GameState`, which the kit saves and sends to everyone whole.
 */
export interface Live {
  round: RoundApi;
}

/**
 * Where the match gets its rounds, fields and seeds. Tests swap these for fakes or pinned seeds;
 * the game itself never changes them.
 */
export const factory = {
  round: (o: RoundOptions): RoundApi => new Round(o),
  field: (w: number, h: number, mines: number, seed: number, seed2?: number): Field => generate(w, h, mines, seed, seed2),
  seed: (): number => randomSeed(),
};

export function newGameState(code: string, now: number): GameState {
  return { ...baseState(code, now, DEFAULT_SETTINGS), round: 0, nextAt: null, results: [], winnerId: null, solo: false };
}

/**
 * Sweep Stakes' match on top of the kit's lobby: three rounds on growing boards, each a `Round`
 * (round.ts) that answers every move. The game knows players; the round knows slots and the
 * mines, and only `direct` messages carry cell positions, to the board's own player.
 */
export class Game extends Lobby<GameState, ServerMsg, Live> {
  protected readonly choices = SETTING_CHOICES;
  protected readonly colors = PLAYER_COLORS;

  protected createPlayer(base: BasePlayer): PlayerState {
    return { ...base, slot: -1, score: 0, rounds: [], wins: 0 };
  }

  // ---------------------------------------------------------------- the match

  /**
   * Start a match, from the lobby or from the last match's results ("play again" with the same
   * players). One player on their own races `SOLO_RIVALS`, added as CPUs.
   */
  start(byId: string): void {
    const s = this.s;
    const wasSolo = s.solo && s.phase === this.finishedPhase;
    this.beginStart(byId, 1);
    if (this.participants.length === 1) {
      for (const level of SOLO_RIVALS) this.addRival(level);
      s.solo = true;
    } else {
      // Play again after a solo match: the same rivals, still solo.
      s.solo = wasSolo && this.participants.filter((p) => !p.cpu).length === 1;
    }
    this.participants.forEach((p, i) => {
      p.slot = i;
      p.score = 0;
      p.rounds = [];
    });
    s.results = [];
    s.winnerId = null;
    s.round = 1;
    s.phase = "playing";
    this.startRound();
    const n = this.participants.length;
    this.event(
      s.solo ? `Solo: you against ${n - 1} CPUs, ${ROUNDS} rounds` : `${n} players, ${ROUNDS} rounds. Clear the field first!`,
    );
  }

  /** A CPU for a solo match, named the way the lobby names the ones the host adds. */
  private addRival(level: CpuLevel): void {
    const used = new Set(this.s.players.map((p) => p.name));
    const name = `CPU ${this.cpuNames.find((n) => !used.has(`CPU ${n}`)) ?? this.s.nextPlayerNum}`;
    this.s.players.push(this.newPlayer(`p${this.s.nextPlayerNum++}`, name, level));
  }

  protected resetForLobby(): void {
    const s = this.s;
    // A solo match's rivals were the game's doing, not the host's: they don't stay in the lobby.
    if (s.solo) s.players = s.players.filter((p) => !p.cpu);
    s.round = 0;
    s.results = [];
    s.winnerId = null;
    s.nextAt = null;
    s.solo = false;
    for (const p of s.players) p.slot = -1;
  }

  /** The room restarted mid-round and the boards were lost: that round starts over on a new field. */
  recover(): void {
    const s = this.s;
    if (s.phase !== "playing" || this.live || s.nextAt !== null) return;
    this.event(`The server restarted, so round ${s.round} starts over`);
    // A restart drops everyone, and this runs on the first one back: give the rest time to arrive.
    this.startRound(RECOVER_COUNTDOWN_MS);
  }

  /** Round `s.round` begins: a new field, everyone still in the match at the opening, the countdown on. */
  private startRound(countdown = COUNTDOWN_MS): void {
    const s = this.s;
    const now = this.io.now();
    const { w, h } = BOARDS[s.round - 1];
    // Two seeds: one alone is few enough to list (see `generate`).
    const field = factory.field(w, h, mineCount(s.round, s.settings.mines), factory.seed(), factory.seed());
    const goAt = now + countdown;
    const round = factory.round({
      round: s.round,
      field,
      goAt,
      capAt: goAt + ROUND_CAP_MS[s.round - 1],
      aim: s.settings.aim,
      slots: this.seated().map((p) => ({ slot: p.slot, cpu: p.cpu })),
      rng: mulberry32(factory.seed()),
    });
    s.nextAt = null;
    this.live = { round };
    this.outbox.push({ t: "snap", snap: this.snapshot()!, now });
    this.touch();
  }

  /** The round is over: its standings, and the next round or the match's end. */
  private finishRound(): void {
    const s = this.s;
    const round = this.live!.round;
    const now = this.io.now();
    const results = round.results();
    const bySlot = new Map(results.map((r) => [r.slot, r]));
    const standings: Standing[] = [];
    for (const sc of scoreRound(results, round.safe)) {
      const p = s.players.find((o) => o.slot === sc.slot);
      const r = bySlot.get(sc.slot)!;
      if (!p) continue; // they left the game
      p.score += sc.points;
      p.rounds.push(sc.points);
      standings.push({
        id: p.id,
        name: p.name,
        color: p.color,
        cpu: !!p.cpu,
        place: sc.place,
        finished: sc.finished,
        secs: sc.finished ? Math.round(r.at / 100) / 10 : null,
        cleared: r.cleared,
        safe: round.safe,
        hits: r.hits,
        sent: r.sent,
        points: sc.points,
        total: p.score,
      });
    }
    // Places count everyone who played the round; renumber them for those still here.
    standings.forEach((st, i) => (st.place = i + 1));
    const result: RoundResult = { round: s.round, standings };
    s.results.push(result);
    this.live = null;
    const top = standings[0];
    if (s.round < ROUNDS) {
      s.nextAt = now + BETWEEN_MS;
      if (top) this.event(`${top.name} ${top.finished ? "wins" : "leads"} round ${s.round}`);
    } else {
      this.finishMatch();
    }
    this.touch();
  }

  /** After the last round: the highest total wins (a tie at the top wins nobody), and back to "results". */
  private finishMatch(): void {
    const s = this.s;
    const seated = this.seated();
    const best = Math.max(...seated.map((p) => p.score));
    const top = seated.filter((p) => p.score === best);
    const winner = top.length === 1 ? top[0] : null;
    s.phase = "results";
    s.nextAt = null;
    s.winnerId = winner?.id ?? null;
    for (const p of s.players) p.slot = -1;
    if (winner) {
      winner.wins++;
      this.event(`${winner.name} wins the match with ${winner.score} points!`);
    } else if (top.length > 1) {
      this.event(`The match is a tie: ${top.map((p) => p.name).join(" and ")} on ${best} points`);
    } else {
      this.event("The match is over");
    }
  }

  /** Everyone with a board in this match, by slot. */
  private seated(): PlayerState[] {
    return this.s.players.filter((p) => p.slot >= 0).sort((a, b) => a.slot - b.slot);
  }

  // ---------------------------------------------------------------- players

  /** A player left mid-match: their board stops (they keep what they cleared), and that can end the round. */
  leave(id: string): void {
    const p = this.player(id);
    if (p && p.slot >= 0 && this.live) {
      this.live.round.leave(p.slot, this.io.now());
      this.drain();
    }
    super.leave(id);
    if (this.live?.round.over) this.finishRound();
    // Nobody left to play for: the match is called off.
    if (this.s.phase === "playing" && !this.seated().some((o) => !o.cpu)) {
      this.live = null;
      this.s.phase = "lobby";
      this.resetForLobby();
      this.promoteSpectators();
      this.event("Everyone left, so the match is off");
      this.touch();
    }
  }

  // ---------------------------------------------------------------- moves

  open(id: string, r: unknown, c: unknown): void {
    const at = this.moveTarget(id, r, c);
    if (!at) return;
    at.round.open(at.slot, at.c, this.io.now());
    this.afterMove();
  }

  chord(id: string, r: unknown, c: unknown): void {
    const at = this.moveTarget(id, r, c);
    if (!at) return;
    at.round.chord(at.slot, at.c, this.io.now());
    this.afterMove();
  }

  flag(id: string, r: unknown, c: unknown, on: unknown): void {
    const at = this.moveTarget(id, r, c);
    if (!at) return;
    // Anything but true or false is refused by the round, which answers with the board.
    at.round.flag(at.slot, at.c, on as boolean, this.io.now());
    this.afterMove();
  }

  /** Who a move is for and on what, or null if it isn't for this round or isn't a real cell. */
  private moveTarget(id: string, r: unknown, c: unknown): { round: RoundApi; slot: number; c: number } | null {
    const s = this.s;
    const p = this.player(id);
    const round = this.live?.round;
    if (!p || p.slot < 0 || !round || s.phase !== "playing" || r !== s.round) return null;
    const { w, h } = BOARDS[s.round - 1];
    if (typeof c !== "number" || !Number.isInteger(c) || c < 0 || c >= w * h) return null;
    return { round, slot: p.slot, c };
  }

  private afterMove(): void {
    this.drain();
    if (this.live?.round.over) this.finishRound();
  }

  /** CPUs, the round's clocks, and the gap between rounds; called on the room's tick. */
  tick(): void {
    const s = this.s;
    if (s.phase !== "playing") return;
    const now = this.io.now();
    if (s.nextAt !== null && now >= s.nextAt) {
      s.round++;
      this.startRound();
      this.event(`Round ${s.round} of ${ROUNDS}: a bigger field`);
    }
    const round = this.live?.round;
    if (round) {
      round.tick(now);
      this.drain();
      if (round.over) this.finishRound();
    } else if (s.nextAt === null) {
      this.recover();
    }
  }

  /**
   * Queue what the round has for everyone as one frame, and each board's own news for its player
   * only. Ops carry counts, not cells, until the "over" op; cells go in `direct` alone.
   */
  private drain(): void {
    const round = this.live?.round;
    if (!round) return;
    if (round.ops.length) {
      this.outbox.push({ t: "f", r: this.s.round, o: round.ops });
      round.ops = [];
    }
    for (const { slot, msg } of round.direct) {
      const p = this.s.players.find((o) => o.slot === slot);
      if (p) this.direct.push({ pid: p.id, msg });
    }
    round.direct = [];
  }

  // ---------------------------------------------------------------- views

  /** What everyone may know about the round, or null between rounds. */
  snapshot(): RoundSnap | null {
    const round = this.live?.round;
    if (!round) return null;
    const who = Array<string | null>(MAX_PLAYERS).fill(null);
    for (const p of this.s.players) if (p.slot >= 0 && p.slot < MAX_PLAYERS) who[p.slot] = p.id;
    return round.snapshot(who);
  }

  /** A player's own board in full, or null if they have none in this round. */
  boardFor(pid: string): BoardMsg | null {
    const p = this.player(pid);
    const round = this.live?.round;
    if (!p || p.slot < 0 || !round) return null;
    return round.board(p.slot);
  }
}
