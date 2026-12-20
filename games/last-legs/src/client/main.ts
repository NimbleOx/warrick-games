/**
 * Last Legs' screen: the kit's shell around the course (`view.ts`, or `plain-view.ts` with
 * `?plain`), the HUD, the touch controls, sounds, watching, and the cards between rounds and
 * after the match. The round (`predict.ts`) is brought up to the room's clock on a timer, not on
 * animation frames (a hidden tab gets none), and sends your inputs from there; animation frames
 * only draw and update the HUD.
 */

import { $, esc, setHtml, setText } from "@warrick/kit/client/dom";
import { Feed } from "@warrick/kit/client/hud";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { FINISH_COUNTDOWN_TICKS, INTERVAL_MS, MAX_RUNNERS, PLAYER_COLORS, TICK_HZ } from "../shared/constants";
import { buildCourse, sectionAt } from "../shared/course";
import {
  SETTING_CHOICES,
  formatTime,
  ordinal,
  type ClientMsg,
  type Frame,
  type GameState,
  type MatchRow,
  type PlayerState,
  type ServerMsg,
} from "../shared/protocol";
import {
  EV_BOUNCE,
  EV_BUMP,
  EV_CHECKPOINT,
  EV_DIVE,
  EV_FALL,
  EV_FINISH,
  EV_JUMP,
  EV_KNOCK,
  EV_LAND,
  EV_OVER,
  EV_RESPAWN,
  EV_SHOVE,
  OUT,
  TUNE,
  progress,
  type SimEvent,
} from "../shared/sim";
import { Attract } from "./attract";
import { Controls, type ControlMode } from "./controls";
import { LocalGame } from "./local";
import { PlainView } from "./plain-view";
import { NetRound, type Pose } from "./predict";
import { sfx } from "./sfx";
import { View } from "./view";
import type { DrawFrame, DrawRunner, ViewApi } from "./view-api";

// ------------------------------------------------------------------ app state

/** Your runner runs this far ahead of the room, on top of half the round trip (ms). */
const LEAD_MARGIN_MS = 35;
/** How long the course keeps drawing under the results before it rests (ms). */
const SETTLE_MS = 700;
/** A section's name shows this long as the runner you follow reaches it (ms). */
const SECTION_MS = 2400;
/** Below this many seconds left, the clock is urgent and ticks. */
const URGENT_S = 5;
/** Under this many seconds before the cap, the clock shows the cap. */
const CAP_SHOWN_S = 30;
/** Your own events that sound (and show) at once from the prediction, not from the frame. */
const OWN_KINDS = new Set([EV_JUMP, EV_DIVE, EV_LAND, EV_BOUNCE]);

interface Flash {
  big: string;
  small: string;
  under: string;
  until: number;
  kind: string;
}

const app = {
  round: null as NetRound | null,
  /** A frame that came before the state saying which round it's for (the welcome's snap, or a new run's first). */
  pending: null as Frame | null,
  /** Your runner's lead on the room (ticks), eased. */
  lead: 6,
  /** A moment in the banner, until a time. */
  flash: null as Flash | null,
  /** The slot you follow while you watch (−1: the leader). */
  watch: -1,
  beepSec: 0,
  tickSec: 0,
  /** The run whose GO has been played, and whose outcome for you has been told. */
  goRun: -1,
  decidedRun: -1,
  /** The section the followed runner is in, and until when its name shows. */
  section: { key: "", name: "", until: 0 },
  /** After the round's clock stops (between rounds), the course goes on moving from here. */
  coast: null as { tick: number; at: number } | null,
  coveredAt: 0,
  /** The run the strip was built for. */
  stripRun: -1,
};

const LEVELS: Record<string, string> = { easy: "Easy", normal: "Normal", hard: "Hard" };

