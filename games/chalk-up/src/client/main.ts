/**
 * Chalk Up's screen: the kit's shell around a canvas table (`table.ts`), the HUD over it, the
 * controls for lining up a shot (`input.ts`), and every shot replayed with the shared sim
 * (`replay.ts`). Replays step on a timer by the server's clock, not on animation frames (a hidden
 * tab gets none), and always end on the room's own positions. The animation loop only draws.
 */

import { $, store } from "@warrick/kit/client/dom";
import { formatClock } from "@warrick/kit/client/format";
import { showClock } from "@warrick/kit/client/hud";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { HEAD_SPOT, TABLE_H, TABLE_W, TICK_HZ } from "../shared/constants";
import {
  SETTING_CHOICES,
  type Aim,
  type ClientMsg,
  type GameState,
  type LastShot,
  type Mode,
  type ServerMsg,
} from "../shared/protocol";
import { canPlaceCue, legalFirstHits } from "../shared/rules";
import { traceAim, type SimEvent } from "../shared/sim";
import { CUE, type Balls, type Point, type Side } from "../shared/types";
import { Attract } from "./attract";
import { POCKET_LIST } from "./geometry";
import { Orientations, resetMasks } from "./balls";
import { callout, hint, results, sidePanel } from "./hud";
import { AimControls } from "./input";
import { Practice } from "./practice";
import { Replay, STRIKE_LEAD_MS, firstHitOf } from "./replay";
import { sfx } from "./sfx";
import { CUSHION_W, OUTER_H, OUTER_W, RAIL_W, TableView, pullFor, type Guide, type Scene, type Sink } from "./table";
import { endWords, nameOf, shotWords, sideOf, type Words } from "./words";

// ------------------------------------------------------------------ dev aids

/** `?as=ana` on the dev server: this tab plays as its own player (its own token and name). */
const devAs = (() => {
  if (!import.meta.env.DEV) return "";
  try {
    const as = new URLSearchParams(location.search).get("as") ?? sessionStorage.getItem("cu.as") ?? "";
    if (as) sessionStorage.setItem("cu.as", as);
    return as.replace(/\W/g, "").slice(0, 16);
  } catch {
    return "";
  }
})();

/** `?practice` on the dev server: a table with no room behind it (see `practice.ts`). */
const practiceMode = import.meta.env.DEV && new URLSearchParams(location.search).has("practice");

// ------------------------------------------------------------------ app state

/** The results wait this long after the last shot has played out, so its end can be seen. */
const RESULTS_DELAY_MS = 1800;
/** A watched player's aim is drawn for this long after it last moved. */
const AIM_FRESH_MS = 6000;

const app = {
  orient: new Orientations(),
  replay: null as Replay | null,
  /** The state before the shot being replayed: the HUD shows it until the balls stop. */
  pre: null as GameState | null,
  /** A state that came while a shot was playing out: applied once it has. */
  pending: null as GameState | null,
  /** The newest `last.n` this screen has shown (replayed, or snapped to). */
  shownN: -1,
  rackKey: "",
  sinks: [] as Sink[],
  turnKey: "",
  /** Your shot is on its way to the room. */
  struck: null as { angle: number; power: number; at: number; cue: Point } | null,
  /** What others are aiming, with the angle as drawn (eased towards theirs). */
  remote: new Map<string, { aim: Aim; at: number; shown: number }>(),
  sentAim: "",
  sentAimAt: 0,
  replayEndedAt: 0,
  /** The shot being replayed was caught from its start, and when this screen got it. */
  replayFresh: false,
  replayAt: 0,
  /** The verdict whose sound has played. */
  soundN: "",
  clockSec: -1,
  /** The shot clock as it stood when the shot being played out was struck. */
  frozenClock: null as number | null,
  lastFrame: 0,
  practice: null as Practice | null,
};

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "chalk-up",
  title: "Chalk Up",
  prefix: devAs ? `cu.${devAs}` : "cu",
  shareName: !devAs,
  logo: "CHALK<br />UP",
  tagline: "Top-down 8-ball with your friends.<br />No accounts — just share a code.",
  placeholder: "Shark",
  footer: "One against one, two against two, or you against the CPU.",
  playersLabel: "Players",
  minPlayers: 1,
  maxPlayers: 4,
  soloLabel: "Play the CPU",
  lobbyButtons: `<button class="btn btn-ghost" id="switch-side" hidden>Switch side</button>`,
  rules: [
    "8-ball. After the break the table is open: whoever pots the first ball takes its group, solids (1–7) or stripes (9–15).",
    "Pot all of your group, then the 8, to win. Pot the 8 early, or scratch while potting it, and you lose.",
    "A foul gives the other side ball in hand: the cue ball going in, missing every ball, hitting the wrong ball first, or nothing reaching a cushion after the hit.",
    "Each shot has a clock. If it runs out, the other side gets ball in hand.",
    "Two against two: teammates take their side's shots in turn. A CPU fills any empty seat.",
  ],
  soloRules: [
    "You against the CPU, 8-ball. After the break the table is open: pot a ball to take its group, solids or stripes.",
    "Pot all of your group, then the 8. Pot the 8 early, or scratch on it, and you lose.",
    "Fouls (the cue ball going in, missing, hitting the wrong ball first, nothing reaching a cushion) give ball in hand.",
    "Invite a friend or add CPUs for a match.",
  ],
  settings: {
    mode: { label: "Teams", fmt: (v: Mode) => (v === "2v2" ? "Two against two" : "One against one") },
    shotSeconds: { label: "Shot clock", fmt: (v: number) => `${v} seconds` },
  },
  choices: SETTING_CHOICES,
  playerTags: (p, s) => {
    if (p.spectator) return "";
    const fill = s.fillIns?.includes(p.id) ? `<span class="tag">fills a seat</span>` : "";
    return `<span class="tag tag-side s${p.side}">Side ${p.side + 1}</span>${fill}`;
  },
  intercept: (msg) => {
    // While a shot plays out, the state after it waits until the balls have stopped.
    if (msg.t === "state" && app.replay) {
      app.pending = msg.state;
      return true;
    }
    return false;
  },
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s): string | null =>
    s.phase === "playing" && sideOf(s, shell.me) !== null ? "Leave this game? You'll leave the rack being played." : null,
  isLive: (s) => s.phase === "playing",
});
if (devAs && !store("name")) store("name", devAs);

