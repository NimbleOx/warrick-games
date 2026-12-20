/**
 * Slippery Slope's screen: the kit's shell around a 3D mountain (`view.ts`), the HUD, the run's
 * strip, the touch controls, sounds, and the timing that keeps it honest. The race (`predict.ts`)
 * is brought up to the room's clock on a timer, not on animation frames (a hidden tab gets none),
 * and sends your inputs from there; the render loop only draws and updates the HUD.
 */

import { $, esc, personalBest, setHtml, setText, store } from "@warrick/kit/client/dom";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { KMH_PER_UNIT, MAX_SLEDS, PLAYER_COLORS, TICK_HZ } from "../shared/constants";
import { COURSES, courseById, iceAt, inPowder, type Course, type Difficulty } from "../shared/courses";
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
  CAUSE_LANDING,
  CAUSE_NAMES,
  EV_BANK,
  EV_BUMP,
  EV_FINISH,
  EV_GATE,
  EV_LAND,
  EV_TAKEOFF,
  EV_WIPEOUT,
  IN_BRAKE,
  IN_TUCK,
  LAND_SIDEWAYS,
  LAND_STRAIGHT,
  PADDLE,
  TAKEOFF_KICKER,
  WIPE,
  facingCourse,
  isFlying,
  overLog,
  progress,
  speedOf,
  steerOf,
  type SimEvent,
  type Sled,
} from "../shared/sim";
import { Attract } from "./attract";
import { Controls } from "./controls";
import { Gaps } from "./gaps";
import { LocalGame } from "./local";
import { NetRound, restarted, type Pose } from "./predict";
import { Ride, sfx, type Surface } from "./sfx";
import { Strip, type StripDot } from "./strip";
import { View, type DrawFrame, type DrawSled } from "./view";

// ------------------------------------------------------------------ app state

/** Your sled runs this far ahead of the room, on top of half the round trip (ms). */
const LEAD_MARGIN_MS = 35;
/** How long the mountain keeps drawing under the results before it rests (ms). */
const SETTLE_MS = 700;
/** Name tags show over sleds this near the camera's sled (units). */
const TAG_RANGE = 900;
/** "Wrong way" shows after this long facing up the run while moving (ms). */
const WRONG_WAY_MS = 1000;
/** The keys hint shows for this long after GO (ticks). */
const HINT_TICKS = 7 * TICK_HZ;
/** A flight this long or more off a kicker shows its air time in the banner as it goes (ticks). */
const AIR_BANNER_TICKS = 18;

