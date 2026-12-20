// What the screen's two halves agree on. `main.ts` (with `predict.ts` and `input.ts`) knows the
// match and hands the renderer a `Scene` every animation frame; `render.ts` draws it and keeps
// nothing of the match, only its own effects. `attract.ts` feeds the same renderer a local world.
import type { Hole } from "../shared/hole";
import type { SimEvent } from "../shared/sim";

/** A ball to draw. The numbers are the sim's (`Ball`), already blended by the prediction. */
export interface SceneBall {
  slot: number;
  x: number;
  y: number;
  /** Height off the felt (0 on the ground): draw it bigger, with its shadow apart. */
  z: number;
  /** The sim's ball state (on the tee, at rest, rolling, in the air, in a tunnel, waiting, holed, out). */
  state: number;
  color: string;
  /** Shown as a small tag by a ball that isn't mine. */
  name: string;
  /** The viewer's own ball: drawn on top, with a ring when it can be putted. */
  mine: boolean;
  /** Its player has dropped their connection: drawn dimmed. */
  away: boolean;
}

/** The putt being lined up: the guide line at the viewer's ball. */
export interface Aim {
  /** The way the ball would go (radians, the sim's convention). */
  angle: number;
  /** 0–1, as `putt` takes it. Below the sim's least power the guide shows a putt too soft to count. */
  power: number;
  /** False: the drag is on but a putt can't be played right now (drawn faint). */
  ready: boolean;
}

export interface Scene {
  hole: Hole;
  /** The world's tick, with a fraction, for the movers. */
  tick: number;
  /** The tick putting opens and the tick the clock runs out (the sim's `go` and `end`). */
  go: number;
  end: number;
  balls: SceneBall[];
  /** True when the viewer's ball is at rest and may be putted: the renderer invites the drag. */
  canPutt: boolean;
  aim: Aim | null;
  /**
   * What happened since the last `draw`, each event given once: the renderer starts its effects
   * (splashes, sand puffs, sparks, the drop into the cup) from these. Sounds are `main.ts`'s job.
   */
  events: SimEvent[];
}

export interface Renderer {
  /** The hole to draw (null: nothing). Builds whatever is cached per hole; clears the effects. */
  setHole(hole: Hole | null): void;
  /** The canvas's CSS size or the pixel ratio changed. Also decides which way up the hole is shown. */
  resize(): void;
  /** Draw one frame. Never waits on anything and never changes the scene. */
  draw(scene: Scene): void;
  /** A point on the page (a pointer event's clientX/Y) as a point in the world. */
  toWorld(clientX: number, clientY: number): { x: number; y: number };
  /** A point in the world as CSS pixels from the canvas's top-left corner, for HTML laid over it. */
  toScreen(x: number, y: number): { x: number; y: number };
  /** CSS pixels per world unit, as drawn now. */
  readonly scale: number;
}
