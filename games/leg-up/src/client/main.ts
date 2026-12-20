/**
 * Leg Up's screen: the kit's shell around one canvas, the controls, the HUD and the sounds. The
 * room runs the level; this screen predicts it (`NetLevel`), draws it (`View`), sends what the
 * player holds, and says what's going on.
 *
 * - **A run** arrives in a welcome's `snap` or a `run` message (the same run can come in both: it
 *   goes by the run number). Each new run is a new `NetLevel` for this screen's characters: its
 *   slot, both on your own, none when watching.
 * - **On the timer** (60 a second, from a worker, so a hidden tab keeps up): the prediction is
 *   stepped to the room's clock plus its lead with the controls' bits (through `soloBits` on your
 *   own), and the `in` messages it hands back are sent. The HUD is redrawn ten times a second.
 * - **On each frame** from the room, the prediction takes it; the events those two hand back are
 *   the only ones played (sounds and the view's effects), so nothing plays twice.
 * - **On animation frames** the view draws the prediction's scene, or the home screen's little
 *   scene (`Attract`). Nothing the game needs waits on them.
 */

import { $, setText } from "@warrick/kit/client/dom";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { PING_MS, PLAYER_COLORS, TICK_HZ } from "../shared/constants";
import { SETTING_CHOICES, type ClientMsg, type GameState, type ServerMsg, type Snapshot } from "../shared/protocol";
import { playTicks } from "../shared/sim";
import { SOLO_START, soloBits, swap as soloSwap, toggleBoth, type SoloLast, type SoloMode } from "../shared/solo";
import type { SimEvent } from "../shared/types";
import { Attract } from "./attract";
import { Controls } from "./controls";
import { castOf, closeLevels, levelsOpen, mySlots, renderHud, renderLobbyLevel, wireHud } from "./hud";
import { NetLevel } from "./predict";
import * as sfx from "./sfx";
import { View, type Cast } from "./view";

// ------------------------------------------------------------------ the shell

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "leg-up",
  title: "Leg Up",
  prefix: "lu",
  logo: "LEG<br />UP",
  tagline: "A co-op platformer for 2 to 4.<br />No accounts — just share a code.",
  placeholder: "Climber",
  footer: "Lift, carry and throw each other to the exit. Nobody can lose.",
  playersLabel: "Team",
  colors: PLAYER_COLORS,
  minPlayers: 1,
  maxPlayers: 4,
  soloLabel: "Play solo",
  rules: [
    "Get <b>everyone</b> into the exit at the same time to finish a level. Twelve levels, a new idea in each.",
    "Run with <b>← →</b> or <b>A D</b>, jump with <b>Space</b>, <b>W</b> or <b>↑</b>. Hold <b>Shift</b>, <b>E</b> or <b>K</b> to grab crates, planks, ledges and each other.",
    "Let go to toss what you hold: hold <b>↑</b> to throw it up, <b>↓</b> to set it down. On a phone, use the pad and the buttons.",
    "Nobody can lose: fall off and you're back at your checkpoint a second later. The clock gives one to three stars.",
    "If someone joins or leaves, the level starts again for the new team. <b>F</b> marks you on everyone's screen.",
  ],
  soloRules: [
    "On your own you play two characters, on the levels for two.",
    "<b>Q</b> or <b>Tab</b> swaps between them; <b>T</b> moves both together. The one you leave keeps hold of whatever it holds.",
    "Run with <b>← →</b>, jump with <b>Space</b>, grab with <b>Shift</b>. Invite friends any time: up to four play together.",
  ],
  settings: {},
  choices: SETTING_CHOICES,
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s) =>
    s.phase === "playing" && mySlots(s, shell.me).length > 0 && !s.solo
      ? "Leave this game? The level starts again without you."
      : null,
  isLive: (s) => s.phase !== "lobby",
});

// ------------------------------------------------------------------ this screen's state

const canvas = $<HTMLCanvasElement>("view");
const view = new View(canvas);
const attract = new Attract($<HTMLCanvasElement>("attract"));

const app = {
  /** The run on now, predicted; null in the lobby and before the first snapshot. */
  net: null as NetLevel | null,
  /** Solo: which character(s) the player moves, the single one played before both, and the rule's memory. */
  solo: "first" as SoloMode,
  was: "first" as "first" | "second",
  soloLast: SOLO_START as SoloLast,
  /** The cast the view has (as a string), so it's told only when a name or colour changes. */
  castKey: "",
  lastPing: 0,
  /** Touch controls are showing. */
  touch: false,
};

