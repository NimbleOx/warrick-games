/**
 * Land Grab's screen: the kit's shell around a map (`render.ts`, `camera.ts`), the HUD, the dock
 * where you give orders, sounds, and the home screen's backdrop (`attract.ts`).
 *
 * Frames are applied as they arrive (`MatchView.apply`) and the HUD is updated then, never on an
 * animation frame: a hidden tab gets none. The render loop only draws, and only when something
 * changed or is moving.
 */

import { $, esc, setHtml, setText, store } from "@warrick/kit/client/dom";
import { formatClock } from "@warrick/kit/client/format";
import { Feed, showClock } from "@warrick/kit/client/hud";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import {
  MAX_NATIONS,
  MAX_SEND,
  MIN_SEND,
  NATION_NAMES,
  NONE,
  PICK_TICKS,
  PLAYER_COLORS,
  TICK_MS,
  TICKS_PER_SEC,
  TUNE,
  WIN_SHARE,
} from "../shared/constants";
import { HILL, MAP_DEFS, SEA } from "../shared/maps";
import {
  SETTING_CHOICES,
  percent,
  type BuildingKind,
  type ClientMsg,
  type Ev,
  type Frame,
  type GameState,
  type ServerMsg,
  type Snapshot,
  type Truce,
  type TruceOp,
} from "../shared/protocol";
import { MatchView } from "../shared/view";
import {
  attackError,
  boatLanding,
  buildCost,
  buildError,
  capOf,
  cellCost,
  countOf,
  fortCover,
  growthOf,
  spawnError,
  truceError,
  truceOf,
} from "../shared/rules";
import { Attract } from "./attract";
import { Camera } from "./camera";
import { Renderer, type NationLook, type Pick } from "./render";
import { sfx } from "./sfx";
import { demoBrains, demoMatch, demoOrder, demoResults, demoState, demoStep } from "./demo";
import type { Match } from "../shared/sim";

// ------------------------------------------------------------------ app state

/** Ask again for a snapshot if none has come this long after asking (ms). */
const RESYNC_RETRY_MS = 1500;
/** The board is redrawn at most this often (ms). */
const BOARD_MS = 250;
/** A refused order's reason stays on the card this long (ms). */
const ERROR_MS = 4000;
const SAND = "#ecdcae";
/** Draw at most this often (ms) when only animations are running. */
const ANIM_MS = 33;
const BUILD_KEYS: Record<string, BuildingKind> = { KeyC: "city", KeyF: "fort", KeyP: "port" };

const app = {
  view: null as MatchView | null,
  /** The round the view is of, so a new match moves the camera and a resync doesn't. */
  viewRound: -1,
  /** Waiting for a snapshot (frames are dropped until it comes), and when we last asked. */
  waiting: false,
  askedAt: 0,
  /** When the last frame was applied (performance.now()), to ease clocks and boats between frames. */
  frameAt: 0,
  sel: null as Pick | null,
  /** The send slider, in percent. */
  pct: 30,
  /** The last order the rules refused, and until when it shows. */
  err: null as { text: string; until: number } | null,
  /** Who knocked you out (-1: not known). */
  outBy: -1,
  /** A moment in the banner (the battle starting) until a time. */
  flash: null as { big: string; small: string; until: number } | null,
  boardAt: 0,
  boardOpen: true,
  beepSec: -1,
  /** The round whose results have sounded. */
  soundedRound: -1,
  moving: false,
  /** When the map was last drawn (the animation frame's clock). */
  drawnAt: 0,
  welcomed: false,
  /** The dev aid's match in this tab (no room), and the timer that steps it. */
  local: null as Match | null,
  demo: 0,
  /** The dev aid's dropped frames: this many of the room's next frames are thrown away, as if lost. */
  drop: 0,
};

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "land-grab",
  title: "Land Grab",
  prefix: "lg",
  logo: "LAND<br />GRAB",
  tagline: "Push your borders across the map with your friends.<br />No accounts — just share a code.",
  placeholder: "Ruler",
  footer: "Grow, push, build and sail. Hold 70% of the land to win.",
  playersLabel: "Rulers",
  colors: PLAYER_COLORS,
  minPlayers: 1,
  soloLabel: "Play solo",
  rules: [
    "Every nation starts with a small patch of land. Your people grow faster the more land you hold.",
    "Tap unclaimed land, or a rival you share a border with, to send a share of your people at it. The slider (or keys 1 to 0) says how many.",
    "Build cities (more people), forts (your land near them costs more to take) and ports (send boats to other coasts).",
    "Offer truces; break one and they get 10 seconds' warning. CPU nations fill the empty seats.",
    `Hold ${WIN_SHARE * 100}% of the land to win at once, or hold the most when time runs out.`,
  ],
  soloRules: [
    "Just you against CPU nations, on one map of land and sea.",
    "Tap unclaimed land, or a rival you share a border with, to send a share of your people at it. The slider (or keys 1 to 0) says how many.",
    "Build cities (more people), forts (your land near them costs more to take) and ports (send boats to other coasts).",
    `Hold ${WIN_SHARE * 100}% of the land to win at once, or hold the most when time runs out.`,
  ],
  settings: {
    minutes: { label: "Match length", fmt: (v: number) => `${v} minutes` },
    nations: { label: "Nations on the map", fmt: (v: number) => String(v) },
    cpu: { label: "CPU nations", fmt: (v: CpuLevel) => v[0].toUpperCase() + v.slice(1) },
    map: { label: "Map", fmt: (v: string) => MAP_DEFS.find((d) => d.id === v)?.name ?? v },
  },
  choices: SETTING_CHOICES,
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s): string | null =>
    isLive(s) && myAlive() ? "Leave this match? A CPU takes over your nation." : isLive(s) ? "Leave this match?" : null,
  isLive: (s) => isLive(s),
});

const canvas = $<HTMLCanvasElement>("map");
const feed = new Feed("feed");
const camera = new Camera(canvas, { tap: onTap, changed: () => (renderer.needsDraw = true) }, keysFree);
const renderer = new Renderer(canvas, camera);
const attract = new Attract($<HTMLCanvasElement>("attract"));

function isLive(s = shell.state): boolean {
  return !!s && s.phase === "playing";
}

