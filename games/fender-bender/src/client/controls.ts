/**
 * Steering, gas, brake and the use button, from the keyboard, the touch controls or a gamepad,
 * read once a tick (`bits`).
 *
 * - Keyboard: arrows or WASD (left and right are the kart's own), Space, Shift, Enter or X to use.
 * - Touch: a thumb stick anywhere on the left half; the kart steers towards where it points (the
 *   camera never turns, so up is always north) and the gas is on while it's out. A brake button
 *   and a use button on the right. They show from the first touch on.
 * - A gamepad: the left stick or the pad steers; RT or A gas; LT or B brake; X, Y or a bumper uses.
 *
 * A focused button or field owns its keys. Keys clear when the window loses focus or the tab hides.
 * A press of use that comes and goes between two reads still counts, once.
 */

import { wrapAngle } from "@warrick/kit/shared/dmath";
import { packInput, type Kart } from "../shared/sim";

const LEFT = ["ArrowLeft", "KeyA"];
const RIGHT = ["ArrowRight", "KeyD"];
const GAS = ["ArrowUp", "KeyW"];
const BRAKE = ["ArrowDown", "KeyS"];
const USE = ["Space", "ShiftLeft", "ShiftRight", "Enter", "NumpadEnter", "KeyX"];
const ALL = [...LEFT, ...RIGHT, ...GAS, ...BRAKE, ...USE];

/** The stick's reach on screen (px), and how far out it must go to count. */
const STICK_R = 56;
const DEAD = 0.22;

export interface TouchEls {
  root: HTMLElement;
  zone: HTMLElement;
  stick: HTMLElement;
  knob: HTMLElement;
  brake: HTMLElement;
  use: HTMLElement;
}

export class Controls {
  private readonly keys = new Set<string>();
  /** The stick: its pointer, where it started and how far it's out (−1..1 each way). */
  private stick: { id: number; ox: number; oy: number; dx: number; dy: number } | null = null;
  private brakes = new Set<number>();
  private uses = new Set<number>();
  /** Use was pressed since the last read. */
  private useLatch = false;
  private padUse = false;
  /** Held from a script (`__fb.hold`). */
  private scripted = 0;
  /** A touch control was used: they stay up from then on. */
  touched = false;
  /** A gamepad was used. */
  padSeen = false;
  /** What was used last (a touchscreen laptop may have keys too), so the hints name the right button. */
  last: "keys" | "touch" | "pad" = matchMedia("(pointer: coarse)").matches ? "touch" : "keys";