const view = new TableView($<HTMLCanvasElement>("table"));
const attract = new Attract($<HTMLCanvasElement>("attract"));
const serverNow = () => (app.practice ? Date.now() : shell.serverNow());
const me = () => (app.practice ? app.practice.me : shell.me);
const state = (): GameState | null => shell.state;

function send(msg: ClientMsg): void {
  if (app.practice) app.practice.handle(msg);
  else shell.send(msg);
}

/** It's this screen's shot: the room is waiting for it. In practice, every shot is yours. */
function isMyShot(s = state()): boolean {
  if (!s || s.phase !== "playing" || s.resolving || app.replay || app.struck || !s.rack || s.rack.winner !== null) return false;
  return !!s.shooterId && (s.shooterId === me() || !!app.practice);
}

const controls = new AimControls(
  {
    view,
    canAim: () => isMyShot(),
    rack: () => state()?.rack ?? null,
    shoot,
    changed: () => undefined,
  },
  {
    canvas: $<HTMLCanvasElement>("table"),
    track: $("power-track"),
    left: $("nudge-left"),
    right: $("nudge-right"),
    spinBtn: $("spin-btn"),
    spinPad: $("spin-pad"),
    spinBall: $("spin-ball"),
    spinReset: $("spin-reset"),
    spinDone: $("spin-done"),
  },
);

// ------------------------------------------------------------------ shell hooks

function onScreen(screen: Screen): void {
  if (screen === "game") {
    // The lobby's start button keeps the focus as its screen goes: give the keys to the game.
    const active = document.activeElement;
    if (active instanceof HTMLElement && !$("screen-game").contains(active)) active.blur();
    layout();
  }
  if (screen === "home") attract.resize();
}

function onReset(): void {
  finishReplay(false);
  app.pending = null;
  app.pre = null;
  app.shownN = -1;
  app.rackKey = "";
  app.turnKey = "";
  app.struck = null;
  app.remote.clear();
  app.sinks = [];
  controls.cancel();
  $("results").hidden = true;
}

function onWelcome(msg: ServerMsg): void {
  if (msg.t !== "welcome") return;
  // A fresh connection: whatever was playing out is redone from the room's word.
  finishReplay(false);
  app.pending = null;
  app.struck = null;
  app.remote.clear();
  const s = msg.state;
  const last = s.last;
  if (s.resolving && last?.shot && last.n !== app.shownN) {
    // Joined (or came back) mid-shot: pick the replay up where the clock says it is.
    startReplay(last, null);
  }
  if (last) app.shownN = last.n;
  app.soundN = last ? `${s.code}:${last.n}` : "";
}

function onMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case "shot":
      onShot(msg.state);
      break;
    case "aim": {
      if (msg.id === me()) break;
      const had = app.remote.get(msg.id);
      app.remote.set(msg.id, { aim: msg.aim, at: performance.now(), shown: had ? had.shown : msg.aim.angle });
      break;
    }
    case "error":
      // The shell has toasted it. A shot the room turned down: you can line it up again.
      app.struck = null;
      break;
  }
}