const app = {
  round: null as NetRound | null,
  /** Which race `round` is for (the state's round number and course). */
  roundKey: "",
  /** A frame that came before the state saying which race it's for (the welcome's snap). */
  pending: null as Frame | null,
  gaps: null as Gaps | null,
  /** Your sled's lead on the room (ticks), eased. */
  lead: 6,
  /** Your last wipeout: what on, and when (performance.now), so the room's word on it isn't heard twice. */
  wipe: { cause: 0, at: 0 },
  /** You're in the air off a kicker (not a hop): its air time shows. */
  kicked: false,
  /** The longest you've had the burst this time (ticks), for its bar. */
  boostMax: 1,
  /** Your place and time when you finished. */
  finished: null as { place: number; time: number } | null,
  /** Your best time on this race's course (ticks), from this browser. */
  pb: null as number | null,
  /** A moment in the banner until a time. */
  flash: null as { big: string; small: string; until: number; kind: string } | null,
  /** Since when you've been riding the wrong way (performance.now), 0: you aren't. */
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
const DIFFICULTY: Record<Difficulty, string> = { green: "Green run", blue: "Blue run", black: "Black run" };

const COURSE_LINE =
  "Down the mountain from the start gate to the finish line: the groomed piste is fast, the powder either side is slow, and the snow banks bounce you back. Hit a tree, rock or log and you wipe out.";
const AIR_LINE =
  "Hop over logs (and, well timed, rocks). Ride the kickers and land straight for a burst of speed; land sideways and you wipe out. Speed gates give a burst; blue ice is fast but you can't turn on it.";
const CONTROLS_LINE =
  "← → or A D steer, ↑ or W tucks (faster, but turns less), ↓ or S brakes (brake while turning to slide), Space hops. On a phone: the stick on the left steers, push it up to tuck, pull it down to brake, and tap Hop.";

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "slippery-slope",
  title: "Slippery Slope",
  prefix: "sl",
  logo: "SLIPPERY<br />SLOPE",
  tagline: "A downhill sled race from the top of the mountain to the bottom, for 1 to 8.<br />No accounts — just share a code.",
  placeholder: "Rider",
  footer: "First sled over the finish line wins.",
  playersLabel: "Riders",
  rules: [
    "Race your sled down the mountain: first over the line wins. Once someone finishes, the rest have 30 seconds.",
    COURSE_LINE,
    AIR_LINE,
    CONTROLS_LINE,
  ],
  soloRules: [
    "You against CPU sleds (Fill with CPUs and CPU level say how many and how good), or with Fill off, you against the clock.",
    COURSE_LINE,
    AIR_LINE,
    CONTROLS_LINE,
    "Your best time on each course is kept in this browser.",
  ],
  minPlayers: 1,
  soloLabel: "Race solo",
  colors: PLAYER_COLORS,
  settings: {
    course: {
      label: "Course",
      fmt: (v: string) => {
        const c = courseById(v);
        return `${c.name} · ${DIFFICULTY[c.difficulty]}`;
      },
    },
    fill: { label: "Fill with CPUs", fmt: (v: number) => (v ? `${v} sleds` : "Off") },
    cpuLevel: { label: "CPU level", fmt: (v: string) => LEVELS[v] ?? v },
  },
  choices: SETTING_CHOICES,
  playerTags: (p) => (p.wins ? `<span class="tag">${p.wins} win${p.wins > 1 ? "s" : ""}</span>` : ""),
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s) => (s.phase === "playing" && mySlot() >= 0 ? "Leave this race? Your sled comes out of it." : null),
  isLive: (s) => s.phase === "playing",
});

const view = new View();
const attract = new Attract(view);
const ride = new Ride();
const strip = new Strip($("strip"));
const controls = new Controls(
  () => shell.screen === "game" && !!app.round?.mine,
  () => step(),
  { zone: $("stick-zone"), stick: $("stick"), knob: $("stick-knob"), hop: $("btn-hop") },
);
/** `?local`: a race in this page against CPUs, no server (`&delay=75` adds that much each way). */
const local = import.meta.env.DEV && new URLSearchParams(location.search).has("local") ? new LocalGame() : null;

// ------------------------------------------------------------------ who's who

/** The player in each slot this race. */
let bySlot: (PlayerState | null)[] = Array<PlayerState | null>(MAX_SLEDS).fill(null);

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

/** A race time, m:ss.cc. */
function fmtTime(ticks: number): string {
  const cs = Math.floor((Math.max(0, ticks) * 100) / TICK_HZ);
  const m = Math.floor(cs / 6000);
  return `${m}:${pad2(Math.floor(cs / 100) % 60)}.${pad2(cs % 100)}`;
}

/** A gap: s.cc under a minute, m:ss.cc past it. */
function fmtGap(ticks: number): string {
  return ticks < 60 * TICK_HZ ? ((Math.max(0, ticks) * 100) / TICK_HZ / 100).toFixed(2) : fmtTime(ticks);
}

const secsText = (ticks: number) => `${(Math.max(0, ticks) / TICK_HZ).toFixed(1)} s`;
const kmh = (unitsPerSec: number) => Math.round(Math.abs(unitsPerSec) * KMH_PER_UNIT);

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

/** Personal bests are kept as the kit keeps scores (higher is better): minus the run's ticks. */
const pbKey = (course: string) => `best.${course}`;
function readPb(course: string): number | null {
  try {
    const saved = JSON.parse(store(pbKey(course)) ?? "null") as { best?: number } | null;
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
    if (app.round) view.setCourse(app.round.course);
    view.snap();
    view.rest();
    const active = document.activeElement;
    if (active instanceof HTMLElement && !$("screen-game").contains(active)) active.blur();
  } else ride.stop();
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
  bySlot = Array<PlayerState | null>(MAX_SLEDS).fill(null);
  for (const p of s.players) if (p.slot >= 0 && p.slot < MAX_SLEDS) bySlot[p.slot] = p;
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
  if (prev?.phase === "playing" && s.phase === "results") ride.stop();
  courseBlurb(s);
  results(s);
}

