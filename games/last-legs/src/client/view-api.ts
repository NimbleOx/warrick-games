/**
 * What the screen's two halves share. `view.ts` draws (the course, its hazards, the runners,
 * effects, the camera); `main.ts` is the shell, the loop, the HUD and the controls, and hands the
 * view one `DrawFrame` per animation frame. The view keeps nothing of the round but what it needs
 * to animate (a runner's wobble, the camera, particles): everything it draws comes in the frame.
 */

import type { Course } from "../shared/course";
import type { Runner, SimEvent } from "../shared/sim";

export interface DrawRunner {
  slot: number;
  /** As the tag over it reads ("You" for your own). */
  name: string;
  color: string;
  /** This browser's own runner. */
  me: boolean;
  /** Their player has dropped out (a CPU is running for them). */
  away: boolean;
  /** The runner's state now: its mode, facing, speeds and timers (sim.ts). Read it; don't keep it. */
  r: Runner;
  /** Where to draw it: its centre (a circle of radius `R`) and its lean in radians. */
  x: number;
  y: number;
  a: number;
}

export interface DrawFrame {
  course: Course;
  /**
   * The tick to draw the hazards at, with its fraction (`boxAt`, `barAngle` and `ballsAt` in
   * course.ts all take one). It goes up by 60 a second.
   */
  tick: number;
  /** The seesaws' angles and spins (`world.saws`): two numbers each, in `course.saws` order. */
  saws: readonly number[];
  /** Everyone to draw; a runner whose mode is `OUT` is in the list but isn't on the course. */
  runners: DrawRunner[];
  /** The slot the camera follows, or −1: show the field (the front of it, pulled back). */
  focus: number;
  /** The round's `go` tick: before it, the runners are held on the grid. */
  go: number;
}

/** What `main.ts` needs of the view. `view.ts` exports `class View implements ViewApi`. */
export interface ViewApi {
  readonly canvas: HTMLCanvasElement;
  /** Put the canvas in `parent` (before `before`, or first), sized to it. Called again to move it. */
  mount(parent: HTMLElement, before?: Element | null): void;
  /** The parent changed size. */
  resize(): void;
  /** A new course is about to be drawn: build whatever is kept per course. */
  setCourse(course: Course): void;
  /** Draw one frame. `now` is `performance.now()`. */
  draw(frame: DrawFrame, now: number): void;
  /**
   * Things that just happened (the sim's `EV_*` events), for effects: dust, stars, splashes.
   * Events that carry no place name a slot; the view knows where that runner was last drawn.
   */
  events(events: readonly SimEvent[]): void;
  /** Drop every effect (a new round). */
  clearEffects(): void;
  /** The next `draw` puts the camera straight on its target, without easing there. */
  snap(): void;
  /** Nothing will be drawn for a while (another screen is up). */
  rest(): void;
}