function onShot(s: GameState): void {
  const prev = shell.state;
  if (app.replay) finishReplay(false);
  app.struck = null;
  controls.cancel();
  const last = s.last;
  if (last?.shot && last.n !== app.shownN) {
    // The clock stops where it was when the shot was struck.
    app.frozenClock = prev?.turnDeadline ? Math.max(0, prev.turnDeadline - last.at) : null;
    startReplay(last, prev);
  }
  if (last) app.shownN = last.n;
  app.remote.delete(last?.by ?? "");
  shell.applyState(s);
}

function startReplay(last: LastShot, pre: GameState | null): void {
  const target = Replay.tickAt(last, serverNow());
  // Long over (a slow tab, a late join): nothing to play out, just the result.
  if (target >= last.ticks + TICK_HZ / 2) return;
  app.replay = new Replay(last, app.orient);
  // Only a shot seen from its start gets the cue's strike drawn.
  app.replayFresh = serverNow() - last.at < STRIKE_LEAD_MS;
  app.replayAt = performance.now();
  app.pre = pre;
  app.sinks = [];
  stepReplay();
}

/** The shot has played out (or is cut short): the room's positions, and whatever state was held. */
function finishReplay(natural = true): void {
  if (!app.replay) return;
  app.replay = null;
  app.pre = null;
  app.replayEndedAt = natural ? performance.now() : 0;
  const next = app.pending;
  app.pending = null;
  if (next) shell.applyState(next);
  else if (shell.state) onState(shell.state, shell.state);
}

function stepReplay(): void {
  const r = app.replay;
  if (!r) return;
  const target = Replay.tickAt(r.last, serverNow());
  if (target > r.sim.tick) r.advance(Math.floor(target), app.sinks, onSimEvent);
  if (r.done) finishReplay(true);
}

function onSimEvent(e: SimEvent, quiet: boolean): void {
  if (quiet || document.hidden || shell.screen !== "game") return;
  if (e.kind === "strike") sfx.strike(app.replay?.last.shot?.power ?? 0.5);
  else if (e.kind === "ball") sfx.click(e.speed);
  else if (e.kind === "cushion") sfx.cushion(e.speed);
  else if (e.kind === "pot") sfx.pot();
}

function onState(s: GameState, _prev: GameState | null): void {
  const key = `${s.code}:${s.rackNo}`;
  if (s.rack && key !== app.rackKey) {
    app.rackKey = key;
    app.orient.randomize();
    app.sinks = [];
  }
  if (s.last && s.last.n !== app.shownN && !app.replay) app.shownN = s.last.n;
  if (s.phase !== "playing") controls.cancel();

  // A new turn: aim at the nearest ball you may hit, spin back to the middle.
  const turn = `${s.code}:${s.rackNo}:${s.shotCount}:${s.shooterId}:${s.resolving}`;
  if (turn !== app.turnKey && !app.replay) {
    app.turnKey = turn;
    if (isMyShot(s)) {
      controls.reset(defaultAngle(s));
      if (!document.hidden && shell.screen === "game" && s.rack && s.rack.shots + (s.last ? 1 : 0) > 0) sfx.yourTurn();
    } else controls.cancel();
    app.clockSec = -1;
  }
  const mine = shell.mine;
  $("switch-side").hidden = s.phase !== "lobby" || !mine || mine.spectator || !!app.practice;
  if (s.phase !== "playing") lobbySeats(s);
  if (s.phase !== "lobby") layout();
}

/**
 * The shell counts players against one fixed `maxPlayers` (4, for two against two). The seats
 * follow the mode, so the lobby's count and its add-a-CPU buttons are put right here after it
 * draws them: 2 seats in one against one, 4 in two against two. Anyone past the seats watches.
 */
function lobbySeats(s: GameState): void {
  const count = document.getElementById("lobby-count");
  if (!count) return;
  const seats = s.settings.mode === "2v2" ? 4 : 2;
  const seated = s.players.filter((p) => !p.spectator).length;
  count.textContent = `${seated}/${seats}`;
  count.title = seated > seats ? "Seats are full: the rest will watch" : "";
  for (const b of document.querySelectorAll<HTMLButtonElement>("#lobby-cpu button")) {
    if (seated >= seats) {
      b.disabled = true;
      b.title = `Every seat is taken (${seats} in ${s.settings.mode === "2v2" ? "two against two" : "one against one"})`;
    }
  }
}

