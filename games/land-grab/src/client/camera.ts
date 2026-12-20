/**
 * The camera over the map: where it looks (a point in cells) and how close (pixels per cell).
 * Drag to pan (mouse or one finger), wheel to zoom about the cursor, pinch to zoom about the
 * fingers' midpoint, arrows or WASD to pan, + and − to zoom. A press that moves less than
 * TAP_PX is a tap, and reports the cell under it. It never loses the map: the view can't leave
 * it, and the widest view shows all of it.
 */

/** A press that moves less than this (in CSS pixels) is a tap, not a drag. */
const TAP_PX = 8;
/** The closest zoom, in CSS pixels per cell. */
const MAX_SCALE = 64;
/** Arrow keys pan this many CSS pixels a second. */
const KEY_PAN = 720;

export interface CameraHooks {
  /** A tap on the map, at a cell (x, y) on the grid, possibly off it. */
  tap(x: number, y: number): void;
  /** The view moved: draw again. */
  changed(): void;
}

export class Camera {
  /** The point at the middle of the view, in cells. */
  x = 0;
  y = 0;
  /** CSS pixels per cell. */
  scale = 8;
  /** The view's size, in CSS pixels. */
  w = 1;
  h = 1;
  /** Map size in cells. */
  private mw = 1;
  private mh = 1;
  private readonly pointers = new Map<number, { x: number; y: number; sx: number; sy: number }>();
  /** The press under way is still a tap (hasn't moved far, only one finger). */
  private tapping = false;
  private pinch: { d: number; mx: number; my: number } | null = null;
  private readonly keys = new Set<string>();
  /** A glide to a point (`flyTo`), until it gets there. */
  private glide: {
    x: number;
    y: number;
    scale: number;
    from: { x: number; y: number; scale: number };
    t0: number;
    ms: number;
  } | null = null;
  private lastKeyAt = 0;

  constructor(
    private readonly el: HTMLElement,
    private readonly hooks: CameraHooks,
    /** Whether the keys are the map's now (the game screen is up and nothing else wants them). */
    private readonly keysOn: () => boolean,
  ) {
    el.style.touchAction = "none";
    el.addEventListener("pointerdown", (e) => this.down(e));
    el.addEventListener("pointermove", (e) => this.move(e));
    el.addEventListener("pointerup", (e) => this.up(e, true));
    el.addEventListener("pointercancel", (e) => this.up(e, false));
    el.addEventListener("lostpointercapture", (e) => this.up(e, false));
    el.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    addEventListener("keydown", (e) => this.key(e, true));
    addEventListener("keyup", (e) => this.key(e, false));
    addEventListener("blur", () => this.keys.clear());
  }

  /** The widest view: the whole map on screen. */
  get minScale(): number {
    return Math.min(this.w / this.mw, this.h / this.mh);
  }

  /** Whether the camera is moving by itself (a glide, or a held key), so the map should keep drawing. */
  get moving(): boolean {
    return !!this.glide || this.keys.size > 0;
  }

  /** A new map, or the first: show all of it. */
  setMap(mw: number, mh: number): void {
    const fresh = mw !== this.mw || mh !== this.mh;
    this.mw = mw;
    this.mh = mh;
    if (fresh) this.fit();
  }

  /** The view's size changed. */
  resize(w: number, h: number): void {
    const wasMin = this.scale <= this.minScale + 1e-6;
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    if (wasMin) this.scale = this.minScale;
    this.clamp();
  }

  /** The whole map. */
  fit(): void {
    this.glide = null;
    this.scale = this.minScale;
    this.x = this.mw / 2;
    this.y = this.mh / 2;
    this.clamp();
    this.hooks.changed();
  }

  /** Glide to look at a point, at a zoom (default: close enough to see a nation, or as close as now if closer). */
  flyTo(x: number, y: number, scale?: number, ms = 450): void {
    const target = this.clampScale(scale ?? Math.max(this.scale, Math.min(MAX_SCALE, this.minScale * 2.2)));
    this.glide = { x, y, scale: target, from: { x: this.x, y: this.y, scale: this.scale }, t0: performance.now(), ms };
    this.hooks.changed();
  }

  /** Zoom by a factor about a point on screen (CSS pixels), or the middle. */
  zoomBy(f: number, sx = this.w / 2, sy = this.h / 2): void {
    this.glide = null;
    const [wx, wy] = this.toWorld(sx, sy);
    this.scale = this.clampScale(this.scale * f);
    // Keep the world point under the same screen point.
    this.x = wx - (sx - this.w / 2) / this.scale;
    this.y = wy - (sy - this.h / 2) / this.scale;
    this.clamp();
    this.hooks.changed();
  }

  /** Screen (CSS pixels in the element) to cells. */
  toWorld(sx: number, sy: number): [number, number] {
    return [this.x + (sx - this.w / 2) / this.scale, this.y + (sy - this.h / 2) / this.scale];
  }