/** Your nation in this match, or -1 (watching). */
function mySlot(): number {
  const s = shell.state;
  const slot = shell.mine?.slot ?? -1;
  return s && slot >= 0 && slot < s.seats.length ? slot : -1;
}

function myAlive(): boolean {
  const w = app.view;
  const me = mySlot();
  return !!w && me >= 0 && !!w.nations[me]?.alive;
}

/** The tick now, eased between frames (it stops at the newest frame plus one). */
function tickNow(): number {
  const w = app.view;
  if (!w) return 0;
  if (w.stage === "over" || app.waiting) return w.n;
  return w.n + Math.min(1, (performance.now() - app.frameAt) / TICK_MS);
}

function looks(s = shell.state): NationLook[] {
  const out: NationLook[] = [];
  for (let i = 0; i < MAX_NATIONS; i++) {
    const seat = s?.seats.find((x) => x.slot === i) ?? s?.seats[i];
    out.push({ name: seat?.name ?? NATION_NAMES[i], color: seat?.color ?? PLAYER_COLORS[i] });
  }
  return out;
}

function nameOf(slot: number): string {
  if (slot === NONE) return "unclaimed land";
  return esc(looks()[slot]?.name ?? "Someone");
}

/** A nation's name as HTML with its colour. */
function who(slot: number, you = true): string {
  if (you && slot === mySlot()) return "you";
  if (slot === NONE) return "unclaimed land";
  return `<b style="color:${looks()[slot]?.color ?? "#fff"}">${nameOf(slot)}</b>`;
}

function seatOf(slot: number) {
  return shell.state?.seats.find((x) => x.slot === slot) ?? shell.state?.seats[slot];
}

function away(slot: number): boolean {
  // A CPU nation is never away (the kit marks CPU players as not connected).
  const seat = seatOf(slot);
  if (!seat?.pid || seat.cpu) return false;
  const p = shell.player(seat.pid);
  return !p || (!p.connected && !p.cpu);
}

/** Whether the keys are the map's: the game screen is up, nothing to type in has them, and no modal covers it. */
function keysFree(): boolean {
  if (shell.screen !== "game" || !$("results").hidden) return false;
  const a = document.activeElement;
  return !(a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement);
}

// ------------------------------------------------------------------ shell hooks

function onScreen(screen: Screen): void {
  if (screen === "game") {
    // The lobby's start button keeps the focus as its screen goes: give the keys to the game.
    const active = document.activeElement;
    if (active instanceof HTMLElement && !$("screen-game").contains(active)) active.blur();
    sizeMap();
  }
  attract.setOn(screen === "home");
  const s = shell.state;
  if (s) results(s);
  hud();
}

function onReset(): void {
  stopDemo();
  app.view = null;
  app.viewRound = -1;
  app.sel = null;
  app.waiting = false;
  app.err = null;
  app.flash = null;
  app.outBy = -1;
  renderer.setWorld(null);
  feed.clear();
}

function onWelcome(msg: ServerMsg): void {
  if (msg.t !== "welcome") return;
  app.welcomed = true;
  stopDemo();
  setSnap(msg.snap);
}

function onMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case "snap":
      setSnap(msg.snap);
      break;
    case "f":
      if (app.drop > 0) app.drop--;
      else onFrame(msg);
      break;
    case "error":
      if (shell.screen === "game" && msg.message) refuse(msg.message, false);
      break;
  }
}

function onState(s: GameState, prev: GameState | null): void {
  const welcomed = app.welcomed;
  app.welcomed = false;
  if (s.phase === "lobby") {
    app.view = null;
    app.sel = null;
    renderer.setWorld(null);
  }
  renderer.setLooks(looks(s));
  // A match just ended: its sound, once.
  if (s.phase === "results" && s.results && prev?.phase !== "results" && !welcomed && app.soundedRound !== s.round) {
    app.soundedRound = s.round;
    const me = mySlot();
    if (me >= 0) (s.results.winner === me ? sfx.won : sfx.lost)();
  }
  if (s.phase !== "playing") app.sel = null;
  results(s);
  hud(true);
}

// ------------------------------------------------------------------ the match: snapshots and frames

function setSnap(snap: Snapshot | null): void {
  app.waiting = false;
  if (!snap) return;
  const s = shell.state;
  const round = s?.round ?? 0;
  // A new match: another round, another map, or back at the pick after the battle (its snapshot came before
  // the state saying so). A restart's snapshot of the same match, a few seconds back, isn't one.
  const fresh =
    !app.view || app.viewRound !== round || app.view.map.id !== snap.map || (snap.stage === "pick" && app.view.stage !== "pick");
  if (app.view && app.view.map.id === snap.map && app.view.load(snap)) {
    // Loaded in place.
  } else app.view = new MatchView(snap);
  app.frameAt = performance.now();
  app.viewRound = round;
  renderer.setWorld(app.view);
  renderer.all();
  renderer.setLooks(looks());
  if (fresh) {
    app.sel = null;
    app.outBy = -1;
    feed.clear();
    camera.setMap(app.view.map.w, app.view.map.h);
    camera.fit();
    if (app.view.stage === "battle") flyHome(false);
  }
  hud(true);
}

/** Ask for a fresh snapshot, and drop frames until it comes. The room answers once a second at most, so ask again if none comes. */
function resync(): void {
  app.waiting = true;
  const now = performance.now();
  if (now - app.askedAt < RESYNC_RETRY_MS) return;
  if (app.demo) return;
  if (shell.send({ t: "resync" })) app.askedAt = now;
}

function onFrame(f: Frame): void {
  const w = app.view;
  if (!w) return;
  if (app.waiting) return resync();
  const stage = w.stage;
  const r = w.apply(f);
  if (!r.ok) {
    console.warn(`Land Grab: frame ${f.n} didn't fit the map (at ${w.n}); asking for a snapshot`);
    app.askedAt = 0;
    return resync();
  }
  app.frameAt = performance.now();
  renderer.changed(r.owners, r.cells, app.frameAt, r.was);
  const me = mySlot();
  if (me >= 0 && r.owners.has(me)) {
    for (let i = 0; i < r.cells.length; i++) {
      if (w.owner[r.cells[i]] === me) {
        sfx.take();
        break;
      }
    }
  }
  if (stage === "pick" && w.stage === "battle") {
    app.flash = {
      big: "The battle is on",
      small: me >= 0 ? "Tap unclaimed land next to yours to grow" : "",
      until: performance.now() + 2600,
    };
    flyHome(true);
  }
  for (const e of r.events) onEvent(e);
  // A selection that no longer makes sense goes: your own cell taken, a rival knocked out.
  const sel = app.sel;
  if (
    sel &&
    ((sel.owner === me && w.owner[sel.cell] !== me) || (sel.owner !== NONE && sel.owner !== me && !w.nations[sel.owner]?.alive))
  )
    app.sel = null;
  hud();
}

