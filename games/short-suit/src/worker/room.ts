import type { GameIO } from "@warrick/kit/worker/lobby";
import { Room } from "@warrick/kit/worker/room";
import type { ClientMsg, GameState, Hands } from "../shared/protocol";
import { Game, newGameState } from "./game";

const HANDS_KEY = "hands";

/**
 * One Durable Object per game code (the kit's Room does sockets, storage and cleanup). The play
 * and pass clocks, CPU turns, the trick on show and the pause between hands all run off its alarm.
 *
 * The current hand's cards are the room's `live` state. The kit doesn't save `live`, and the
 * cards can't go in the state (every socket gets the state), so this room keeps them under their
 * own key, written in the same write as the state whenever they changed. A deploy mid-hand then
 * resumes with the same cards.
 *
 * A player who leaves mid-game hands their seat to a CPU, under the same player id. Their token
 * is dropped (and any other tab of theirs closed), so nobody can drive that seat again: back,
 * they're a new watcher.
 */
export class GameRoom extends Room<GameState, Game, Hands> {
  /** The hands as last saved, so they're only written when they change. */
  private savedHands: Hands | null = null;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.live = (await ctx.storage.get<Hands>(HANDS_KEY)) ?? null;
      this.savedHands = this.live;
    });
  }

  protected newState(code: string, now: number): GameState {
    return newGameState(code, now);
  }

  protected makeGame(state: GameState, io: GameIO, live: Hands | null): Game {
    return new Game(state, io, live);
  }

  protected timerAt(state: GameState): number | null {
    return state.timer?.at ?? null;
  }

  protected handle(_ws: WebSocket, game: Game, pid: string, raw: { t: string }): void {
    const msg = raw as ClientMsg;
    switch (msg.t) {
      case "pass":
        return game.pass(pid, msg.cards);
      case "play":
        return game.play(pid, msg.card);
      case "ready":
        return game.ready(pid);
    }
  }

  protected changedKeys(): Record<string, unknown> | null {
    const keys: Record<string, unknown> = {};
    if (this.retireLeavers()) keys.tokens = this.tokens;
    // The game replaces the hands whenever they change, so a new object means new cards.
    if (this.live !== this.savedHands) {
      this.savedHands = this.live;
      keys[HANDS_KEY] = this.live;
    }
    return Object.keys(keys).length ? keys : null;
  }

  /**
   * Forget the tokens of seats a CPU has taken over (only a leaver's token can point at a CPU),
   * and close the leaver's other tabs. True if a token went.
   */
  private retireLeavers(): boolean {
    const s = this.state;
    if (!s) return false;
    const cpus = new Set(s.players.filter((p) => p.cpu).map((p) => p.id));
    let changed = false;
    for (const [token, id] of Object.entries(this.tokens)) {
      if (!cpus.has(id)) continue;
      delete this.tokens[token];
      changed = true;
    }
    if (!changed) return false;
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const pid = (ws.deserializeAttachment() as { pid?: string | null } | null)?.pid;
      if (pid && cpus.has(pid)) ws.close(1000, "Left the game");
    }
    return true;
  }
}
