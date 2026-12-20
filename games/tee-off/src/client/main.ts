/**
 * Tee Off's screen: the kit's shell around one canvas (`render.ts`), the hole as this screen
 * predicts it (`predict.ts`), the putt's drag (`input.ts`), the HUD, the scorecard between holes
 * and the results.
 *
 * A timer steps the prediction, sounds its events, ticks the countdown and refreshes the HUD's
 * clocks, so a hidden tab keeps up; animation frames only build the `Scene` and draw it. Nothing
 * here relies on having seen every event: a welcome's snapshot or the next frame puts the hole
 * right, and the HUD reads what it says from the state and the world.
 */

import { $, esc, personalBest, setHtml, setText, store } from "@warrick/kit/client/dom";
import { formatClock, formatSeconds } from "@warrick/kit/client/format";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { PLAYER_COLORS, PENALTY_STROKES, TICK_HZ, ticksToMs } from "../shared/constants";
import { holeAt } from "../shared/course";
import type { Hole } from "../shared/hole";
import { formatToPar, scoreName, standings } from "../shared/match";
import {
  SETTING_CHOICES,
  type CardRow,
  type ClientMsg,
  type EndReason,
  type FrameMsg,
  type GameState,
  type HoleScore,
  type PlayerState,
  type ServerMsg,
} from "../shared/protocol";
import {
  EV_BALL,
  EV_LIP,
  EV_OOB,
  EV_SPLASH,
  FIN_AWAY,
  FIN_STROKES,
  FIN_TIME,
  ST_HOLED,
  ST_OUT,
  isDone,
  type SimEvent,
} from "../shared/sim";
import { Attract } from "./attract";
import { PuttDrag } from "./input";
import { NetHole } from "./predict";
import { createRenderer } from "./render";
import type { Aim, Scene, SceneBall } from "./scene";
import { sfx } from "./sfx";

// ------------------------------------------------------------------ constants

/** The prediction runs this far ahead of the room, past half the round trip. */
const LEAD_MARGIN_MS = 35;
/** Until a ping is back, the round trip is taken to be this. */
const RTT_GUESS_MS = 150;
/** The hole clock goes low for the last stretch. */
const LOW_MS = 10_000;
/** The scorecard's pause (the room's; for the bar). */
const CARD_MS = 8000;
/** How long a line about what just happened stays up. */
const SAID_MS = 3500;
/** The timer's period, and how often the HUD is refreshed from it. */
const TICK_MS = 10;
const HUD_MS = 50;

// ------------------------------------------------------------------ app state

const app = {
  /** The hole on screen (null: none on). */
  net: null as NetHole | null,
  /** Which hole of which match `net` is (`match:holeNo`): a recovery of the same hole keeps counting putts. */
  netKey: "",
  /** The welcome's snapshot, for `onState` to apply once the state is in. */
  snap: null as FrameMsg | null,
  /** A frame of a run this screen hasn't made a world for yet (the state saying so is on its way). */
  early: null as FrameMsg | null,
  /** The display tick (fractional), and the lead it's ahead of the room by (ticks, eased). */
  display: Number.NEGATIVE_INFINITY,
  lead: 0,
  /** The putt being lined up. */
  aim: null as { angle: number; power: number } | null,
  /** Events for the renderer, gathered by the timer until the next animation frame. */
  sceneEvents: [] as SimEvent[],
  /** A line about what just happened to you, and until when (performance.now). */
  said: null as { text: string; until: number; kind: string } | null,
  /** The last ball that knocked yours, and when (performance.now). */
  knock: null as { slot: number; at: number } | null,
  /** The countdown's sounds: which hole, the last second beeped, the hole "go" sounded for. */
  beepKey: "",
  beepSec: 0,
  goKey: "",
  goAt: 0,
  /** The scorecard and the results sound once each. */
  cardKey: "",
  resultsKey: "",
  /** The hole the renderer has. */
  drawn: null as Hole | null,
  lastHud: 0,
};

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "tee-off",
  title: "Tee Off",
  prefix: "to",
  logo: "TEE<br />OFF",
  tagline: "Mini golf for 2 to 8, everyone on the same hole at once.<br />No accounts — just share a code.",
  placeholder: "Golfer",
  footer: "Drag back, let go, and sink it in as few strokes as you can.",
  playersLabel: "Golfers",
  colors: PLAYER_COLORS,
  minPlayers: 1,
  soloLabel: "Play solo",
  rules: [
    "Everyone plays the same hole at once: no waiting for turns.",
    "Drag back anywhere on the hole and let go to putt. The putt goes opposite the drag; the longer the drag, the harder.",
    "Putt again as soon as your ball stops. Water and out of bounds cost a stroke and put you back.",
    "Each hole has a par, a stroke limit and a clock. Run out of either and you score the limit plus 2.",
    "Fewest strokes over the match wins; equal strokes go to whoever was quicker.",
  ],
  soloRules: [
    "You against three CPU golfers: one easy, one normal, one hard.",
    "Drag back anywhere on the hole and let go to putt. The putt goes opposite the drag; the longer the drag, the harder.",
    "Each hole has a par, a stroke limit and a clock. Fewest strokes over the match wins.",
  ],
  settings: {
    holes: { label: "Holes", fmt: (v: number) => (v >= 9 ? "9 holes" : `${v} holes (quick)`) },
    bump: { label: "Bumping", fmt: (v: boolean) => (v ? "Balls bump" : "Balls pass through") },
  },
  choices: SETTING_CHOICES,
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s): string | null =>
    isLive(s) && mySlot(s) >= 0 ? "Leave this match? Your ball and your row on the card come out of it." : null,
  isLive: (s) => isLive(s),
});