const CONTROLS_LINE =
  "<kbd>←</kbd><kbd>→</kbd> or <kbd>A</kbd><kbd>D</kbd> run, <kbd>Space</kbd>, <kbd>↑</kbd> or <kbd>W</kbd> jump (hold it to go higher), <kbd>↓</kbd>, <kbd>S</kbd> or <kbd>Shift</kbd> dive. On a phone: ◀ ▶ on the left, Jump and Dive on the right.";

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "last-legs",
  title: "Last Legs",
  prefix: "ll",
  logo: "LAST<br />LEGS",
  tagline: "A knockout race on a seaside pier for up to eight.<br />No accounts — just share a code.",
  placeholder: "Runner",
  footer: "Run, jump, dive, and don't be the one left behind.",
  playersLabel: "Runners",
  rules: [
    "Race along a funfair pier full of hammers, sweepers, seesaws and pits. Only the first few across the line go through to the next round.",
    `Fall in the sea and you're put back at the last flag. Once the first runner is home, everyone else has ${FINISH_COUNTDOWN_TICKS / TICK_HZ} seconds.`,
    CONTROLS_LINE,
    "Each round has fewer places, down to a final: first across the line wins the match.",
  ],
  soloRules: [
    "You against CPU runners along a funfair pier full of hammers, sweepers, seesaws and pits. Only the first few across the line go through.",
    `Fall in the sea and you're put back at the last flag. Once the first runner is home, everyone else has ${FINISH_COUNTDOWN_TICKS / TICK_HZ} seconds.`,
    CONTROLS_LINE,
    "Each round has fewer places, down to a final: first across the line wins the match.",
  ],
  minPlayers: 1,
  colors: PLAYER_COLORS,
  settings: {
    fill: { label: "Fill with CPUs", fmt: (v: number) => (v ? `${v} runners` : "Off") },
    cpuLevel: { label: "CPU level", fmt: (v: string) => LEVELS[v] ?? v },
  },
  choices: SETTING_CHOICES,
  playerTags: (p) => (p.wins ? `<span class="tag">${p.wins} win${p.wins > 1 ? "s" : ""}</span>` : ""),
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s) =>
    (s.phase === "racing" || s.phase === "interval") && (shell.mine?.slot ?? -1) >= 0 && (shell.mine?.out ?? 0) < 0
      ? "Leave the match? Your runner comes out of it."
      : null,
  isLive: (s) => s.phase === "racing" || s.phase === "interval",
});

const params = new URLSearchParams(location.search);
const view: ViewApi = import.meta.env.DEV && params.has("plain") ? new PlainView() : new View();
const attract = new Attract(view);
const feed = new Feed("feed");
const controls = new Controls(
  controlMode,
  () => step(),
  (dir) => switchWatch(dir),
  {
    root: $("touch"),
    dpad: $("dpad"),
    left: $("btn-left"),
    right: $("btn-right"),
    jump: $("btn-jump"),
    dive: $("btn-dive"),
  },
);
/** `?local`: a match in this page against CPUs, no server (`&delay=75` adds that much each way). */
const local = import.meta.env.DEV && params.has("local") ? new LocalGame() : null;

// ------------------------------------------------------------------ who's who

/** The player in each slot of this match. */
let bySlot: (PlayerState | null)[] = Array<PlayerState | null>(MAX_RUNNERS).fill(null);

function mySlot(): number {
  return shell.mine?.slot ?? -1;
}
const nameOf = (slot: number) => esc(bySlot[slot]?.name ?? "Someone");
const colorOf = (slot: number) => bySlot[slot]?.color ?? PLAYER_COLORS[slot % PLAYER_COLORS.length];
const dot = (color: string) => `<i class="dot" style="background:${color}"></i>`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Round 2" or "the final", for round `i` (0 is the first) of the match. */
function roundName(i: number, s = shell.state, cap = false): string {
  const final = !!s && s.plan.length > 0 && i === s.plan.length - 1;
  const name = final ? "the final" : `round ${i + 1}`;
  return cap ? name[0].toUpperCase() + name.slice(1) : name;
}

/** The room's tick now (with fractions), or null with no round on the clock. */
function present(s = shell.state): number | null {
  if (!s || s.phase !== "racing" || s.startAt === null) return null;
  return ((serverNow() - s.startAt) * TICK_HZ) / 1000;
}
const serverNow = () => (local ? local.now() : shell.serverNow());
const send = (msg: ClientMsg) => (local ? local.send(msg) : shell.send(msg));

// ------------------------------------------------------------------ running or watching

/** You have a runner on the course that hasn't crossed the line (the room's word). */
function running(r = app.round): boolean {
  if (!r || r.mySlot < 0) return false;
  const a = r.auth[r.mySlot];
  return !!a && a.finish < 0;
}

/** Everyone still running, from the back of the field to the front. */
function stillRunning(r: NetRound): number[] {
  const out: number[] = [];
  for (let s = 0; s < MAX_RUNNERS; s++) {
    const w = r.world.runners[s];
    const a = r.auth[s];
    if (w && (!a || a.finish < 0)) out.push(s);
  }
  return out.sort((a, b) => r.world.runners[a]!.x - r.world.runners[b]!.x || a - b);
}