const controls = new Controls(
  {
    active: () => shell.screen === "game" && shell.state?.phase === "playing" && !levelsOpen(),
    ping: () => ping(),
    swap: () => swap(),
    both: () => both(),
    solo: () => !!shell.state?.solo,
    touchChanged: (on) => {
      app.touch = on;
      refresh();
      measureInsets();
    },
  },
  {
    root: $("touch"),
    pad: $("pad"),
    jump: $("t-jump"),
    grab: $("t-grab"),
    ping: $("t-ping"),
    swap: $("t-swap"),
    both: $("t-both"),
  },
);
app.touch = controls.touch;

wireHud({
  ping: () => ping(),
  restart: () => shell.send({ t: "restart" }),
  pick: (i) => shell.send({ t: "level", i }),
  next: () => shell.send({ t: "next" }),
});

// ------------------------------------------------------------------ shell hooks

function onScreen(screen: Screen): void {
  if (screen === "game") {
    // The lobby's start button keeps the focus as its screen goes: give the keys to the game.
    const active = document.activeElement;
    if (active instanceof HTMLElement && !$("screen-game").contains(active)) active.blur();
    view.resize();
    measureInsets();
  } else controls.clear();
  if (screen === "home") closeLevels();
  runAttract();
}

function onReset(): void {
  app.net = null;
  controls.clear();
  closeLevels();
}

function onWelcome(msg: ServerMsg): void {
  if (msg.t !== "welcome") return;
  // The shell applies the welcome's state just after this, so the seats are read from it here.
  setRun(msg.snap, msg.state, false);
  // The welcome fills the chat with what was said before: that isn't news.
  setTimeout(() => {
    said = lastSaid();
    chatToggle.classList.remove("has-new");
  });
}

function onMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case "run":
      setRun(msg.snap, msg.state, true);
      // A message carrying `state` stands in for the room's state message.
      shell.applyState(msg.state);
      break;
    case "f":
      if (app.net) play(app.net.frame(msg));
      break;
    case "here":
      view.ping(msg.slot);
      if (shell.screen === "game") sfx.ping(msg.id === shell.me);
      break;
  }
}

function onState(s: GameState): void {
  if (s.phase === "lobby") {
    app.net = null;
    lobbyExtras(s);
  }
  refresh();
}

// ------------------------------------------------------------------ runs and frames

/**
 * A run's snapshot, from a welcome or a `run` message. The same run again (a reconnect, or the
 * welcome and then the `run` for it) keeps the prediction and only sends the input again; a new
 * run is a new prediction, for the characters this screen plays in it.
 */
function setRun(snap: Snapshot | null, s: GameState, fresh: boolean): void {
  if (!snap || s.phase === "lobby") {
    app.net = null;
    return;
  }
  if (app.net && app.net.run === snap.run) {
    app.net.resend();
    return;
  }
  const slots = mySlots(s, shell.me);
  try {
    app.net = new NetLevel(snap, slots);
  } catch (err) {
    // A level this build doesn't have (a deploy halfway): show nothing rather than break.
    console.error(err);
    app.net = null;
    return;
  }
  // Each run starts with the first character, nothing latched.
  app.solo = app.was = "first";
  app.soloLast = SOLO_START;
  const cast = castFor(s);
  app.castKey = JSON.stringify(cast);
  view.setLevel(app.net.level, cast);
  if (fresh && shell.screen === "game") sfx.restart();
}

/** The characters as the view shows them: names, colours, and which are this screen's. */
function castFor(s: GameState): Cast[] {
  return castOf(s, shell.me).map(({ slot, name, color, mine }) => ({ slot, name, color, mine }));
}

/** The events the prediction says to play now: the sounds, and the view's effects. */
function play(events: readonly SimEvent[]): void {
  const net = app.net;
  if (!events.length || !net) return;
  view.events(events, net.world);
  if (shell.screen === "game") sfx.playEvents(events, (slot) => net.slots.includes(slot));
}

// ------------------------------------------------------------------ input

/** On your own: which slot the player's eyes (and pings) are on. */
const soloSlot = (): number => ((app.solo === "both" ? app.was : app.solo) === "second" ? 1 : 0);

