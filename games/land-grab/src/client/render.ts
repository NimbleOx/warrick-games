/**
 * Draws a match on a canvas: sea, the land, each nation's land as smooth shapes (traced by
 * `contours.ts`, never squares), hills over them, buildings, boats, starting spots and names.
 * Everything is drawn in cells with the canvas transform set to the camera, so it stays crisp at
 * any zoom. The land and hills are traced once per map; a nation is traced again only when its
 * land changed (`changed`), and only when it's next drawn, so a hidden tab does no tracing.
 */

import { hexToRgb, mix, rgba, shade } from "@warrick/kit/client/color";
import { MAX_NATIONS, NONE, PLAYER_COLORS, TUNE } from "../shared/constants";
import { HILL, SEA, type GameMap } from "../shared/maps";
import type { BuildingKind, World } from "../shared/protocol";
import { seaRoute } from "../shared/rules";
import { RELAX_PASSES, smoothLoops, traceCells, type Loop } from "./contours";

/** What the camera gives the renderer: where it looks and how close, in CSS pixels. */
export interface ViewBox {
  x: number;
  y: number;
  scale: number;
  w: number;
  h: number;
}

export interface NationLook {
  name: string;
  color: string;
}

/** What's picked on the map: a cell, and whoever held it (NONE: unclaimed land). */
export interface Pick {
  cell: number;
  owner: number;
}

export interface DrawOpts {
  /** The tick now, with the fraction since the last frame (for boats and pulses). */
  tick: number;
  /** Your nation, or -1. */
  me: number;
  sel: Pick | null;
  /** A boat that would sail if sent now: its port and where it lands. */
  plan: { src: number; dest: number } | null;
  /** Show the spots players can't pick (too close to another) during the pick. */
  pickHints: boolean;
  /** The quiet look for the home screen: no names, no selection. */
  attract?: boolean;
}

const SAND = "#ecdcae";
const SAND_EDGE = "#c9ad72";
const SEA_TOP = "#1f6a86";
const SEA_BOTTOM = "#164e69";
const SHALLOWS = "#9fe0dc";
const SHALLOW_STEPS = 7;
const FLASH_MS = 650;
/** Below this scale (CSS pixels a cell) the map is seen from far out, and its details go quiet. */
const FAR_SCALE = 14;
/** Most flashes kept at once (a big swing takes many cells at a time). */
const MAX_FLASHES = 1600;
/** Smaller than this (CSS pixels) and a nation's name isn't drawn. */
const MIN_LABEL_PX = 10;

interface MapArt {
  land: Path2D;
  hills: Path2D;
  /** The shallows round the land, blurred, drawn once at SHALLOWS_PX pixels a cell (null: canvas filters aren't supported here). */
  shallows: HTMLCanvasElement | null;
}

/** Pixels per cell of the shallows' picture: it's soft, so it can be coarse. */
const SHALLOWS_PX = 6;

/** The shallows as one soft picture: the land's shape, pale, blurred out to sea at two widths. */
/** A Path2D of smooth loops, to fill with the even-odd rule. */
function pathOf(loops: Loop[], passes = RELAX_PASSES): Path2D {
  const p = new Path2D();
  smoothLoops(loops, p, passes);
  return p;
}

function drawShallows(map: GameMap, land: Path2D): HTMLCanvasElement | null {
  const c = document.createElement("canvas");
  c.width = map.w * SHALLOWS_PX;
  c.height = map.h * SHALLOWS_PX;
  const ctx = c.getContext("2d");
  if (!ctx || !("filter" in ctx)) return null;
  ctx.scale(SHALLOWS_PX, SHALLOWS_PX);
  ctx.lineJoin = "round";
  const layers: [number, number, number][] = [
    // Blur (cells), stroke width (cells), opacity.
    [2.4, 5, 0.34],
    [0.9, 2.2, 0.36],
  ];
  for (const [blur, width, a] of layers) {
    ctx.filter = `blur(${blur * SHALLOWS_PX}px)`;
    ctx.strokeStyle = rgba(SHALLOWS, a);
    ctx.fillStyle = rgba(SHALLOWS, a);
    ctx.lineWidth = width;
    ctx.stroke(land);
    ctx.fill(land, "evenodd");
  }
  ctx.filter = "none";
  return c;
}

const mapArt = new Map<string, MapArt>();

