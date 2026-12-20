/**
 * Milk Run's screen: the kit's shell around a 3D track (`view.ts`), the HUD, the map, the touch
 * controls, sounds, and the timing that keeps it honest. The race (`predict.ts`) is brought up to
 * the room's clock on a timer, not on animation frames (a hidden tab gets none), and sends your
 * inputs from there; the render loop only draws and updates the HUD.
 */

import { $, esc, personalBest, setHtml, setText, store } from "@warrick/kit/client/dom";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { MAX_KARTS, PLAYER_COLORS, TICK_HZ } from "../shared/constants";
import {
  SETTING_CHOICES,
  type ClientMsg,
  type Frame,
  type GameState,
  type PlayerState,
  type ResultRow,
  type ServerMsg,
} from "../shared/protocol";
import {
  BOOST,
  EV_BUMP,
  EV_FINISH,
  EV_HIT,
  EV_LAP,
  EV_PICKUP,
  EV_SPILL_GONE,
  EV_USE,
  EV_WALL,
  HIT,
  IN_GAS,
  ITEM_CHURN,
  ITEM_NAMES,
  ITEM_NONE,
  ITEM_SPILL,
  SHIELD,
  facingTrack,
  forwardSpeed,
  progress,
  speedOf,
  type Kart,
  type SimEvent,
} from "../shared/sim";
import { TRACKS, trackById, type Track } from "../shared/tracks";
import { Attract } from "./attract";
import { Controls } from "./controls";
import { Gaps } from "./gaps";
import { ITEM_COLORS, ITEM_ICONS } from "./items3d";
import { LocalGame } from "./local";
import { Minimap, type MapDot } from "./minimap";
import { NetRound, restarted, type Pose } from "./predict";
import { Engine, sfx } from "./sfx";
import { View, type DrawFrame, type DrawKart } from "./view";

// ------------------------------------------------------------------ app state

/** Your float runs this far ahead of the room, on top of half the round trip (ms). */
const LEAD_MARGIN_MS = 35;
/** How long the track keeps drawing under the results before it rests (ms). */
const SETTLE_MS = 700;
/** Name tags show over floats this near the camera's float (units). */
const TAG_RANGE = 900;
/** "Wrong way" shows after this long facing against the track while moving (ms). */
const WRONG_WAY_MS = 1000;
/** The keys hint shows for this long after GO (ticks). */
const HINT_TICKS = 7 * TICK_HZ;

const app = {
  round: null as NetRound | null,
  /** Which race `round` is for (the state's round number and track). */
  roundKey: "",
  /** A frame that came before the state saying which race it's for (the welcome's snap). */
  pending: null as Frame | null,
  gaps: null as Gaps | null,
  /** Your float's lead on the room (ticks), eased. */
  lead: 6,
  /** What spun you out last: who sent it, and which pickup. */
  hitBy: { by: -1, cause: -1 },
  /** The highest lap announced (a lap is announced once, from your own steps or the room's). */
  lapSeen: 0,
  /** Your place and time when you finished. */
  finished: null as { place: number; time: number } | null,
  /** Your personal best lap on this race's track (ticks), from this browser. */
  pb: null as number | null,
  /** A moment in the banner until a time. */
  flash: null as { big: string; small: string; until: number; kind: string } | null,
  /** Since when you've been driving the wrong way (performance.now), 0: you aren't. */
  wrongSince: 0,
  beepSec: 0,
  goKey: "",
  endKey: "",
  coveredAt: 0,
  lastFrame: 0,
  /** When a frame last came (performance.now). */
  frameAt: 0,
};

const LEVELS: Record<string, string> = { easy: "Easy", normal: "Normal", hard: "Hard" };

const PICKUPS_LINE =
  "Drive through a row of milk crates for a pickup: a <b>Gold Top</b> (a burst of speed), a <b>Runaway Churn</b> (rolls off ahead and spins out the first float it meets), <b>Spilt Milk</b> (a puddle behind you) or <b>Bubble Wrap</b> (shrugs off one hit).";