/** The slot the camera follows: your runner while it's running, else the one you watch. */
function follow(): number {
  const r = app.round;
  if (!r) return -1;
  if (running(r)) return r.mySlot;
  const left = stillRunning(r);
  if (left.length) {
    if (!left.includes(app.watch)) app.watch = left[left.length - 1];
    return app.watch;
  }
  // Nobody's running: stay on whoever it was, or yourself.
  if (app.watch >= 0 && r.world.runners[app.watch]) return app.watch;
  return r.mySlot >= 0 ? r.mySlot : -1;
}

/** ◀ or ▶ while watching: the runner behind, or ahead (round the end). */
function switchWatch(dir: number): void {
  const r = app.round;
  if (!r || running(r)) return;
  const left = stillRunning(r);
  if (!left.length) return;
  const at = left.indexOf(follow());
  app.watch = left[(at + dir + left.length) % left.length];
  app.section.key = "";
}

function controlMode(): ControlMode {
  if (shell.screen !== "game") return "off";
  const s = shell.state;
  if (!s || s.phase !== "racing" || !app.round?.started) return "off";
  return running() ? "run" : "watch";
}

/** Why you're watching, or null: you're running. */
function watchWhy(r: NetRound): string | null {
  if (running(r)) return null;
  const p = shell.mine;
  if (!p || p.slot < 0) return "You came in mid-match: you'll run in the next one.";
  if (p.out >= 0) return `Knocked out in ${roundName(p.out)}.`;
  const a = r.mySlot >= 0 ? r.auth[r.mySlot] : null;
  if (a && a.finish >= 0) {
    if (r.info.quota === 1 && a.place === 1) return "You won! The rest are still coming home.";
    return `Through in ${ordinal(a.place)}: waiting for the rest.`;
  }
  return "You're not in this round.";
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
    view.snap();
    view.rest();
    const active = document.activeElement;
    if (active instanceof HTMLElement && !$("screen-game").contains(active)) active.blur();
  }
  if (shell.state) cards(shell.state);
}

function onReset(): void {
  app.round = null;
  app.pending = null;
  app.flash = null;
  app.coast = null;
  feed.clear();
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
  bySlot = Array<PlayerState | null>(MAX_RUNNERS).fill(null);
  for (const p of s.players) if (p.slot >= 0 && p.slot < MAX_RUNNERS) bySlot[p.slot] = p;
  if (s.phase === "racing" && s.course) {
    ensureRound(s);
    const f = app.pending;
    if (f && f.run === s.run) {
      app.pending = null;
      onFrame(f);
    }
  } else if (s.phase === "lobby") {
    app.round = null;
    app.coast = null;
  }
  if (prev?.phase !== "results" && s.phase === "results" && s.results && shell.screen === "game") {
    const won = s.results.winnerId === shell.me;
    // A win was cheered as you crossed the line; a match won another way is cheered here.
    if (won && app.decidedRun !== s.run) sfx.win();
  }
  cards(s);
}

/** The round for this state: a new one when the run changes. */
function ensureRound(s: GameState): NetRound {
  if (!app.round || app.round.run !== s.run) {
    const course = buildCourse(s.course!);
    app.round = new NetRound(course, s.run);
    app.flash = null;
    app.watch = -1;
    app.coast = null;
    app.section = { key: "", name: "", until: 0 };
    app.beepSec = 0;
    app.tickSec = 0;
    feed.clear();
    view.setCourse(course);
    view.clearEffects();
    view.snap();
  }
  return app.round;
}

function onFrame(f: Frame): void {
  const s = shell.state;
  const r = app.round;
  if (!s || s.phase !== "racing" || !r || f.run !== r.run) {
    // A new run's frame before its state: keep it until the state comes.
    if (!r || f.run > r.run) app.pending = f;
    return;
  }
  if (!r.frame(f, mySlot())) return;
  const me = r.mySlot;
  view.events(me >= 0 ? f.e.filter((e) => !(OWN_KINDS.has(e[0]) && e[1] === me)) : f.e);
  onEvents(f.e, r);
}

// ------------------------------------------------------------------ what happened

/** How close to the camera (0–1) a place along the course is. */
function nearness(x: number): number {
  const r = app.round;
  const slot = follow();
  const at = r && slot >= 0 ? r.world.runners[slot] : null;
  if (!at) return 0.5;
  return Math.max(0, Math.min(1, 1 - Math.abs(x - at.x) / 1200));
}

function xOf(slot: number): number {
  return app.round?.world.runners[slot]?.x ?? 0;
}