/** The feed and the sounds for what happened this tick. */
function onEvent(e: Ev): void {
  const me = mySlot();
  switch (e.k) {
    case "out":
      if (e.slot === me) {
        app.outBy = e.by;
        app.sel = null;
        sfx.out();
        // Watching now: pull back to the whole map.
        const map = app.view?.map;
        if (map) camera.flyTo(map.w / 2, map.h / 2, camera.minScale, 900);
      }
      feed.push(
        e.slot === me
          ? `<span class="bad">You were knocked out${e.by >= 0 && e.by !== NONE ? ` by ${who(e.by)}` : ""}</span>`
          : `${who(e.slot)} was knocked out${e.by >= 0 && e.by !== NONE ? ` by ${who(e.by)}` : ""}`,
      );
      break;
    case "war":
      if (e.to === me) {
        sfx.attacked();
        feed.push(`<span class="bad">⚔ ${who(e.from)} declared war on you</span>`);
      }
      break;
    case "took":
      if (e.slot === me || e.from === me)
        feed.push(`${e.slot === me ? "You" : who(e.slot)} took ${e.from === me ? "your" : `${who(e.from)}'s`} ${e.kind}`);
      break;
    case "built":
      if (e.slot === me) sfx.built();
      break;
    case "sail":
      if (e.from === me) sfx.sail();
      break;
    case "landed":
      if (e.from === me) {
        sfx.landed(e.ok);
        feed.push(e.ok ? `⛵ Your boat landed on ${who(e.to)}` : `⛵ Your boat was beaten off by ${who(e.to)}`);
      } else if (e.to === me) {
        sfx.landed(!e.ok);
        feed.push(
          e.ok ? `<span class="bad">⛵ ${who(e.from)} landed on your coast</span>` : `⛵ You beat off ${who(e.from)}'s boat`,
        );
      }
      break;
    case "truce": {
      const mine = e.a === me || e.b === me;
      const other = e.a === me ? e.b : e.a;
      if (mine) {
        if (e.op === "offer" && e.by !== me) sfx.truceOffer();
        if (e.op === "on") sfx.truceOn();
        if (e.op === "breaking" && e.by !== me) sfx.truceBreak();
        const line: Record<string, string> = {
          offer: e.by === me ? `You offered ${who(other)} a truce` : `${who(other)} offered you a truce`,
          on: `Truce with ${who(other)}`,
          declined: e.by === me ? `You turned down ${who(other)}'s truce` : `${who(other)} turned down your truce`,
          breaking:
            e.by === me ? `You broke your truce with ${who(other)}` : `<span class="bad">${who(other)} broke your truce</span>`,
          over: `Your truce with ${who(other)} is over`,
          expired: `The truce offer to ${e.by === me ? who(other) : "you"} ran out`,
        };
        feed.push(line[e.op]);
      } else if (e.op === "on") feed.push(`<span class="muted">${who(e.a)} and ${who(e.b)} made a truce</span>`);
      else if (e.op === "breaking")
        feed.push(`<span class="muted">${who(e.by)} broke a truce with ${who(e.by === e.a ? e.b : e.a)}</span>`);
      break;
    }
  }
}

// ------------------------------------------------------------------ orders

function send(msg: ClientMsg): void {
  if (app.local) {
    const err = demoOrder(app.local, mySlot(), msg);
    if (err) return refuse(err);
  } else shell.send(msg);
  sfx.order();
}

/** An order the rules turned down: the reason goes on the card (and the banner during the pick). */
function refuse(text: string, sound = true): void {
  app.err = { text, until: performance.now() + ERROR_MS };
  if (sound) sfx.nope();
  hud();
}

function onTap(x: number, y: number): void {
  const w = app.view;
  const s = shell.state;
  if (!w || !s || s.phase !== "playing") return;
  const map = w.map;
  if (x < 0 || y < 0 || x >= map.w || y >= map.h) return clearSel();
  const cell = y * map.w + x;
  const me = mySlot();
  if (w.stage === "pick") {
    if (me < 0) return;
    const err = spawnError(w, me, cell);
    if (err) return refuse(err);
    app.err = null;
    send({ t: "spawn", cell });
    return;
  }
  if (w.stage !== "battle" || !myAlive()) return;
  if (map.terrain[cell] === SEA) return clearSel();
  const owner = w.owner[cell];
  const again = app.sel && owner !== me && app.sel.owner === owner;
  app.sel = { cell, owner };
  app.err = null;
  if (again) first();
  hud();
}

function clearSel(): void {
  app.sel = null;
  app.err = null;
  hud();
}

/** What the card offers for a target now: each action and why it can't be done. */
function targetPlan() {
  const w = app.view!;
  const me = mySlot();
  const sel = app.sel!;
  const attack = attackError(w, me, sel.owner);
  // A boat aims at the tapped cell, which may have changed hands since (your attack took it, say).
  const landing =
    w.owner[sel.cell] === sel.owner
      ? boatLanding(w, me, sel.cell)
      : countOf(w, me, "port") === 0
        ? "Build a port first"
        : `Tap ${sel.owner === NONE ? "unclaimed land" : "their land"} again to aim a boat`;
  return { attack, boat: typeof landing === "string" ? landing : null, landing: typeof landing === "string" ? null : landing };
}

/** Space, Enter, or tapping the same target again: the first thing that can be done. */
function first(): void {
  const sel = app.sel;
  if (!sel || !app.view || sel.owner === mySlot()) return;
  const p = targetPlan();
  if (!p.attack) act("attack");
  else if (!p.boat) act("boat");
  else refuse(p.attack);
}

function act(what: string): void {
  const w = app.view;
  const sel = app.sel;
  const me = mySlot();
  if (!w || !sel || me < 0) return;
  const pct = app.pct / 100;
  switch (what) {
    case "attack": {
      const err = attackError(w, me, sel.owner);
      if (err) return refuse(err);
      send({ t: "attack", to: sel.owner, pct });
      break;
    }
    case "boat": {
      const r = boatLanding(w, me, sel.cell);
      if (typeof r === "string") return refuse(r);
      send({ t: "boat", cell: sel.cell, pct });
      break;
    }
    case "city":
    case "fort":
    case "port": {
      if (sel.owner !== me) return;
      const err = buildError(w, me, what, sel.cell);
      if (err) return refuse(err);
      send({ t: "build", kind: what, cell: sel.cell });
      break;
    }
    case "truce":
    case "accept":
    case "decline": {
      const op = what === "truce" ? truceButton(sel.owner)?.op : what;
      if (!op) return;
      truce(sel.owner, op);
      return;
    }
  }
  app.err = null;
  hud();
}

function truce(to: number, op: TruceOp): void {
  const w = app.view;
  const me = mySlot();
  if (!w || me < 0) return;
  const err = truceError(w, me, to, op);
  if (err) return refuse(err);
  send({ t: "truce", to, op });
  app.err = null;
  hud();
}

/** The truce button for where things stand with a rival: its label and what it does (none: it only says something). */
function truceButton(to: number): { label: string; op: TruceOp | null } | null {
  const w = app.view;
  const me = mySlot();
  if (!w || me < 0 || to === NONE || to === me) return null;
  const t = truceOf(w, me, to);
  // A cooling-off isn't a truce: the offer button stays, and says why while it can't be pressed.
  if (!t || t.state === "cool") return { label: "Offer truce", op: "offer" };
  if (t.state === "offer") return t.by === me ? { label: "Take back offer", op: "decline" } : null;
  if (t.state === "on") return { label: "Break truce", op: "break" };
  return { label: `Truce ends in ${secsTo(t.until)}s`, op: null };
}

function secsTo(tick: number): number {
  return Math.max(0, Math.ceil((tick - tickNow()) / TICKS_PER_SEC));
}

/** Move the camera to your land (or your spot), closer in. */
function flyHome(close: boolean): void {
  const w = app.view;
  const me = mySlot();
  if (!w || me < 0) return camera.fit();
  const a = renderer.anchorOf(me);
  const spot = w.nations[me]?.spawn ?? -1;
  if (a) camera.flyTo(a[0], a[1], close ? camera.minScale * 2.4 : undefined);
  else if (spot >= 0)
    camera.flyTo((spot % w.map.w) + 0.5, Math.floor(spot / w.map.w) + 0.5, close ? camera.minScale * 2.4 : undefined);
  else camera.fit();
}

// ------------------------------------------------------------------ the HUD (updated when frames come, and on a timer)

function show(id: string, on: boolean): HTMLElement {
  const el = $(id);
  if (el.hidden === on) el.hidden = !on;
  return el;
}

function hud(force = false): void {
  const s = shell.state;
  const w = app.view;
  if (!s || shell.screen !== "game") return;
  const me = mySlot();
  const playing = s.phase === "playing" && !!w;
  const now = performance.now();
  const t = tickNow();
  const L = looks(s);

  // The clock: the pick, then the battle.
  const chip = show("clock-chip", playing);
  if (playing && w) {
    if (w.stage === "pick") {
      setText($("clock-label"), "Picking spots");
      showClock($("clock"), Math.max(0, ((w.pickEnd - t) * 1000) / TICKS_PER_SEC), 0);
    } else {
      setText($("clock-label"), w.stage === "over" ? "Time" : "Time left");
      const left = w.endTick > 0 ? Math.max(0, ((w.endTick - t) * 1000) / TICKS_PER_SEC) : 0;
      showClock($("clock"), left, 30_000);
    }
  }
  chip.classList.toggle("pick", !!w && w.stage === "pick");

  // You: people, cap, growth, share.
  const mine = playing && w && me >= 0 ? w.nations[me] : null;
  show("me-chip", !!mine);
  if (mine && w) {
    const cap = capOf(w, me);
    $("me-dot").style.background = L[me].color;
    setText($("me-name"), L[me].name);
    setText($("me-share"), w.stage === "pick" ? "" : percent(mine.cells, w.map.landCells));
    setText($("me-pop"), Math.floor(mine.pop).toLocaleString("en-GB"));
    setText($("me-cap"), ` / ${Math.floor(cap).toLocaleString("en-GB")}`);
    const g = mine.alive ? growthOf(w, me) : 0;
    setText(
      $("me-growth"),
      mine.alive && w.stage === "battle" ? `+${g < 10 ? g.toFixed(1) : Math.round(g)}/s` : mine.alive ? "" : "Knocked out",
    );
    $("me-growth").classList.toggle("out", !mine.alive);
    $("me-bar").style.width = `${Math.min(100, (100 * mine.pop) / Math.max(1, cap))}%`;
  }

  orders(me);
  banner(me, now);
  prompts(me);
  dock(me, now);

  // Knocked out, or watching.
  let note = "";
  if (playing && w && w.stage !== "over") {
    if (me < 0) note = "You joined mid-match, so you're watching this one. You'll play from the next match.";
    else if (mine && !mine.alive && w.stage === "battle")
      note = `You were knocked out${app.outBy >= 0 && app.outBy !== NONE ? ` by ${looks()[app.outBy].name}` : ""}. You can keep watching.`;
  }
  setText(show("notice", !!note), note);

  if (force || now - app.boardAt >= BOARD_MS) board(me);
  renderer.needsDraw = true;
}

/** Your attacks and boats, and attacks and boats on you. */
/** Most rows in the strip; past that, one row says how many more. */
const ORDER_ROWS = 4;

/**
 * The strip of attacks under way that are yours or at you, and boats: what's coming at you first,
 * biggest first, a nation's boats in one row.
 */
function orders(me: number): void {
  const w = app.view;
  const rows: { bad: boolean; troops: number; html: string }[] = [];
  if (w && me >= 0 && w.stage === "battle") {
    for (const a of w.attacks) {
      if (a.from === me) rows.push({ bad: false, troops: a.troops, html: `→ ${who(a.to, false)}` });
      else if (a.to === me) rows.push({ bad: true, troops: a.troops, html: `${who(a.from)} → you` });
    }
    const boats = new Map<string, { bad: boolean; troops: number; n: number; html: string }>();
    for (const b of w.boats) {
      const to = w.owner[b.dest];
      const bad = to === me && b.from !== me;
      if (b.from !== me && !bad) continue;
      const key = bad ? `in${b.from}` : `out${to}`;
      const row = boats.get(key) ?? { bad, troops: 0, n: 0, html: bad ? `${who(b.from)} → you` : `→ ${who(to, false)}` };
      row.troops += b.troops;
      row.n++;
      boats.set(key, row);
    }
    for (const r of boats.values()) rows.push({ bad: r.bad, troops: r.troops, html: `⛵${r.n > 1 ? `×${r.n}` : ""} ${r.html}` });
  }
  rows.sort((a, b) => Number(b.bad) - Number(a.bad) || b.troops - a.troops);
  const shown = rows.length > ORDER_ROWS ? rows.slice(0, ORDER_ROWS - 1) : rows;
  const items = shown.map((r) => `<li${r.bad ? ' class="bad"' : ""}>${r.html} <b>${Math.floor(r.troops)}</b></li>`);
  if (shown.length < rows.length) items.push(`<li class="more">+${rows.length - shown.length} more</li>`);
  setHtml($("orders"), items.join(""));
}

function banner(me: number, now: number): void {
  const w = app.view;
  const s = shell.state;
  let big = "";
  let small = "";
  if (w && s?.phase === "playing") {
    if (w.stage === "pick") {
      const left = secsTo(w.pickEnd);
      const picked = me >= 0 && (w.nations[me]?.spawn ?? -1) >= 0;
      const all = w.nations.every((n) => n.spawn >= 0);
      if (me < 0) big = "Nations are picking their spots";
      else big = picked ? "Your spot is picked" : "Pick your starting spot";
      if (all) small = `Everyone has picked · starting in ${left}s`;
      else if (me >= 0 && picked) small = `Tap elsewhere to move it · ${left}s left`;
      else small = me >= 0 ? `Tap the land · ${left}s left` : `${left}s left`;
      if (me >= 0 && app.err && now < app.err.until) small = `<span class="err">${esc(app.err.text)}</span>`;
    } else if (app.flash && now < app.flash.until) {
      big = esc(app.flash.big);
      small = esc(app.flash.small);
    }
  }
  const el = show("banner", !!big);
  if (big) {
    setHtml($("banner-big"), big);
    setHtml($("banner-small"), small);
  }
  el.classList.toggle("pick", !!w && w.stage === "pick");
}

/** Truce offers to you (Accept, Decline) and truces being broken (a countdown). */
function prompts(me: number): void {
  const w = app.view;
  const box = $("prompts");
  const want: { key: string; html: string; buttons: boolean; t: Truce }[] = [];
  if (w && me >= 0 && w.stage === "battle" && myAlive()) {
    for (const t of w.truces) {
      if (t.a !== me && t.b !== me) continue;
      const other = t.a === me ? t.b : t.a;
      if (t.state === "offer" && t.by !== me)
        want.push({
          key: `o${other}`,
          html: `${who(other)} offers a truce · <span class="secs">${secsTo(t.until)}s</span>`,
          buttons: true,
          t,
        });
      else if (t.state === "ending")
        want.push({
          key: `e${other}`,
          html:
            t.by === me
              ? `Your truce with ${who(other)} ends in <span class="secs">${secsTo(t.until)}s</span>`
              : `⚠ ${who(other)} broke your truce: it ends in <span class="secs">${secsTo(t.until)}s</span>`,
          buttons: false,
          t,
        });
    }
  }
  const keep = new Set(want.map((x) => x.key));
  for (const el of [...box.children] as HTMLElement[]) if (!keep.has(el.dataset.key ?? "")) el.remove();
  for (const p of want) {
    let el = box.querySelector<HTMLElement>(`[data-key="${p.key}"]`);
    if (!el) {
      el = document.createElement("div");
      el.className = `prompt ${p.buttons ? "offer" : "ending"}`;
      el.dataset.key = p.key;
      const other = p.t.a === me ? p.t.b : p.t.a;
      el.innerHTML = `<span class="prompt-text"></span>${
        p.buttons
          ? `<span class="prompt-btns"><button class="btn btn-primary btn-small" data-truce="accept" data-to="${other}">Accept</button><button class="btn btn-small" data-truce="decline" data-to="${other}">Decline</button></span>`
          : ""
      }`;
      box.appendChild(el);
    }
    setHtml(el.querySelector<HTMLElement>(".prompt-text")!, p.html);
  }
}

/** The dock: the card for what's selected, and the send slider. */
function dock(me: number, now: number): void {
  const w = app.view;
  const s = shell.state;
  const on = !!w && s?.phase === "playing" && w.stage === "battle" && myAlive();
  show("dock", on);
  renderer.setPlan(null);
  if (!on || !w) return;
  const pop = w.nations[me].pop;
  setText($("send-pct"), `${app.pct}%`);
  setText($("send-count"), `· ${Math.floor((pop * app.pct) / 100).toLocaleString("en-GB")} people`);

  const sel = app.sel;
  show("card-hint", !sel);
  show("card-body", !!sel);
  if (!sel) {
    setText($("card-hint"), "Tap unclaimed land or a rival to attack it, or your own land to build on it.");
    return;
  }
  const why: string[] = [];
  if (app.err && now < app.err.until) why.push(`<li class="err">${esc(app.err.text)}</li>`);
  const L = looks(s);
  const count = Math.floor((pop * app.pct) / 100).toLocaleString("en-GB");
  const own = sel.owner === me;
  show("card-target", !own);
  show("card-build", own);
  const tags: string[] = [];

  if (own) {
    $("card-dot").style.background = L[me].color;
    setText($("card-name"), "Your land");
    const terrain = w.map.terrain[sel.cell];
    const where = w.map.coast[sel.cell] ? "Coast" : terrain === HILL ? "Hills" : "Plains";
    const have = (["city", "fort", "port"] as const)
      .map((k) => {
        const n = countOf(w, me, k);
        return n ? `${n} ${k === "city" ? (n === 1 ? "city" : "cities") : k + (n === 1 ? "" : "s")}` : "";
      })
      .filter(Boolean);
    setHtml($("card-stats"), `${where} · ${have.length ? `you have ${have.join(", ")}` : "no buildings yet"}`);
    for (const k of ["city", "fort", "port"] as const) {
      const err = buildError(w, me, k, sel.cell);
      const b = $<HTMLButtonElement>(`act-${k}`);
      b.disabled = !!err;
      setText($(`act-${k}-n`), String(buildCost(w, me, k)));
      if (err) why.push(`<li><b>${k[0].toUpperCase() + k.slice(1)}:</b> ${esc(err)}</li>`);
    }
  } else {
    const target = sel.owner;
    $("card-dot").style.background = target === NONE ? SAND : L[target].color;
    setText($("card-name"), target === NONE ? "Unclaimed land" : L[target].name);
    // What a cell of theirs costs, where you tapped (while it's still theirs).
    const here = w.owner[sel.cell] === target;
    const cost = here ? cellCost(w, sel.cell, coverNow(w)) : 0;
    const costText = cost < 10 ? cost.toFixed(1) : Math.round(cost).toLocaleString("en-GB");
    const costHtml = here ? ` · a cell here costs <b>${costText}</b>` : "";
    if (target === NONE) {
      const free = w.map.landCells - w.nations.reduce((sum, n) => sum + n.cells, 0);
      setHtml($("card-stats"), `${percent(free, w.map.landCells)} of the land${costHtml}`);
    } else {
      const n = w.nations[target];
      if (seatOf(target)?.cpu) tags.push(`<span class="tag">CPU</span>`);
      if (away(target)) tags.push(`<span class="tag">away</span>`);
      setHtml(
        $("card-stats"),
        `${percent(n.cells, w.map.landCells)} of the land · <b>${Math.floor(n.pop).toLocaleString("en-GB")}</b> people${costHtml}`,
      );
    }
    const p = targetPlan();
    const ab = $<HTMLButtonElement>("act-attack");
    ab.disabled = !!p.attack;
    setText($("act-attack-n"), count);
    const bb = $<HTMLButtonElement>("act-boat");
    bb.disabled = !!p.boat;
    setText($("act-boat-n"), count);
    // A boat is the main thing on offer when an attack isn't.
    ab.classList.toggle("btn-primary", !p.attack || !!p.boat);
    bb.classList.toggle("btn-primary", !!p.attack && !p.boat);
    if (p.attack) why.push(`<li><b>Attack:</b> ${esc(p.attack)}</li>`);
    if (p.boat) why.push(`<li class="${p.attack ? "" : "soft"}"><b>Boat:</b> ${esc(p.boat)}</li>`);
    if (p.landing) renderer.setPlan({ src: p.landing.src, dest: p.landing.dest });

    // Truces.
    const tb = truceButton(target);
    const t = target === NONE ? undefined : truceOf(w, me, target);
    const offered = !!t && t.state === "offer" && t.by !== me;
    show("act-accept", offered);
    show("act-decline", offered);
    const tbtn = show("act-truce", !!tb);
    if (tb) {
      setText(tbtn, tb.label);
      const err = tb.op ? truceError(w, me, target, tb.op) : null;
      $<HTMLButtonElement>("act-truce").disabled = !tb.op || !!err;
      if (err) why.push(`<li class="soft"><b>Truce:</b> ${esc(err)}</li>`);
    }
    if (t?.state === "on") tags.push(`<span class="tag tag-truce">truce</span>`);
    if (t?.state === "ending") tags.push(`<span class="tag tag-war">truce ending</span>`);
    if (target !== NONE && w.attacks.some((a) => (a.from === me && a.to === target) || (a.from === target && a.to === me)))
      tags.push(`<span class="tag tag-war">at war</span>`);
  }
  setHtml($("card-tags"), tags.join(""));
  setHtml($("card-why"), why.join(""));
}

let coverCache: { buildings: unknown; cover: Uint8Array } | null = null;
function coverNow(w: MatchView): Uint8Array {
  if (!coverCache || coverCache.buildings !== w.buildings) coverCache = { buildings: w.buildings, cover: fortCover(w) };
  return coverCache.cover;
}

/** Every nation, best first: rows made once per nation and updated in place, so a click on one is never lost. */
function board(me: number): void {
  app.boardAt = performance.now();
  const w = app.view;
  const s = shell.state;
  const el = $("board");
  const on = !!w && s?.phase === "playing";
  show("board-toggle", on);
  if (!on || !w || !s) {
    el.hidden = true;
    return;
  }
  el.hidden = !app.boardOpen;
  const L = looks(s);
  const slots = w.nations.map((_, i) => i).filter((i) => i < s.seats.length || w.nations[i].spawn >= 0 || w.nations[i].cells > 0);
  const order = slots.sort((a, b) => {
    const na = w.nations[a];
    const nb = w.nations[b];
    if (na.alive !== nb.alive) return na.alive ? -1 : 1;
    if (!na.alive) return nb.out - na.out;
    return nb.cells - na.cells || nb.pop - na.pop;
  });
  const rank = order.indexOf(me) + 1;
  setText($("board-toggle-text"), me >= 0 && w.stage !== "pick" ? `Nations · you're ${ordinal(rank)}` : "Nations");
  $("board-toggle").setAttribute("aria-expanded", String(app.boardOpen));
  if (!app.boardOpen) return;
  const rows = new Map<string, HTMLElement>();
  for (const li of [...el.children] as HTMLElement[]) rows.set(li.dataset.slot ?? "", li);
  let prev: HTMLElement | null = null;
  for (const i of order) {
    const n = w.nations[i];
    let li = rows.get(String(i));
    rows.delete(String(i));
    if (!li) {
      li = document.createElement("li");
      li.dataset.slot = String(i);
      li.innerHTML = `<button class="row" data-slot="${i}"><i class="dot"></i><span class="who"></span><span class="tags"></span><span class="share"></span><span class="pop"></span></button>`;
    }
    const want: ChildNode | null = prev ? prev.nextSibling : el.firstChild;
    if (want !== li) el.insertBefore(li, want);
    prev = li;
    li.classList.toggle("me", i === me);
    li.classList.toggle("out", !n.alive && w.stage !== "pick");
    li.querySelector<HTMLElement>(".dot")!.style.background = L[i].color;
    setText(li.querySelector<HTMLElement>(".who")!, L[i].name);
    // At most two short tags, so the name keeps its room: where you stand with them first, "CPU" only if there's space.
    const tags: string[] = [];
    if (i === me) tags.push(`<span class="tag tag-you">you</span>`);
    if (!n.alive && w.stage !== "pick") tags.push(`<span class="tag tag-out">out</span>`);
    else if (me >= 0 && i !== me) {
      const t = truceOf(w, me, i);
      if (t?.state === "on") tags.push(`<span class="tag tag-truce">truce</span>`);
      else if (t?.state === "ending") tags.push(`<span class="tag tag-war">ending</span>`);
      else if (t?.state === "offer") tags.push(`<span class="tag">offer</span>`);
      if (w.attacks.some((a) => (a.from === me && a.to === i) || (a.from === i && a.to === me)))
        tags.push(`<span class="tag tag-war">war</span>`);
    }
    if (away(i)) tags.push(`<span class="tag">away</span>`);
    if (seatOf(i)?.cpu && tags.length === 0) tags.push(`<span class="tag">CPU</span>`);
    setHtml(li.querySelector<HTMLElement>(".tags")!, tags.join(""));
    setText(
      li.querySelector<HTMLElement>(".share")!,
      w.stage === "pick" ? (n.spawn >= 0 ? "picked" : "…") : percent(n.cells, w.map.landCells),
    );
    setText(
      li.querySelector<HTMLElement>(".pop")!,
      w.stage === "pick" || !n.alive ? "" : Math.floor(n.pop).toLocaleString("en-GB"),
    );
  }
  for (const li of rows.values()) li.remove();
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

// ------------------------------------------------------------------ results

const REASONS: Record<string, (name: string, you: boolean) => string> = {
  domination: (n, you) => `${you ? "You" : n} held ${WIN_SHARE * 100}% of the land.`,
  clock: (n, you) => `${you ? "You" : n} held the most land when time ran out.`,
  last: (n, you) => `${you ? "You were" : `${n} was`} the last nation standing.`,
  abandoned: () => "No players were left in the match.",
};

function results(s: GameState): void {
  const done = s.phase === "results" && !!s.results && shell.screen === "game";
  show("results", done);
  if (!done || !s.results) return;
  const res = s.results;
  // The room hands slots back when a match ends, so you're found by your player id.
  const me = res.standings.find((x) => x.pid !== null && x.pid === shell.me)?.slot ?? -1;
  const host = s.hostId === shell.me;
  const winner = res.standings.find((x) => x.slot === res.winner);
  const wname = winner ? `<b style="color:${winner.color}">${esc(winner.name)}</b>` : "";
  setHtml(
    $("results-title"),
    res.winner >= 0 && res.winner === me ? "You win!" : winner ? `${esc(winner.name)} wins` : "Match over",
  );
  setHtml($("results-line"), REASONS[res.reason]?.(wname, res.winner === me) ?? "");
  // Knocked out when: ticks since the battle began (the view knows when that was).
  const start = app.view && app.view.endTick > 0 ? app.view.endTick - s.settings.minutes * 60 * TICKS_PER_SEC : -1;
  setHtml(
    $("results-rows"),
    res.standings
      .map((x, i) => {
        const tags = `${x.slot === me ? ' <span class="tag tag-you">you</span>' : ""}${x.cpu ? ' <span class="tag">CPU</span>' : ""}`;
        const out =
          x.out < 0 ? "—" : start >= 0 && x.out >= start ? formatClock(((x.out - start) * 1000) / TICKS_PER_SEC) : "Out";
        return `<tr class="${x.slot === me ? "me" : ""}${x.out >= 0 ? " out" : ""}"><td class="place">${ordinal(i + 1)}</td><td class="who"><i style="background:${x.color}"></i>${esc(x.name)}${tags}</td><td>${percent(x.cells, res.land)}</td><td>${Math.floor(x.pop).toLocaleString("en-GB")}</td><td>${percent(x.peak, res.land)}</td><td>${out}</td></tr>`;
      })
      .join(""),
  );
  $("results-again").hidden = !host;
  $("results-lobby").hidden = !host;
  setText($("results-wait"), host ? "" : `Waiting for ${shell.player(s.hostId)?.name ?? "the host"} to start the next match…`);
}

// ------------------------------------------------------------------ drawing (animation frames: drawing only)

function sizeMap(): void {
  const r = canvas.getBoundingClientRect();
  camera.resize(r.width, r.height);
  renderer.resize();
}

function loop(now: number): void {
  requestAnimationFrame(loop);
  if (shell.screen === "home") return attract.frame(now);
  if (shell.screen !== "game" || !app.view) return;
  camera.update(now);
  // A frame from the room, or the camera moving: draw now. Only things easing on their own
  // (flashes, boats, a pulse): 30 times a second is plenty, and a map at war is never still.
  if (!renderer.needsDraw && !camera.moving && (!app.moving || now - app.drawnAt < ANIM_MS)) return;
  app.drawnAt = now;
  renderer.setWorld(app.view);
  app.moving = renderer.draw(now, {
    tick: tickNow(),
    me: mySlot(),
    sel: app.sel,
    plan: null,
    pickHints: app.view.stage === "pick" && mySlot() >= 0,
  });
}
requestAnimationFrame(loop);

/**
 * The HUD's clocks, the feed's fading, the last ten seconds' beeps and asking again for a
 * snapshot run on a timer, so a hidden tab keeps up.
 */
setInterval(() => {
  if (app.waiting && !app.demo) resync();
  if (shell.screen !== "game") return;
  const now = performance.now();
  feed.age(now);
  const w = app.view;
  if (w && w.stage === "battle" && w.endTick > 0 && myAlive()) {
    const left = Math.ceil((w.endTick - tickNow()) / TICKS_PER_SEC);
    if (left <= 10 && left >= 1 && left !== app.beepSec) {
      app.beepSec = left;
      sfx.tick(left <= 3);
    }
  }
  hud();
}, 200);

new ResizeObserver(() => {
  if (shell.screen === "game") sizeMap();
}).observe(canvas);

// ------------------------------------------------------------------ the page

// Buttons on the game screen give the keys back once clicked.
$("screen-game").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (b) b.blur();
});