const field = $("pitch");
const canvas = $<HTMLCanvasElement>("green");
const renderer = createRenderer(canvas);
const attract = new Attract($<HTMLCanvasElement>("attract"));

function isLive(s: GameState | null = shell.state): boolean {
  return !!s && (s.phase === "playing" || s.phase === "scorecard");
}

/** The viewer's ball's slot in this match, or −1 (watching, or no match on). */
function mySlot(s: GameState | null = shell.state): number {
  return s?.players.find((p) => p.id === shell.me)?.slot ?? -1;
}

function playerAt(slot: number, s: GameState | null = shell.state): PlayerState | undefined {
  return slot < 0 ? undefined : s?.players.find((p) => p.slot === slot);
}

/** The match's holes, compiled. */
function matchHoles(s: GameState): Hole[] {
  return s.holes.map((i) => holeAt(i));
}

function currentHole(s: GameState): Hole | null {
  const i = s.holes[s.holeNo];
  return i === undefined ? null : holeAt(i);
}

/** The room's present, in world ticks (null: no hole's clock running). */
function presentTick(s: GameState): number | null {
  return s.startAt === null ? null : ((shell.serverNow() - s.startAt) * TICK_HZ) / 1000;
}

// ------------------------------------------------------------------ shell hooks

function onScreen(screen: Screen): void {
  attract.run(screen === "home" && document.visibilityState === "visible");
  if (screen === "game") {
    // The lobby's start button keeps the focus as its screen goes: give the keys to the game.
    const active = document.activeElement;
    if (active instanceof HTMLElement && !$("screen-game").contains(active)) active.blur();
    renderer.resize();
  } else drag.abort();
  const s = shell.state;
  if (s) panels(s);
}

document.addEventListener("visibilitychange", () => {
  attract.run(shell.screen === "home" && document.visibilityState === "visible");
});

function onReset(): void {
  app.net = null;
  app.netKey = "";
  app.snap = null;
  app.early = null;
  app.said = null;
  app.knock = null;
  app.sceneEvents = [];
  drag.abort();
  setHole(null);
}

function onWelcome(msg: ServerMsg): void {
  if (msg.t !== "welcome") return;
  // After a reconnect the snapshot replaces everything (applied in onState, once the state is in).
  app.snap = msg.snap;
  app.early = null;
  drag.abort();
}

function onMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case "f": {
      const net = app.net;
      if (net && net.run === msg.r) net.frame(msg);
      else if (!net || msg.r > net.run) {
        app.early = msg;
        const s = shell.state;
        if (s && s.run === msg.r) ensureNet(s);
      }
      break;
    }
    case "no":
      if (app.net?.refused(msg.n)) say(msg.why, "warn");
      break;
  }
}

function onState(s: GameState): void {
  if (s.phase === "lobby") {
    app.net = null;
    app.netKey = "";
    setHole(null);
  } else ensureNet(s);
  if (s.phase !== "playing") {
    drag.abort();
    app.aim = null;
  }
  app.net?.setSlot(mySlot(s));
  panels(s);
  hud(s, performance.now());
}