  constructor(
    private readonly active: () => boolean,
    private readonly onChange: () => void,
    private readonly els: TouchEls,
  ) {
    addEventListener("keydown", (e) => {
      if (!this.gameKey(e)) return;
      e.preventDefault();
      if (e.repeat) return;
      this.last = "keys";
      this.keys.add(e.code);
      if (USE.includes(e.code)) this.useLatch = true;
      this.onChange();
    });
    addEventListener("keyup", (e) => {
      if (this.keys.delete(e.code)) this.onChange();
    });
    addEventListener("blur", () => this.clear());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.clear();
    });

    // The first touch anywhere shows the touch controls.
    addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType !== "touch") return;
        this.last = "touch";
        if (!this.touched) {
          this.touched = true;
          this.onChange();
        }
      },
      { capture: true },
    );

    const zone = els.zone;
    zone.addEventListener("pointerdown", (e) => {
      if (this.stick || !this.active()) return;
      e.preventDefault();
      this.touched = true;
      capture(zone, e);
      this.stick = { id: e.pointerId, ox: e.clientX, oy: e.clientY, dx: 0, dy: 0 };
      this.paintStick();
      this.onChange();
    });
    zone.addEventListener("pointermove", (e) => {
      const s = this.stick;
      if (!s || s.id !== e.pointerId) return;
      let dx = (e.clientX - s.ox) / STICK_R;
      let dy = (e.clientY - s.oy) / STICK_R;
      const len = Math.hypot(dx, dy);
      if (len > 1) {
        // Past its reach, the stick's base follows the thumb.
        s.ox += (dx / len) * (len - 1) * STICK_R;
        s.oy += (dy / len) * (len - 1) * STICK_R;
        dx /= len;
        dy /= len;
      }
      s.dx = dx;
      s.dy = dy;
      this.paintStick();
    });
    const stickUp = (e: PointerEvent) => {
      if (this.stick?.id !== e.pointerId) return;
      this.stick = null;
      this.paintStick();
      this.onChange();
    };
    zone.addEventListener("pointerup", stickUp);
    zone.addEventListener("pointercancel", stickUp);
    zone.addEventListener("lostpointercapture", stickUp);

    for (const [el, set, use] of [
      [els.brake, this.brakes, false],
      [els.use, this.uses, true],
    ] as const) {
      el.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        this.touched = true;
        capture(el, e);
        set.add(e.pointerId);
        if (use) this.useLatch = true;
        el.classList.add("down");
        this.onChange();
      });
      const up = (e: PointerEvent) => {
        if (!set.delete(e.pointerId)) return;
        el.classList.toggle("down", set.size > 0);
        this.onChange();
      };
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
      el.addEventListener("lostpointercapture", up);
      el.addEventListener("contextmenu", (e) => e.preventDefault());
    }
    zone.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  private paintStick(): void {
    const s = this.stick;
    const { stick, knob } = this.els;
    stick.classList.toggle("on", !!s);
    if (!s) return;
    const r = this.els.zone.getBoundingClientRect();
    stick.style.transform = `translate(${s.ox - r.left}px, ${s.oy - r.top}px)`;
    knob.style.transform = `translate(${s.dx * STICK_R}px, ${s.dy * STICK_R}px)`;
  }

  private gameKey(e: KeyboardEvent): boolean {
    if (!this.active() || e.metaKey || e.ctrlKey || e.altKey) return false;
    const t = e.target as HTMLElement | null;
    if (
      t &&
      (t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "BUTTON" ||
        t.tagName === "SELECT" ||
        t.isContentEditable)
    )
      return false;
    return ALL.includes(e.code);
  }

  private has(codes: string[]): boolean {
    for (const c of codes) if (this.keys.has(c)) return true;
    return false;
  }

  /** The input bits now, for a kart in this state (the stick steers towards a direction). */
  bits(me: Kart | null): number {
    if (this.scripted) return this.scripted;
    let steer = (this.has(RIGHT) ? 1 : 0) - (this.has(LEFT) ? 1 : 0);
    let gas = this.has(GAS);
    let brake = this.has(BRAKE) || this.brakes.size > 0;
    let use = this.has(USE) || this.uses.size > 0 || this.useLatch;
    this.useLatch = false;

    const s = this.stick;
    if (s && Math.hypot(s.dx, s.dy) > DEAD) {
      gas = true;
      if (me) steer = towards(me, Math.atan2(s.dy, s.dx));
    }

    const pad = this.pad(me);
    if (pad) {
      if (pad.steer !== 0) steer = pad.steer;
      gas ||= pad.gas;
      brake ||= pad.brake;
      if (pad.use && !this.padUse) use = true;
      this.padUse = pad.use;
    }
    return packInput(steer, gas, brake, use);
  }

  private pad(me: Kart | null): { steer: number; gas: boolean; brake: boolean; use: boolean } | null {
    const pads = navigator.getGamepads?.() ?? [];
    for (const p of pads) {
      if (!p) continue;
      const btn = (i: number) => (p.buttons[i]?.value ?? 0) > 0.3;
      const x = p.axes[0] ?? 0;
      let steer = Math.abs(x) > 0.2 ? Math.max(-1, Math.min(1, x)) : 0;
      if (btn(14)) steer = -1;
      if (btn(15)) steer = 1;
      const out = { steer, gas: btn(7) || btn(0), brake: btn(6) || btn(1), use: btn(2) || btn(3) || btn(4) || btn(5) };
      void me;
      if (out.steer || out.gas || out.brake || out.use) {
        this.padSeen = true;
        this.last = "pad";
      }
      return out;
    }
    return null;
  }

  /** Whether the stick is out (gas on). */
  get stickOut(): boolean {
    return !!this.stick;
  }

  hold(bits: number): void {
    this.scripted = bits;
    this.onChange();
  }

  clear(): void {
    this.keys.clear();
    this.brakes.clear();
    this.uses.clear();
    this.useLatch = false;
    this.stick = null;
    this.els.brake.classList.remove("down");
    this.els.use.classList.remove("down");
    this.paintStick();
  }
}

function capture(el: HTMLElement, e: PointerEvent): void {
  try {
    el.setPointerCapture(e.pointerId);
  } catch {
    // A pointer the browser doesn't know (a synthetic one): it still counts.
  }
}

/** Steering that turns the kart towards heading `want`: full lock when far off, easing in as it lines up. */
export function towards(me: Kart, want: number): number {
  const fwd = me.vx * Math.cos(me.a) + me.vy * Math.sin(me.a);
  const off = wrapAngle(want - me.a);
  let s = Math.max(-1, Math.min(1, off * 2.4));
  // Reversing, the kart turns the other way.
  if (fwd < -20) s = -s;
  return s;
}