  /** Cells to screen (CSS pixels in the element). */
  toScreen(wx: number, wy: number): [number, number] {
    return [(wx - this.x) * this.scale + this.w / 2, (wy - this.y) * this.scale + this.h / 2];
  }

  /** Move a glide or a held key's pan along to now. Call before drawing. */
  update(now: number): void {
    const g = this.glide;
    if (g) {
      const t = Math.max(0, Math.min(1, (now - g.t0) / g.ms));
      const e = 1 - (1 - t) ** 3;
      // Zoom in log space, so it feels even.
      this.scale = Math.exp(Math.log(g.from.scale) + (Math.log(g.scale) - Math.log(g.from.scale)) * e);
      this.x = g.from.x + (g.x - g.from.x) * e;
      this.y = g.from.y + (g.y - g.from.y) * e;
      this.clamp();
      if (t >= 1) this.glide = null;
    }
    const dt = this.lastKeyAt ? Math.min(0.05, (now - this.lastKeyAt) / 1000) : 0;
    this.lastKeyAt = now;
    if (this.keys.size && dt > 0) {
      let dx = 0;
      let dy = 0;
      if (this.keys.has("left")) dx -= 1;
      if (this.keys.has("right")) dx += 1;
      if (this.keys.has("up")) dy -= 1;
      if (this.keys.has("down")) dy += 1;
      this.x += (dx * KEY_PAN * dt) / this.scale;
      this.y += (dy * KEY_PAN * dt) / this.scale;
      this.clamp();
    }
  }

  private clampScale(s: number): number {
    return Math.max(this.minScale, Math.min(MAX_SCALE, s));
  }

  /** Keep the map in view: a map narrower than the view sits in the middle of it. */
  private clamp(): void {
    this.scale = this.clampScale(this.scale);
    const hw = this.w / 2 / this.scale;
    const hh = this.h / 2 / this.scale;
    this.x = hw * 2 >= this.mw ? this.mw / 2 : Math.max(hw, Math.min(this.mw - hw, this.x));
    this.y = hh * 2 >= this.mh ? this.mh / 2 : Math.max(hh, Math.min(this.mh - hh, this.y));
  }

  private local(e: PointerEvent | WheelEvent): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private down(e: PointerEvent): void {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const [x, y] = this.local(e);
    this.pointers.set(e.pointerId, { x, y, sx: x, sy: y });
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      // Not every pointer can be captured (a synthetic one): it still works without.
    }
    this.glide = null;
    this.tapping = this.pointers.size === 1;
    this.pinch = this.pointers.size === 2 ? this.pinchNow() : null;
  }

  private pinchNow(): { d: number; mx: number; my: number } {
    const [a, b] = [...this.pointers.values()];
    return { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  }

  private move(e: PointerEvent): void {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const [x, y] = this.local(e);
    const dx = x - p.x;
    const dy = y - p.y;
    p.x = x;
    p.y = y;
    if (this.tapping && Math.hypot(x - p.sx, y - p.sy) >= TAP_PX) this.tapping = false;
    if (this.pointers.size === 1) {
      if (this.tapping) return;
      this.x -= dx / this.scale;
      this.y -= dy / this.scale;
      this.clamp();
      this.hooks.changed();
    } else if (this.pointers.size === 2 && this.pinch) {
      const now = this.pinchNow();
      const before = this.pinch;
      this.pinch = now;
      // Zoom about the old midpoint, then follow the midpoint as it moves.
      this.zoomBy(now.d / before.d, before.mx, before.my);
      this.x -= (now.mx - before.mx) / this.scale;
      this.y -= (now.my - before.my) / this.scale;
      this.clamp();
      this.hooks.changed();
    }
  }

  private up(e: PointerEvent, ok: boolean): void {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    if (ok && this.tapping && this.pointers.size === 0) {
      const [wx, wy] = this.toWorld(p.x, p.y);
      this.hooks.tap(Math.floor(wx), Math.floor(wy));
    }
    this.tapping = false;
    this.pinch = this.pointers.size === 2 ? this.pinchNow() : null;
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    const [x, y] = this.local(e);
    // Lines (old mice) are about 16 px each; a pinch on a trackpad comes as ctrl+wheel with small steps.
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.zoomBy(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0018)), x, y);
  }

  private key(e: KeyboardEvent, down: boolean): void {
    const dir = KEY_DIRS[e.code];
    if (!down) {
      if (dir) this.keys.delete(dir);
      return;
    }
    if (!this.keysOn() || e.ctrlKey || e.metaKey || e.altKey) return;
    if (dir) {
      e.preventDefault();
      if (!this.keys.has(dir)) {
        this.keys.add(dir);
        this.lastKeyAt = 0;
        this.glide = null;
        this.hooks.changed();
      }
      return;
    }
    if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
      e.preventDefault();
      this.zoomBy(1.35);
    } else if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") {
      e.preventDefault();
      this.zoomBy(1 / 1.35);
    }
  }
}

const KEY_DIRS: Record<string, string> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  KeyA: "left",
  KeyD: "right",
  KeyW: "up",
  KeyS: "down",
};