$("dock").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-do]");
  if (b && !b.disabled) act(b.dataset.do!);
});
$("card-close").addEventListener("click", clearSel);
$("prompts").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-truce]");
  if (b) truce(Number(b.dataset.to), b.dataset.truce as TruceOp);
});
$("board").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-slot]");
  const w = app.view;
  if (!b || !w) return;
  const slot = Number(b.dataset.slot);
  const a = renderer.anchorOf(slot);
  const spot = w.nations[slot]?.spawn ?? -1;
  if (a) {
    camera.flyTo(a[0], a[1]);
    if (w.stage === "battle" && myAlive()) {
      app.sel = { owner: slot, cell: Math.floor(a[1]) * w.map.w + Math.floor(a[0]) };
      app.err = null;
    }
  } else if (spot >= 0) camera.flyTo((spot % w.map.w) + 0.5, Math.floor(spot / w.map.w) + 0.5);
  hud();
});
$("board-toggle").addEventListener("click", () => {
  app.boardOpen = !app.boardOpen;
  store("board", app.boardOpen ? "1" : "0");
  hud(true);
});
app.boardOpen = (store("board") ?? (innerWidth >= 700 ? "1" : "0")) === "1";

$("zoom-in").addEventListener("click", () => camera.zoomBy(1.5));
$("zoom-out").addEventListener("click", () => camera.zoomBy(1 / 1.5));
$("zoom-home").addEventListener("click", () => flyHome(true));