function onEvents(events: SimEvent[], r: NetRound): void {
  const me = r.mySlot;
  for (const e of events) {
    switch (e[0]) {
      case EV_KNOCK:
        sfx.bonk(Math.min(1, e[2] / 600), nearness(e[3]), e[1] === me);
        break;
      case EV_SHOVE:
        sfx.bonk(Math.min(1, e[3] / 600), nearness(e[4]), e[1] === me || e[2] === me);
        break;
      case EV_BUMP:
        if (e[3] >= TUNE.bumpLoud) sfx.bump(Math.min(1, e[3] / 400), e[1] === me || e[2] === me ? 1 : nearness(e[4]) * 0.7);
        break;
      case EV_BOUNCE:
        if (e[1] !== me) sfx.boing(nearness(e[2]), false);
        break;
      case EV_FALL:
        sfx.splash(nearness(e[2]), e[1] === me);
        feed.push(
          `<span class="${e[1] === me ? "mine" : ""}">${dot(colorOf(e[1]))}<b>${e[1] === me ? "You" : nameOf(e[1])}</b> fell in</span>`,
        );
        break;
      case EV_RESPAWN:
        if (e[1] === me) sfx.respawn();
        break;
      case EV_CHECKPOINT:
        if (e[1] === me) sfx.checkpoint();
        break;
      case EV_FINISH: {
        const [, slot, place] = e;
        feed.push(
          `<span class="${slot === me ? "mine" : ""}">${dot(colorOf(slot))}<b>${slot === me ? "You" : nameOf(slot)}</b> ${slot === me ? "are" : "is"} across <span class="tick">✓ ${ordinal(place)}</span></span>`,
        );
        if (slot === me && place <= r.info.quota) decide(r, true, place, false);
        else if (slot !== me) sfx.line(nearness(xOf(slot)));
        break;
      }
      case EV_OVER:
        onOver(r);
        break;
    }
  }
}

/** The round is decided: your outcome if you were in it and it isn't told yet, or that it's over. */
function onOver(r: NetRound): void {
  if (app.decidedRun === r.run) return;
  const i = r.info;
  const why =
    i.finished >= i.quota
      ? i.quota === 1
        ? "The winner is home"
        : "Every place is taken"
      : r.auth.every((a) => !a || a.finish >= 0)
        ? "Everyone's home"
        : "Time's up";
  if (r.mySlot >= 0 && r.auth[r.mySlot]) {
    const rows = order(r);
    const at = rows.indexOf(r.mySlot);
    decide(r, at >= 0 && at < i.quota, at + 1, true, why);
    return;
  }
  app.decidedRun = r.run;
  if (shell.screen !== "game") return;
  sfx.over();
  flash(i.quota === 1 ? "Over!" : "Round over", why, "", 2500, "over");
}

/** Your outcome this round: through (or the win), or knocked out. */
function decide(r: NetRound, through: boolean, place: number, onDistance: boolean, why = ""): void {
  if (app.decidedRun === r.run) return;
  app.decidedRun = r.run;
  if (shell.screen !== "game") return;
  const final = r.info.quota === 1;
  if (through && final) {
    sfx.win();
    flash("You win!", onDistance ? `${why}: you got the furthest` : "First across the line", "", 3200, "win");
  } else if (through) {
    sfx.through();
    const s = shell.state;
    const next = s ? roundName(s.round + 1, s) : "the next round";
    flash(
      "Through!",
      onDistance ? `${why}, and you got far enough` : `${ordinal(place)} across the line`,
      `On to ${next}`,
      2800,
      "through",
    );
  } else {
    sfx.knockedOut();
    flash(
      "Knocked out",
      why,
      final ? `You finished ${ordinal(place)}` : `${ordinal(place)}: only ${r.info.quota} go through`,
      3200,
      "out",
    );
  }
}

/** Your own sounds and dust, from the steps taken here (so they come at once). */
function ownEvents(r: NetRound): void {
  const me = r.mySlot;
  if (!r.ownEvents.length) return;
  const mine = me < 0 ? [] : r.ownEvents.filter((e) => e[1] === me && OWN_KINDS.has(e[0]));
  r.ownEvents.length = 0;
  if (!mine.length) return;
  view.events(mine);
  if (shell.screen !== "game") return;
  for (const e of mine) {
    if (e[0] === EV_JUMP) sfx.jump();
    else if (e[0] === EV_DIVE) sfx.dive();
    else if (e[0] === EV_LAND) {
      if (e[2] > 250) sfx.land(Math.min(1, e[2] / 900));
    } else if (e[0] === EV_BOUNCE) sfx.boing(1, true);
  }
}

function flash(big: string, small: string, under: string, ms: number, kind: string): void {
  app.flash = { big, small, under, until: performance.now() + ms, kind };
}

// ------------------------------------------------------------------ stepping (timers, not animation frames)