/** Under the lobby's settings: the course picked, how hard it is, and what it's like. */
function courseBlurb(s: GameState): void {
  const settings = document.getElementById("lobby-settings");
  if (!settings) return;
  let el = document.getElementById("course-blurb");
  if (!el) {
    el = document.createElement("p");
    el.id = "course-blurb";
    el.className = "course-blurb";
    settings.insertAdjacentElement("afterend", el);
  }
  const c = courseById(s.settings.course);
  const pb = readPb(c.id);
  setHtml(
    el,
    `<span class="diff diff-${c.difficulty}" aria-hidden="true"></span><b>${esc(c.name)}</b> <span class="muted">${DIFFICULTY[c.difficulty]}</span><br />${esc(c.blurb)}${pb !== null ? `<br /><span class="muted">Your best here: ${fmtTime(pb)}</span>` : ""}`,
  );
}

/** The race for this state: a new one when the round (or its course) changes. */
function ensureRound(s: GameState): NetRound {
  const key = `${s.round}:${s.course}`;
  if (!app.round || app.roundKey !== key) {
    const course = courseById(s.course);
    newRound(course);
    app.roundKey = key;
    app.wipe = { cause: 0, at: 0 };
    app.kicked = false;
    app.finished = null;
    app.flash = null;
    app.wrongSince = 0;
    app.pb = readPb(course.id);
    view.setCourse(course);
    strip.setCourse(course);
  }
  return app.round!;
}

/** A fresh race view: a new race, or the same one recovered after a restart (its ticks start again). */
function newRound(course: Course): void {
  app.round = new NetRound(course);
  app.gaps = new Gaps();
  app.kicked = false;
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
    newRound(r.course);
    r = app.round!;
  }
  if (!r.frame(f, mySlot())) return;
  app.frameAt = performance.now();
  app.gaps?.record(f.k, r.view.sleds);
  view.events(f.e, colorOf);
  onEvents(f.e, r);
}

// ------------------------------------------------------------------ what happened

/** The camera's sled now. */
function focusSled(r: NetRound): Sled | null {
  const slot = focusSlot(r);
  if (slot < 0) return null;
  return slot === r.mySlot && r.mine ? r.mine.cur : (r.others[slot]?.cur ?? null);
}

/** How near a point is to the camera's sled (1 on top of it, 0 far off). */
function nearness(x: number, y: number): number {
  const r = app.round;
  const s = r ? focusSled(r) : null;
  if (!s) return 0.3;
  return Math.max(0, Math.min(1, 1 - Math.hypot(x - s.x, y - s.y) / 1500));
}

/** The room's events: other sleds' sounds, and your own wipeouts and finish as the room has them. */
function onEvents(events: SimEvent[], r: NetRound): void {
  const me = mySlot();
  for (const e of events) {
    switch (e[0]) {
      case EV_BUMP:
        if (e[1] !== me && e[2] !== me) sfx.bump(Math.min(1, e[3] / 500), nearness(e[4], e[5]) * 0.7);
        break;
      case EV_BANK:
        if (e[1] !== me) sfx.bank(Math.min(1, e[2] / 400), nearness(e[3], e[4]) * 0.5);
        break;
      case EV_WIPEOUT:
        if (e[1] === me) wipedOut(e[2]);
        else sfx.wipeoutNear(nearness(e[3], e[4]));
        break;
      case EV_FINISH: {
        const [, slot, place, time] = e;
        if (slot === me) {
          app.finished = { place, time };
          sfx.finish(place === 1);
          const pb = app.pb !== null && time < app.pb ? " · a new best here!" : "";
          flash(`${ordinal(place)}!`, `Your time: ${fmtTime(time)}${pb}`, 3800, "finish");
        } else if (place === 1 && r.mine && r.mine.cur.fin === 0) {
          sfx.warn();
          flash("30 seconds!", `${nameOf(slot)} has finished: get down in time`, 2400, "warn");
        }
        break;
      }
    }
  }
}

