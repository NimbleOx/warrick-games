/**
 * Gas and brake, from the keyboard, two touch pedals, or a gamepad. Read once a tick (`bits`).
 * A focused button or field owns its keys (Space and Enter above all): game keys only count when
 * nothing that takes keys has the focus.
 */

import { IN_BRAKE, IN_GAS } from "../shared/sim";

export const GAS_KEYS = ["ArrowRight", "ArrowUp", "KeyD", "KeyW", "KeyL", "Space"];
export const BRAKE_KEYS = ["ArrowLeft", "ArrowDown", "KeyA", "KeyS", "KeyJ"];

export class Controls {
  private readonly keys = new Set<string>();
  private readonly held = new Map<number, "gas" | "brake">();
  /** Keys held from the console (`__bs.hold`). */
  private scripted = 0;
  /** Set when a touch pedal was used: the pedals stay up from then on. */
  touched = false;

  constructor(
    private readonly active: () => boolean,
    private readonly onChange: () => void,
    pedals: { gas: HTMLElement; brake: HTMLElement },
  ) {
    addEventListener("keydown", (e) => {
      if (!this.gameKey(e)) return;
      e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      this.onChange();
    });
    addEventListener("keyup", (e) => {
      if (this.keys.delete(e.code)) this.onChange();
    });
    addEventListener("blur", () => this.clear());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.clear();
    });
    for (const [which, el] of [
      ["gas", pedals.gas],
      ["brake", pedals.brake],
    ] as const) {
      el.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        this.touched = true;
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          // Not a pointer the browser knows (a synthetic one): it still counts.
        }
        this.held.set(e.pointerId, which);
        this.paint(pedals);
        this.onChange();
      });
      const up = (e: PointerEvent) => {
        if (this.held.delete(e.pointerId)) {
          this.paint(pedals);
          this.onChange();
        }
      };
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
      el.addEventListener("lostpointercapture", up);
      el.addEventListener("contextmenu", (e) => e.preventDefault());
    }
  }

  private paint(pedals: { gas: HTMLElement; brake: HTMLElement }): void {
    const vals = [...this.held.values()];
    pedals.gas.classList.toggle("down", vals.includes("gas"));
    pedals.brake.classList.toggle("down", vals.includes("brake"));
  }

  private gameKey(e: KeyboardEvent): boolean {
    if (!this.active() || e.metaKey || e.ctrlKey || e.altKey) return false;
    const t = e.target as HTMLElement | null;
    // A focused button or field owns its keys.
    if (
      t &&
      (t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "BUTTON" ||
        t.tagName === "SELECT" ||
        t.isContentEditable)
    )
      return false;
    return GAS_KEYS.includes(e.code) || BRAKE_KEYS.includes(e.code);
  }

  /** The input bits to hold now. */
  bits(): number {
    let b = this.scripted;
    for (const k of this.keys) {
      if (GAS_KEYS.includes(k)) b |= IN_GAS;
      else if (BRAKE_KEYS.includes(k)) b |= IN_BRAKE;
    }
    for (const v of this.held.values()) b |= v === "gas" ? IN_GAS : IN_BRAKE;
    b |= this.pad();
    return b;
  }

  /** A gamepad: right trigger, A or right on the stick/pad for gas; left trigger, B/X or left for brake. */
  private pad(): number {
    const pads = navigator.getGamepads?.() ?? [];
    let b = 0;
    for (const p of pads) {
      if (!p) continue;
      const btn = (i: number) => (p.buttons[i]?.value ?? 0) > 0.3;
      const x = p.axes[0] ?? 0;
      if (btn(7) || btn(0) || btn(15) || x > 0.5) b |= IN_GAS;
      if (btn(6) || btn(1) || btn(2) || btn(14) || x < -0.5) b |= IN_BRAKE;
    }
    return b;
  }

  hold(bits: number): void {
    this.scripted = bits;
    this.onChange();
  }

  clear(): void {
    this.keys.clear();
    this.held.clear();
  }
}
