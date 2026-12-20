import { CELLS, SHIPS, SIZE, cellName, type Placement } from "../shared/rules";

// One 10 by 10 grid on the page: a real button for every square (so each is a tap target and a
// screen reader can name it), the letters and numbers along the edges, a hull for each ship and a
// layer for the shot effects. It's built once and then only has its classes, labels and hull
// positions changed, so focus, a drag in progress and running animations survive every state.

/** How a square is drawn and read out. */
export interface CellLook {
  /** Classes beyond `cell`: miss, hit, sunk, pending, open (can be fired at). */
  cls: string;
  label: string;
}

/** How a hull is drawn: where it lies (null hides it) and its classes beyond `hull`. */
export interface HullLook {
  at: Placement | null;
  cls: string;
  label?: string;
  /** It takes the keyboard and the pointer (placing your own fleet). */
  live?: boolean;
}

export class GridView {
  readonly root: HTMLElement;
  readonly sea: HTMLElement;
  readonly cells: HTMLButtonElement[] = [];
  readonly hulls: HTMLElement[] = [];
  private looks: string[] = [];
  private hullKeys: string[] = [];

  constructor(host: HTMLElement, label: string) {
    this.root = host;
    host.classList.add("grid");
    const cols = Array.from({ length: SIZE }, (_, x) => `<span>${String.fromCharCode(65 + x)}</span>`).join("");
    const rows = Array.from({ length: SIZE }, (_, y) => `<span>${y + 1}</span>`).join("");
    host.innerHTML = `<span class="corner" aria-hidden="true"></span>
      <div class="cols" aria-hidden="true">${cols}</div>
      <div class="rows" aria-hidden="true">${rows}</div>
      <div class="sea" role="group" aria-label="${label}"></div>`;
    this.sea = host.querySelector<HTMLElement>(".sea")!;
    for (let c = 0; c < CELLS; c++) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cell";
      b.dataset.cell = String(c);
      b.style.gridArea = `${Math.floor(c / SIZE) + 1} / ${(c % SIZE) + 1}`;
      b.setAttribute("aria-label", cellName(c));
      // One square at a time takes Tab (the last one focused); the arrow keys move between them.
      b.tabIndex = c === 0 ? 0 : -1;
      this.sea.appendChild(b);
      this.cells.push(b);
      this.looks.push("");
    }
    for (let i = 0; i < SHIPS.length; i++) {
      const h = document.createElement("div");
      h.className = "hull";
      h.dataset.ship = String(i);
      h.hidden = true;
      h.innerHTML = `<i class="hull-name">${SHIPS[i].name}</i>`;
      this.sea.appendChild(h);
      this.hulls.push(h);
      this.hullKeys.push("");
    }
  }

  /** The square Tab lands on. */
  private rove = 0;
  private squaresTabbable = true;

  /** Whether Tab stops on the squares at all (not while you're placing: it stops on the ships instead). */
  setTabbable(on: boolean): void {
    if (on === this.squaresTabbable) return;
    this.squaresTabbable = on;
    this.cells[this.rove].tabIndex = on ? 0 : -1;
  }

  /** Move the keyboard to a square (the arrow keys), and make it the one Tab comes back to. */
  focusCell(c: number): void {
    this.cells[this.rove].tabIndex = -1;
    this.rove = c;
    this.cells[c].tabIndex = this.squaresTabbable ? 0 : -1;
    this.cells[c].focus();
  }

  setCell(c: number, look: CellLook): void {
    const key = look.cls + "|" + look.label;
    if (this.looks[c] === key) return;
    this.looks[c] = key;
    const b = this.cells[c];
    b.className = look.cls ? `cell ${look.cls}` : "cell";
    b.setAttribute("aria-label", look.label);
  }

  setHull(i: number, look: HullLook): void {
    const p = look.at;
    const key = p ? `${p.x},${p.y},${p.v}|${look.cls}|${look.label ?? ""}|${!!look.live}` : "";
    if (this.hullKeys[i] === key) return;
    this.hullKeys[i] = key;
    const h = this.hulls[i];
    h.hidden = !p;
    if (!p) return;
    const len = SHIPS[i].len;
    h.style.gridArea = p.v ? `${p.y + 1} / ${p.x + 1} / span ${len} / span 1` : `${p.y + 1} / ${p.x + 1} / span 1 / span ${len}`;
    h.className = `hull ${p.v ? "down" : "across"} len-${len} ${look.cls}`.trim();
    if (look.live) {
      h.tabIndex = 0;
      h.setAttribute("role", "button");
      h.setAttribute("aria-label", look.label ?? SHIPS[i].name);
    } else {
      h.removeAttribute("tabindex");
      h.removeAttribute("role");
      h.removeAttribute("aria-label");
    }
  }

  /**
   * A shot effect on a square: a ripple for a miss, a burst for a hit, a bigger one for a sinking.
   * It's a CSS animation taken away by a timer, so nothing waits on it.
   */
  effect(c: number, kind: "miss" | "hit" | "sunk"): void {
    const fx = document.createElement("span");
    fx.className = `fx fx-${kind}`;
    fx.setAttribute("aria-hidden", "true");
    fx.style.gridArea = `${Math.floor(c / SIZE) + 1} / ${(c % SIZE) + 1}`;
    this.sea.appendChild(fx);
    window.setTimeout(() => fx.remove(), kind === "sunk" ? 1500 : 1100);
  }

  /** A caption over the grid for a moment, like the name of a ship that went down. */
  caption(html: string, ms = 1800): void {
    const el = document.createElement("div");
    el.className = "caption";
    el.setAttribute("aria-hidden", "true");
    el.innerHTML = html;
    this.sea.appendChild(el);
    window.setTimeout(() => el.remove(), ms);
  }

  /** Take every effect and caption off (a new game, a reload). */
  clearEffects(): void {
    for (const el of this.sea.querySelectorAll(".fx, .caption")) el.remove();
  }

  /** The square under a point on the page, as (x, y), which may be off the grid. */
  squareAt(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.sea.getBoundingClientRect();
    return {
      x: Math.floor(((clientX - r.left) / r.width) * SIZE),
      y: Math.floor(((clientY - r.top) / r.height) * SIZE),
    };
  }
}