/** You wiped out (on `cause`): once, from whichever tells first (your own step or the room). */
function wipedOut(cause: number): void {
  const now = performance.now();
  if (now - app.wipe.at < ((WIPE.spun + WIPE.safe) * 1000) / TICK_HZ) {
    app.wipe.cause = cause;
    return;
  }
  app.wipe = { cause, at: now };
  app.kicked = false;
  sfx.wipeout();
}

/** Your own sled's sounds and moments, from the steps taken here (so they come at once). */
function ownEvents(r: NetRound): void {
  const me = r.mine?.cur;
  for (const e of r.ownEvents) {
    switch (e[0]) {
      case EV_TAKEOFF:
        if (e[2] === TAKEOFF_KICKER) {
          app.kicked = true;
          sfx.kicker(me ? Math.min(1, speedOf(me) / 900) : 0.5);
        } else sfx.hop();
        break;
      case EV_LAND: {
        const [, , air, how, burst] = e;
        const kicked = app.kicked;
        app.kicked = false;
        if (how === LAND_SIDEWAYS) break; // The wipeout says it.
        sfx.land(air / TICK_HZ, how === LAND_STRAIGHT);
        if (how === LAND_STRAIGHT) {
          app.boostMax = Math.max(1, burst);
          flash("Clean landing!", `${secsText(air)} of air · a ${secsText(burst)} burst`, 1600, "land");
        } else if (kicked && air >= AIR_BANNER_TICKS)
          flash(`${secsText(air)} of air`, "Land pointing the way you're going for a burst", 1600, "air");
        break;
      }
      case EV_WIPEOUT:
        wipedOut(e[2]);
        break;
      case EV_GATE:
        app.boostMax = Math.max(1, me?.boost ?? 1);
        sfx.gate();
        flash("Speed gate!", "", 900, "gate");
        break;
      case EV_BANK:
        sfx.bank(Math.min(1, e[2] / 400), 1);
        break;
      case EV_BUMP:
        sfx.bump(Math.min(1, e[3] / 500), 1);
        break;
    }
  }
  r.ownEvents.length = 0;
}

function flash(big: string, small: string, ms: number, kind: string): void {
  app.flash = { big, small, until: performance.now() + ms, kind };
}

/** What you wiped out on, in words. */
function wipeText(): string {
  const c = app.wipe.cause;
  if (c === CAUSE_LANDING) return "You landed sideways";
  return c ? `You hit ${CAUSE_NAMES[c]}` : "";
}

// ------------------------------------------------------------------ who's where

interface Placed {
  slot: number;
  s: Sled;
}
const placed: Placed[] = [];

/** Every sled as shown (yours predicted), best placed first. */
function order(r: NetRound): Placed[] {
  placed.length = 0;
  for (let slot = 0; slot < MAX_SLEDS; slot++) {
    const s = slot === r.mySlot && r.mine ? r.mine.cur : r.others[slot]?.cur;
    if (s) placed.push({ slot, s });
  }
  return placed.sort((a, b) => progress(b.s) - progress(a.s) || a.slot - b.slot);
}

/** The sled the camera follows: yours, or the leader's while you watch (no sled, or yours has finished and stopped). */
function focusSlot(r: NetRound): number {
  const me = r.mine?.cur;
  if (me && (me.fin === 0 || speedOf(me) > 5)) return r.mySlot;
  const all = order(r);
  return (all.find((p) => p.s.fin === 0) ?? all[0])?.slot ?? -1;
}

/** What the runners are on. */
function surfaceOf(s: Sled, c: Course): Surface {
  if (isFlying(s)) return "air";
  if (iceAt(c, s.along, s.d) >= 0) return "ice";
  return inPowder(c, s.d) ? "powder" : "piste";
}

// ------------------------------------------------------------------ stepping (timers, not animation frames)

