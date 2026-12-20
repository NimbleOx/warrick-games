// Steering and sprint: the keyboard, swipes on the arena, the on-screen d-pad and the hold-to-sprint
// button. Every steering press is handed on (the server queues two and drops reversals); sprint is
// held while any of its keys or the button is down, and let go whenever the control is lost.
import type { Dir } from "../shared/sim";

export interface InputHooks {
  /** Steering and sprinting do something now: a round is on and you have a snake in it. */
  active(): boolean;
  steer(dir: Dir): void;
  /** Sprint was pressed (true) or let go (false). */
  sprint(on: boolean): void;
}

export interface InputEls {
  /** The game screen: clicks on its buttons give the keyboard back to the game. */
  screen: HTMLElement;
  /** Where swipes steer. */
  stage: HTMLElement;
  /** The d-pad's buttons, each with `data-dir`. */
  pad: HTMLElement;
  sprint: HTMLElement;
}

const KEY_DIRS: Record<string, Dir> = {
  ArrowUp: 0,
  KeyW: 0,
  ArrowRight: 1,
  KeyD: 1,
  ArrowDown: 2,
  KeyS: 2,
  ArrowLeft: 3,
  KeyA: 3,
};

const SPRINT_KEYS = new Set(["Space", "ShiftLeft", "ShiftRight"]);

/** A swipe turns once it has moved this far (CSS px), and again for each further run this long. */
const SWIPE_PX = 18;

export interface Input {
  /** Whether sprint is held right now. */
  readonly held: boolean;
  /** Let go of everything (the round ended, the controls went away). Sends `sprint(false)` if it was held. */
  release(): void;
  /** Say again that sprint is held, if it is: a new round's snake starts without it. */
  resend(): void;
}

export function wireInput(h: InputHooks, els: InputEls): Input {
  const keys = new Set<string>();
  let button: number | null = null;
  let held = false;

  const update = (): void => {
    const on = keys.size > 0 || button !== null;
    if (on === held) return;
    held = on;
    h.sprint(on);
  };

  const release = (): void => {
    keys.clear();
    if (button !== null && els.sprint.hasPointerCapture?.(button)) els.sprint.releasePointerCapture(button);
    button = null;
    els.sprint.classList.remove("held");
    update();
  };

  /** Typing, or a focused control that owns the key (a button owns Space and Enter). */
  const owned = (e: KeyboardEvent): boolean => {
    const t = e.target as HTMLElement | null;
    if (!t || t === document.body) return false;
    if (t.closest("input, select, textarea, [contenteditable]")) return true;
    return !!t.closest("button, a, summary") && (e.code === "Space" || e.code === "Enter" || e.code === "NumpadEnter");
  };

  // ---- keyboard
  window.addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || owned(e) || !h.active()) return;
    const dir = KEY_DIRS[e.code];
    if (dir !== undefined) {
      e.preventDefault();
      if (!e.repeat) h.steer(dir);
    } else if (SPRINT_KEYS.has(e.code)) {
      e.preventDefault();
      keys.add(e.code);
      update();
    }
  });
  window.addEventListener("keyup", (e) => {
    if (!keys.delete(e.code)) return;
    e.preventDefault();
    update();
  });
  // Sprint can't stick: let go when the page loses the keyboard or goes out of sight.
  window.addEventListener("blur", release);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) release();
  });

  // ---- the d-pad: act on the press, and keep focus (and the keyboard) with the game
  for (const btn of els.pad.querySelectorAll<HTMLElement>("[data-dir]")) {
    btn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      if (h.active()) h.steer(Number(btn.dataset.dir) as Dir);
    });
  }

  // ---- the sprint button: held while the finger is on it
  els.sprint.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (!h.active()) return;
    button = e.pointerId;
    els.sprint.setPointerCapture(e.pointerId);
    els.sprint.classList.add("held");
    update();
  });
  const letGo = (e: PointerEvent): void => {
    if (e.pointerId !== button) return;
    button = null;
    els.sprint.classList.remove("held");
    update();
  };
  for (const ev of ["pointerup", "pointercancel", "lostpointercapture"] as const) els.sprint.addEventListener(ev, letGo);
  els.sprint.addEventListener("contextmenu", (e) => e.preventDefault());

  // ---- swipes: turn as soon as the finger has moved far enough, and again on each change of way
  let swipe: { id: number; x: number; y: number; dir: Dir | null } | null = null;
  els.stage.addEventListener("pointerdown", (e) => {
    if (!h.active() || (e.pointerType === "mouse" && e.button !== 0)) return;
    swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, dir: null };
    els.stage.setPointerCapture(e.pointerId);
  });
  els.stage.addEventListener("pointermove", (e) => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const dx = e.clientX - swipe.x;
    const dy = e.clientY - swipe.y;
    if (Math.hypot(dx, dy) < SWIPE_PX) return;
    const dir: Dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0;
    if (dir !== swipe.dir && h.active()) h.steer(dir);
    swipe = { id: swipe.id, x: e.clientX, y: e.clientY, dir };
  });
  for (const ev of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    els.stage.addEventListener(ev, (e) => {
      if (swipe && e.pointerId === swipe.id) swipe = null;
    });
  }

  // ---- no page zoom (Safari's pinch) on the game screen
  for (const ev of ["gesturestart", "gesturechange"]) {
    document.addEventListener(ev, (e) => {
      if (!els.screen.hidden) e.preventDefault();
    });
  }

  // A clicked button on the game screen hands the keyboard back to the game.
  els.screen.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (b && !b.closest("form")) b.blur();
  });

  return {
    get held() {
      return held;
    },
    release,
    resend(): void {
      if (held) h.sprint(true);
    },
  };
}