const slider = $<HTMLInputElement>("send");
app.pct = Math.max(MIN_SEND * 100, Math.min(MAX_SEND * 100, Number(store("pct")) || 30));
slider.value = String(app.pct);
function setPct(pct: number): void {
  app.pct = pct;
  slider.value = String(pct);
  store("pct", String(pct));
  hud();
}
slider.addEventListener("input", () => setPct(Number(slider.value)));
// Let go of the slider and the keys go back to the map.
slider.addEventListener("pointerup", () => slider.blur());
slider.addEventListener("change", () => {
  if (document.activeElement === slider && matchMedia("(pointer: coarse)").matches) slider.blur();
});

addEventListener("keydown", (e) => {
  if (!keysFree() || e.ctrlKey || e.metaKey || e.altKey) return;
  // A focused button owns Space and Enter.
  if ((e.key === " " || e.key === "Enter") && document.activeElement instanceof HTMLButtonElement) return;
  if (e.key === "Escape") {
    if (app.sel) clearSel();
    return;
  }
  if (!app.view || app.view.stage !== "battle" || !myAlive()) return;
  if (e.key === " " || e.key === "Enter") {
    e.preventDefault();
    if (!e.repeat) first();
    return;
  }
  const kind = BUILD_KEYS[e.code];
  if (kind && app.sel?.owner === mySlot() && !e.repeat) {
    e.preventDefault();
    act(kind);
    return;
  }
  // Keys 1 to 9 send 10% to 90%, and 0 sends everyone: quicker than the slider in a fight.
  const digit = /^Digit(\d)$/.exec(e.code);
  if (digit) {
    e.preventDefault();
    setPct(Number(digit[1]) * 10 || 100);
  }
});

