import { QUARTER } from "../shared/constants";

/** Keys that slide the paddle towards the wall on the left of the player's corner, and towards the wall below it. */
const LEFT_KEYS = new Set(["ArrowLeft", "ArrowUp", "KeyA", "KeyW"]);
const DOWN_KEYS = new Set(["ArrowRight", "ArrowDown", "KeyD", "KeyS"]);

export interface ControlsHooks {
  /** The target or catch changed: read `target` and `catch`. `now` asks for it to be sent at once. */
  change(now: boolean): void;
  /** Should input drive the paddle right now (game screen up, a round on, a keep to defend)? */
  active(): boolean;
  /** Where the player's paddle is now, to stop it there when a key comes up. Null with no paddle. */
  angle(): number | null;
  /** The paddle angle that points at a place on the page (the mouse, a finger on the arena). */
  aim(clientX: number, clientY: number): number | null;
  /**
   * Whether angle 0 is the end of the arc by the wall on the left of the player's corner (and not the
   * end by the wall below it). The arena is drawn turned so their corner is bottom left, and which
   * end that puts where depends on the corner.
   */
  lowEndIsLeft(): boolean;
}

/**
 * Keyboard, mouse and touch, boiled down to where the paddle should go and whether catch is held.
 *
 * - Keys: ←/↑ slide towards the left wall, →/↓ towards the bottom wall, Space holds catch.
 * - Mouse: the paddle follows the pointer's direction from the keep; holding the button holds catch.
 * - Touch: a slider under the arena (its left end is the left wall), and a Catch button.
 */
export class Controls {
  target = QUARTER / 2;
  catch = false;
  private keys = new Set<string>();
  private dir = 0;
  private space = false;
  private mouse = false;
  private button = false;
  private slideId: number | null = null;

  constructor(
    private h: ControlsHooks,
    private els: { stage: HTMLElement; slide: HTMLElement; knob: HTMLElement; button: HTMLElement },
  ) {
    window.addEventListener("keydown", (e) => this.onKey(e, true));
    window.addEventListener("keyup", (e) => this.onKey(e, false));
    window.addEventListener("blur", () => this.releaseAll());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") this.releaseAll();
    });
    this.wirePointer();
    this.wireTouch();
  }

  /** Let go of everything: the paddle stops where it is. */
  releaseAll(): void {
    this.keys.clear();
    this.dir = 0;
    this.space = this.mouse = this.button = false;
    this.slideId = null;
    this.els.slide.classList.remove("active");
    this.els.button.classList.remove("down");
    const at = this.h.angle();
    if (at !== null) this.target = at;
    this.emit(true);
  }

  /** Take up where the paddle is headed (a new round, or coming back to one). */
  setTarget(a: number): void {
    this.target = a;
    this.placeKnob();
  }

  private emit(now: boolean): void {
    const hold = this.space || this.mouse || this.button;
    this.catch = hold;
    this.placeKnob();
    this.h.change(now);
  }

  /** The end of the arc a key slides to: the left wall's, or the bottom wall's. */
  private endFor(left: boolean): number {
    return left === this.h.lowEndIsLeft() ? 0 : QUARTER;
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    const target = e.target as HTMLElement;
    const typing = !!target.closest?.("input, select, textarea");
    const move = LEFT_KEYS.has(e.code) || DOWN_KEYS.has(e.code);
    if (!down) {
      if (move && this.keys.delete(e.code)) this.recomputeKeys();
      if (e.code === "Space" && this.space) {
        this.space = false;
        this.emit(true);
      }
      return;
    }
    if (typing || !this.h.active() || e.metaKey || e.ctrlKey || e.altKey) return;
    if (move) {
      e.preventDefault();
      if (!this.keys.has(e.code)) {
        this.keys.add(e.code);
        this.recomputeKeys();
      }
      return;
    }
    if (e.code === "Space") {
      // A focused button owns Space (it'll click itself); don't also catch.
      if (target.closest?.("button, a, summary")) return;
      e.preventDefault();
      if (!this.space) {
        this.space = true;
        this.emit(true);
      }
    }
  }

  private recomputeKeys(): void {
    let left = false;
    let down = false;
    for (const k of this.keys) {
      if (LEFT_KEYS.has(k)) left = true;
      else down = true;
    }
    const dir = (down ? 1 : 0) - (left ? 1 : 0);
    if (dir === this.dir) return;
    this.dir = dir;
    if (dir !== 0) {
      this.target = this.endFor(dir < 0);
    } else {
      // Stop where the paddle has got to.
      const at = this.h.angle();
      if (at !== null) this.target = at;
    }
    this.emit(true);
  }

  private wirePointer(): void {
    const { stage } = this.els;
    const aim = (e: PointerEvent, now: boolean) => {
      if (!this.h.active() || this.dir !== 0) return;
      const a = this.h.aim(e.clientX, e.clientY);
      if (a === null) return;
      this.target = Math.max(0, Math.min(QUARTER, a));
      this.emit(now);
    };
    stage.addEventListener("pointermove", (e) => {
      // A finger only steers while it's down; a mouse steers whenever it moves.
      if (e.pointerType === "mouse" || e.buttons) aim(e, false);
    });
    stage.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button === 0 && this.h.active()) {
        e.preventDefault();
        this.mouse = true;
      }
      aim(e, true);
      if (this.mouse) this.emit(true);
    });
    window.addEventListener("pointerup", (e) => {
      if (e.pointerType !== "mouse" || !this.mouse) return;
      this.mouse = false;
      this.emit(true);
    });
  }

  private wireTouch(): void {
    const { slide, button } = this.els;
    const move = (e: PointerEvent, now: boolean) => {
      const r = slide.getBoundingClientRect();
      const f = Math.max(0, Math.min(1, (e.clientX - r.left - 24) / Math.max(1, r.width - 48)));
      // The slider's left end is the left wall's end of the arc.
      this.target = Math.round(this.h.lowEndIsLeft() ? f * QUARTER : (1 - f) * QUARTER);
      this.emit(now);
    };
    slide.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.slideId = e.pointerId;
      try {
        slide.setPointerCapture(e.pointerId);
      } catch {
        // Not a live pointer (synthetic events); moves still arrive while it's over the slider.
      }
      slide.classList.add("active");
      if (this.h.active()) move(e, true);
    });
    slide.addEventListener("pointermove", (e) => {
      if (e.pointerId === this.slideId && this.h.active()) move(e, false);
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId !== this.slideId) return;
      this.slideId = null;
      slide.classList.remove("active");
    };
    for (const ev of ["pointerup", "pointercancel", "lostpointercapture"] as const) slide.addEventListener(ev, end);

    button.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      button.classList.add("down");
      if (!this.h.active()) return;
      this.button = true;
      this.emit(true);
    });
    for (const ev of ["pointerup", "pointercancel", "pointerleave"] as const) {
      button.addEventListener(ev, () => {
        button.classList.remove("down");
        if (!this.button) return;
        this.button = false;
        this.emit(true);
      });
    }
    // The button is driven by pointerdown; don't let a click or Space on it do anything more.
    button.addEventListener("click", (e) => e.preventDefault());
    button.addEventListener("keydown", (e) => {
      if (e.code === "Space" || e.code === "Enter") e.preventDefault();
    });
  }

  /** Show on the slider where the paddle is headed. */
  private placeKnob(): void {
    const f = this.target / QUARTER;
    this.els.knob.style.left = `${(this.h.lowEndIsLeft() ? f : 1 - f) * 100}%`;
  }
}
