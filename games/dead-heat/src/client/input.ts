/** Keys that press the button. */
const JUMP_KEYS = new Set(["Space", "ArrowUp", "KeyW"]);
/** Most button changes kept waiting for their ticks (a burst of taps between steps). */
const QUEUE_MAX = 6;

/**
 * The one button: Space, ↑ or W, the mouse or a touch anywhere on the stage. The sim reads it once
 * a tick (`read`). A change waits for a tick of its own, so a press and release that both fall
 * between two steps still give a tick held: a tap is never lost. Everything is let go when the
 * page is hidden or loses focus.
 */
export class Button {
  /** Whether presses count (off when you're not running). */
  enabled = false;
  /** The game screen is up: the jump keys don't scroll the page even when they don't jump. */
  capture = false;
  private keys = new Set<string>();
  private pointers = new Set<number>();
  /** The button as the player has it now. */
  private downNow = false;
  /** Changes not yet read by a tick, oldest first. */
  private queue: boolean[] = [];

  constructor(
    stage: HTMLElement,
    /** Any key on the game screen (for hotkeys), after the button's own handling. */
    private readonly onKey: (code: string, e: KeyboardEvent) => void = () => {},
    /** The button went down (for unlocking audio). */
    private readonly onPress: () => void = () => {},
  ) {
    window.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target instanceof Element ? e.target : null;
      // Typing in chat isn't jumping, and a focused button owns Space and Enter.
      if (target?.closest("input, select, textarea")) return;
      if (target?.closest("button, a") && (e.code === "Space" || e.code === "Enter")) return;
      if (JUMP_KEYS.has(e.code) && (this.enabled || this.capture)) {
        // Space scrolls the page and ↑ scrolls it back: not on the game screen.
        e.preventDefault();
        if (!e.repeat && this.enabled) {
          this.keys.add(e.code);
          this.update();
        }
      }
      if (!e.repeat) this.onKey(e.code, e);
    });
    window.addEventListener("keyup", (e) => {
      if (this.keys.delete(e.code)) this.update();
    });
    window.addEventListener("blur", () => this.release());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.release();
    });

    stage.addEventListener("pointerdown", (e) => {
      if (!this.enabled || (e.pointerType === "mouse" && e.button !== 0)) return;
      // Clicks on the stage's own buttons (none yet) stay buttons.
      if ((e.target as Element).closest("button, a")) return;
      e.preventDefault();
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        // Not a live pointer (a synthetic event): the up still comes to the stage.
      }
      this.pointers.add(e.pointerId);
      this.update();
    });
    const up = (e: PointerEvent) => {
      if (this.pointers.delete(e.pointerId)) this.update();
    };
    stage.addEventListener("pointerup", up);
    stage.addEventListener("pointercancel", up);
    stage.addEventListener("lostpointercapture", up);
    // No menus, selection or double-tap zoom on the stage.
    stage.addEventListener("contextmenu", (e) => e.preventDefault());
    stage.addEventListener("dblclick", (e) => e.preventDefault());
  }

  /** The button for the next tick. Call once per tick stepped. */
  read(): boolean {
    if (this.queue.length) return this.queue.shift()!;
    return this.downNow;
  }

  /** Whether it is held right now (for the countdown's "ready" look). */
  get down(): boolean {
    return this.downNow;
  }

  /** Let go of everything (hidden, blurred, not running). */
  release(): void {
    this.keys.clear();
    this.pointers.clear();
    this.queue = [];
    if (this.downNow) {
      this.downNow = false;
    }
  }

  /** Forget changes no tick has read (between rounds). */
  clear(): void {
    this.queue = [];
  }

  private update(): void {
    const d = this.keys.size > 0 || this.pointers.size > 0;
    if (d === this.downNow) return;
    this.downNow = d;
    if (d) this.onPress();
    if (this.queue.length < QUEUE_MAX) this.queue.push(d);
  }
}
