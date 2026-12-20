import type { GameIO } from "@warrick/kit/worker/lobby";
import { Room, type RateLimit } from "@warrick/kit/worker/room";
import type { ClientMsg, GameState } from "../shared/protocol";
import { Game, newGameState } from "./game";

/**
 * One Durable Object per game code (the kit's Room does sockets, storage and cleanup). The shot
 * clock, CPU shots and the pause while a shot plays out all run off its alarm, which the kit
 * holds while nobody is connected, so an empty room doesn't play on.
 */
export class GameRoom extends Room<GameState, Game> {
  /**
   * Aim updates come a few times a second while someone lines up a shot; this leaves room for
   * those and the rest, but not for a flood of them to everyone.
   */
  protected readonly rateLimits: { any: RateLimit; lobby: RateLimit } = {
    any: { burst: 40, perSec: 20 },
    lobby: { burst: 10, perSec: 2 },
  };

  protected newState(code: string, now: number): GameState {
    return newGameState(code, now);
  }

  protected makeGame(state: GameState, io: GameIO): Game {
    return new Game(state, io);
  }

  protected timerAt(state: GameState): number | null {
    return state.timer?.at ?? null;
  }

  /** The first one back in an empty room (or one that just restarted) picks the rack up again. */
  protected afterHello(game: Game, pid: string): void {
    const here = this.connectedIds();
    if (here.size === 1 && here.has(pid)) game.resume();
  }

  protected handle(_ws: WebSocket, game: Game, pid: string, raw: { t: string }): void {
    const msg = raw as ClientMsg;
    switch (msg.t) {
      case "aim":
        return game.aim(pid, msg.aim);
      case "shoot":
        return game.shoot(pid, msg.shot, msg.cue);
      case "side":
        return game.setSide(pid, msg.side);
    }
  }
}