/** Step the prediction to where the screen should be, and send what it hands back. */
function step(): void {
  const s = shell.state;
  const net = app.net;
  if (!s || !net || s.run !== net.run || s.phase !== "playing" || s.startAt === null) return;
  const t = net.targetTick(shell.serverNow(), s.startAt, shell.rtt);
  const solo = s.solo && net.slots.length === 2;
  // The controls are read only when the prediction takes a sample (a new tick), so a tap isn't
  // read on a timer beat that steps nothing and lost.
  let key: number | null = null;
  const read = (): number => {
    if (key === null) {
      key = controls.take();
      if (solo) app.soloLast = soloBits(app.solo, key, app.soloLast);
    }
    return key;
  };
  play(net.advance(t, (slot) => (solo ? (read(), app.soloLast.bits[slot]) : read())));
  for (const m of net.take()) shell.send(m);
}

function swap(): void {
  if (!shell.state?.solo) return;
  app.solo = app.was = soloSwap(app.solo, app.was);
  refresh();
}

function both(): void {
  if (!shell.state?.solo) return;
  if (app.solo !== "both") app.was = app.solo;
  app.solo = toggleBoth(app.solo, app.was);
  refresh();
}

function ping(): void {
  const s = shell.state;
  if (!s || s.phase !== "playing") return;
  if (!mySlots(s, shell.me).length) return;
  const now = performance.now();
  // The room takes one ping every PING_MS and drops the rest without a word: the button says so.
  if (now - app.lastPing < PING_MS) return;
  app.lastPing = now;
  shell.send(s.solo ? { t: "here", slot: soloSlot() } : { t: "here" });
  const b = $<HTMLButtonElement>("btn-ping");
  b.disabled = true;
  b.title = "One ping a second";
  window.setTimeout(() => {
    b.disabled = false;
    b.title = "Mark your character on everyone's screen (F)";
  }, PING_MS);
}

// ------------------------------------------------------------------ the HUD and the lobby

function refresh(): void {
  const s = shell.state;
  if (!s || s.phase === "lobby" || shell.screen !== "game") return;
  const net = app.net && app.net.run === s.run ? app.net : null;
  // A name or colour changed mid-run: the view's tags follow.
  if (net) {
    const cast = castFor(s);
    const key = JSON.stringify(cast);
    if (key !== app.castKey) {
      app.castKey = key;
      view.setCast(cast);
    }
  }
  renderHud({
    s,
    me: shell.me,
    host: shell.canHost(s),
    now: shell.serverNow(),
    ticks: net ? playTicks(net.world) : null,
    home: net ? net.world.chars.map((c) => c.home) : [],
    touch: app.touch,
    solo: s.solo && mySlots(s, shell.me).length > 1 ? app.solo : null,
  });
  $("stage").classList.toggle("touch-on", app.touch);
}

/** The lobby's own bits: the level picker where the settings go, and words without CPUs. */
const lobbyLevel = document.createElement("div");
lobbyLevel.id = "lobby-level";
lobbyLevel.className = "lobby-level-wrap";
$("lobby-settings").after(lobbyLevel);
const settingsHead = $("screen-lobby").querySelector(".settings-panel h2");
if (settingsHead) settingsHead.textContent = "Level";

function lobbyExtras(s: GameState): void {
  renderLobbyLevel(lobbyLevel, s, shell.me, shell.canHost(s));
  // The kit's lobby mentions CPUs, and Leg Up has none.
  const n = s.players.filter((p) => !p.spectator).length;
  if (shell.canHost(s)) setText($("lobby-wait"), n === 1 ? "Or invite friends: up to four play together." : "");
}

// ------------------------------------------------------------------ timers (not animation frames)