/** The world for the hole on now: a new one for each run (a new hole, or the room's recovery). */
function ensureNet(s: GameState): void {
  const hole = currentHole(s);
  if (!hole || s.phase === "lobby") return;
  let net = app.net;
  const key = `${s.match}:${s.holeNo}`;
  // A run only goes up: a state with an older one for this hole is stale.
  if (s.phase === "playing" && (!net || app.netKey !== key || s.run > net.run)) {
    const firstN = net && app.netKey === key ? net.puttCount : 1;
    if (app.netKey !== key) {
      // A new hole.
      app.said = null;
      app.knock = null;
      app.sceneEvents = [];
      drag.abort();
    }
    net = new NetHole(hole, s.run, mySlot(s), s.settings.bump, firstN);
    app.net = net;
    app.netKey = key;
    app.display = Number.NEGATIVE_INFINITY;
  }
  setHole(net ? net.hole : hole);
  if (!net) return;
  if (app.snap && app.snap.r === net.run) net.frame(app.snap, true);
  else if (app.snap) app.display = Number.NEGATIVE_INFINITY;
  app.snap = null;
  if (app.early && app.early.r === net.run) net.frame(app.early);
  if (app.early && app.early.r <= net.run) app.early = null;
}

function setHole(hole: Hole | null): void {
  if (app.drawn === hole) return;
  app.drawn = hole;
  renderer.setHole(hole);
}

// ------------------------------------------------------------------ putting

const drag = new PuttDrag(field, renderer, {
  can: () => {
    const s = shell.state;
    const ball = app.net?.myBall();
    return !!s && s.phase === "playing" && shell.screen === "game" && !!ball && !isDone(ball);
  },
  aim: (angle, power) => {
    app.aim = { angle, power };
  },
  release: (angle, power) => {
    app.aim = null;
    puttNow(angle, power);
  },
  cancel: () => {
    app.aim = null;
  },
});

/** Putt now, if the ball can be putted; if not, the status line says why. */
function puttNow(angle: number, power: number): boolean {
  const net = app.net;
  const s = shell.state;
  if (!net || !s || s.phase !== "playing") return false;
  const problem = net.problem();
  if (problem) {
    say(problem, "warn");
    sfx.ui();
    return false;
  }
  const msg = net.putt(angle, power);
  if (!msg) return false;
  shell.send(msg);
  store("putted", "1");
  app.said = null;
  return true;
}

window.addEventListener("keydown", (e) => {
  if (shell.screen !== "game") return;
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
  // A focused button owns Space and Enter; the game has no other keys.
  if (e.key === "Escape" && drag.active) {
    e.preventDefault();
    drag.abort();
  }
});

// ------------------------------------------------------------------ what happened to you

function say(text: string, kind = "info"): void {
  app.said = { text, until: performance.now() + SAID_MS, kind };
}

function nameOf(slot: number, s: GameState | null = shell.state): string {
  if (slot === mySlot(s)) return "you";
  return playerAt(slot, s)?.name ?? "someone";
}

/** The events of a timer tick: sounds, the renderer's effects, and lines about your ball. */
function handleEvents(events: SimEvent[], s: GameState): void {
  if (!events.length) return;
  const me = mySlot(s);
  if (shell.screen === "game") sfx.events(events, me);
  app.sceneEvents.push(...events);
  if (app.sceneEvents.length > 400) app.sceneEvents.splice(0, app.sceneEvents.length - 400);
  if (me < 0) return;
  const now = performance.now();
  for (const e of events) {
    if (e[0] === EV_BALL && (e[1] === me || e[2] === me)) {
      app.knock = { slot: e[1] === me ? e[2] : e[1], at: now };
    } else if ((e[0] === EV_SPLASH || e[0] === EV_OOB) && e[1] === me) {
      const water = e[0] === EV_SPLASH;
      if (e[4] > 0) say(water ? "Splash: one stroke, back you go" : "Out of bounds: one stroke, back you go", "bad");
      else {
        const by = app.knock && now - app.knock.at < 4000 ? nameOf(app.knock.slot, s) : null;
        const where = water ? "in the water" : "off the green";
        say(
          by ? `Knocked ${where} by ${by}: no stroke` : `${water ? "In the water" : "Off the green"}: no stroke, back you go`,
          "warn",
        );
      }
    } else if (e[0] === EV_LIP && e[1] === me) {
      say("Lipped out!", "warn");
    }
  }
}