/** The angle to the nearest ball the shooter may hit first, from the cue ball (or `from`). */
function defaultAngle(s: GameState, from?: Point): number {
  const rack = s.rack!;
  const cue = from ?? rack.balls[CUE];
  let best = -1;
  let bestD = Infinity;
  for (const id of legalFirstHits(rack)) {
    const b = rack.balls[id];
    const d = Math.hypot(b.x - cue.x, b.y - cue.y);
    if (d < bestD) {
      bestD = d;
      best = id;
    }
  }
  if (best < 0) return 0;
  return Math.atan2(rack.balls[best].y - cue.y, rack.balls[best].x - cue.x);
}

// ------------------------------------------------------------------ shooting

function shoot(power: number): void {
  const s = state();
  if (!s?.rack || !isMyShot(s)) return;
  const rack = s.rack;
  const cue = rack.ballInHand ? (controls.cue ?? rack.balls[CUE]) : rack.balls[CUE];
  if (rack.ballInHand && !canPlaceCue(rack, cue)) {
    hint("The cue ball can't go there: drag it somewhere clear", "inhand");
    return;
  }
  const shot = { angle: controls.angle, power, spinX: controls.spinX, spinY: controls.spinY };
  const at = performance.now();
  app.struck = { angle: shot.angle, power, at, cue: { x: cue.x, y: cue.y } };
  controls.cancel();
  send(rack.ballInHand ? { t: "shoot", shot, cue: { x: cue.x, y: cue.y } } : { t: "shoot", shot });
  // If the room never answers, let the shot be lined up again.
  setTimeout(() => {
    if (app.struck?.at === at) app.struck = null;
  }, 5000);
}

/** Tells the room where you're aiming, a few times a second at most, so others can watch. */
function relayAim(): void {
  const s = state();
  if (!s?.rack || !isMyShot(s) || app.practice) return;
  const aim: Aim = { angle: Math.round(controls.angle * 1e4) / 1e4, power: Math.round(controls.pull * 100) / 100 };
  if (s.rack.ballInHand && controls.cue)
    aim.cue = { x: Math.round(controls.cue.x * 10) / 10, y: Math.round(controls.cue.y * 10) / 10 };
  const key = JSON.stringify(aim);
  const now = performance.now();
  if (key === app.sentAim || now - app.sentAimAt < 150) return;
  app.sentAim = key;
  app.sentAimAt = now;
  send({ t: "aim", aim });
}

// ------------------------------------------------------------------ stepping (timers, not animation frames)

function step(): void {
  stepReplay();
  relayAim();
  clockSounds();
}

function clockSounds(): void {
  const s = state();
  if (!s || !isMyShot(s) || !s.turnDeadline || document.hidden) return;
  const left = s.turnDeadline - serverNow();
  const sec = Math.ceil(left / 1000);
  if (sec !== app.clockSec) {
    if (app.clockSec !== -1 && sec <= 5 && sec >= 1) sfx.clockTick(sec <= 3);
    app.clockSec = sec;
  }
}