/** Brings the race up to the room's clock and sends your inputs. Runs on a timer, so a hidden tab keeps up. */
function step(): void {
  local?.pump();
  const s = shell.state;
  const r = app.round;
  const P = present(s);
  if (!s || !r || !r.started || s.phase !== "playing" || P === null) {
    ride.stop();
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

  // Facing up the run while moving, for a while: "Wrong way".
  const wrong = racing && speedOf(me!) > 60 && facingCourse(me!, r.course) < -0.2;
  if (!wrong) app.wrongSince = 0;
  else if (!app.wrongSince) app.wrongSince = performance.now();

  // The wind and the runners.
  const onScreen = shell.screen === "game" && !!me && P >= r.view.go && P < r.view.end;
  if (me) {
    const v = speedOf(me);
    const braking = (me.last & IN_BRAKE) !== 0 && v > 60;
    const carve = Math.min(1, Math.abs(steerOf(me.last)) * Math.min(1, v / 400) + (braking ? 0.7 : 0) + (me.slip > 0 ? 0.5 : 0));
    ride.set(v, carve, surfaceOf(me, r.course), onScreen);
  } else ride.set(0, 0, "air", false);
}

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

const drawn: DrawSled[] = [];
const poses: Pose[] = Array.from({ length: MAX_SLEDS }, () => ({ x: 0, y: 0, a: 0, z: 0 }));
const frameIn: DrawFrame = { sleds: drawn, focus: -1, intro: 1 };
const dots: StripDot[] = [];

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
  for (let slot = 0; slot < MAX_SLEDS; slot++) {
    const mine = slot === me && !!r.mine;
    const tr = mine ? r.mine : r.others[slot];
    if (!tr) continue;
    const pose = mine ? r.myPose(P, app.lead, poses[slot])! : r.otherPose(slot, P, poses[slot])!;
    const ghost = tr.cur.fin > 0;
    drawn.push({ slot, pose, s: tr.cur, color: colorOf(slot), ghost });
    dots.push({ slot, along: tr.cur.along, color: colorOf(slot), me: mine, ghost });
  }
  frameIn.focus = focusSlot(r);
  // The camera swings round from in front of the gate to behind the sled through the countdown.
  frameIn.intro = P >= r.view.go ? 1 : Math.max(0, Math.min(1, P / Math.max(1, r.view.go - 20)));
  view.draw(frameIn, now);
  strip.draw(dots);
  labels(drawn, frameIn.focus);
}

