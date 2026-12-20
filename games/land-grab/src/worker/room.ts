import type { GameIO } from "@warrick/kit/worker/lobby";
import { Room } from "@warrick/kit/worker/room";
import { RESYNC_MS, SAVE_EVERY, TICK_MS } from "../shared/constants";
import type { ClientMsg, GameState } from "../shared/protocol";
import { Game, newGameState, restore, type Live, type SavedMatch } from "./game";

/**
 * The newest room made for each Durable Object's `ctx`. In production there's only ever one. The
 * dev server, when worker code is edited, makes a new instance on the same `ctx` (same storage,
 * same sockets) and leaves the old one's timers running: without this, the old instance would go
 * on ticking its own copy of the match beside the new one's, and both would send frames and save.
 * It's kept on `globalThis` because a hot update loads this module afresh.
 */
const shared = globalThis as { __landGrabRooms?: WeakMap<object, object> };
const newest = (shared.__landGrabRooms ??= new WeakMap<object, object>());

/**
 * One Durable Object per game code (the kit's Room does sockets, storage and cleanup). While a
 * match is on and someone is connected, the tick loop runs it: the CPU nations think, the match
 * steps, and every socket gets the tick's frame. The loop stops when the match ends or everyone
 * goes, so idle games can hibernate.
 *
 * The match lives in memory. Every SAVE_EVERY ticks of battle the room also saves a snapshot of
 * it ("saved"), in the same write as the state, so a restart (every deploy) or a wake from
 * hibernation brings it back a few seconds earlier (`restore`). Nothing is saved while spots are
 * picked: a match lost then starts over.
 */
export class GameRoom extends Room<GameState, Game, Live> {
  protected readonly tickMs = TICK_MS;
  /** What's in storage under "saved". */
  private saved: SavedMatch | null = null;
  /** When each socket was last sent a snapshot it asked for. */
  private lastResync = new WeakMap<WebSocket, number>();

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    newest.set(ctx, this);
    ctx.blockConcurrencyWhile(async () => {
      this.saved = ((await ctx.storage.get<SavedMatch | null>("saved")) as SavedMatch | null | undefined) ?? null;
    });
  }

  protected newState(code: string, now: number): GameState {
    return newGameState(code, now);
  }

  protected makeGame(state: GameState, io: GameIO, live: Live | null): Game {
    return new Game(state, io, live ?? restore(state, this.saved));
  }

  protected wantsLoop(state: GameState): boolean {
    // An instance that has been replaced (see `newest`) stops ticking: the new one has the match.
    if (newest.get(this.ctx) !== this) return false;
    return state.phase === "playing" && !!this.live;
  }

  /** A match brought back after a restart says so (or, with nothing saved, starts over). */
  protected afterHello(game: Game): void {
    game.recover();
  }

  /**
   * The battle every SAVE_EVERY ticks, from its first tick. Forgotten once no match is being
   * played (not merely because the match isn't in memory: that's just after a restart).
   */
  protected changedKeys(): Record<string, unknown> | null {
    const s = this.state;
    if (s?.phase !== "playing") {
      if (!this.saved) return null;
      this.saved = null;
      return { saved: null };
    }
    const match = this.live?.match;
    if (!match || match.stage !== "battle") return null;
    if (this.saved?.round === s.round && match.n < this.saved.snap.n + SAVE_EVERY) return null;
    this.saved = { round: s.round, snap: match.snapshot() };
    return { saved: this.saved };
  }

  protected welcome(game: Game): object {
    // The welcome carries the match; don't send it twice.
    game.outbox = game.outbox.filter((m) => m.t !== "snap");
    return { snap: game.snapshot() };
  }

  protected handle(ws: WebSocket, game: Game, pid: string, raw: { t: string }): void {
    const msg = raw as ClientMsg;
    switch (msg.t) {
      case "spawn":
        return game.spawn(pid, msg.cell);
      case "attack":
        return game.attack(pid, msg.to, msg.pct);
      case "boat":
        return game.boat(pid, msg.cell, msg.pct);
      case "build":
        return game.build(pid, msg.kind, msg.cell);
      case "truce":
        return game.truce(pid, msg.to, msg.op);
      case "resync": {
        // A snapshot is many times the size of a frame, so each socket gets one a second at
        // most. The client asks again until one comes.
        const now = Date.now();
        if (now - (this.lastResync.get(ws) ?? -Infinity) < RESYNC_MS) return;
        const snap = game.snapshot();
        if (!snap) return;
        this.lastResync.set(ws, now);
        ws.send(JSON.stringify({ t: "snap", snap }));
        return;
      }
    }
  }
}