function artOf(map: GameMap): MapArt {
  let a = mapArt.get(map.id);
  if (!a) {
    const t = map.terrain;
    const land = pathOf(traceCells(map.w, map.h, (c) => t[c] !== SEA));
    a = { land, hills: pathOf(traceCells(map.w, map.h, (c) => t[c] === HILL)), shallows: drawShallows(map, land) };
    mapArt.set(map.id, a);
  }
  return a;
}

interface BoatPath {
  key: string;
  /** Points along the route, smoothed, and the distance to each from the start. */
  pts: number[];
  dist: number[];
}

export class Renderer {
  private readonly ctx: CanvasRenderingContext2D;
  private world: World | null = null;
  private looks: NationLook[] = [];
  /** Each nation's land (and, at MAX_NATIONS, unclaimed land), traced when it's next drawn. */
  private paths: (Path2D | null)[] = [];
  private dirty = new Set<number>();
  /** Where each nation's name goes (a cell deep inside its land), and how deep it is there. */
  private anchors: { cell: number; depth: number }[] = [];
  private anchorsDirty = true;
  private depth = new Float32Array(0);
  /** Cells that just changed hands, and who held them before. */
  private flashes: { cell: number; at: number; was: number }[] = [];
  private boatPaths = new Map<number, BoatPath>();
  private patches = new Map<string, Path2D>();
  private dpr = 1;
  /** A boat that would sail if sent now (see `DrawOpts.plan`), set by the dock. */
  private plan: { src: number; dest: number } | null = null;
  /** Something changed since the last draw. */
  needsDraw = true;

  constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly view: ViewBox,
  ) {
    this.ctx = canvas.getContext("2d")!;
  }

  /** The match to draw (null: none), and its nations' names and colours by slot. */
  setWorld(w: World | null): void {
    if (w !== this.world || (w && this.paths.length === 0)) {
      this.world = w;
      this.all();
    }
  }

  setPlan(plan: { src: number; dest: number } | null): void {
    if (plan?.src === this.plan?.src && plan?.dest === this.plan?.dest) return;
    this.plan = plan;
    this.needsDraw = true;
  }

  setLooks(looks: NationLook[]): void {
    this.looks = looks;
    this.needsDraw = true;
  }

  /** The whole match is new (a snapshot): trace everything again. */
  all(): void {
    this.paths = new Array<Path2D | null>(MAX_NATIONS + 1).fill(null);
    this.dirty = new Set(Array.from({ length: MAX_NATIONS + 1 }, (_, i) => i));
    this.anchorsDirty = true;
    this.flashes = [];
    this.needsDraw = true;
  }

  /**
   * Some cells changed hands: trace their old and new owners again, and flash the cells (`was`:
   * who held each before, so the land you lose flashes red).
   */
  changed(owners: Iterable<number>, cells: number[], now = performance.now(), was?: ArrayLike<number>): void {
    for (const o of owners) this.dirty.add(o);
    if (cells.length) {
      this.dirty.add(MAX_NATIONS);
      for (let i = 0; i < cells.length; i++) this.flashes.push({ cell: cells[i], at: now, was: was ? was[i] : NONE });
      if (this.flashes.length > MAX_FLASHES) this.flashes.splice(0, this.flashes.length - MAX_FLASHES);
    }
    this.anchorsDirty = true;
    this.needsDraw = true;
  }

  /** The canvas's size follows its box. Call when the box may have changed. */
  resize(): boolean {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(r.width * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    if (w === this.canvas.width && h === this.canvas.height && dpr === this.dpr) return false;
    this.canvas.width = w;
    this.canvas.height = h;
    this.dpr = dpr;
    this.needsDraw = true;
    return true;
  }

  colorOf(slot: number): string {
    return this.looks[slot]?.color ?? PLAYER_COLORS[slot % PLAYER_COLORS.length];
  }

  /** Where a nation's name sits (cell centre), or null while it holds no land. */
  anchorOf(slot: number): [number, number] | null {
    const w = this.world;
    if (!w) return null;
    this.updateAnchors();
    const a = this.anchors[slot];
    if (!a || a.cell < 0) return null;
    return [(a.cell % w.map.w) + 0.5, Math.floor(a.cell / w.map.w) + 0.5];
  }

  /** Draw a frame. Returns whether anything is moving, so the caller should draw again soon. */
  draw(now: number, o: DrawOpts): boolean {
    this.needsDraw = false;
    const { ctx, view: v } = this;
    const dpr = this.dpr;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const w = this.world;
    let moving = false;

    // The sea, in screen space.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, SEA_TOP);
    g.addColorStop(1, SEA_BOTTOM);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(W * 0.45, H * 0.35, 0, W * 0.45, H * 0.35, Math.max(W, H) * 0.8);
    glow.addColorStop(0, "rgba(120, 210, 220, 0.22)");
    glow.addColorStop(1, "rgba(120, 210, 220, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
    if (!w) return false;

    const s = v.scale * dpr;
    ctx.setTransform(s, 0, 0, s, dpr * (v.w / 2 - v.x * v.scale), dpr * (v.h / 2 - v.y * v.scale));
    const px = 1 / v.scale;
    const map = w.map;
    const art = artOf(map);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // Shallows round the land: the soft picture, or (without canvas filters) many faint strokes.
    if (art.shallows) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(art.shallows, 0, 0, map.w, map.h);
    } else {
      for (let k = 0; k < SHALLOW_STEPS; k++) {
        ctx.strokeStyle = rgba(SHALLOWS, k === SHALLOW_STEPS - 1 ? 0.12 : 0.045);
        ctx.lineWidth = 7 - (k * 6) / SHALLOW_STEPS;
        ctx.stroke(art.land);
      }
    }

    // The land.
    ctx.fillStyle = SAND;
    ctx.fill(art.land, "evenodd");

    // Each nation's land.
    this.retrace();
    for (let i = 0; i < MAX_NATIONS; i++) {
      const p = this.paths[i];
      if (!p || !w.nations[i] || w.nations[i].cells === 0) continue;
      ctx.fillStyle = this.fillOf(i);
      ctx.fill(p, "evenodd");
    }

    // Hills, over sand and colour alike: a soft shade, lit from the top left inside their edge.
    ctx.fillStyle = "rgba(80, 52, 22, 0.13)";
    ctx.fill(art.hills, "evenodd");
    ctx.save();
    ctx.clip(art.hills, "evenodd");
    ctx.translate(0.35, 0.4);
    ctx.strokeStyle = "rgba(255, 248, 230, 0.3)";
    ctx.lineWidth = 1.1;
    ctx.stroke(art.hills);
    ctx.translate(-0.7, -0.8);
    ctx.strokeStyle = "rgba(60, 36, 14, 0.2)";
    ctx.stroke(art.hills);
    ctx.restore();
    ctx.strokeStyle = "rgba(90, 60, 28, 0.28)";
    ctx.lineWidth = Math.max(0.08, 0.8 * px);
    ctx.stroke(art.hills);

    // The coast.
    ctx.strokeStyle = SAND_EDGE;
    ctx.lineWidth = Math.max(0.12, 1 * px);
    ctx.stroke(art.land);

    // Borders: a soft light edge inside each nation, then a darker line.
    for (let i = 0; i < MAX_NATIONS; i++) {
      const p = this.paths[i];
      if (!p || !w.nations[i] || w.nations[i].cells === 0) continue;
      const c = this.colorOf(i);
      ctx.save();
      ctx.clip(p, "evenodd");
      ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
      ctx.lineWidth = Math.max(0.9, 7 * px);
      ctx.stroke(p);
      ctx.restore();
      ctx.strokeStyle = shade(c, -0.42);
      ctx.lineWidth = Math.max(0.16, 1.6 * px);
      ctx.stroke(p);
    }

    // The selection: a rival's or the unclaimed land's outline, glowing.
    const sel = o.attract ? null : o.sel;
    if (sel && sel.owner !== o.me && sel.owner !== NONE) {
      const p = this.paths[sel.owner === NONE ? MAX_NATIONS : sel.owner];
      if (p) {
        const pulse = 0.5 + 0.5 * Math.sin(now / 260);
        ctx.strokeStyle = `rgba(255, 255, 255, ${0.25 + 0.2 * pulse})`;
        ctx.lineWidth = 7 * px;
        ctx.stroke(p);
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2 * px;
        ctx.stroke(p);
        moving = true;
      }
    }

    // Cells that just changed hands.
    if (this.flashes.length) {
      const live = this.flashes.filter((f) => now - f.at < FLASH_MS);
      this.flashes = live;
      // Four steps of fading; the land you lose in red, everyone else's in white.
      const buckets: number[][] = [[], [], [], [], [], [], [], []];
      for (const f of live) {
        const b = Math.max(0, Math.min(3, Math.floor(((now - f.at) / FLASH_MS) * 4)));
        buckets[b + (o.me >= 0 && f.was === o.me ? 4 : 0)].push(f.cell);
      }
      buckets.forEach((cells, k) => {
        if (!cells.length) return;
        const b = k % 4;
        ctx.fillStyle = k < 4 ? `rgba(255, 255, 240, ${0.42 * (1 - b / 4)})` : `rgba(255, 70, 60, ${0.7 * (1 - b / 4)})`;
        ctx.beginPath();
        const r = 0.62 + b * 0.08;
        for (const c of cells) {
          const x = (c % map.w) + 0.5;
          const y = Math.floor(c / map.w) + 0.5;
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, Math.PI * 2);
        }
        ctx.fill();
      });
      if (live.length) moving = true;
    }

    // Forts' reach: faint from far out, where a map at war has dozens of them, except yours and the selected nation's.
    ctx.setLineDash([0.6, 0.55]);
    const far = v.scale < FAR_SCALE;
    for (const b of w.buildings) {
      if (b.kind !== "fort") continue;
      const [x, y] = cellCentre(map, b.cell);
      ctx.strokeStyle = rgba(this.colorOf(b.owner), 0.85);
      ctx.lineWidth = Math.max(0.1, 1.4 * px);
      ctx.globalAlpha = far && b.owner !== o.me && b.owner !== sel?.owner ? 0.22 : 0.55;
      ctx.beginPath();
      ctx.arc(x, y, TUNE.fortRadius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.setLineDash([]);

    // Starting spots, while they're being picked.
    if (w.stage === "pick") moving = this.drawSpots(o, now) || moving;

    // A boat's course, before it's sent.
    const plan = o.plan ?? this.plan;
    if (plan && !o.attract) {
      const bp = this.boatPath(-1, plan.src, plan.dest);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
      ctx.lineWidth = 2 * px;
      ctx.setLineDash([4 * px, 5 * px]);
      polyline(ctx, bp.pts, 0);
      ctx.stroke();
      ctx.setLineDash([]);
      const [dx, dy] = cellCentre(map, plan.dest);
      ring(ctx, dx, dy, Math.max(0.7, 7 * px), "#ffffff", 2 * px);
    }

    // Buildings.
    const icon = Math.max(13, Math.min(30, v.scale * 1.7)) * px;
    for (const b of w.buildings) {
      const [x, y] = cellCentre(map, b.cell);
      drawBuilding(ctx, b.kind, x, y, icon / 2, this.colorOf(b.owner));
    }

    // Boats.
    if (w.boats.length) {
      moving = true;
      const seen = new Set<number>();
      for (const b of w.boats) {
        seen.add(b.id);
        const bp = this.boatPath(b.id, b.src, b.dest);
        const t = b.arrive > b.left ? Math.max(0, Math.min(1, (o.tick - b.left) / (b.arrive - b.left))) : 1;
        const at = pointAlong(bp, t);
        const color = this.colorOf(b.from);
        // What's left of the course, faint.
        ctx.strokeStyle = rgba(color, 0.55);
        ctx.lineWidth = 1.5 * px;
        ctx.setLineDash([2 * px, 5 * px]);
        polyline(ctx, bp.pts, at.i, at.x, at.y);
        ctx.stroke();
        ctx.setLineDash([]);
        drawBoat(ctx, at.x, at.y, at.dx, Math.max(0.9, 11 * px), color, now);
        if (v.scale >= 7 || b.from === o.me)
          this.text(String(Math.floor(b.troops)), at.x, at.y, -Math.max(16, 1.3 * v.scale), 11, "#fff", "rgba(10, 30, 40, 0.8)");
      }
      for (const id of this.boatPaths.keys()) if (id >= 0 && !seen.has(id)) this.boatPaths.delete(id);
    }

    // Your pick on your own land (where a building would go), or the cell a boat is aimed at.
    if (sel && (sel.owner === o.me || sel.owner === NONE || plan)) {
      const [x, y] = cellCentre(map, sel.cell);
      const pulse = 0.5 + 0.5 * Math.sin(now / 220);
      ring(ctx, x, y, Math.max(0.8, (9 + pulse * 3) * px), "#ffffff", 2.2 * px);
      ring(ctx, x, y, Math.max(0.25, 2.5 * px), "#ffffff", 3 * px);
      moving = true;
    }

    // Names and people, in the middle of each nation's land.
    if (w.stage !== "pick" && !o.attract) this.drawNames(o);
    return moving;
  }

  /** Text at a point on the map, moved `dy` CSS pixels down, drawn in screen space so it's crisp. */
  private text(t: string, wx: number, wy: number, dy: number, size: number, fill: string, edge: string, weight = 700): void {
    const { ctx, view: v, dpr } = this;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    label(ctx, t, (wx - v.x) * v.scale + v.w / 2, (wy - v.y) * v.scale + v.h / 2 + dy, size, fill, edge, weight);
    ctx.restore();
  }

  private fillOf(slot: number): string {
    const c = mix(hexToRgb(this.colorOf(slot)), hexToRgb(SAND), 0.12);
    return `rgb(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])})`;
  }

  private retrace(): void {
    const w = this.world;
    if (!w || !this.dirty.size) return;
    const { map, owner } = w;
    for (const i of this.dirty) {
      if (i === MAX_NATIONS) this.paths[i] = pathOf(traceCells(map.w, map.h, (c) => owner[c] === NONE && map.terrain[c] !== SEA));
      else if (i < MAX_NATIONS)
        this.paths[i] = w.nations[i]?.cells ? pathOf(traceCells(map.w, map.h, (c) => owner[c] === i)) : null;
    }
    this.dirty.clear();
  }

  /**
   * Find a spot deep inside each nation's land for its name: a chamfer distance to the nearest
   * cell that isn't theirs, then the deepest cell. A name stays where it was while its cell is
   * still theirs and nearly as deep, so names don't hop about as borders move.
   */
  private updateAnchors(): void {
    const w = this.world;
    if (!w || !this.anchorsDirty) return;
    this.anchorsDirty = false;
    const { map, owner } = w;
    const W = map.w;
    if (this.depth.length !== map.size) this.depth = new Float32Array(map.size);
    const d = this.depth;
    const D = Math.SQRT2;
    for (let y = 0; y < map.h; y++) {
      for (let x = 0; x < W; x++) {
        const c = y * W + x;
        const o = owner[c];
        if (o === NONE || x === 0 || y === 0 || x === W - 1 || y === map.h - 1) {
          d[c] = 0;
          continue;
        }
        let v = 1e9;
        v = Math.min(v, owner[c - 1] === o ? d[c - 1] + 1 : 1);
        v = Math.min(v, owner[c - W] === o ? d[c - W] + 1 : 1);
        v = Math.min(v, owner[c - W - 1] === o ? d[c - W - 1] + D : 1);
        v = Math.min(v, owner[c - W + 1] === o ? d[c - W + 1] + D : 1);
        d[c] = v;
      }
    }
    // Names keep off buildings, so the icons stay in sight.
    const near = new Uint8Array(map.size);
    for (const b of w.buildings) {
      const bx = b.cell % W;
      const by = Math.floor(b.cell / W);
      for (let y = by - 2; y <= by + 2; y++)
        for (let x = bx - 2; x <= bx + 2; x++) if (x >= 0 && y >= 0 && x < W && y < map.h) near[y * W + x] = 1;
    }
    const best = new Array<number>(MAX_NATIONS).fill(-1);
    const bestD = new Array<number>(MAX_NATIONS).fill(0);
    // The deepest cell even if it's next to a building, for a nation that's all buildings.
    const any = new Array<number>(MAX_NATIONS).fill(-1);
    const anyD = new Array<number>(MAX_NATIONS).fill(0);
    for (let y = map.h - 2; y >= 1; y--) {
      for (let x = W - 2; x >= 1; x--) {
        const c = y * W + x;
        const o = owner[c];
        if (o === NONE) continue;
        let v = d[c];
        v = Math.min(v, owner[c + 1] === o ? d[c + 1] + 1 : 1);
        v = Math.min(v, owner[c + W] === o ? d[c + W] + 1 : 1);
        v = Math.min(v, owner[c + W + 1] === o ? d[c + W + 1] + D : 1);
        v = Math.min(v, owner[c + W - 1] === o ? d[c + W - 1] + D : 1);
        d[c] = v;
        if (o < MAX_NATIONS && v > anyD[o]) {
          anyD[o] = v;
          any[o] = c;
        }
        if (o < MAX_NATIONS && !near[c] && v > bestD[o]) {
          bestD[o] = v;
          best[o] = c;
        }
      }
    }
    for (let i = 0; i < MAX_NATIONS; i++) {
      const prev = this.anchors[i];
      if (prev && prev.cell >= 0 && owner[prev.cell] === i && !near[prev.cell] && d[prev.cell] >= bestD[i] * 0.75) {
        prev.depth = d[prev.cell];
        continue;
      }
      this.anchors[i] = best[i] >= 0 ? { cell: best[i], depth: bestD[i] } : { cell: any[i], depth: anyD[i] };
    }
  }

  private drawNames(o: DrawOpts): void {
    const w = this.world!;
    const v = this.view;
    this.updateAnchors();
    for (let i = 0; i < w.nations.length; i++) {
      const n = w.nations[i];
      const a = this.anchors[i];
      if (!n || !n.cells || !a || a.cell < 0) continue;
      // Sized by how much land it has, but no wider than the land is deep.
      const cells = Math.min(1 + Math.sqrt(n.cells) * 0.2, a.depth * 1.1 + 0.4);
      const size = Math.min(30, cells * v.scale);
      if (size < MIN_LABEL_PX) continue;
      const [x, y] = cellCentre(w.map, a.cell);
      const name = this.looks[i]?.name ?? `Nation ${i + 1}`;
      const edge = shade(this.colorOf(i), -0.62);
      this.text(i === o.me ? `${name} (you)` : name, x, y, -size * 0.32, size, "#ffffff", edge, 800);
      this.text(
        Math.floor(n.pop).toLocaleString("en-GB"),
        x,
        y,
        size * 0.62,
        size * 0.78,
        "rgba(255, 255, 255, 0.95)",
        edge,
        700,
      );
    }
  }

  /** Starting spots during the pick: each nation's patch and a ring with its name. Returns whether it pulses. */
  private drawSpots(o: DrawOpts, now: number): boolean {
    const w = this.world!;
    const ctx = this.ctx;
    const map = w.map;
    const px = 1 / this.view.scale;
    // Where the others' spots keep you out.
    if (o.pickHints && !o.attract) {
      ctx.fillStyle = "rgba(20, 30, 40, 0.16)";
      ctx.strokeStyle = "rgba(20, 30, 40, 0.35)";
      ctx.lineWidth = 1.2 * px;
      ctx.setLineDash([4 * px, 4 * px]);
      w.nations.forEach((n, i) => {
        if (i === o.me || n.spawn < 0) return;
        const [x, y] = cellCentre(map, n.spawn);
        ctx.beginPath();
        ctx.arc(x, y, TUNE.spawnGap, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
      ctx.setLineDash([]);
    }
    let pulse = false;
    w.nations.forEach((n, i) => {
      if (n.spawn < 0) return;
      const c = this.colorOf(i);
      const patch = this.patchOf(map, n.spawn);
      ctx.fillStyle = rgba(c, 0.78);
      ctx.fill(patch, "evenodd");
      ctx.strokeStyle = shade(c, -0.42);
      ctx.lineWidth = Math.max(0.14, 1.6 * px);
      ctx.stroke(patch);
      const [x, y] = cellCentre(map, n.spawn);
      const mine = i === o.me;
      const r = TUNE.startRadius + 1.2 + (mine ? 0.5 * Math.sin(now / 240) : 0);
      ring(ctx, x, y, r, mine ? "#ffffff" : shade(c, -0.3), (mine ? 2.5 : 1.8) * px);
      if (mine) pulse = true;
      if (!o.attract) {
        const name = this.looks[i]?.name ?? `Nation ${i + 1}`;
        this.text(mine ? `${name} (you)` : name, x, y - r, -10, 13, "#ffffff", shade(c, -0.6), 800);
      }
    });
    return pulse;
  }

  /** The land a spot would start with: every land cell within startRadius. */
  private patchOf(map: GameMap, spawn: number): Path2D {
    const key = `${map.id}:${spawn}`;
    let p = this.patches.get(key);
    if (!p) {
      const sx = spawn % map.w;
      const sy = Math.floor(spawn / map.w);
      const r2 = TUNE.startRadius * TUNE.startRadius;
      p = pathOf(
        traceCells(map.w, map.h, (c) => {
          const dx = (c % map.w) - sx;
          const dy = Math.floor(c / map.w) - sy;
          return dx * dx + dy * dy <= r2 && map.terrain[c] !== SEA;
        }),
      );
      if (this.patches.size > 64) this.patches.clear();
      this.patches.set(key, p);
    }
    return p;
  }

  private boatPath(id: number, src: number, dest: number): BoatPath {
    const key = `${src}:${dest}`;
    const had = this.boatPaths.get(id);
    if (had && had.key === key) return had;
    const map = this.world!.map;
    const sea = seaRoute(map, src, dest);
    // The route steps cell by cell, four ways; pull it straight wherever the sea is open, keeping
    // the port and the landing at its ends.
    const raw: number[] = [];
    for (const c of sea) raw.push(...cellCentre(map, c));
    let pts: number[] = [...cellCentre(map, src)];
    for (let i = 0; i < raw.length / 2;) {
      let j = i;
      while (j + 1 < raw.length / 2 && openSea(map, raw[i * 2], raw[i * 2 + 1], raw[(j + 1) * 2], raw[(j + 1) * 2 + 1])) j++;
      pts.push(raw[j * 2], raw[j * 2 + 1]);
      i = j + 1;
    }
    if (raw.length) pts.splice(2, 0, raw[0], raw[1]);
    pts.push(...cellCentre(map, dest));
    // Round the corners (Chaikin), keeping the ends.
    for (let k = 0; k < 3 && pts.length >= 6; k++) {
      const out = [pts[0], pts[1]];
      for (let i = 0; i + 3 < pts.length; i += 2) {
        out.push(pts[i] * 0.75 + pts[i + 2] * 0.25, pts[i + 1] * 0.75 + pts[i + 3] * 0.25);
        out.push(pts[i] * 0.25 + pts[i + 2] * 0.75, pts[i + 1] * 0.25 + pts[i + 3] * 0.75);
      }
      out.push(pts[pts.length - 2], pts[pts.length - 1]);
      pts = out;
    }
    const dist = [0];
    for (let i = 2; i < pts.length; i += 2)
      dist.push(dist[dist.length - 1] + Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]));
    const bp = { key, pts, dist };
    this.boatPaths.set(id, bp);
    return bp;
  }
}

/** Whether the straight line between two points crosses only sea. */
function openSea(map: GameMap, x0: number, y0: number, x1: number, y1: number): boolean {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 3);
  for (let k = 1; k < steps; k++) {
    const x = Math.floor(x0 + ((x1 - x0) * k) / steps);
    const y = Math.floor(y0 + ((y1 - y0) * k) / steps);
    if (map.terrain[y * map.w + x] !== SEA) return false;
  }
  return true;
}

function cellCentre(map: GameMap, cell: number): [number, number] {
  return [(cell % map.w) + 0.5, Math.floor(cell / map.w) + 0.5];
}

function ring(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, width: number): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
}