/** The HUD panels showing now, in the stage's coordinates: a sled's tag never draws over one. */
const PANELS = [
  ".clock-chip",
  "#board",
  "#place-panel",
  "#me-panel",
  "#strip",
  "#chat-dock",
  "#watching",
  "#keys-hint",
  "#banner",
  "#btn-hop",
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

/** Name tags over the other sleds near the camera's (and in front of it). */
function labels(sleds: DrawSled[], focus: number): void {
  const box = $("labels");
  const seen = new Set<string>();
  const panels = panelRects();
  const f = sleds.find((d) => d.slot === focus);
  if (!f) return clearTags(box, seen);
  const tags: { x: number; y: number; w: number }[] = [];
  const near = sleds
    .filter((d) => d.slot !== focus)
    .map((d) => ({ d, far: Math.hypot(d.pose.x - f.pose.x, d.pose.y - f.pose.y) }))
    .filter((n) => n.far <= TAG_RANGE)
    .sort((a, b) => a.far - b.far);
  for (const { d } of near) {
    const p = view.project(d.pose.x, d.pose.y, 55 + d.pose.z);
    if (!p) continue;
    const id = String(d.slot);
    const name = nameOf(d.slot);
    const gone = away(d.slot);
    // The tag's box, near enough: its name and a dot above the point.
    const w = 30 + (name.length + (gone ? 5 : 0)) * 7.5;
    if (panels.some((r) => p.x + w / 2 > r.left && p.x - w / 2 < r.right && p.y > r.top && p.y - 24 < r.bottom)) continue;
    // Nor over another tag: the nearer sled's (drawn first) wins.
    if (tags.some((t) => Math.abs(t.x - p.x) < (t.w + w) / 2 && Math.abs(t.y - p.y) < 20)) continue;
    tags.push({ x: p.x, y: p.y, w });
    seen.add(id);
    let el = box.querySelector<HTMLElement>(`[data-slot="${id}"]`);
    if (!el) {
      el = document.createElement("div");
      el.className = "sled-tag";
      el.dataset.slot = id;
      box.appendChild(el);
    }
    el.classList.toggle("ghost", d.ghost);
    el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -100%)`;
    setHtml(el, `${dot(d.slot)}${name}${gone ? "<em>away</em>" : ""}`);
  }
  clearTags(box, seen);
}

/** Take away the tags not drawn this frame. */
function clearTags(box: HTMLElement, seen: Set<string>): void {
  for (const el of [...box.children] as HTMLElement[]) if (!seen.has(el.dataset.slot ?? "")) el.remove();
}

// ------------------------------------------------------------------ the HUD

function show(id: string, on: boolean): HTMLElement {
  const el = $(id);
  if (el.hidden === on) el.hidden = !on;
  return el;
}

/** A timer row in your panel: a label and a bar. */
function timerRow(id: string, on: boolean, label: string, left: number, max: number): void {
  const el = show(id, on);
  if (!on) return;
  setText(el.querySelector<HTMLElement>(".timer-label")!, `${label} ${secsText(left)}`);
  const w = `${Math.min(100, (100 * left) / Math.max(1, max)).toFixed(1)}%`;
  const bar = el.querySelector<HTMLElement>(".timer-bar i")!;
  if (bar.style.width !== w) bar.style.width = w;
}

/** What your sled is doing, in a few words: the limits you're under first. */
function rideText(me: Sled, c: Course): { text: string; kind: string } {
  if (me.spun > 0) return { text: "Tumbling: no control", kind: "out" };
  if (isFlying(me)) return { text: `In the air ${secsText(me.air)} · can't hop or steer much`, kind: "air" };
  const v = speedOf(me);
  const parts: string[] = [];
  let kind = "";
  if (iceAt(c, me.along, me.d) >= 0) {
    parts.push("On ice: hardly any grip");
    kind = "ice";
  } else if (inPowder(c, me.d)) {
    parts.push("In powder: slow");
    kind = "powder";
  }
  if (overLog(me, c)) {
    parts.push("Over a log: slow");
    kind = kind || "powder";
  }
  if (me.last & IN_BRAKE) parts.push("Braking");
  else if (me.last & IN_TUCK) parts.push(v < PADDLE.top ? "Paddling" : "Tucked");
  if (me.tow > 0.3) parts.push("In a tow");
  return { text: parts.join(" · "), kind };
}

function hud(now: number): void {
  void now;
  const s = shell.state;
  const r = app.round;
  const playing = s?.phase === "playing";
  const P = present(s);
  const live = !!(playing && r?.started && P !== null);
  const v = r?.view;
  const me = r?.mine?.cur ?? null;
  const all = live && r ? order(r) : [];
  const course = r?.course ?? (s ? courseById(s.course) : COURSES[0]);

  // The race clock (and the finish countdown once someone has finished).
  const clockSub = $("hud-sub");
  if (live && v && P !== null) {
    const at = Math.min(Math.max(P, v.go), v.end);
    setText($("hud-clock"), fmtTime(v.base + at - v.go));
    const someone = all.some((p) => p.s.fin > 0);
    const everyone = all.length > 0 && all.every((p) => p.s.fin > 0);
    let sub = course.name;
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
    setText(clockSub, s ? course.name : "");
    clockSub.classList.remove("low");
  }

  // Your place and your best time on this course.
  const panel = show("place-panel", live && !!me);
  if (me && panel && r) {
    const place = all.findIndex((p) => p.slot === r.mySlot) + 1;
    setText($("place-big"), ordinal(app.finished?.place ?? place));
    setText($("place-of"), `of ${all.length}`);
    setHtml($("best"), app.pb !== null ? `Best here <b>${fmtTime(app.pb)}</b>` : "No best time here yet");
    // With the touch controls up, your panel sits just under this one, however tall it is.
    const hudTop = panel.closest<HTMLElement>(".hud")?.offsetTop ?? 0;
    const under = `${hudTop + panel.offsetTop + panel.offsetHeight + 8}px`;
    const stage = $("stage");
    if (stage.style.getPropertyValue("--under-place") !== under) stage.style.setProperty("--under-place", under);
  }

  // The order: place, colour, name, and the time gap to the sled ahead (or its time, finished).
  if (live && r && v && all.length) {
    setHtml(
      $("board"),
      all
        .map(({ slot, s: k }, i) => {
          let gap = "";
          if (k.fin > 0) gap = fmtTime(k.fin);
          else if (i > 0 && P! >= v.go) {
            const rk = v.sleds[slot];
            const g = rk && app.gaps ? app.gaps.gap(all[i - 1].slot, rk.along, v.tick) : null;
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
  show("strip", live);

  // Your speed, what you're doing, and the time left on a burst or the flashing.
  const mine = show("me-panel", live && !!me && me.fin === 0);
  if (me && mine && r) {
    setText($("speed"), String(kmh(speedOf(me))));
    const { text, kind } = rideText(me, r.course);
    const rideEl = $("ride");
    setText(rideEl, text);
    if (rideEl.dataset.kind !== kind) rideEl.dataset.kind = kind;
    if (me.boost > app.boostMax) app.boostMax = me.boost;
    timerRow("t-boost", me.boost > 0, "Speed burst", me.boost, app.boostMax);
    if (me.boost === 0) app.boostMax = 1;
    const flashing = me.safe > 0 && me.spun === 0;
    timerRow("t-safe", flashing, "Flashing: can't wipe out", me.safe, WIPE.safe);
  }

  // The banner: the countdown, a moment, wiped out, the wrong way, the air.
  let big = "";
  let small = "";
  let kind = "";
  const fl = app.flash && performance.now() < app.flash.until ? app.flash : null;
  if (live && v && P !== null) {
    if (P < v.go) {
      big = String(Math.max(1, Math.ceil((v.go - P) / TICK_HZ)));
      small = !me ? "Watching: the camera follows the leader" : v.base > 0 ? "Going on from where you were" : "Get ready";
      kind = "count";
    } else if (P >= v.end && fl?.kind !== "finish") {
      big = "Race over";
      kind = "over";
    } else if (fl?.kind === "finish") {
      [big, small, kind] = [esc(fl.big), fl.small, fl.kind];
    } else if (me && me.spun > 0 && me.fin === 0) {
      [big, small, kind] = ["Wipeout!", wipeText(), "wipe"];
    } else if (me && app.wrongSince && performance.now() - app.wrongSince > WRONG_WAY_MS) {
      [big, small, kind] = ["Wrong way", "Turn round: the finish is downhill", "wrong"];
    } else if (me && app.kicked && isFlying(me) && me.air >= AIR_BANNER_TICKS) {
      [big, small, kind] = [secsText(me.air), "Line it up: land straight for a burst", "air"];
    } else if (fl) {
      [big, small, kind] = [esc(fl.big), fl.small, fl.kind];
    }
  }
  const banner = show("banner", !!big);
  if (big) {
    setHtml($("banner-big"), big);
    setHtml($("banner-small"), small);
    if (banner.dataset.kind !== kind) banner.dataset.kind = kind;
  }

  // Watching: why, and when you'll race.
  const watching = live && (!me || (me.fin > 0 && fl?.kind !== "finish"));
  show("watching", watching);
  if (watching) {
    let text: string;
    if (me && app.finished)
      text = `You finished ${ordinal(app.finished.place)} in ${fmtTime(app.finished.time)}. Watching the rest come down.`;
    else if (me) text = "You've finished. Watching the rest come down.";
    else if (shell.mine?.spectator) text = "You're watching: you came in after the race started. You'll race in the next one.";
    else text = "You're watching this race: every sled is taken. You'll race in the next one.";
    setText($("watching"), text);
  }

  // Keys hint and touch controls.
  const touch = controls.touched;
  show("keys-hint", !touch && controls.last === "keys" && !!me && me.fin === 0 && live && !!v && P! < v.go + HINT_TICKS);
  show("touch", touch && live && !!me && me.fin === 0 && !!v && P! < v.end);
  $("stage").classList.toggle("touching", touch);
  // The Hop button says when it can't hop: in the air or tumbling.
  const hop = $("btn-hop");
  const noHop = !!me && (isFlying(me) || me.spun > 0);
  if (hop.classList.contains("off") !== noHop) hop.classList.toggle("off", noHop);
}

// ------------------------------------------------------------------ after the race

function results(s: GameState): void {
  const done = s.phase === "results" && !!s.results && shell.screen === "game";
  show("results", done);
  if (!done || !s.results) return;
  const res = s.results;
  const host = shell.canHost(s);
  const course = courseById(res.course);
  setText($("results-title"), res.solo ? "Your run" : `Race ${res.round}: results`);
  const me = res.rows.find((x) => x.id === shell.me);
  const top = res.rows[0];
  const pct = (x: ResultRow) => `${Math.floor(x.down * 100)}%`;
  let line = "";
  if (res.solo) {
    if (me?.finished && me.time !== null)
      line =
        res.rows.length === 1
          ? `Your time: <b>${fmtTime(me.time)}</b>.`
          : `You finished <b>${ordinal(me.place)}</b> of ${res.rows.length} in <b>${fmtTime(me.time)}</b>.${me.place === 1 ? " First down!" : ""}`;
    else if (me) line = `You didn't finish: ${pct(me)} of the way down.`;
  } else if (!top?.finished || top.time === null) line = "Nobody finished.";
  else if (res.winnerId === null) line = `A dead heat at the line, in <b>${fmtTime(top.time)}</b>!`;
  else if (res.winnerId === shell.me) line = `You win, in <b>${fmtTime(top.time)}</b>!`;
  else line = `${esc(top.name)} wins, in <b>${fmtTime(top.time)}</b>.`;
  setHtml($("results-line"), line);

  // The course, and your best time on it (kept in this browser).
  let best = `${esc(course.name)} · ${DIFFICULTY[course.difficulty]}`;
  // A `?local` race is a dev aid (and may be teleported through): it never sets a best.
  if (me?.finished && me.time !== null && !local) {
    const pb = personalBest(pbKey(res.course), `${s.code}:${res.round}`, -me.time);
    const fresh = pb.fresh && -pb.best === me.time;
    app.pb = -pb.best;
    best +=
      fresh && pb.prev !== null
        ? ` · <b>New best time!</b> ${fmtTime(me.time)} (was ${fmtTime(-pb.prev)})`
        : fresh
          ? ` · Your best time: <b>${fmtTime(me.time)}</b>`
          : ` · Your best here: ${fmtTime(-pb.best)}`;
  } else {
    const pb = readPb(res.course);
    if (pb !== null) best += ` · Your best here: ${fmtTime(pb)}`;
  }
  setHtml($("results-best"), best);

  const wins = (x: ResultRow) => (x.filler ? "—" : String(shell.player(x.id)?.wins ?? 0));
  const time = (x: ResultRow) => {
    if (!x.finished || x.time === null) return `<span class="dnf">did not finish</span> <small>${pct(x)} down</small>`;
    if (x === top || top.time === null) return fmtTime(x.time);
    return `+${fmtGap(x.time - top.time)}`;
  };
  setHtml(
    $("results-rows"),
    res.rows
      .map(
        (x) =>
          `<tr class="${x.id === shell.me ? "me" : ""}"><td class="place">${ordinal(x.place)}</td><td class="who"><i style="background:${x.color}"></i>${esc(x.name)}${x.cpu ? ` <span class="cpu">CPU</span>` : ""}</td><td class="time">${time(x)}</td><td>${kmh(x.top)} km/h</td><td>${x.falls}</td><td>${wins(x)}</td></tr>`,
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

// A dev aid: the race on this screen, a way to hold keys from a script (`__sl.hold(bits)`), and the frame time.
(globalThis as { __sl?: unknown }).__sl = {
  app,
  shell,
  view,
  controls,
  local,
  hold: (bits: number) => controls.hold(bits),
  perf: () => ({ frameMs: +view.frameTime.toFixed(2), pixelRatio: view.pixelRatio, ...view.info }),
  /** Steps, updates the HUD and draws one frame now (for scripts, when the page gets no animation frames). */
  frame: () => {
    const now = performance.now();
    step();
    hud(now);
    draw(now);
  },
  size: (w: number | null, h = 0) => view.setFixedSize(w ? { w, h } : null),
  snapshot: () => view.snapshot(),
};
