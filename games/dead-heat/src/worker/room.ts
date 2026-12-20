import { mulberry32, randomSeed } from "@warrick/kit/shared/rng";
import type { GameIO } from "@warrick/kit/worker/lobby";
import { Room } from "@warrick/kit/worker/room";
import { FRAME_MS } from "../shared/constants";
import type { ClientMsg, GameState } from "../shared/protocol";
import type { Race } from "../shared/race";
import { Game, newGameState } from "./game";

/**
 * One Durable Object per game code (the kit's Room does sockets, storage and cleanup). While a
 * round is on and someone is connected, the loop advances the race and sends a frame every
 * FRAME_MS; the countdown and the results run off the alarm. The race (the kit's `live`) lives in
 * memory only.
 */
export class GameRoom extends Room<GameState, Game, Race> {
  protected readonly tickMs = FRAME_MS;
  private rng = mulberry32(randomSeed());

  protected newState(code: string, now: number): GameState {
    return newGameState(code, now);
  }

  protected makeGame(state: GameState, io: GameIO, live: Race | null): Game {
    return new Game(state, io, live, this.rng);
  }

  protected timerAt(state: GameState): number | null {
    return state.timer?.at ?? null;
  }

  protected wantsLoop(state: GameState): boolean {
    return state.phase === "running" && !!this.live;
  }

  /** A round that stopped (everyone had gone, or the room restarted) picks back up. */
  protected afterHello(game: Game): void {
    if (!this.looping) game.recover();
  }

  protected welcome(game: Game): object {
    const s = game.s;
    const live = (s.phase === "countdown" || s.phase === "running") && game.race && s.startAt !== null;
    return { race: live ? game.race!.snapshot(s.run, s.startAt!) : null };
  }

  protected handle(_ws: WebSocket, game: Game, pid: string, raw: { t: string }): void {
    const msg = raw as ClientMsg;
    if (msg.t === "run") game.run(pid, msg);
  }
}
