import type { GameIO } from "@warrick/kit/worker/lobby";
import { Room } from "@warrick/kit/worker/room";
import type { ClientMsg, Fleets, GameState } from "../shared/protocol";
import { Game, newGameState } from "./game";

const FLEETS_KEY = "fleets";

/**
 * One Durable Object per game code (the kit's Room does sockets, storage and cleanup). The
 * placing clock, the shot clock, firing for an away player and CPU shots all run off its alarm.
 *
 * The fleets are the room's `live` state. The kit doesn't save `live`, and the fleets can't go in
 * the state (every socket gets the state), so this room keeps them under their own key, written
 * in the same write as the state whenever they changed. A deploy mid-game then resumes with the
 * same fleets.
 */
export class GameRoom extends Room<GameState, Game, Fleets> {
  /** The fleets as last saved, so they're only written when they change. */
  private savedFleets: Fleets | null = null;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.live = (await ctx.storage.get<Fleets>(FLEETS_KEY)) ?? null;
      this.savedFleets = this.live;
    });
  }

  protected newState(code: string, now: number): GameState {
    return newGameState(code, now);
  }

  protected makeGame(state: GameState, io: GameIO, live: Fleets | null): Game {
    return new Game(state, io, live);
  }

  protected timerAt(state: GameState): number | null {
    return state.timer?.at ?? null;
  }

  protected handle(_ws: WebSocket, game: Game, pid: string, raw: { t: string }): void {
    const msg = raw as ClientMsg;
    switch (msg.t) {
      case "place":
        return game.place(pid, msg.fleet);
      case "ready":
        return game.setReady(pid, msg.ready);
      case "fire":
        return game.fire(pid, msg.cell);
    }
  }

  protected changedKeys(): Record<string, unknown> | null {
    // The game replaces the fleets whenever they change, so a new object means new fleets.
    if (this.live === this.savedFleets) return null;
    this.savedFleets = this.live;
    return { [FLEETS_KEY]: this.live };
  }
}