/** Text with a dark edge, centred on a point. */
function label(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  fill: string,
  edge: string,
  weight = 700,
): void {
  ctx.font = `${weight} ${size}px Nunito, ui-rounded, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = size * 0.22;
  ctx.strokeStyle = edge;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

/** A path along points (flat), from point `from` on, optionally starting at (x, y) instead. */
function polyline(ctx: CanvasRenderingContext2D, pts: number[], from: number, x?: number, y?: number): void {
  ctx.beginPath();
  if (x !== undefined && y !== undefined) ctx.moveTo(x, y);
  else ctx.moveTo(pts[from * 2], pts[from * 2 + 1]);
  for (let i = (from + 1) * 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
}

/** Where a share t of the way along a boat's course is, which segment it's on, and which way it heads. */
function pointAlong(bp: BoatPath, t: number): { x: number; y: number; dx: number; i: number } {
  const total = bp.dist[bp.dist.length - 1];
  const want = total * t;
  let i = 0;
  while (i + 1 < bp.dist.length - 1 && bp.dist[i + 1] < want) i++;
  const seg = bp.dist[i + 1] - bp.dist[i] || 1;
  const f = Math.max(0, Math.min(1, (want - bp.dist[i]) / seg));
  const ax = bp.pts[i * 2];
  const ay = bp.pts[i * 2 + 1];
  const bx = bp.pts[i * 2 + 2] ?? ax;
  const by = bp.pts[i * 2 + 3] ?? ay;
  return { x: ax + (bx - ax) * f, y: ay + (by - ay) * f, dx: bx - ax, i };
}

/** A little boat seen side on: a dark hull, a mast and a sail in the owner's colour, bobbing. */
function drawBoat(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  dx: number,
  size: number,
  color: string,
  now: number,
): void {
  ctx.save();
  ctx.translate(x, y + Math.sin(now / 300 + x) * size * 0.05);
  ctx.scale(dx < 0 ? -size : size, size);
  // Wake.
  ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
  ctx.beginPath();
  ctx.ellipse(-0.55, 0.32, 0.55, 0.1, 0, 0, Math.PI * 2);
  ctx.fill();
  // Hull.
  ctx.fillStyle = "#5a3a22";
  ctx.strokeStyle = "#2c1a0e";
  ctx.lineWidth = 0.08;
  ctx.beginPath();
  ctx.moveTo(-0.62, 0.02);
  ctx.lineTo(0.7, 0.02);
  ctx.quadraticCurveTo(0.55, 0.32, 0.3, 0.34);
  ctx.lineTo(-0.42, 0.34);
  ctx.quadraticCurveTo(-0.58, 0.3, -0.62, 0.02);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // Mast and sail.
  ctx.strokeStyle = "#2c1a0e";
  ctx.lineWidth = 0.07;
  ctx.beginPath();
  ctx.moveTo(0, 0.02);
  ctx.lineTo(0, -0.78);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.strokeStyle = shade(color, -0.45);
  ctx.lineWidth = 0.06;
  ctx.beginPath();
  ctx.moveTo(0.06, -0.74);
  ctx.quadraticCurveTo(0.5, -0.36, 0.5, -0.06);
  ctx.lineTo(0.06, -0.06);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-0.06, -0.6);
  ctx.lineTo(-0.06, -0.1);
  ctx.lineTo(-0.42, -0.1);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** A building: a round badge in its owner's colour with a light silhouette (city, fort or port). */
export function drawBuilding(
  ctx: CanvasRenderingContext2D,
  kind: BuildingKind,
  x: number,
  y: number,
  r: number,
  color: string,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(r, r);
  // A soft shadow, then the badge.
  ctx.fillStyle = "rgba(20, 15, 10, 0.3)";
  ctx.beginPath();
  ctx.arc(0.06, 0.1, 1.02, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = shade(color, -0.12);
  ctx.strokeStyle = shade(color, -0.55);
  ctx.lineWidth = 0.14;
  ctx.beginPath();
  ctx.arc(0, 0, 0.94, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#fffbef";
  ctx.strokeStyle = "#fffbef";
  ctx.beginPath();
  if (kind === "city") {
    // A skyline: three towers of different heights on a base.
    ctx.rect(-0.58, -0.12, 0.34, 0.6);
    ctx.rect(-0.2, -0.56, 0.36, 1.04);
    ctx.rect(0.2, -0.3, 0.38, 0.78);
    ctx.fill();
    ctx.fillStyle = shade(color, -0.12);
    ctx.beginPath();
    ctx.rect(-0.1, -0.4, 0.06, 0.12);
    ctx.rect(0.02, -0.4, 0.06, 0.12);
    ctx.rect(-0.1, -0.16, 0.06, 0.12);
    ctx.rect(0.02, -0.16, 0.06, 0.12);
    ctx.rect(0.3, -0.14, 0.06, 0.12);
    ctx.rect(0.42, -0.14, 0.06, 0.12);
    ctx.rect(-0.48, 0.04, 0.06, 0.12);
    ctx.rect(-0.36, 0.04, 0.06, 0.12);
    ctx.fill();
  } else if (kind === "fort") {
    // A tower with battlements and a dark gate.
    ctx.moveTo(-0.5, 0.5);
    ctx.lineTo(-0.5, -0.55);
    ctx.lineTo(-0.3, -0.55);
    ctx.lineTo(-0.3, -0.36);
    ctx.lineTo(-0.1, -0.36);
    ctx.lineTo(-0.1, -0.55);
    ctx.lineTo(0.1, -0.55);
    ctx.lineTo(0.1, -0.36);
    ctx.lineTo(0.3, -0.36);
    ctx.lineTo(0.3, -0.55);
    ctx.lineTo(0.5, -0.55);
    ctx.lineTo(0.5, 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = shade(color, -0.35);
    ctx.beginPath();
    ctx.moveTo(-0.16, 0.5);
    ctx.lineTo(-0.16, 0.14);
    ctx.arc(0, 0.14, 0.16, Math.PI, 0);
    ctx.lineTo(0.16, 0.5);
    ctx.closePath();
    ctx.fill();
  } else {
    // An anchor.
    ctx.lineWidth = 0.16;
    ctx.lineCap = "round";
    ctx.arc(0, -0.46, 0.14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -0.32);
    ctx.lineTo(0, 0.52);
    ctx.moveTo(-0.3, -0.16);
    ctx.lineTo(0.3, -0.16);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0.06, 0.48, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-0.52, 0.12);
    ctx.lineTo(-0.44, 0.34);
    ctx.lineTo(-0.3, 0.2);
    ctx.moveTo(0.52, 0.12);
    ctx.lineTo(0.44, 0.34);
    ctx.lineTo(0.3, 0.2);
    ctx.stroke();
  }
  ctx.restore();
}
