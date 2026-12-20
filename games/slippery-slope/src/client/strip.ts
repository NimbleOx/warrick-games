/**
 * The run as a strip down the edge of the screen: the start gate at the top, the finish line at
 * the bottom, the kickers and speed gates marked along it, and a dot per sled at how far down the
 * run it is (`runShare`), yours larger and ringed, finished sleds faded at the line. HTML, not a
 * canvas: a few absolutely placed elements, moved only when they change.
 */

import { runShare, type Course } from "../shared/courses";

export interface StripDot {
  slot: number;
  /** Distance along the run. */
  along: number;
  color: string;
  me: boolean;
  ghost: boolean;
}

/** Where a distance along the run sits on the strip, 0 (the gate, top) to 100 (the line, bottom), in percent. */
export function stripPercent(course: Course, along: number): number {
  return Math.round(runShare(course, along) * 1000) / 10;
}

export class Strip {
  private course: Course | null = null;
  private readonly dots = new Map<number, HTMLElement>();
  private readonly track: HTMLElement;

  constructor(private readonly el: HTMLElement) {
    el.innerHTML = `<span class="strip-end strip-top" aria-hidden="true"></span><div class="strip-track"></div><span class="strip-end strip-bottom" aria-hidden="true"></span>`;
    this.track = el.querySelector<HTMLElement>(".strip-track")!;
  }

  /** The course the strip shows: marks for its kickers and gates. */
  setCourse(course: Course): void {
    if (this.course === course) return;
    this.course = course;
    this.dots.clear();
    const marks = [
      ...course.kickers.map((k) => `<i class="mark kicker" style="top:${stripPercent(course, k.end)}%"></i>`),
      ...course.gates.map((g) => `<i class="mark gate" style="top:${stripPercent(course, g.along)}%"></i>`),
    ];
    this.track.innerHTML = marks.join("");
    this.el.setAttribute("aria-label", `How far down ${course.name} everyone is`);
  }

  draw(dots: readonly StripDot[]): void {
    const c = this.course;
    if (!c) return;
    const seen = new Set<number>();
    // Yours sits on top (the stylesheet raises `.me`).
    for (const d of dots) {
      seen.add(d.slot);
      let el = this.dots.get(d.slot);
      if (!el) {
        el = document.createElement("i");
        el.className = "dot";
        this.dots.set(d.slot, el);
        this.track.appendChild(el);
      }
      const top = `${stripPercent(c, d.along)}%`;
      if (el.style.top !== top) el.style.top = top;
      if (el.dataset.color !== d.color) {
        el.dataset.color = d.color;
        el.style.background = d.color;
      }
      el.classList.toggle("me", d.me);
      el.classList.toggle("ghost", d.ghost);
    }
    for (const [slot, el] of this.dots)
      if (!seen.has(slot)) {
        el.remove();
        this.dots.delete(slot);
      }
  }
}