/** A steady timer, even in a hidden tab: a worker's interval isn't throttled the way the page's is. */
function ticker(fn: () => void, ms: number): void {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms});`], { type: "text/javascript" }));
    const w = new Worker(url);
    w.onmessage = fn;
    return;
  } catch {
    // No workers here: the page's timer will do.
  }
  setInterval(fn, ms);
}
ticker(step, 20);

// ------------------------------------------------------------------ layout

/** Puts an absolutely placed element at a spot on the stage (pixels). */
function put(el: HTMLElement, at: { left?: number; top?: number; width?: number; maxWidth?: number }): void {
  const set = (k: "left" | "top" | "width" | "maxWidth", v: number | undefined) => {
    const css = v === undefined ? "" : `${Math.round(v)}px`;
    if (el.style[k] !== css) el.style[k] = css;
  };
  set("left", at.left);
  set("top", at.top);
  set("width", at.width);
  set("maxWidth", at.maxWidth);
}

/**
 * Fits the table to the stage and puts every control beside it, never on it: the cloth, the
 * cushions and the pockets stay clear at every size. Three arrangements: the HUD across the top
 * with the meter to the right and the buttons under the table; a phone held upright, the same
 * with a slim meter; and a short wide screen (a phone on its side), where each side's panel heads
 * a column beside the table, the turn, buttons and hint under the left one and the meter under
 * the right one.
 */
function layout(): void {
  const stage = $("stage");
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  if (!w || !h) return;
  const sideMode = w > h * 1.6 && h < 560;
  const portrait = !sideMode && h > w * 1.05;
  stage.classList.toggle("hud-side", sideMode);
  stage.classList.toggle("portrait", portrait);
  const hud = $("hud");
  const power = $("power");
  const tools = $("tools");
  const hintEl = $("hint");
  const spin = $("spin-pad");
  const chat = $("chat-dock");
  const chatOpen = chat.classList.contains("open");
  const toolsShown = !tools.hidden;
  const powerW = portrait ? 40 : 54;

  if (sideMode) {
    // The table as tall as the stage; the two columns share what's left of the width.
    const tableW = ((h - 12) * OUTER_W) / OUTER_H;
    const sideW = Math.max(108, Math.min(180, (w - tableW) / 2 - 10));
    stage.style.setProperty("--side-w", `${sideW}px`);
    view.layout(w, h, { top: 6, bottom: 6, left: sideW + 12, right: sideW + 12 }, { turn: true });
    const chip = $("turn-chip");
    let y = hud.offsetTop + chip.offsetTop + chip.offsetHeight + 8;
    put(tools, { left: 6, top: y });
    if (toolsShown) y += tools.offsetHeight + 8;
    put(hintEl, { left: 6, top: y, width: sideW });
    hintEl.style.transform = "none";
    put(spin, { left: 6, top: Math.max(6, h - spin.offsetHeight - 6) });
    const side1 = $("side-1");
    const top = hud.offsetTop + side1.offsetTop + side1.offsetHeight + 8;
    const trackH = Math.max(70, Math.min(320, h - top - 58));
    stage.style.setProperty("--power-h", `${trackH}px`);
    put(power, { left: w - 6 - sideW / 2 - powerW / 2, top });
    put(chat, { left: 6, top: undefined });
    chat.style.maxHeight = "";
  } else {
    const top = hud.offsetTop + hud.offsetHeight + 6;
    const bottom = portrait ? 56 : 62;
    // The chat, when open on a wide screen, gets a column of its own.
    const chatSide = chatOpen && !portrait && w >= 1000 ? 290 : 0;
    const side = portrait ? 6 : 70;
    view.layout(w, h, { top, bottom, left: Math.max(side, chatSide), right: portrait ? powerW + 10 : side }, { turn: true });
    const box = view.outerBox();
    const below = box.y + box.h + 8;
    const trackH = Math.max(120, Math.min(320, box.h * (portrait ? 0.5 : 0.62)));
    stage.style.setProperty("--power-h", `${trackH}px`);
    put(power, { left: box.x + box.w + (portrait ? 4 : 8), top: box.y + box.h / 2 - (trackH + 44) / 2 });
    const toolsW = tools.offsetWidth || (portrait ? 132 : 154);
    const toolsH = portrait ? 40 : 46;
    if (portrait) {
      // Buttons under the table on the left, the hint beside them.
      put(tools, { left: box.x, top: below });
      const hx = toolsShown ? box.x + toolsW + 10 : 6;
      put(hintEl, { left: hx, top: below + toolsH / 2, maxWidth: w - hx - 6 });
      hintEl.style.transform = "translateY(-50%)";
      put(spin, { left: box.x, top: below - spin.offsetHeight - 8 });
    } else {
      // Buttons under the table's right end, the hint centred under it.
      put(tools, { left: box.x + box.w - toolsW, top: below });
      const room = toolsShown ? box.w - 2 * (toolsW + 12) : box.w;
      put(hintEl, { left: box.x + box.w / 2, top: below + toolsH / 2, maxWidth: room });
      hintEl.style.transform = "translate(-50%, -50%)";
      put(spin, { left: box.x + box.w - spin.offsetWidth, top: below - spin.offsetHeight - 8 });
    }
    put(chat, { left: 10, top: chatSide ? top : undefined });
    chat.style.maxHeight = chatSide ? "none" : "";
  }

  // What just happened goes over the top rail, between two pockets: on a long rail between the
  // left corner and the middle pocket, on a short one between its two corners. It may reach onto
  // the cloth for the few seconds it shows, never over a pocket.
  const c = $("callout");
  const sc = view.fit.s;
  const railY = -(RAIL_W + CUSHION_W) * 0.8;
  const gap = POCKET_LIST[0].hr + 22;
  if (view.fit.rot) {
    const at = view.toScreen({ x: TABLE_W - railY, y: TABLE_H / 2 });
    put(c, { left: at.x, top: at.y, maxWidth: (TABLE_H - 2 * gap) * sc });
  } else {
    const at = view.toScreen({ x: TABLE_W / 4, y: railY });
    put(c, { left: at.x, top: at.y, maxWidth: (TABLE_W / 2 - 2 * gap) * sc });
  }
}
addEventListener("resize", () => {
  if (shell.screen === "game") layout();
  if (shell.screen === "home") attract.resize();
});

// ------------------------------------------------------------------ drawing (animation frames: drawing only)

function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = app.lastFrame ? Math.min(0.1, (now - app.lastFrame) / 1000) : 0;
  app.lastFrame = now;
  if (shell.screen === "home") {
    attract.frame(now);
    return;
  }
  if (shell.screen !== "game") return;
  step();
  hud();
  // The HUD's height follows what it shows (a team's names, a group's balls): fit the table to it.
  layout();
  draw(now, dt);
}
requestAnimationFrame(frame);

/** The balls on screen now: mid-shot, the replay's; otherwise the room's, with your cue ball where you hold it. */
function shownBalls(s: GameState): Balls {
  if (app.replay) return app.replay.balls();
  if (!s.rack) return [];
  const balls = s.rack.balls.map((b) => ({ x: b.x, y: b.y, on: b.on }));
  if (app.struck) balls[CUE] = { ...app.struck.cue, on: true };
  else if (s.rack.ballInHand && !s.resolving && s.phase === "playing") {
    if (isMyShot(s) && controls.cue) balls[CUE] = { ...controls.cue, on: true };
    else {
      const r = s.shooterId ? app.remote.get(s.shooterId) : undefined;
      if (r?.aim.cue && performance.now() - r.at < AIM_FRESH_MS) balls[CUE] = { ...r.aim.cue, on: true };
    }
  }
  return balls;
}

function guideFor(s: GameState, balls: Balls, angle: number): Guide | null {
  if (!s.rack || !balls[CUE]?.on) return null;
  const t = traceAim(balls, angle);
  const legal = legalFirstHits(s.rack);
  return {
    from: balls[CUE],
    to: { x: t.x, y: t.y },
    ball: t.ball,
    objDir: t.objDir,
    cueDir: t.cueDir,
    bad: t.ball !== null && !legal.includes(t.ball),
  };
}

function draw(now: number, dt: number): void {
  const s = state();
  if (!s || !s.rack) return;
  const balls = shownBalls(s);
  app.sinks = app.sinks.filter((k) => now - k.at < 400);
  const scene: Scene = { balls, orient: app.orient, sinks: app.sinks, cue: null, guide: null, inHand: null, spin: null };
  const r = app.replay;
  if (r?.last.shot && app.replayFresh) {
    // The strike, timed from when this screen got the shot (never from a clock that may be
    // off): a short draw-back and through, while the cue ball still sits where it was struck.
    const since = performance.now() - app.replayAt;
    const at = r.last.from[CUE];
    const pull = Math.min(40, pullFor(r.last.shot.power));
    if (since < STRIKE_LEAD_MS) {
      const t = Math.max(0, since / STRIKE_LEAD_MS);
      scene.cue = { angle: r.last.shot.angle, pull: pull * (1 - t * t) - 2 * t, alpha: 1, at };
    } else if (since < STRIKE_LEAD_MS + 160) {
      scene.cue = { angle: r.last.shot.angle, pull: -2, alpha: 1 - (since - STRIKE_LEAD_MS) / 160, at };
    }
  } else if (app.struck) {
    const t = Math.min(1, (performance.now() - app.struck.at) / 90);
    scene.cue = { angle: app.struck.angle, pull: pullFor(app.struck.power) * (1 - t * t), alpha: 1, at: app.struck.cue };
  } else if (isMyShot(s)) {
    const pull = controls.pulling ? pullFor(controls.pull) : 8;
    scene.cue = { angle: controls.angle, pull, alpha: 1 };
    scene.guide = guideFor(s, balls, controls.angle);
    // An aim that hits nothing, chosen for you or left over from where the cue ball was before
    // you moved it: aim at the nearest ball you may hit instead.
    const moved = controls.aimCue && Math.hypot(controls.aimCue.x - balls[CUE].x, controls.aimCue.y - balls[CUE].y) > 0.5;
    if (scene.guide && scene.guide.ball === null && (!controls.handAimed || moved) && !controls.turning) {
      controls.angle = defaultAngle(s, balls[CUE]);
      controls.handAimed = false;
      scene.guide = guideFor(s, balls, controls.angle);
      scene.cue.angle = controls.angle;
    }
    scene.spin = { x: controls.spinX, y: controls.spinY };
    if (s.rack.ballInHand) scene.inHand = { kitchen: s.rack.breaking, ok: canPlaceCue(s.rack, balls[CUE]) };
  } else if (s.phase === "playing" && !s.resolving && s.shooterId) {
    // Watching someone line up.
    const rm = app.remote.get(s.shooterId);
    if (rm && performance.now() - rm.at < AIM_FRESH_MS) {
      let d = rm.aim.angle - rm.shown;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      rm.shown += d * Math.min(1, dt * 14);
      scene.cue = { angle: rm.shown, pull: pullFor(rm.aim.power), alpha: 0.9 };
      scene.guide = guideFor(s, balls, rm.shown);
    }
    if (s.rack.ballInHand) scene.inHand = { kitchen: s.rack.breaking, ok: true };
  }
  const stage = $("stage");
  stage.classList.toggle("aiming", isMyShot(s));
  stage.classList.toggle("placing", isMyShot(s) && s.rack.ballInHand);
  view.draw(scene, now);
}

// ------------------------------------------------------------------ the HUD

function hud(): void {
  const s = state();
  if (!s || s.phase === "lobby") return;
  const meId = me();
  // Mid-shot, the HUD shows the turn as it was when struck; the balls drop as they drop.
  const d = app.replay && app.pre ? app.pre : s;
  const balls = shownBalls(s);
  const upSide = d.phase === "playing" ? sideOf(d, d.shooterId) : null;
  for (const side of [0, 1] as Side[]) sidePanel(d, side, balls.length ? balls : (d.rack?.balls ?? []), meId, upSide === side);

  // Whose shot, and the clock.
  const who = $("turn-who");
  const clock = $("shot-clock");
  const bar = $("clock-bar");
  let text = "";
  if (s.phase === "gameover" || (s.rack && s.rack.winner !== null && !app.replay)) text = "Rack over";
  else if (d.shooterId) text = d.shooterId === meId ? "Your shot" : `${nameOf(d, d.shooterId, meId)}'s shot`;
  if (app.practice && d.shooterId && d.shooterId !== meId) text = `${nameOf(d, d.shooterId, meId)}'s shot (yours to play)`;
  who.textContent = text;
  who.classList.toggle("mine", d.shooterId === meId);
  const full = s.settings.shotSeconds * 1000;
  const running = s.phase === "playing" && !s.resolving && !app.replay && !!s.turnDeadline;
  if (running) {
    const left = Math.max(0, s.turnDeadline! - serverNow());
    showClock(clock, left, 8000);
    bar.style.transform = `scaleX(${Math.min(1, left / full)})`;
    bar.classList.toggle("low", left < 8000);
    clock.classList.remove("paused");
  } else {
    // Stopped while a shot plays out (and between racks): it shows where it stood.
    const held = app.replay ? (app.frozenClock ?? full) : full;
    showClock(clock, s.phase === "playing" ? held : null, 0);
    clock.classList.add("paused");
    bar.style.transform = `scaleX(${s.phase === "playing" ? Math.min(1, held / full) : 0})`;
    bar.classList.remove("low");
  }

  // What the last shot did, once it has played out.
  let words: Words | null = null;
  const last = s.last;
  if (!app.replay && last && s.rack && !(s.rack.shots === 0 && last.shot)) {
    words = s.phase === "gameover" ? endWords(s, meId, last, firstHitOf(last)) : shotWords(s, last, firstHitOf(last), meId);
    verdictSound(s, last, words);
  }
  callout(words, last ? `${s.code}:${last.n}:` : "");

  // What to do now.
  const mySide = sideOf(s, meId);
  const touch = controls.touched || matchMedia("(pointer: coarse)").matches;
  if (s.phase !== "playing" || app.replay || (s.rack && s.rack.winner !== null))
    hint(mySide === null && !app.practice ? "Watching" : "");
  else if (isMyShot(s)) {
    if (s.rack?.ballInHand) {
      const why = s.rack.breaking ? "break from behind the line" : last?.verdict.foul ? "after the foul" : "";
      hint(
        touch
          ? `<b>Ball in hand</b>${why ? ` (${why})` : ""}: drag the cue ball`
          : `<b>Ball in hand</b>: drag the cue ball${why ? ` (${why})` : ""}, then pull the meter down to shoot`,
        "inhand mine",
      );
    } else
      hint(
        touch
          ? "Drag to aim · ⟲ ⟳ fine aim · pull the meter down"
          : "Drag to aim · <kbd>←</kbd><kbd>→</kbd> fine · pull the meter down, or <kbd>↑</kbd><kbd>↓</kbd> and <kbd>Space</kbd>",
        "mine",
      );
  } else if (app.struck || s.resolving) hint("");
  else if (s.shooterId) {
    const p = s.players.find((q) => q.id === s.shooterId);
    const name = nameOf(s, s.shooterId, meId);
    const lining = p?.cpu ? `${name}${/^cpu\b/i.test(p.name) ? "" : " (CPU)"} is thinking…` : `${name} is lining up`;
    hint(mySide === null && !app.practice ? `Watching · ${lining}` : lining);
  } else hint("");

  // Your controls.
  const mine = isMyShot(s);
  if ($("power").hidden === mine) $("power").hidden = !mine;
  if ($("tools").hidden === mine) $("tools").hidden = !mine;
  if (!mine && !$("spin-pad").hidden) controls.showSpin(false);
  if (mine) {
    const p = controls.pulling ? controls.pull : 0;
    $("power-fill").style.height = `${p * 100}%`;
    $("power-grip").style.top = `calc(${p * 100}% - ${p * 14}px)`;
    $("power").classList.toggle("armed", controls.pulling);
    $("power-pct").textContent = controls.pulling ? `${Math.round(p * 100)}%` : `${Math.round(controls.keyPower * 100)}% ⌨`;
    $("power-label").textContent = controls.pulling ? (p < 0.01 ? "Let go: off" : "Let go!") : "Pull ↓";
    $("power-track").setAttribute("aria-valuenow", String(Math.round(p * 100)));
  }

  // The rack's results, once its last shot has been seen.
  const over = s.phase === "gameover" && !app.replay && performance.now() - app.replayEndedAt > RESULTS_DELAY_MS;
  results(s, meId, app.practice ? true : shell.canHost(s), over && shell.screen === "game");
}