/** A steady timer, even in a hidden tab: a worker's interval isn't throttled the way the page's is. */
function ticker(fn: () => void, ms: number): void {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms});`], { type: "text/javascript" }));
    new Worker(url).onmessage = fn;
    return;
  } catch {
    // No workers here: the page's timer will do.
  }
  setInterval(fn, ms);
}

let hudAt = 0;
ticker(() => {
  step();
  const now = performance.now();
  if (now - hudAt >= 100) {
    hudAt = now;
    refresh();
  }
}, 1000 / TICK_HZ);

/** The home screen's little scene runs only while it shows. */
function runAttract(): void {
  attract.run(shell.screen === "home" && document.visibilityState === "visible");
}
document.addEventListener("visibilitychange", runAttract);

// ------------------------------------------------------------------ drawing (animation frames: drawing only)

addEventListener("resize", () => {
  view.resize();
  measureInsets();
});

/**
 * Tell the view how much of the canvas the touch controls (at the bottom) and the HUD's chips (at
 * the top) cover, measured from the elements themselves, so the camera keeps your character clear
 * of them. Without touch controls nothing is covered.
 */
function measureInsets(): void {
  const c = canvas.getBoundingClientRect();
  const shown = (el: Element | null) => {
    const r = el?.getBoundingClientRect();
    return r && r.width > 0 && r.height > 0 ? r : null;
  };
  if (!app.touch || !shown($("touch"))) {
    view.setInsets({});
    return;
  }
  let bottom = 0;
  for (const el of [$("pad"), $("touch").querySelector(".tbtns")]) {
    const r = shown(el);
    if (r) bottom = Math.max(bottom, c.bottom - r.top + 6);
  }
  let top = 0;
  for (const id of ["level-chip", "clock-chip", "home-chip", "solo-chip"]) {
    const r = shown($(id));
    if (r) top = Math.max(top, r.bottom - c.top + 4);
  }
  view.setInsets({ top, bottom });
}
// The controls and the chips change size with the layout, the touch switch and the HUD's text.
if (typeof ResizeObserver !== "undefined") {
  const watch = new ResizeObserver(() => measureInsets());
  for (const id of ["view", "touch", "pad", "level-chip", "clock-chip", "home-chip", "solo-chip"]) watch.observe($(id));
  // The button cluster changes height with solo's Swap and Both, which the touch root may not.
  const cluster = $("touch").querySelector(".tbtns");
  if (cluster) watch.observe(cluster);
}

/** The slots the camera follows, and the ones drawn dimmed (the solo character not being moved, and anyone away). */
function drawOpts(s: GameState, net: NetLevel): { focus: number[]; dim: number[] } {
  const dim: number[] = [];
  let focus: number[] = [...net.slots];
  if (s.solo && net.slots.length === 2) {
    if (app.solo === "both") focus = [0, 1];
    else {
      focus = [soloSlot()];
      dim.push(1 - soloSlot());
    }
  }
  s.seats.forEach((id, slot) => {
    if (!s.solo && s.players.find((p) => p.id === id)?.awaySince != null) dim.push(slot);
  });
  return { focus, dim };
}

function frame(now: number): void {
  requestAnimationFrame(frame);
  if (shell.screen === "home") return attract.frame(now);
  if (shell.screen !== "game") return;
  const s = shell.state;
  const net = app.net;
  if (!s || !net || net.run !== s.run) return;
  const at = s.phase === "playing" && s.startAt !== null ? net.targetTick(shell.serverNow(), s.startAt, shell.rtt) : undefined;
  view.draw(net.scene(at), { ...drawOpts(s, net), now });
}
requestAnimationFrame(frame);

// ------------------------------------------------------------------ the page

// Buttons on the game screen give the keys back once clicked.
$("screen-game").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (b && (e as MouseEvent).detail !== 0) b.blur();
});
// Escape leaves the chat box, so the keys work the game again.
$("chat-dock").addEventListener("keydown", (e) => {
  if (e.key === "Escape") (e.target as HTMLElement).blur();
});
const chatToggle = $("chat-toggle");
function setChat(open: boolean): void {
  $("chat-dock").classList.toggle("open", open);
  chatToggle.setAttribute("aria-expanded", String(open));
  if (open) chatToggle.classList.remove("has-new");
}
// Closed to begin with, so it doesn't cover the level; a dot on the button says someone spoke.
setChat(false);
const chatLog = $("chat-dock").querySelector("[data-log]")!;
const lastSaid = () => [...chatLog.querySelectorAll("li:not(.ev)")].at(-1)?.textContent ?? "";
let said = lastSaid();
new MutationObserver(() => {
  const now = lastSaid();
  if (now !== said && !$("chat-dock").classList.contains("open")) chatToggle.classList.add("has-new");
  said = now;
}).observe(chatLog, { childList: true });
chatToggle.addEventListener("click", () => setChat(!$("chat-dock").classList.contains("open")));

shell.start();
runAttract();

// A dev aid, from the console: `__lu.hold(["ArrowRight"])` holds keys until `__lu.hold([])`.
(globalThis as { __lu?: unknown }).__lu = {
  app,
  shell,
  controls,
  view,
  hold: (codes: string[]) => controls.hold(codes),
  net: () => app.net,
};
