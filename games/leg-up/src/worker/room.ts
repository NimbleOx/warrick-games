import type { GameIO } from "@warrick/kit/worker/lobby";
import { Room } from "@warrick/kit/worker/room";
import { AWAY_MS, ROOM_TICK_MS } from "../shared/constants";
import type { ClientMsg, GameState } from "../shared/protocol";
import { Game, newGameState, type Live } from "./game";

/**
 * One Durable Object per game code (the kit's Room does sockets, storage and cleanup). While a
 * level is on and someone is connected, the tick loop steps the world three times and sends
 * everyone a frame every `ROOM_TICK_MS`. The loop keeps the object awake; it stops when the level
 * is cleared or everyone goes, so idle rooms can hibernate. The world lives in memory only (it
 * changes 60 times a second): a level lost to a restart starts again on the first hello or
 * message after it. The alarm moves a cleared level on, and sits out whoever was away too long.
 */
export class GameRoom extends Room<GameState, Game, Live> {
  protected readonly tickMs = ROOM_TICK_MS;

  protected newState(code: string, now: number): GameState {
    return newGameState(code, now);
  }

  protected makeGame(state: GameState, io: GameIO, live: Live | null): Game {
    return new Game(state, io, live);
  }

  protected wantsLoop(state: GameState): boolean {
    return state.phase === "playing" && !!this.live;
  }

  /** The cleared level's deadline, or the soonest an away player is sat out. */
  protected timerAt(state: GameState): number | null {
    let at: number | null = state.phase === "cleared" ? state.phaseDeadline : null;
    if (state.phase === "playing" || state.phase === "cleared") {
      for (const p of state.players) {
        if (p.awaySince !== null) at = Math.min(at ?? Infinity, p.awaySince + AWAY_MS);
      }
    }
    return at;
  }

  /** A level whose world was lost (the object restarted) starts again. */
  protected afterHello(game: Game): void {
    game.recover();
  }

  protected welcome(game: Game): object {
    // The welcome carries the run; one that `recover` just began needn't go to this socket twice.
    // Anyone else here still needs it.
    if (this.connectedIds().size <= 1) game.outbox = game.outbox.filter((m) => m.t !== "run");
    return { snap: game.snapshot() };
  }

  protected handle(_ws: WebSocket, game: Game, pid: string, raw: { t: string }): void {
    const msg = raw as ClientMsg;
    switch (msg.t) {
      case "in":
        // An object that woke from hibernation with its sockets still open hears no hello first.
        game.recover();
        return game.input(pid, msg.run, msg.k, msg.b);
      case "here":
        game.recover();
        return game.ping(pid, msg.slot);
      case "restart":
        return game.restart(pid);
      case "level":
        return game.pickLevel(pid, msg.i);
      case "next":
        return game.next(pid);
    }
  }
}