/** Each verdict's sound, once. */
function verdictSound(s: GameState, last: LastShot, w: Words): void {
  const key = `${s.code}:${last.n}`;
  if (app.soundN === key) return;
  app.soundN = key;
  if (document.hidden) return;
  if (w.kind === "end") {
    const winner = s.rack?.winner ?? last.verdict.winner;
    const mine = sideOf(s, me());
    if (mine === null || app.practice) sfx.groups();
    else if (winner === mine) sfx.win();
    else sfx.lose();
  } else if (!last.shot) sfx.timeUp();
  else if (w.kind === "foul") sfx.foul();
  else if (last.verdict.assigned) sfx.groups();
}

// ------------------------------------------------------------------ the page

// Buttons on the game screen give the keys back once clicked.
$("screen-game").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (b) b.blur();
});
$("chat-dock").addEventListener("keydown", (e) => {
  if (e.key === "Escape") (e.target as HTMLElement).blur();
});
const chatToggle = $("chat-toggle");
function setChat(open: boolean): void {
  $("chat-dock").classList.toggle("open", open);
  chatToggle.setAttribute("aria-expanded", String(open));
}
setChat(window.innerWidth >= 1300);
chatToggle.addEventListener("click", () => setChat(!$("chat-dock").classList.contains("open")));