/** Brings the round up to the room's clock and sends your inputs. Runs on a timer, so a hidden tab keeps up. */
function step(): void {
  local?.pump();
  controls.poll();
  const s = shell.state;
  const r = app.round;
  const P = present(s);
  if (!s || !r || !r.started || P === null) return;
  const rtt = local ? local.delay * 2 : (shell.rtt ?? 120);
  const want = ((rtt / 2 + LEAD_MARGIN_MS) * TICK_HZ) / 1000;
  app.lead += (want - app.lead) * (Math.abs(want - app.lead) > 6 ? 1 : 0.05);
  r.advance(
    P,
    app.lead,
    () => controls.bits(),
    (k, b) => send({ t: "in", run: r.run, k, b }),
  );
  ownEvents(r);
  countdown(r, P);
}

/** The beeps before GO, GO itself, and the last five seconds' ticks. */
function countdown(r: NetRound, P: number): void {
  if (shell.screen !== "game") return;
  const i = r.info;
  const left = i.go - P;
  if (left > 0) {
    const sec = Math.ceil(left / TICK_HZ);
    if (sec !== app.beepSec && sec <= 3) sfx.beep();
    app.beepSec = sec;
    return;
  }
  if (app.goRun !== r.run) {
    app.goRun = r.run;
    // A late arrival doesn't hear a GO long gone.
    if (left > -30) {
      sfx.go();
      flash("GO!", "", "", 800, "go");
    }
  }
  if (i.end >= 0) return;
  const toGo = (i.deadline - P) / TICK_HZ;
  if (toGo > 0 && toGo <= URGENT_S) {
    const sec = Math.ceil(toGo);
    if (sec !== app.tickSec) sfx.tick(sec === 1);
    app.tickSec = sec;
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

const drawn: DrawRunner[] = [];
const poses: Pose[] = Array.from({ length: MAX_RUNNERS }, () => ({ x: 0, y: 0, a: 0 }));

/** The tick to draw at: the present plus your lead, or, once the clock has stopped, on from the last. */
function drawTick(now: number): number | null {
  const r = app.round;
  if (!r || !r.started) return null;
  const P = present();
  if (P !== null) {
    app.coast = null;
    return P + app.lead;
  }
  app.coast ??= { tick: r.world.tick, at: now };
  return app.coast.tick + ((now - app.coast.at) * TICK_HZ) / 1000;
}

function frame(now: number): void {
  requestAnimationFrame(frame);
  if (shell.screen === "home") {
    attract.frame(now);
    return;
  }
  if (shell.screen !== "game") {
    view.rest();
    return;
  }
  step();
  hud(now);
  const covered = !$("results").hidden;
  app.coveredAt = covered ? app.coveredAt || now : 0;
  if (!covered || now - app.coveredAt < SETTLE_MS) draw(now);
  else view.rest();
}
requestAnimationFrame(frame);

function draw(now: number): void {
  const r = app.round;
  const at = drawTick(now);
  if (!r || at === null) return;
  const me = r.mySlot;
  drawn.length = 0;
  for (let slot = 0; slot < MAX_RUNNERS; slot++) {
    const runner = r.world.runners[slot];
    if (!runner) continue;
    const pose = r.pose(slot, at, poses[slot]);
    if (!pose) continue;
    const p = bySlot[slot];
    drawn.push({
      slot,
      name: slot === me ? "You" : (p?.name ?? "Someone"),
      color: colorOf(slot),
      me: slot === me,
      away: !!p && !p.cpu && !p.connected,
      r: runner,
      x: pose.x,
      y: pose.y,
      a: pose.a,
    });
  }
  const frameIn: DrawFrame = {
    course: r.course,
    tick: at,
    saws: r.world.saws,
    runners: drawn,
    focus: follow(),
    go: r.info.go,
  };
  view.draw(frameIn, now);
}

// ------------------------------------------------------------------ the HUD

function show(id: string, on: boolean): HTMLElement {
  const el = $(id);
  if (el.hidden === on) el.hidden = !on;
  return el;
}

/** Everyone in order: across the line by place, then by how far they've got. */
function order(r: NetRound): number[] {
  const slots: number[] = [];
  for (let s = 0; s < MAX_RUNNERS; s++) if (r.world.runners[s]) slots.push(s);
  const place = (s: number) => r.auth[s]?.place || 99;
  const far = (s: number) => Math.max(r.auth[s]?.far ?? 0, r.world.runners[s]!.far);
  return slots.sort((a, b) => place(a) - place(b) || far(b) - far(a) || a - b);
}

/** Seconds as the clock shows them: whole ones, tenths under ten. */
function secsText(ticks: number): string {
  const s = Math.max(0, ticks / TICK_HZ);
  return s >= 10 ? `${Math.ceil(s)}` : s.toFixed(1);
}

function hud(now: number): void {
  const s = shell.state;
  const r = app.round;
  feed.age(now);
  const racing = s?.phase === "racing" && !!r?.started;
  show("hud", racing);
  show("strip", racing);
  const P = present(s);
  if (!racing || !s || !r || P === null) {
    for (const id of ["banner", "splash-note", "watching", "keys-hint", "touch"]) show(id, false);
    return;
  }
  const i = r.info;
  const t = Math.max(P, i.go);
  const me = r.mySlot;
  const isRunning = running(r);
  const focus = follow();

  // Which round, and how many places are left.
  setText($("hud-round"), roundName(s.round, s, true) + (s.round === s.plan.length - 1 ? "" : ` of ${s.plan.length}`));
  const placesLeft = Math.max(0, i.quota - i.finished);
  const places = $("hud-places");
  setText(
    places,
    i.quota === 1
      ? placesLeft
        ? "First across wins"
        : "Won!"
      : placesLeft
        ? `${placesLeft} of ${i.quota} places left`
        : "No places left",
  );
  places.classList.toggle("none", placesLeft === 0);

  // The clock: the countdown to the deadline once someone's home, else what's coming.
  const chip = $("clock-chip");
  let clock = "";
  let sub = "";
  let state = "waiting";
  if (i.end >= 0) {
    // 0.0 only if the time ran out: a round that ended on its places didn't run out of time.
    const timedOut = i.finished < i.quota && i.end >= i.deadline;
    clock = timedOut ? "0.0" : "Over";
    sub = timedOut ? "Time's up" : i.finished >= i.quota ? "Every place is taken" : "Everyone's home";
    state = "over";
  } else if (i.finished > 0) {
    clock = secsText(i.deadline - t);
    sub = i.quota - i.finished === 1 ? "for the last place" : "for the rest to cross";
    state = (i.deadline - t) / TICK_HZ <= URGENT_S ? "urgent" : "running";
  } else if ((i.deadline - t) / TICK_HZ < CAP_SHOWN_S) {
    clock = secsText(i.deadline - t);
    sub = "left in the round";
    state = (i.deadline - t) / TICK_HZ <= URGENT_S ? "urgent" : "running";
  } else {
    clock = `${Math.round(FINISH_COUNTDOWN_TICKS / TICK_HZ)} s`;
    sub = "once the first runner is home";
  }
  setText($("hud-clock"), clock);
  setText($("hud-sub"), sub);
  chip.className = `hud-chip clock-chip ${state}`;

  // The standings, and your place.
  const rows = order(r);
  const mine = me >= 0 ? rows.indexOf(me) : -1;
  setHtml(
    $("board"),
    rows
      .map((slot, at) => {
        const a = r.auth[slot];
        const w = r.world.runners[slot]!;
        const p = bySlot[slot];
        let how: string;
        let cls = "how";
        if (a && a.finish >= 0) {
          how = `✓ ${ordinal(a.place)}`;
          cls += " done";
        } else if (w.mode === OUT) {
          how = "splash";
          cls += " fell";
        } else if (p && !p.cpu && !p.connected) {
          how = "away";
          cls += " away";
        } else how = `${Math.round(progress(r.course, Math.max(w.far, a?.far ?? 0)) * 100)}%`;
        const c = [
          slot === me ? "me" : "",
          slot === focus ? "focus" : "",
          at === i.quota - 1 && rows.length > i.quota ? "cut" : "",
          at >= i.quota ? "below" : "",
          at >= 3 && slot !== me && slot !== focus ? "extra" : "",
        ]
          .join(" ")
          .trim();
        return `<li class="${c}"><span class="pos">${at + 1}</span>${dot(colorOf(slot))}<span class="who">${slot === me ? "You" : nameOf(slot)}</span><span class="${cls}">${how}</span></li>`;
      })
      .join(""),
  );
  const placeChip = show("hud-place", mine >= 0);
  if (mine >= 0) {
    setText($("hud-place-big"), ordinal(mine + 1));
    setText($("hud-place-of"), `of ${rows.length}`);
    const a = r.auth[me];
    placeChip.classList.toggle("through", !!a && a.finish >= 0 && a.place <= i.quota);
  }

  strip(r, now);

  // The section the runner you follow has just reached.
  const fr = focus >= 0 ? r.world.runners[focus] : null;
  const sec = fr && P >= i.go ? sectionAt(r.course, fr.x) : null;
  const key = sec ? `${focus}:${sec.id}:${sec.x0}` : app.section.key;
  if (sec && key !== app.section.key) app.section = { key, name: sec.name, until: now + SECTION_MS };
  const secEl = show("section-name", now < app.section.until && i.end < 0);
  if (!secEl.hidden) setText(secEl, app.section.name);

  // The banner: the countdown, or a moment.
  let big = "";
  let small = "";
  let under = "";
  let kind = "";
  if (P < i.go) {
    big = String(Math.max(1, Math.ceil((i.go - P) / TICK_HZ)));
    small = me >= 0 ? "Get ready" : "Get ready to watch";
    under = i.quota === 1 ? "First across the line wins" : `The first ${i.quota} across go through`;
    kind = "count";
  } else if (app.flash && now < app.flash.until) {
    ({ big, small, under, kind } = app.flash);
  }
  const banner = show("banner", !!big);
  if (big) {
    setText($("banner-big"), big);
    setText($("banner-small"), small);
    setText($("banner-under"), under);
    banner.dataset.kind = kind;
  }

  // Fallen in: being put back.
  show("splash-note", isRunning && r.mine?.mode === OUT && i.end < 0);

  // Watching: whom, and why.
  const why = watchWhy(r);
  show("watching", why !== null);
  if (why !== null) {
    setHtml($("watch-who"), focus >= 0 && focus !== me ? `Watching ${dot(colorOf(focus))} ${nameOf(focus)}` : "Watching");
    setText($("watch-why"), why);
    const many = stillRunning(r).length > 1;
    ($("watch-prev") as HTMLButtonElement).disabled = !many;
    ($("watch-next") as HTMLButtonElement).disabled = !many;
  }

  // Keys hint and touch controls.
  const touch = controls.touched;
  show("keys-hint", controls.last === "keys" && isRunning && P < i.go + 5 * TICK_HZ);
  show("touch", touch && isRunning && i.end < 0);
  $("stage").classList.toggle("touching", touch);
}

/** The strip from the start to the line: a tick per section, a dot per runner. */
function strip(r: NetRound, now: number): void {
  const track = $("strip-track");
  const c = r.course;
  if (app.stripRun !== r.run) {
    app.stripRun = r.run;
    const marks = c.sections.map(
      (sec) => `<i class="sec" style="left:${(progress(c, sec.x0) * 100).toFixed(2)}%" title="${esc(sec.name)}"></i>`,
    );
    const cps = c.checkpoints
      .slice(1)
      .filter((cp) => cp.x < c.finishX)
      .map((cp) => `<i class="cp" style="left:${(progress(c, cp.x) * 100).toFixed(2)}%"></i>`);
    track.innerHTML = [...marks, ...cps].join("");
  }
  const me = r.mySlot;
  const focus = follow();
  const at = drawTick(now) ?? r.world.tick;
  for (let slot = 0; slot < MAX_RUNNERS; slot++) {
    let el = track.querySelector<HTMLElement>(`.rd[data-slot="${slot}"]`);
    const w = r.world.runners[slot];
    if (!w) {
      el?.remove();
      continue;
    }
    if (!el) {
      el = document.createElement("i");
      el.className = "rd";
      el.dataset.slot = String(slot);
      track.appendChild(el);
    }
    const a = r.auth[slot];
    const pose = r.pose(slot, at, poses[slot]);
    const p = a && a.finish >= 0 ? 1 : progress(c, pose?.x ?? w.x);
    el.style.left = `${(p * 100).toFixed(2)}%`;
    el.style.background = colorOf(slot);
    el.classList.toggle("me", slot === me);
    el.classList.toggle("focus", slot === focus);
    el.classList.toggle("gone", w.mode === OUT);
  }
}

// ------------------------------------------------------------------ between rounds, and after the match

function cards(s: GameState): void {
  intervalCard(s);
  results(s);
}

function intervalCard(s: GameState): void {
  const on = s.phase === "interval" && !!s.roundResult && shell.screen === "game";
  show("interval", on);
  if (!on || !s.roundResult) return;
  const res = s.roundResult;
  const next = roundName(res.round + 1, s);
  const quota = res.rows.filter((x) => x.through).length;
  setText(
    $("interval-title"),
    `${roundName(res.round, s, true)} of ${res.of}: ${quota === 1 ? "who's through" : `${quota} go through`}`,
  );
  const mine = res.rows.find((x) => x.id === shell.me);
  setHtml(
    $("interval-line"),
    mine
      ? mine.through
        ? `You're through to <b>${next}</b> in ${ordinal(mine.rank)}!`
        : `You're out in ${ordinal(mine.rank)}: watch the rest of the match, or leave when you like.`
      : `<b>${plural(quota, "runner")}</b> go${quota === 1 ? "es" : ""} through to ${next}.`,
  );
  setHtml(
    $("interval-rows"),
    res.rows
      .map(
        (x) =>
          `<tr class="${x.id === shell.me ? "me" : ""}"><td class="place">${ordinal(x.rank)}</td><td class="who"><i style="background:${x.color}"></i>${esc(x.name)}${x.cpu ? ` <span class="cpu">CPU</span>` : ""}</td><td class="how">${x.time >= 0 ? formatTime(x.time) : `${Math.round(x.far * 100)}%`}</td><td class="verdict"><span class="pill ${x.through ? "through" : "out"}">${x.through ? "Through" : "Out"}</span></td></tr>`,
      )
      .join(""),
  );
  intervalBar(s);
}

/** The bar counting down to the next round (every animation frame, and on each state). */
function intervalBar(s = shell.state): void {
  if (!s || s.phase !== "interval" || !s.timer || $("interval").hidden) return;
  const left = Math.max(0, s.timer.at - serverNow());
  $("interval-bar").style.transform = `scaleX(${Math.min(1, left / INTERVAL_MS).toFixed(4)})`;
  const next = s.roundResult ? roundName(s.roundResult.round + 1, s, true) : "The next round";
  setText($("interval-next"), left > 0 ? `${next} starts in ${Math.ceil(left / 1000)} s` : `${next} is starting…`);
}

function results(s: GameState): void {
  const done = s.phase === "results" && !!s.results && shell.screen === "game";
  show("results", done);
  if (!done || !s.results) return;
  const res = s.results;
  const host = shell.canHost(s);
  setText($("results-title"), res.solo ? "Your match" : `Match ${res.match}: results`);
  // Solo counts no wins, so it has no wins column.
  $("results").classList.toggle("solo", res.solo);
  const me = res.rows.find((x) => x.id === shell.me);
  const winner = res.rows.find((x) => x.id === res.winnerId);
  let line = "";
  if (res.solo && me) {
    line =
      me.place === 1
        ? `You won the match against <b>${plural(res.rows.length - 1, "CPU")}</b>!`
        : `You finished <b>${ordinal(me.place)}</b> of ${res.rows.length}, out in ${roundName(me.round, s)}.`;
  } else if (winner && winner.id === shell.me) line = "<b>You win the match!</b>";
  else if (winner) line = `<b>${esc(winner.name)}</b> wins the match!`;
  setHtml($("results-line"), line);
  const wins = (x: MatchRow) => (x.filler ? "—" : String(shell.player(x.id)?.wins ?? 0));
  const went = (x: MatchRow) =>
    x.place === 1 ? `<span class="pill won">Won</span>` : `<span class="pill out">${roundName(x.round, s, true)}</span>`;
  setHtml(
    $("results-rows"),
    res.rows
      .map(
        (x) =>
          `<tr class="${x.id === shell.me ? "me" : ""}"><td class="place">${ordinal(x.place)}</td><td class="who"><i style="background:${x.color}"></i>${esc(x.name)}${x.cpu ? ` <span class="cpu">CPU</span>` : ""}</td><td>${went(x)}</td><td>${wins(x)}</td></tr>`,
      )
      .join(""),
  );
  $("results-again").hidden = !host;
  $("results-lobby").hidden = !host;
  const hostName = shell.player(s.hostId)?.name ?? "the host";
  setText($("results-wait"), host ? "" : `Waiting for ${hostName} to start the next match…`);
}

// ------------------------------------------------------------------ the page

$("screen-game").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (b) b.blur();
});
$("watch-prev").addEventListener("click", () => switchWatch(-1));
$("watch-next").addEventListener("click", () => switchWatch(1));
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
setInterval(() => {
  if (chatOpen()) chatSeen = newestChat();
  markChat();
  intervalBar();
}, 250);
addEventListener("resize", () => view.resize());
new ResizeObserver(() => view.resize()).observe($("stage"));

if (local) local.begin(shell, onFrame);
else shell.start();

// A dev aid: the round on this screen, and a way to hold keys from a script (`__ll.hold(bits)`).
(globalThis as { __ll?: unknown }).__ll = {
  app,
  shell,
  view,
  controls,
  local,
  hold: (bits: number) => controls.hold(bits),
  watch: (dir: number) => switchWatch(dir),
  /** Steps and draws one frame now (for scripts, when the page gets no animation frames). */
  frame: () => {
    const now = performance.now();
    step();
    hud(now);
    intervalBar();
    draw(now);
  },
};