// Escape leaves the chat box, so the keys go back to the map.
$("chat-dock").addEventListener("keydown", (e) => {
  if (e.key === "Escape") (e.target as HTMLElement).blur();
});
const chatToggle = $("chat-toggle");
function setChat(open: boolean): void {
  $("chat-dock").classList.toggle("open", open);
  chatToggle.setAttribute("aria-expanded", String(open));
}
setChat(innerWidth >= 1100);
chatToggle.addEventListener("click", () => setChat(!$("chat-dock").classList.contains("open")));

shell.start();

// ------------------------------------------------------------------ the dev aid

function stopDemo(): void {
  if (app.demo) clearInterval(app.demo);
  app.demo = 0;
  app.local = null;
}

/**
 * A dev aid, from the console: `__lg.demo(nations)` plays a real match in this tab with no room
 * (your orders go straight to it; `__lg.match` is it, to give the others orders by hand);
 * `__lg.frame(f)` applies a frame by hand; `__lg.view`, `__lg.app`, `__lg.camera` and
 * `__lg.renderer` are the pieces.
 */
(globalThis as { __lg?: unknown }).__lg = {
  app,
  shell,
  camera,
  renderer,
  attract,
  get view() {
    return app.view;
  },
  get match() {
    return app.local;
  },
  demo(nations = 6, minutes = 8) {
    stopDemo();
    const state = demoState(nations);
    state.settings.minutes = minutes;
    shell.me = state.players[0].id;
    shell.state = state;
    app.viewRound = -1;
    renderer.setLooks(looks(state));
    shell.showScreen("game");
    const m = demoMatch(nations, minutes);
    const brains = demoBrains(nations);
    app.local = m;
    setSnap(m.snapshot());
    app.demo = window.setInterval(() => {
      if (!app.view || app.local !== m) return stopDemo();
      onFrame(demoStep(m, brains));
      if (m.stage === "over") {
        stopDemo();
        // What the room would do next: the results.
        const prev = shell.state;
        if (prev) {
          shell.state = demoResults(m, prev);
          onState(shell.state, prev);
        }
      }
    }, TICK_MS);
    return "A match in this tab, with no room. __lg.stop() ends it.";
  },
  stop() {
    stopDemo();
  },
  /** Throw away the room's next `count` frames, as if lost on the way: the screen should notice and resync. */
  drop(count = 1) {
    app.drop = count;
  },
  frame(f: Frame) {
    onFrame(f);
  },
  /** Draws one frame now (for scripts, when the page gets no animation frames). */
  draw() {
    const w = app.view;
    if (!w) return;
    renderer.setWorld(w);
    renderer.draw(performance.now(), { tick: tickNow(), me: mySlot(), sel: app.sel, plan: null, pickHints: w.stage === "pick" });
  },
  tap: onTap,
  PICK_TICKS,
  TUNE,
};