// ------------------------------------------------------------------ the timer (not animation frames)

/**
 * A steady timer, even in a hidden tab: a worker's interval isn't throttled the way the page's
 * is. Falls back to the page's own interval.
 */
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

/** The lead the prediction wants now, in ticks. */
function wantLead(): number {
  const rtt = Math.min(800, shell.rtt ?? RTT_GUESS_MS);
  return ((rtt / 2 + LEAD_MARGIN_MS) * TICK_HZ) / 1000;
}

/** The display tick now: the room's present plus the lead, never going back (bar a big jump). */
function displayTick(s: GameState, keep: boolean): number {
  const net = app.net;
  const present = presentTick(s);
  if (!net || present === null || s.phase !== "playing") return net ? net.world.tick : 0;
  const raw = present + app.lead;
  let d = app.display;
  if (!Number.isFinite(d) || raw < d - 30 || raw > d + 120) d = raw;
  else d = Math.max(d, raw);
  if (keep) app.display = d;
  return d;
}

function tick(): void {
  const s = shell.state;
  const net = app.net;
  if (!s || !net) return;
  const want = wantLead();
  app.lead = app.lead ? app.lead + (want - app.lead) * 0.02 : want;
  if (s.phase === "playing" && net.started) {
    const d = displayTick(s, true);
    net.advance(d);
    countdownSounds(s, d);
  }
  handleEvents(net.takeEvents(), s);
  if (app.aim && !drag.active) app.aim = null;
  const now = performance.now();
  if (now - app.lastHud >= HUD_MS && shell.screen === "game") {
    app.lastHud = now;
    hud(s, now);
    panels(s);
  }
}
ticker(tick, TICK_MS);

function countdownSounds(s: GameState, d: number): void {
  const net = app.net;
  if (!net || shell.screen !== "game") return;
  const key = app.netKey;
  const go = net.world.go;
  if (d < go) {
    const sec = Math.ceil((go - d) / TICK_HZ);
    if (sec >= 1 && sec <= 3 && (app.beepKey !== key || app.beepSec !== sec)) {
      app.beepKey = key;
      app.beepSec = sec;
      sfx.countdown();
    }
  } else if (app.goKey !== key) {
    app.goKey = key;
    // Only on time: someone arriving mid-hole doesn't hear it.
    if (d - go < 30) {
      app.goAt = performance.now();
      sfx.go();
    }
  }
}

// ------------------------------------------------------------------ drawing (animation frames: drawing only)

function loop(): void {
  requestAnimationFrame(loop);
  if (shell.screen !== "game") return;
  const s = shell.state;
  const net = app.net;
  if (!s || !net) {
    app.sceneEvents.length = 0;
    return;
  }
  const d = displayTick(s, false);
  const me = mySlot(s);
  const balls: SceneBall[] = net.started
    ? net.balls(d).map((b) => {
        const p = playerAt(b.slot, s);
        return {
          slot: b.slot,
          x: b.x,
          y: b.y,
          z: b.z,
          state: b.state,
          color: p?.color ?? PLAYER_COLORS[b.slot] ?? "#fff",
          name: p?.name ?? "",
          mine: b.slot === me,
          away: !!p && !p.cpu && !p.connected,
        };
      })
    : [];
  const canPutt = s.phase === "playing" && net.canPutt();
  const aim: Aim | null = app.aim && drag.active ? { ...app.aim, ready: canPutt } : null;
  const events = app.sceneEvents;
  app.sceneEvents = [];
  const scene: Scene = {
    hole: net.hole,
    tick: net.started ? d : 0,
    go: net.world.go,
    end: net.world.end,
    balls,
    canPutt,
    aim,
    events,
  };
  renderer.draw(scene);
  field.classList.toggle("can-putt", canPutt);
}
requestAnimationFrame(loop);

new ResizeObserver(() => renderer.resize()).observe(field);

// ------------------------------------------------------------------ the HUD

function show(id: string, on: boolean): HTMLElement {
  const el = $(id);
  if (el.hidden === on) el.hidden = !on;
  return el;
}