// The lobby's "Switch side" (the shell adds the lobby after this page's script has its elements).
document.addEventListener("click", (e) => {
  if (!(e.target as HTMLElement).closest("#switch-side")) return;
  const mine = shell.mine;
  if (mine) send({ t: "side", side: mine.side === 0 ? 1 : 0 });
});

// The numbers on the balls are drawn in Nunito: draw them again once it has loaded.
void document.fonts?.ready.then(() => {
  resetMasks();
  view.painter.reset();
  attract.view.painter.reset();
});

shell.start();

if (practiceMode) {
  app.practice = new Practice((msg) => {
    if (msg.t === "error") return void import("@warrick/kit/client/dom").then((d) => d.toast(msg.message));
    if (msg.t === "shot") return onMessage(msg);
    if (msg.t === "state") {
      if (app.replay) app.pending = msg.state;
      else shell.applyState(msg.state);
    }
  });
  shell.me = app.practice.me;
  app.practice.start();
}

// A dev aid, from the console (and for tests): the state, a shot by angle (radians) and power,
// placing the cue ball, and aiming at a ball.
(globalThis as { __cu?: unknown }).__cu = {
  app,
  shell,
  view,
  controls,
  get state() {
    return state();
  },
  /** Take a shot now, as if the meter had been let go. */
  shoot(angle: number, power: number, spinX = 0, spinY = 0) {
    controls.angle = angle;
    controls.spinX = spinX;
    controls.spinY = spinY;
    shoot(power);
  },
  /** Hold the cue ball here (with ball in hand). */
  place(x: number, y: number) {
    controls.cue = { x, y };
  },
  /** The angle from the cue ball to ball `id`. */
  angleTo(id: number) {
    const s = state();
    if (!s?.rack) return 0;
    const cue = controls.cue ?? s.rack.balls[CUE];
    const b = s.rack.balls[id];
    return Math.atan2(b.y - cue.y, b.x - cue.x);
  },
  myShot: () => isMyShot(),
  formatClock,
  HEAD_SPOT,
};