const CONTROLS_LINE =
  "Arrows or WASD drive (brake reverses; brake while turning slides the back out); Space uses what you hold. On a phone: hold the stick to drive, slide it to steer, pull it down to brake, and tap Use.";

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "milk-run",
  title: "Milk Run",
  prefix: "mr",
  logo: "MILK<br />RUN",
  tagline: "Souped-up milk floats racing round the village at dawn, for 1 to 8.<br />No accounts — just share a code.",
  placeholder: "Driver",
  footer: "First float home after the last lap wins.",
  playersLabel: "Drivers",
  rules: [
    "Race your milk float round the village: first over the line after the last lap wins. Once someone finishes, the rest have 30 seconds.",
    PICKUPS_LINE,
    CONTROLS_LINE,
    "The grass verge slows you to half speed, and the hedges and walls bounce you back.",
  ],
  soloRules: [
    "You against CPU floats (Fill with CPUs and CPU level say how many and how good), or with Fill off, you against the clock.",
    PICKUPS_LINE,
    CONTROLS_LINE,
    "Your best lap on each track is kept in this browser.",
  ],
  minPlayers: 1,
  soloLabel: "Race solo",
  colors: PLAYER_COLORS,
  settings: {
    track: { label: "Track", fmt: (v: string) => trackById(v).name, when: () => TRACKS.length > 1 },
    laps: { label: "Laps", fmt: (v: number) => `${v} laps` },
    fill: { label: "Fill with CPUs", fmt: (v: number) => (v ? `${v} floats` : "Off") },
    cpuLevel: { label: "CPU level", fmt: (v: string) => LEVELS[v] ?? v },
  },
  choices: SETTING_CHOICES,
  playerTags: (p) => (p.wins ? `<span class="tag">${p.wins} win${p.wins > 1 ? "s" : ""}</span>` : ""),
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s) => (s.phase === "playing" && mySlot() >= 0 ? "Leave this race? Your float comes out of it." : null),
  isLive: (s) => s.phase === "playing",
});

const view = new View();
const attract = new Attract(view);
const engine = new Engine();
const minimap = new Minimap($<HTMLCanvasElement>("map"));
const controls = new Controls(
  () => shell.screen === "game" && !!app.round?.mine,
  () => step(),
  { zone: $("stick-zone"), stick: $("stick"), knob: $("stick-knob"), use: $("btn-use") },
);
/** `?local`: a race in this page against CPUs, no server (`&delay=75` adds that much each way). */
const local = import.meta.env.DEV && new URLSearchParams(location.search).has("local") ? new LocalGame() : null;

// ------------------------------------------------------------------ who's who

/** The player in each slot this race. */
let bySlot: (PlayerState | null)[] = Array<PlayerState | null>(MAX_KARTS).fill(null);

function mySlot(): number {
  return shell.mine?.slot ?? -1;
}
const nameOf = (slot: number) => esc(bySlot[slot]?.name ?? "Someone");
const colorOf = (slot: number) => bySlot[slot]?.color ?? PLAYER_COLORS[slot % PLAYER_COLORS.length];
const dot = (slot: number) => `<i class="dot" style="background:${colorOf(slot)}"></i>`;
const away = (slot: number) => {
  const p = bySlot[slot];
  return !!p && !p.cpu && !p.connected;
};

/** The room's tick now (with fractions), or null with no race on. */
function present(s = shell.state): number | null {
  if (!s || s.startAt === null) return null;
  return ((serverNow() - s.startAt) * TICK_HZ) / 1000;
}
const serverNow = () => (local ? local.now() : shell.serverNow());
const send = (msg: ClientMsg) => (local ? local.send(msg) : shell.send(msg));

// ------------------------------------------------------------------ times and words

const pad2 = (n: number) => String(n).padStart(2, "0");

/** A race or lap time, m:ss.cc. */
function fmtTime(ticks: number): string {
  const cs = Math.floor((Math.max(0, ticks) * 100) / TICK_HZ);
  const m = Math.floor(cs / 6000);
  return `${m}:${pad2(Math.floor(cs / 100) % 60)}.${pad2(cs % 100)}`;
}