/** How a finished hole reads: "Holed in 3: Birdie", "Out of strokes: scored 10". */
function outcome(strokes: number, why: number, hole: Hole): string {
  const pen = hole.strokeLimit + PENALTY_STROKES;
  if (why === FIN_STROKES) return `Out of strokes: scored ${pen}`;
  if (why === FIN_TIME) return `Time's up: scored ${pen}`;
  if (why === FIN_AWAY) return `Away: scored ${pen}`;
  if (strokes === 1) return "Hole in one!";
  return `Holed in ${strokes}: ${scoreName(strokes, hole.par)}`;
}

function hud(s: GameState, now: number): void {
  const net = app.net;
  const hole = net?.hole ?? currentHole(s);
  const live = isLive(s) && !!hole;
  $("stage").classList.toggle("off", !live);
  if (!live || !hole) {
    for (const id of ["banner", "away"]) show(id, false);
    setText($("status"), "");
    return;
  }
  const me = mySlot(s);
  const d = displayTick(s, false);
  const started = !!net?.started;
  const world = net?.world;
  const ball = net?.myBall() ?? null;

  // The hole.
  setText($("hud-hole-no"), `Hole ${s.holeNo + 1} of ${s.holes.length}`);
  setText($("hud-hole-name"), hole.name);
  setText($("hud-par"), `Par ${hole.par}`);

  // Your strokes against the limit.
  show("hud-strokes", me >= 0);
  const strokesEl = $("hud-strokes");
  if (me >= 0) {
    const n = ball?.strokes ?? 0;
    setText($("hud-strokes-n"), `${n} / ${hole.strokeLimit}`);
    strokesEl.classList.toggle("low", !!ball && !isDone(ball) && n >= hole.strokeLimit - 1);
  }

  // The hole clock.
  const clock = $("hud-clock");
  if (started && world && s.phase === "playing") {
    const left = Math.max(0, world.end - Math.max(d, world.go));
    const ms = ticksToMs(left);
    setText(clock, formatClock(ms));
    clock.classList.toggle("low", d >= world.go && ms < LOW_MS);
  } else {
    setText(clock, s.phase === "playing" ? formatClock(ticksToMs(hole.timeTicks)) : "");
    clock.classList.remove("low");
  }

  board(s);

  // The countdown, and "Tee off!" as the hole opens.
  let big = "";
  let small = "";
  let sub = "";
  let kind = "";
  if (s.phase === "playing" && started && world && d < world.go) {
    big = String(Math.max(1, Math.ceil((world.go - d) / TICK_HZ)));
    small = `Hole ${s.holeNo + 1} of ${s.holes.length}`;
    sub = `${esc(hole.name)} · Par ${hole.par} · ${hole.strokeLimit} strokes · ${formatClock(ticksToMs(hole.timeTicks))}`;
    kind = "count";
  } else if (s.phase === "playing" && app.goKey === app.netKey && now - app.goAt < 900) {
    big = "Tee off!";
    kind = "go";
  }
  const banner = show("banner", !!big);
  if (big) {
    setText($("banner-big"), big);
    setText($("banner-small"), small);
    setHtml($("banner-sub"), sub);
    banner.dataset.kind = kind;
  }

  // Everyone still playing is away: the countdown to the hole ending, and who it's waiting for.
  let away = "";
  if (s.phase === "playing" && s.awayAt !== null) {
    const secs = formatSeconds(Math.max(0, s.awayAt - shell.serverNow()));
    const waiting = s.players
      .filter((p) => p.slot >= 0 && !p.cpu && !p.connected)
      .filter((p) => {
        const b = world?.balls[p.slot];
        return !b || !isDone(b);
      })
      .map((p) => p.name);
    away = `Everyone still playing is away. The hole ends in ${secs} unless ${listNames(waiting) || "they"} come${waiting.length === 1 ? "s" : ""} back.`;
  }
  setText(show("away", !!away), away);

  // One line on what's going on for you.
  const { text, kind: lineKind } = statusLine(s, hole, now);
  const status = $("status");
  setText(status, text);
  status.dataset.kind = lineKind;
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

function statusLine(s: GameState, hole: Hole, now: number): { text: string; kind: string } {
  const me = mySlot(s);
  const net = app.net;
  if (me < 0) return { text: "You joined mid-match, so you're watching. You'll play from the next match.", kind: "info" };
  if (s.phase === "scorecard") {
    const last = s.holeNo + 1 >= s.holes.length;
    const secs = s.phaseDeadline === null ? "" : ` in ${formatSeconds(Math.max(0, s.phaseDeadline - shell.serverNow()))}`;
    return { text: last ? `That's the match. Results${secs}` : `Next hole${secs}`, kind: "info" };
  }
  if (!net || !net.started) return { text: "Joining the hole…", kind: "info" };
  const ball = net.myBall();
  if (!ball) return { text: "You're watching this hole", kind: "info" };
  if (isDone(ball)) {
    const done = outcome(ball.strokes, ball.state === ST_HOLED ? 0 : ball.why, hole);
    const others = net.world.balls.some((b) => b && b.slot !== me && !isDone(b));
    return { text: others ? `${done} · Watching the others finish` : done, kind: ball.state === ST_HOLED ? "good" : "bad" };
  }
  if (app.said && now < app.said.until) return { text: app.said.text, kind: app.said.kind };
  const problem = net.problem();
  if (problem) return { text: problem, kind: "wait" };
  // How to putt, until the first putt.
  if (!store("putted"))
    return {
      text: `Your putt: ${drag.touched ? "touch" : "click"} anywhere on the hole, drag back and let go. A longer drag putts harder.`,
      kind: "go",
    };
  if (ball.strokes >= hole.strokeLimit - 1) return { text: "Your putt: your last stroke on this hole", kind: "warn" };
  return { text: `Your putt: stroke ${ball.strokes + 1} of ${hole.strokeLimit}`, kind: "go" };
}

/** The live board: every golfer on this hole, best on the card first. */
function board(s: GameState): void {
  const net = app.net;
  const rows = standings(
    s.players,
    s.card,
    matchHoles(s).map((h) => h.par),
  );
  const me = mySlot(s);
  const html = rows
    .map((r) => {
      const p = s.players.find((x) => x.id === r.id);
      const slot = p?.slot ?? -1;
      const b = net?.started ? net.world.balls[slot] : null;
      const done = !!b && isDone(b);
      let tag = "";
      let cls = "";
      if (b?.state === ST_HOLED) {
        tag = "holed";
        cls = "is-holed";
      } else if (b?.state === ST_OUT) {
        tag = "out";
        cls = "is-out";
      } else if (p && !p.cpu && !p.connected) {
        tag = "away";
        cls = "is-away";
      } else if (r.cpu) tag = `CPU · ${r.cpu}`;
      const strokes = b ? b.strokes : 0;
      const title = `${r.name}: ${strokes} stroke${strokes === 1 ? "" : "s"} on this hole${tag ? ` (${tag})` : ""}, ${formatToPar(r.toPar)} over the match`;
      return `<li class="golfer ${cls}${slot === me ? " me" : ""}${done ? " is-done" : ""}" title="${esc(title)}">
        <i class="dot" style="background:${r.color}"></i>
        <span class="gname">${esc(slot === me ? "You" : r.name)}</span>
        <span class="gstrokes" aria-label="Strokes this hole">${strokes}</span>
        <span class="gpar" aria-label="To par">${formatToPar(r.toPar)}</span>
        ${tag ? `<span class="gtag">${tag}</span>` : ""}
      </li>`;
    })
    .join("");
  setHtml($("board"), html);
}

// ------------------------------------------------------------------ the scorecard and the results

/** Why a hole scored the penalty, as the card's note says it. */
function penaltyWhy(why: EndReason, limit: number): string {
  const sum = `the limit (${limit}) plus ${PENALTY_STROKES}`;
  if (why === "strokes") return `out of strokes: ${sum}`;
  if (why === "time") return `the clock ran out: ${sum}`;
  if (why === "away") return `away when the hole ended: ${sum}`;
  return "";
}

function scoreClass(h: HoleScore, par: number): string {
  if (h.why !== "holed") return "pen";
  const d = h.score - par;
  if (h.score === 1) return "ace";
  if (d <= -2) return "eagle";
  if (d === -1) return "birdie";
  if (d === 0) return "par";
  if (d === 1) return "bogey";
  return "double";
}

/**
 * A golf card: a column per hole with its number and par, a row per golfer (best first) with
 * each hole's score, the total and the score to par. `current` is the hole just played.
 */
function cardHtml(rows: CardRow[], holes: Hole[], current: number, wins: boolean): string {
  const me = shell.me;
  const parTotal = holes.reduce((a, h) => a + h.par, 0);
  const cols = holes
    .map((h, i) => `<th class="c-hole${i === current ? " cur" : ""}" title="${esc(h.name)}">${i + 1}</th>`)
    .join("");
  const pars = holes.map((h, i) => `<td class="${i === current ? "cur" : ""}">${h.par}</td>`).join("");
  const body = rows
    .map((r) => {
      const cells = holes
        .map((h, i) => {
          const sc = r.holes[i];
          const cur = i === current ? " cur" : "";
          if (!sc) return `<td class="sc empty${cur}">·</td>`;
          const cls = scoreClass(sc, h.par);
          const why = cls === "pen" ? penaltyWhy(sc.why, h.strokeLimit) : "";
          const title = why ? `${why} (${sc.strokes} taken)` : sc.score === 1 ? "Hole in one" : scoreName(sc.score, h.par);
          return `<td class="sc ${cls}${cur}" title="${esc(title)}" data-note="${esc(`${r.name}, hole ${i + 1}: ${title}`)}"><span>${sc.score}</span></td>`;
        })
        .join("");
      const p = shell.player(r.id);
      const extra = r.cpu ? `<small>CPU · ${r.cpu}</small>` : "";
      const winsCell = wins ? `<td class="c-wins">${p ? p.wins : "–"}</td>` : "";
      return `<tr class="${r.id === me ? "me" : ""}${r.place === 1 ? " first" : ""}">
        <th class="c-name" scope="row"><span class="place">${r.place}</span><i class="dot" style="background:${r.color}"></i><span class="nm">${esc(r.id === me ? "You" : r.name)}</span>${extra}</th>
        ${cells}<td class="c-tot">${r.total}</td><td class="c-par">${formatToPar(r.toPar)}</td>${winsCell}</tr>`;
    })
    .join("");
  return `<table class="card">
    <thead>
      <tr><th class="c-name">Hole</th>${cols}<th class="c-tot">Tot</th><th class="c-par" title="To par">±</th>${wins ? `<th class="c-wins" title="Matches won in this room">Wins</th>` : ""}</tr>
      <tr class="par-row"><th class="c-name">Par</th>${pars}<td class="c-tot">${parTotal}</td><td class="c-par"></td>${wins ? "<td></td>" : ""}</tr>
    </thead>
    <tbody>${body}</tbody>
  </table>`;
}

const CARD_LEGEND = "Circled: under par · boxed: over · red: a penalty score. Tap a score for what it was.";

/** The scorecard between holes, and the results after the match. */
function panels(s: GameState): void {
  const onGame = shell.screen === "game";
  // Between holes.
  const showCard = onGame && s.phase === "scorecard";
  show("card-modal", showCard);
  if (showCard) {
    const holes = matchHoles(s);
    const rows = standings(
      s.players,
      s.card,
      holes.map((h) => h.par),
    );
    setText($("card-title"), `After hole ${s.holeNo + 1} of ${s.holes.length}`);
    setHtml($("card"), cardHtml(rows, holes, s.holeNo, false));
    if (!$("card-note").dataset.picked) setText($("card-note"), CARD_LEGEND);
    const left = s.phaseDeadline === null ? 0 : Math.max(0, s.phaseDeadline - shell.serverNow());
    $("next-fill").style.width = `${Math.min(100, (left / CARD_MS) * 100).toFixed(1)}%`;
    const last = s.holeNo + 1 >= s.holes.length;
    setText($("next-text"), last ? `Results in ${formatSeconds(left)}` : `Hole ${s.holeNo + 2} in ${formatSeconds(left)}`);
    const key = `${shell.code}:${s.match}:${s.holeNo}`;
    if (app.cardKey !== key) {
      app.cardKey = key;
      delete $("card-note").dataset.picked;
      setText($("card-note"), CARD_LEGEND);
      sfx.card();
    }
  }

  // After the match.
  const res = s.results;
  const done = onGame && s.phase === "results" && !!res;
  show("results", done);
  if (!done || !res) return;
  const holes = res.holes.map((i) => holeAt(i));
  const mine = res.rows.find((r) => r.id === shell.me);
  const firsts = res.rows.filter((r) => r.place === 1);
  const winner = res.winnerId ? res.rows.find((r) => r.id === res.winnerId) : null;
  let title: string;
  if (winner && winner.id === shell.me) title = res.solo ? "You beat the CPU golfers!" : "You win!";
  else if (winner) title = res.solo ? `${winner.name} takes it` : `${winner.name} wins!`;
  else if (mine && mine.place === 1)
    title = `Shared first: ${listNames(firsts.map((r) => (r.id === shell.me ? "you" : r.name)))
      .replace(/ or /, " and ")
      .replace(/^you/, "You")}`;
  else title = `Shared first: ${listNames(firsts.map((r) => r.name)).replace(/ or /, " and ")}`;
  setText($("results-title"), title);

  const top = winner ?? firsts[0];
  let line = top
    ? `<b>${top.total}</b> strokes (${formatToPar(top.toPar)}) over ${holes.length} hole${holes.length === 1 ? "" : "s"}`
    : "";
  if (mine && top && mine.id !== top.id) line += ` · you: <b>${mine.total}</b> (${formatToPar(mine.toPar)}), place ${mine.place}`;
  if (res.solo && mine) {
    const pb = personalBest(`best${holes.length}`, `${shell.code}:${res.match}`, -mine.total);
    const best = -pb.best;
    const newBest = pb.prev !== null && -mine.total > pb.prev;
    line += newBest
      ? ` · <span class="best">a new best over ${holes.length} holes!</span>`
      : pb.prev === null
        ? ` · your first ${holes.length}-hole match: ${best} to beat`
        : ` · your best over ${holes.length} holes: ${best}`;
  }
  setHtml($("results-line"), line);
  setHtml($("results-card"), cardHtml(res.rows, holes, -1, !res.solo));
  if (!$("results-note").dataset.picked) setText($("results-note"), CARD_LEGEND);
  const host = shell.canHost(s);
  $("results-again").hidden = !host;
  $("results-lobby").hidden = !host;
  setText($("results-wait"), host ? "" : `Waiting for ${shell.player(s.hostId)?.name ?? "the host"} to start the next match…`);
  const key = `${shell.code}:${res.match}`;
  if (app.resultsKey !== key) {
    app.resultsKey = key;
    delete $("results-note").dataset.picked;
    setText($("results-note"), CARD_LEGEND);
    sfx.fanfare(!!mine && mine.place === 1);
  }
}

// A tap on a score says what it was (a title doesn't show on a phone).
for (const [wrap, note] of [
  ["card", "card-note"],
  ["results-card", "results-note"],
] as const) {
  $(wrap).addEventListener("click", (e) => {
    const td = (e.target as HTMLElement).closest<HTMLElement>("[data-note]");
    if (!td) return;
    const el = $(note);
    el.dataset.picked = "1";
    setText(el, td.dataset.note ?? "");
  });
}

// ------------------------------------------------------------------ the page

// Buttons on the game screen give the keys back once clicked.
$("screen-game").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (b && (e as MouseEvent).detail !== 0) b.blur();
});
// Escape leaves the chat box.
$("chat-dock").addEventListener("keydown", (e) => {
  if (e.key === "Escape") (e.target as HTMLElement).blur();
});
const chatToggle = $("chat-toggle");
function setChat(open: boolean): void {
  $("chat-dock").classList.toggle("open", open);
  chatToggle.setAttribute("aria-expanded", String(open));
  if (open) {
    chatToggle.classList.remove("has-new");
    // Hidden, the log couldn't follow what was said: show the newest.
    const log = $("chat-dock").querySelector("[data-log]");
    if (log) log.scrollTop = log.scrollHeight;
  }
}
// Closed to begin with: open, it covers a corner of the hole. A dot on the button says somebody
// has said something since.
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
// The chat box takes pointers; the drag mustn't start under it.
$("chat-dock").addEventListener("pointerdown", (e) => e.stopPropagation());

shell.start();

// A dev aid: the hole on this screen, from the console. `__to.putt(angle, power)` putts as a drag would.
(globalThis as { __to?: unknown }).__to = {
  shell,
  get net() {
    return app.net;
  },
  renderer,
  app,
  putt: (angle: number, power: number) => puttNow(angle, power),
};