/** A gap: s.cc under a minute, m:ss.cc past it. */
function fmtGap(ticks: number): string {
  return ticks < 60 * TICK_HZ ? ((Math.max(0, ticks) * 100) / TICK_HZ / 100).toFixed(2) : fmtTime(ticks);
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

/** Personal bests are kept as the kit keeps scores (higher is better): minus the lap's ticks. */
const pbKey = (track: string) => `bestlap.${track}`;
function readPb(track: string): number | null {
  try {
    const saved = JSON.parse(store(pbKey(track)) ?? "null") as { best?: number } | null;
    return saved && typeof saved.best === "number" && saved.best < 0 ? -saved.best : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ shell hooks

function onScreen(screen: Screen): void {
  if (screen === "home") {
    const home = $("screen-home");
    const kitCanvas = document.getElementById("attract");
    if (kitCanvas) kitCanvas.hidden = true;
    view.canvas.classList.add("attract");
    view.mount(home, kitCanvas);
    view.rest();
  }
  if (screen === "game") {
    view.canvas.classList.remove("attract");
    view.mount($("stage"), $("stage").firstChild as Element | null);
    if (app.round) view.setTrack(app.round.track);
    view.snap();
    view.rest();
    const active = document.activeElement;
    if (active instanceof HTMLElement && !$("screen-game").contains(active)) active.blur();
  } else engine.stop();
  if (shell.state) results(shell.state);
}

function onReset(): void {
  app.round = null;
  app.roundKey = "";
  app.pending = null;
  app.flash = null;
  app.gaps = null;
  setHtml($("labels"), "");
}

function onWelcome(msg: ServerMsg): void {
  if (msg.t !== "welcome") return;
  chatSeen = newestChat();
  app.pending = msg.snap;
  // A new connection may have lost an input on its way: send the next one whatever it is.
  app.round?.resend();
}

function onMessage(msg: ServerMsg): void {
  if (msg.t === "f") onFrame(msg);
}

function onState(s: GameState, prev: GameState | null): void {
  bySlot = Array<PlayerState | null>(MAX_KARTS).fill(null);
  for (const p of s.players) if (p.slot >= 0 && p.slot < MAX_KARTS) bySlot[p.slot] = p;
  if (s.phase === "playing") {
    ensureRound(s);
    if (app.pending) {
      const f = app.pending;
      app.pending = null;
      onFrame(f);
    }
  } else if (s.phase === "lobby") {
    app.round = null;
    app.roundKey = "";
  }
  if (prev?.phase === "playing" && s.phase === "results") engine.stop();
  results(s);
}

/** The race for this state: a new one when the round (or its track) changes. */
function ensureRound(s: GameState): NetRound {
  const key = `${s.round}:${s.track}`;
  if (!app.round || app.roundKey !== key) {
    const track = trackById(s.track);
    newRound(track);
    app.roundKey = key;
    app.hitBy = { by: -1, cause: -1 };
    app.lapSeen = 0;
    app.finished = null;
    app.flash = null;
    app.wrongSince = 0;
    app.pb = readPb(track.id);
    view.setTrack(track);
    minimap.setTrack(track);
  }
  return app.round!;
}

/** A fresh race view: a new race, or the same one recovered after a restart (its ticks start again). */
function newRound(track: Track): void {
  app.round = new NetRound(track);
  app.gaps = new Gaps(track);
  view.clearEffects();
  view.snap();
}

function onFrame(f: Frame): void {
  const s = shell.state;
  if (!s || s.phase !== "playing") {
    app.pending = f;
    return;
  }
  let r = ensureRound(s);
  if (restarted(r, f)) {
    newRound(r.track);
    r = app.round!;
  }
  if (!r.frame(f, mySlot())) return;
  app.frameAt = performance.now();
  app.gaps?.record(f.k, r.view.karts);
  view.events(f.e, colorOf);
  onEvents(f.e, r);
}

// ------------------------------------------------------------------ what happened

/** How near a point is to the camera's float (1 on top of it, 0 far off). */
function nearness(x: number, y: number): number {
  const r = app.round;
  const slot = r ? focusSlot(r) : -1;
  const k = slot < 0 || !r ? null : slot === r.mySlot && r.mine ? r.mine.cur : r.others[slot]?.cur;
  if (!k) return 0.3;
  return Math.max(0, Math.min(1, 1 - Math.hypot(x - k.x, y - k.y) / 1800));
}

function onEvents(events: SimEvent[], r: NetRound): void {
  const me = mySlot();
  for (const e of events) {
    switch (e[0]) {
      case EV_BUMP:
        if (e[1] !== me && e[2] !== me) sfx.bump(Math.min(1, e[3] / 600), nearness(e[4], e[5]) * 0.7);
        break;
      case EV_WALL:
        if (e[1] !== me) sfx.wall(Math.min(1, e[2] / 500), nearness(e[3], e[4]) * 0.5);
        break;
      case EV_USE:
        if (e[1] !== me && e[2] === ITEM_CHURN) {
          const k = r.view.karts[e[1]];
          if (k && nearness(k.x, k.y) > 0.5) sfx.use(ITEM_CHURN);
        }
        break;
      case EV_HIT: {
        const [, victim, by, cause, shielded] = e;
        if (victim === me) {
          if (shielded) {
            sfx.pop();
            flash("Saved!", "Your Bubble Wrap took the hit", 1400, "saved");
          } else {
            sfx.spin();
            app.hitBy = { by, cause };
          }
        } else if (shielded) {
          const k = r.view.karts[victim];
          if (k && nearness(k.x, k.y) > 0.4) sfx.pop();
        }
        break;
      }
      case EV_SPILL_GONE:
        // Driven through: a splash.
        if (e[4] === 1) sfx.splash(nearness(e[2], e[3]));
        break;
      case EV_PICKUP:
        if (e[1] === me) sfx.pickup();
        break;
      case EV_LAP:
        if (e[1] === me) lapDone(e[2], e[3], r);
        break;
      case EV_FINISH: {
        const [, slot, place, time] = e;
        if (slot === me) {
          app.finished = { place, time };
          sfx.finish(place === 1);
          flash(`${ordinal(place)}!`, `Your time: ${fmtTime(time)}`, 3800, "finish");
        } else if (place === 1 && r.mine && r.mine.cur.fin === 0) {
          flash("30 seconds!", `${nameOf(slot)} has finished: get home in time`, 2200, "warn");
        }
        break;
      }
    }
  }
}

/** Your float began lap `lap` (`ticks`: the lap just done). Once each, from whichever tells first. */
function lapDone(lap: number, ticks: number, r: NetRound): void {
  if (lap <= app.lapSeen) return;
  app.lapSeen = lap;
  const laps = r.view.laps;
  if (lap > laps) return; // The finish: EV_FINISH says it, with the place.
  const best = r.mine && r.mine.cur.best === ticks ? " · best lap!" : "";
  if (lap === laps) {
    sfx.finalLap();
    flash("Final lap!", `${fmtTime(ticks)}${best}`, 1800, "final");
  } else {
    sfx.lap();
    flash(`Lap ${lap}/${laps}`, `${fmtTime(ticks)}${best}`, 1400, "lap");
  }
}

/** Your own float's sounds and laps, from the steps taken here (so they come at once). */
function ownEvents(r: NetRound): void {
  for (const e of r.ownEvents) {
    if (e[0] === EV_USE) sfx.use(e[2]);
    else if (e[0] === EV_WALL) sfx.wall(Math.min(1, e[2] / 500), 1);
    else if (e[0] === EV_BUMP) sfx.bump(Math.min(1, e[3] / 600), 1);
    else if (e[0] === EV_LAP) lapDone(e[2], e[3], r);
  }
  r.ownEvents.length = 0;
}

function flash(big: string, small: string, ms: number, kind: string): void {
  app.flash = { big, small, until: performance.now() + ms, kind };
}

/** What spun you out, in words. */
function hitText(): string {
  const { by, cause } = app.hitBy;
  const me = mySlot();
  if (cause === ITEM_SPILL)
    return by === me
      ? "You drove through your own Spilt Milk"
      : by >= 0
        ? `Through ${nameOf(by)}’s Spilt Milk`
        : "Through Spilt Milk";
  if (cause === ITEM_CHURN) return by >= 0 ? `Hit by ${nameOf(by)}’s Runaway Churn` : "Hit by a Runaway Churn";
  return "";
}

// ------------------------------------------------------------------ who's where

interface Placed {
  slot: number;
  k: Kart;
}
const placed: Placed[] = [];

/** Every float as shown (yours predicted), best placed first. */
function order(r: NetRound): Placed[] {
  placed.length = 0;
  for (let slot = 0; slot < MAX_KARTS; slot++) {
    const k = slot === r.mySlot && r.mine ? r.mine.cur : r.others[slot]?.cur;
    if (k) placed.push({ slot, k });
  }
  const t = r.track;
  return placed.sort((a, b) => progress(b.k, t) - progress(a.k, t) || a.slot - b.slot);
}

/** The float the camera follows: yours, or the leader's while you watch (no float, or yours has finished and stopped). */
function focusSlot(r: NetRound): number {
  const me = r.mine?.cur;
  if (me && (me.fin === 0 || speedOf(me) > 5)) return r.mySlot;
  const all = order(r);
  return (all.find((p) => p.k.fin === 0) ?? all[0])?.slot ?? -1;
}

// ------------------------------------------------------------------ stepping (timers, not animation frames)

/** Brings the race up to the room's clock and sends your inputs. Runs on a timer, so a hidden tab keeps up. */
function step(): void {
  local?.pump();
  const s = shell.state;
  const r = app.round;
  const P = present(s);
  if (!s || !r || !r.started || s.phase !== "playing" || P === null) {
    engine.stop();
    return;
  }
  const rtt = local ? local.delay * 2 : (shell.rtt ?? 120);
  const want = ((rtt / 2 + LEAD_MARGIN_MS) * TICK_HZ) / 1000;
  app.lead += (want - app.lead) * (Math.abs(want - app.lead) > 6 ? 1 : 0.05);
  r.advance(
    P,
    app.lead,
    (me) => controls.bits(me),
    (k, b) => send({ t: "in", k, b }),
  );
  ownEvents(r);
  countdown(s, r, P);
  const me = r.mine?.cur ?? null;
  const racing = !!me && me.fin === 0 && P >= r.view.go && P < r.view.end;

  // Facing against the track while moving, for a while: "Wrong way".
  const wrong = racing && speedOf(me!) > 60 && facingTrack(me!, r.track) < -0.2;
  if (!wrong) app.wrongSince = 0;
  else if (!app.wrongSince) app.wrongSince = performance.now();

  // The motor, the tyres and the nearest churn.
  let slide = 0;
  let churn = 0;
  if (me) {
    const side = Math.abs(-me.vx * Math.sin(me.a) + me.vy * Math.cos(me.a));
    slide = speedOf(me) > 80 ? Math.max(0, Math.min(1, (side - 40) / 220)) : 0;
    for (const c of r.churns) {
      const p = r.churnPose(c, P, churnAt);
      churn = Math.max(churn, 1 - Math.hypot(p.x - me.x, p.y - me.y) / 1200);
    }
  }
  const onScreen = shell.screen === "game" && !!me && P >= r.view.go && P < r.view.end;
  engine.set(me ? forwardSpeed(me) : 0, !!me && (me.last & IN_GAS) !== 0, !!me && me.boost > 0, slide, churn, onScreen);
}
const churnAt: Pose = { x: 0, y: 0, a: 0 };

function countdown(s: GameState, r: NetRound, P: number): void {
  if (shell.screen !== "game") return;
  const key = `${s.code}:${app.roundKey}:${r.view.go}:${r.view.base}`;
  const left = r.view.go - P;
  if (left > 0) {
    const sec = Math.ceil(left / TICK_HZ);
    if (sec !== app.beepSec && sec <= 3) sfx.beep();
    app.beepSec = sec;
    return;
  }
  app.beepSec = 0;
  if (app.goKey !== key) {
    app.goKey = key;
    if (left > -30) {
      sfx.go();
      flash("GO!", "", 900, "go");
    }
  }
  if (P >= r.view.end && app.endKey !== key) {
    app.endKey = key;
    if (P - r.view.end < 60) sfx.end();
  }
}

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
ticker(step, 12);

// ------------------------------------------------------------------ drawing (animation frames: drawing only)

const drawn: DrawKart[] = [];
const poses: Pose[] = Array.from({ length: MAX_KARTS }, () => ({ x: 0, y: 0, a: 0 }));
const churnPoses: Pose[] = [];
const frameIn: DrawFrame = { karts: drawn, churns: [], spills: [], crates: [], focus: -1, intro: 1 };
const dots: MapDot[] = [];

function frame(now: number): void {
  requestAnimationFrame(frame);
  app.lastFrame = now;
  if (shell.screen === "home") {
    attract.frame(now);
    return;
  }
  if (shell.screen !== "game") {
    view.rest();
    return;
  }
  hud(now);
  const covered = !$("results").hidden;
  app.coveredAt = covered ? app.coveredAt || now : 0;
  if (!covered || now - app.coveredAt < SETTLE_MS) draw(now);
  else view.rest();
}
requestAnimationFrame(frame);

function draw(now: number): void {
  const s = shell.state;
  const r = app.round;
  if (!s || !r || !r.started) return;
  const P = present(s) ?? r.coastTick;
  const me = r.mySlot;
  drawn.length = 0;
  dots.length = 0;
  for (let slot = 0; slot < MAX_KARTS; slot++) {
    const mine = slot === me && !!r.mine;
    const tr = mine ? r.mine : r.others[slot];
    if (!tr) continue;
    const pose = mine ? r.myPose(P, app.lead, poses[slot])! : r.otherPose(slot, P, poses[slot])!;
    const ghost = tr.cur.fin > 0;
    drawn.push({ slot, pose, k: tr.cur, color: colorOf(slot), ghost });
    dots.push({ x: pose.x, y: pose.y, color: colorOf(slot), me: mine, ghost });
  }
  frameIn.focus = focusSlot(r);
  // The camera swings round from the front of the grid to behind the float through the countdown.
  frameIn.intro = P >= r.view.go ? 1 : Math.max(0, Math.min(1, P / Math.max(1, r.view.go - 20)));
  while (churnPoses.length < r.churns.length) churnPoses.push({ x: 0, y: 0, a: 0 });
  frameIn.churns = r.churns.map((c, i) => ({ id: c.id, owner: c.owner, pose: r.churnPose(c, P, churnPoses[i]) }));
  frameIn.spills = r.spills;
  frameIn.crates = r.pads;
  view.draw(frameIn, now);
  minimap.draw(dots);
  labels(drawn, frameIn.focus);
}

/** The HUD panels showing now, in the stage's coordinates: a float's tag never draws over one. */
const PANELS = [
  ".clock-chip",
  "#board",
  "#place-panel",
  "#me-panel",
  "#map",
  "#chat-dock",
  "#watching",
  "#keys-hint",
  "#banner",
  "#btn-use",
  ".stick-hint",
];
function panelRects(): DOMRect[] {
  const stage = $("stage").getBoundingClientRect();
  const out: DOMRect[] = [];
  for (const sel of PANELS)
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      if (el.closest("[hidden]")) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      out.push(new DOMRect(r.x - stage.x, r.y - stage.y, r.width, r.height));
    }
  return out;
}

/** Name tags over the other floats near the camera's (and in front of it). */
function labels(karts: DrawKart[], focus: number): void {
  const box = $("labels");
  const seen = new Set<string>();
  const panels = panelRects();
  const f = karts.find((d) => d.slot === focus);
  for (const d of karts) {
    if (d.slot === focus || !f) continue;
    if (Math.hypot(d.pose.x - f.pose.x, d.pose.y - f.pose.y) > TAG_RANGE) continue;
    const p = view.project(d.pose.x, d.pose.y, 62);
    if (!p) continue;
    const id = String(d.slot);
    const name = nameOf(d.slot);
    const gone = away(d.slot);
    // The tag's box, near enough: its name and a dot above the point.
    const w = 30 + (name.length + (gone ? 5 : 0)) * 7.5;
    if (panels.some((r) => p.x + w / 2 > r.left && p.x - w / 2 < r.right && p.y > r.top && p.y - 24 < r.bottom)) continue;
    seen.add(id);
    let el = box.querySelector<HTMLElement>(`[data-slot="${id}"]`);
    if (!el) {
      el = document.createElement("div");
      el.className = "float-tag";
      el.dataset.slot = id;
      box.appendChild(el);
    }
    el.classList.toggle("ghost", d.ghost);
    el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -100%)`;
    setHtml(el, `${dot(d.slot)}${name}${gone ? "<em>away</em>" : ""}`);
  }
  for (const el of [...box.children] as HTMLElement[]) if (!seen.has(el.dataset.slot ?? "")) el.remove();
}

// ------------------------------------------------------------------ the HUD

function show(id: string, on: boolean): HTMLElement {
  const el = $(id);
  if (el.hidden === on) el.hidden = !on;
  return el;
}

/** A timer row in your panel: a label and a bar. */
function timerRow(id: string, on: boolean, label: string, left: number, max: number, color: string): void {
  const el = show(id, on);
  if (!on) return;
  setText(el.querySelector<HTMLElement>(".timer-label")!, `${label} ${(left / TICK_HZ).toFixed(1)} s`);
  el.querySelector<HTMLElement>(".timer-bar i")!.style.width = `${Math.min(100, (100 * left) / max)}%`;
  el.style.setProperty("--item", color);
}

function hud(now: number): void {
  const s = shell.state;
  const r = app.round;
  const playing = s?.phase === "playing";
  const P = present(s);
  const live = !!(playing && r?.started && P !== null);
  const v = r?.view;
  const me = r?.mine?.cur ?? null;
  const all = live && r ? order(r) : [];

  // The race clock (and the finish countdown once someone has finished).
  const clockSub = $("hud-sub");
  if (live && v && P !== null) {
    const at = Math.min(Math.max(P, v.go), v.end);
    setText($("hud-clock"), fmtTime(v.base + at - v.go));
    const someone = all.some((p) => p.k.fin > 0);
    const everyone = all.length > 0 && all.every((p) => p.k.fin > 0);
    let sub = trackById(s!.track).name;
    let low = false;
    if (P < v.go) sub = "Get ready";
    else if (P >= v.end) sub = "Race over";
    else if (someone && !everyone) {
      sub = `Finish in ${Math.max(0, Math.ceil((v.end - P) / TICK_HZ))} s`;
      low = true;
    }
    setText(clockSub, sub);
    clockSub.classList.toggle("low", low);
  } else {
    setText($("hud-clock"), fmtTime(0));
    setText(clockSub, s ? trackById(s.track).name : "");
    clockSub.classList.remove("low");
  }

  // Your place, the lap and your best lap.
  const panel = show("place-panel", live && !!me);
  if (me && panel && v) {
    const place = all.findIndex((p) => p.slot === r!.mySlot) + 1;
    setText($("place-big"), ordinal(app.finished?.place ?? place));
    setText($("place-of"), `of ${all.length}`);
    const laps = v.laps;
    setText($("lap"), me.fin > 0 ? "Finished" : me.lap >= laps ? "Final lap" : `Lap ${Math.max(1, me.lap)}/${laps}`);
    $("lap").classList.toggle("final", me.fin === 0 && me.lap >= laps);
    const best = me.best ? `Best lap ${fmtTime(me.best)}` : "Best lap —";
    const pb = app.pb !== null ? `<span class="pb">PB ${fmtTime(app.pb)}</span>` : "";
    setHtml($("best-lap"), `<span>${best}</span>${pb}`);
    // With the touch controls up, your panel sits just under this one, however tall it is.
    const hudTop = panel.closest<HTMLElement>(".hud")?.offsetTop ?? 0;
    const under = `${hudTop + panel.offsetTop + panel.offsetHeight + 8}px`;
    const stage = $("stage");
    if (stage.style.getPropertyValue("--under-place") !== under) stage.style.setProperty("--under-place", under);
  }

  // The order: place, colour, name, and the gap to the float ahead.
  if (live && r && v && all.length) {
    const room = (slot: number) => v.karts[slot];
    setHtml(
      $("board"),
      all
        .map(({ slot, k }, i) => {
          let gap = "";
          if (k.fin > 0) gap = "finished";
          else if (i > 0) {
            const rk = room(slot);
            const g = rk && app.gaps ? app.gaps.gap(all[i - 1].slot, progress(rk, r.track), v.tick) : null;
            gap = g === null ? "" : `+${g.toFixed(1)}`;
          }
          const tag = away(slot) ? `<em>away</em>` : "";
          const mine = slot === r.mySlot;
          const cls = [mine ? "me" : "", i >= 3 && !mine ? "extra" : ""].join(" ").trim();
          return `<li class="${cls}"><span class="pos">${i + 1}</span>${dot(slot)}<span class="who">${mine ? "You" : nameOf(slot)}${tag}</span><span class="gap${k.fin > 0 ? " done" : ""}">${gap}</span></li>`;
        })
        .join(""),
    );
    show("board", true);
  } else show("board", false);
  show("map", live);

  // What you hold, and the time left on a Gold Top, Bubble Wrap or flashing.
  const mine = show("me-panel", live && !!me && me.fin === 0);
  if (me && mine) {
    const item = me.item;
    const how =
      controls.last === "touch" ? "tap <b>Use</b>" : controls.last === "pad" ? "press <kbd>X</kbd>" : "press <kbd>Space</kbd>";
    setHtml($("held-icon"), item ? ITEM_ICONS[item] : "");
    $("held").classList.toggle("empty", item === ITEM_NONE);
    $("held").style.setProperty("--item", ITEM_COLORS[item]);
    setText($("held-name"), item ? ITEM_NAMES[item] : "Nothing held");
    setHtml($("held-key"), item ? how : "drive through a crate");
    setHtml($("btn-use-icon"), item ? ITEM_ICONS[item] : "");
    $("btn-use").classList.toggle("empty", item === ITEM_NONE);
    timerRow("t-boost", me.boost > 0, "Gold Top", me.boost, BOOST.ticks, ITEM_COLORS[1]);
    timerRow("t-shield", me.shield > 0, "Bubble Wrap", me.shield, SHIELD.ticks, ITEM_COLORS[4]);
    const flashing = me.safe > 0 && me.spun === 0;
    timerRow("t-safe", flashing, "Flashing: can't be hit", me.safe, HIT.safe, "#ffffff");
  }

  // The banner: the countdown, a moment, spun out, the wrong way.
  let big = "";
  let small = "";
  let kind = "";
  const fl = app.flash && performance.now() < app.flash.until ? app.flash : null;
  if (live && v && P !== null) {
    if (P < v.go) {
      big = String(Math.max(1, Math.ceil((v.go - P) / TICK_HZ)));
      const back = all.some((p) => p.k.lap > 0) || v.base > 0;
      small = !me ? "Watching: the camera follows the leader" : back ? "Going on where you left off" : "Get ready";
      kind = "count";
    } else if (P >= v.end && fl?.kind !== "finish") {
      big = "Race over";
      kind = "over";
    } else if (fl?.kind === "finish") {
      [big, small, kind] = [esc(fl.big), fl.small, fl.kind];
    } else if (me && me.spun > 0 && me.fin === 0) {
      [big, small, kind] = ["Spun out!", hitText(), "spun"];
    } else if (me && app.wrongSince && performance.now() - app.wrongSince > WRONG_WAY_MS) {
      [big, small, kind] = ["Wrong way", "Turn round", "wrong"];
    } else if (fl) {
      [big, small, kind] = [esc(fl.big), fl.small, fl.kind];
    }
  }
  const banner = show("banner", !!big);
  if (big) {
    setHtml($("banner-big"), big);
    setHtml($("banner-small"), small);
    banner.dataset.kind = kind;
  }

  // Watching: why, and when you'll race.
  const watching = live && (!me || (me.fin > 0 && fl?.kind !== "finish"));
  show("watching", watching);
  if (watching) {
    let text: string;
    if (me && app.finished)
      text = `You finished ${ordinal(app.finished.place)} in ${fmtTime(app.finished.time)}. Watching the rest come home.`;
    else if (me) text = "You've finished. Watching the rest come home.";
    else if (shell.mine?.spectator) text = "You're watching: you came in after the race started. You'll race in the next one.";
    else text = "You're watching this race: every float is taken. You'll race in the next one.";
    setText($("watching"), text);
  }

  // Keys hint and touch controls.
  const touch = controls.touched;
  show("keys-hint", !touch && controls.last === "keys" && !!me && me.fin === 0 && live && !!v && P! < v.go + HINT_TICKS);
  show("touch", touch && live && !!me && me.fin === 0 && !!v && P! < v.end);
  $("stage").classList.toggle("touching", touch);
}

// ------------------------------------------------------------------ after the race

function results(s: GameState): void {
  const done = s.phase === "results" && !!s.results && shell.screen === "game";
  show("results", done);
  if (!done || !s.results) return;
  const res = s.results;
  const host = shell.canHost(s);
  const track = trackById(res.track);
  setText($("results-title"), res.solo ? "Your race" : `Race ${res.round}: results`);
  const me = res.rows.find((x) => x.id === shell.me);
  const top = res.rows[0];
  let line = "";
  if (res.solo) {
    if (me?.finished && me.time !== null)
      line =
        res.rows.length === 1
          ? `Your time: <b>${fmtTime(me.time)}</b>.`
          : `You finished <b>${ordinal(me.place)}</b> of ${res.rows.length} in <b>${fmtTime(me.time)}</b>.${me.place === 1 ? " First home!" : ""}`;
    else if (me) line = `You didn't finish: ${me.laps} of ${res.laps} laps done.`;
  } else if (!top?.finished || top.time === null) line = "Nobody finished.";
  else if (res.winnerId === null) line = `A dead heat at the top, in <b>${fmtTime(top.time)}</b>!`;
  else if (res.winnerId === shell.me) line = `You win, in <b>${fmtTime(top.time)}</b>!`;
  else line = `${esc(top.name)} wins, in <b>${fmtTime(top.time)}</b>.`;
  setHtml($("results-line"), line);

  // The track, and your best lap on it (kept in this browser).
  let best = `${esc(track.name)} · ${res.laps} laps`;
  if (me?.best) {
    const pb = personalBest(pbKey(res.track), `${s.code}:${res.round}`, -me.best);
    const fresh = pb.fresh && -pb.best === me.best;
    app.pb = -pb.best;
    best +=
      fresh && pb.prev !== null
        ? ` · <b>New best lap!</b> ${fmtTime(me.best)} (was ${fmtTime(-pb.prev)})`
        : fresh
          ? ` · Your best lap: <b>${fmtTime(me.best)}</b>`
          : ` · Best lap ${fmtTime(me.best)} (your best here: ${fmtTime(-pb.best)})`;
  }
  setHtml($("results-best"), best);

  const wins = (x: ResultRow) => (x.filler ? "—" : String(shell.player(x.id)?.wins ?? 0));
  const time = (x: ResultRow) => {
    if (!x.finished || x.time === null) return `<span class="dnf">not finished</span> <small>${x.laps}/${res.laps} laps</small>`;
    if (x === top || top.time === null) return fmtTime(x.time);
    return `+${fmtGap(x.time - top.time)}`;
  };
  setHtml(
    $("results-rows"),
    res.rows
      .map(
        (x) =>
          `<tr class="${x.id === shell.me ? "me" : ""}"><td class="place">${ordinal(x.place)}</td><td class="who"><i style="background:${x.color}"></i>${esc(x.name)}${x.cpu ? ` <span class="cpu">CPU</span>` : ""}</td><td class="time">${time(x)}</td><td>${x.best ? fmtTime(x.best) : "—"}</td><td>${wins(x)}</td></tr>`,
      )
      .join(""),
  );
  $("results-again").hidden = !host;
  $("results-lobby").hidden = !host;
  const hostName = shell.player(s.hostId)?.name ?? "the host";
  setText($("results-wait"), host ? "" : `Waiting for ${hostName} to start the next race…`);
}

// ------------------------------------------------------------------ the page

$("screen-game").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (b) b.blur();
});
$("chat-dock").addEventListener("keydown", (e) => {
  if (e.key === "Escape") (e.target as HTMLElement).blur();
});
// The chat is closed until you open it; the button is marked when someone says something new.
const chatToggle = $("chat-toggle");
let chatSeen = 0;
function newestChat(): number {
  const mine = shell.mine?.name;
  for (let i = shell.log.length - 1; i >= 0; i--) {
    const e = shell.log[i];
    if (e.kind === "chat" && e.from !== mine) return e.at;
  }
  return 0;
}
function chatOpen(): boolean {
  return $("chat-dock").classList.contains("open");
}
function markChat(): void {
  const fresh = !chatOpen() && newestChat() > chatSeen;
  if (chatToggle.classList.contains("unread") === fresh) return;
  chatToggle.classList.toggle("unread", fresh);
  chatToggle.setAttribute("aria-label", fresh ? "Chat: something new" : "Chat");
}
function setChat(open: boolean): void {
  $("chat-dock").classList.toggle("open", open);
  chatToggle.setAttribute("aria-expanded", String(open));
  if (open) {
    chatSeen = newestChat();
    const log = $("chat-dock").querySelector<HTMLElement>(".log");
    if (log) log.scrollTop = log.scrollHeight;
  }
  markChat();
}
setChat(false);
chatToggle.addEventListener("click", () => setChat(!chatOpen()));
// Chat said while you were away (in the welcome's log) isn't news.
const chatTick = () => {
  if (chatOpen()) chatSeen = newestChat();
  markChat();
};
setInterval(chatTick, 250);
addEventListener("resize", () => view.resize());

if (local) local.begin(shell, onFrame);
else shell.start();

// A dev aid: the race on this screen, a way to hold keys from a script (`__mr.hold(bits)`), and the frame time.
(globalThis as { __mr?: unknown }).__mr = {
  app,
  shell,
  view,
  controls,
  local,
  hold: (bits: number) => controls.hold(bits),
  perf: () => ({ frameMs: +view.frameTime.toFixed(2), pixelRatio: view.pixelRatio, ...view.info }),
  /** Draws one frame now (for scripts, when the page gets no animation frames). */
  frame: () => {
    const now = performance.now();
    step();
    hud(now);
    draw(now);
  },
  size: (w: number | null, h = 0) => view.setFixedSize(w ? { w, h } : null),
  snapshot: () => view.snapshot(),
};
