/**
 * Bump Start's screen: the kit's shell around a 3D stage (`view.ts`), the HUD, the touch pedals,
 * sounds, and the timing that keeps it honest. Your car is stepped here on a timer (not on
 * animation frames, which a hidden tab doesn't get) and drawn between its last two ticks; rivals
 * are drawn a moment behind their newest frame, between frames. The render loop only draws.
 */

import { $, esc, personalBest, setHtml, setText, store } from "@warrick/kit/client/dom";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { FINISH_GRACE, PLAYER_COLORS, SEND_MS, TICK_HZ } from "../shared/constants";
import {
  F_AWAY,
  F_FINISHED,
  F_WRECK,
  SETTING_CHOICES,
  emptyView,
  formatTime,
  ordinal,
  viewOf,
  type CarView,
  type ClientMsg,
  type GameState,
  type PlayerState,
  type RaceSnapshot,
  type ServerMsg,
} from "../shared/protocol";
import {
  EV_CHECKPOINT,
  EV_FINISH,
  EV_FLIP,
  EV_LAND,
  EV_RESPAWN,
  EV_WRECK,
  IN_BRAKE,
  IN_GAS,
  TUNE,
  WRECK_FELL,
  WRECK_STUCK,
  moverPose,
  type Car,
} from "../shared/sim";
import { STAGES, type Stage } from "../shared/stages";
import { Attract } from "./attract";
import { BRAKE_KEYS, Controls, GAS_KEYS } from "./controls";
import { ClientRace, lerpView } from "./race";
import { Engine, sfx } from "./sfx";
import type { DrawCar, View } from "./view";

// ------------------------------------------------------------------ app state

/** Rivals are drawn about this many ticks behind their newest frame. */
const GHOST_LAG = 10;
/** How long the stage keeps drawing under the match's results before it rests (ms). */
const SETTLE_MS = 700;

const app = {
  race: null as ClientRace | null,
  welcomed: false,
  sentAt: 0,
  resyncAt: 0,
  /** A moment in the banner (a checkpoint, a flip, the finish) until a time. */
  flash: null as { big: string; small: string; until: number; kind: string } | null,
  /** The countdown's beeps: which run they're for, and the last second beeped. */
  beepRun: -1,
  beepSec: 0,
  goRun: -1,
  /** Your stages this match (solo), for the results: stage, time, best, new best. */
  log: [] as { match: number; stage: number; time: number; best: number | null; fresh: boolean }[],
  /** When the match's results first covered the stage (0: they don't). */
  coveredAt: 0,
  /** Each rival's own smooth clock, a little behind their newest frame. */
  ghostClock: new Map<string, number>(),
  lastFrame: 0,
};

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "bump-start",
  title: "Bump Start",
  prefix: "bs",
  logo: "BUMP<br />START",
  tagline: "Side-on stunt driving with your friends.<br />No accounts — just share a code.",
  placeholder: "Driver",
  footer: "Everyone drives the same stages at once. Land on your wheels.",
  playersLabel: "Drivers",
  colors: PLAYER_COLORS,
  minPlayers: 1,
  soloLabel: "Drive solo",
  rules: [
    "Everyone drives the same stages at once, each on their own screen; rivals show as ghosts.",
    "Gas and brake (→ and ←, or the pedals on a phone). In the air, gas tips the nose up and brake tips it down. Land on your roof and you're put back at the last checkpoint.",
    `Once someone finishes a stage, everyone else has ${FINISH_GRACE / TICK_HZ} seconds.`,
    "Points for each stage by finishing order: 10, 8, 6, 5, 4, 3, 2, 1. Most points wins.",
  ],
  soloRules: [
    "Just you and the stages: drive for your best times.",
    "Gas and brake (→ and ←, or the pedals on a phone). In the air, gas tips the nose up and brake tips it down. Land on your roof and you're put back at the last checkpoint.",
    "Your best time on each stage is kept in this browser.",
  ],
  settings: {
    stages: { label: "Stages", fmt: (v: number) => `${v} stages` },
  },
  choices: SETTING_CHOICES,
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s): string | null => (isLive(s) ? "Leave this game? Your car comes out of the match." : null),
  isLive: (s) => isLive(s),
});

// The 3D view (three.js, most of the game's script) loads after the page's own script, so the
// home screen and its buttons don't wait for it. Until it's here nothing is drawn: every use of
// `view` is behind `ready`.
let view!: View;
let attract!: Attract;
let ready = false;
void import("./view").then((m) => {
  view = new m.View();
  attract = new Attract(view);
  ready = true;
  placeView(shell.screen);
});
const engine = new Engine();
const controls = new Controls(
  () => shell.screen === "game",
  () => step(),
  { gas: $("pedal-gas"), brake: $("pedal-brake") },
);
const coarse = window.matchMedia("(pointer: coarse)");

const serverNow = () => shell.serverNow();
const playerById = (id: string | null | undefined): PlayerState | undefined => shell.player(id);
const nameOf = (id: string) => esc(playerById(id)?.name ?? "Someone");
const colorOf = (id: string) => playerById(id)?.color ?? "#cccccc";

function isLive(s = shell.state): boolean {
  return !!s && (s.phase === "countdown" || s.phase === "racing" || s.phase === "stageResults");
}

/** The stage clock now, in ticks (and fractions of one). */
function clockNow(s: GameState): number {
  return s.startAt === null ? 0 : ((serverNow() - s.startAt) * TICK_HZ) / 1000;
}

/** Whether the cars are moving: racing, or the countdown is done and the state saying so is on its way. */
function underway(s: GameState): boolean {
  return s.phase === "racing" || (s.phase === "countdown" && s.phaseDeadline !== null && serverNow() >= s.phaseDeadline);
}

function currentRace(s = shell.state): ClientRace | null {
  const r = app.race;
  return r && s && r.run === s.run ? r : null;
}

function stageEnd(s: GameState, r: ClientRace): number {
  return s.stageEnd ?? r.stage.capTicks;
}

/** Your best on a stage (ticks), from this browser, or null. */
function savedBest(stage: Stage): number | null {
  try {
    const raw = JSON.parse(store(`best.${stage.id}`) ?? "null") as { best?: unknown } | null;
    return raw && typeof raw.best === "number" ? -raw.best : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ shell hooks

/** Puts the 3D view's canvas where this screen shows it (when the view has loaded). */
function placeView(screen: Screen): void {
  if (!ready) return;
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
  }
}

function onScreen(screen: Screen): void {
  placeView(screen);
  if (screen === "game") {
    // The lobby's start button keeps the focus as its screen goes: give the keys to the game.
    const active = document.activeElement;
    if (active instanceof HTMLElement && !$("screen-game").contains(active)) active.blur();
  } else engine.stop();
  const s = shell.state;
  if (s) board(s);
}

function onReset(): void {
  app.race = null;
  app.flash = null;
  app.ghostClock.clear();
  setHtml($("labels"), "");
}

function onWelcome(msg: ServerMsg): void {
  if (msg.t !== "welcome") return;
  app.welcomed = true;
  setRace(msg.race);
}

function onMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case "race":
      setRace(msg.race);
      break;
    case "frame": {
      const r = app.race;
      if (r && r.run === msg.run && !r.frame(msg.k, msg.r, shell.me)) resync();
      break;
    }
    case "sync": {
      const r = app.race;
      if (r?.mine && r.run === msg.run) r.mine.adopt(msg.car, msg.bits);
      break;
    }
  }
}

function setRace(snap: RaceSnapshot | null): void {
  if (!snap) return;
  const before = app.race;
  app.race = new ClientRace(snap, shell.me, app.race);
  if (before?.run !== snap.run) {
    app.ghostClock.clear();
    app.flash = null;
    if (ready) view.snap();
  }
}

function resync(): void {
  const r = app.race;
  if (!r || performance.now() - app.resyncAt < 1000) return;
  app.resyncAt = performance.now();
  shell.send({ t: "resync", run: r.run });
}

function onState(s: GameState, prev: GameState | null): void {
  const welcomed = app.welcomed;
  app.welcomed = false;
  if (s.phase === "lobby") app.race = null;
  if (app.log.length && app.log[0].match !== s.match) app.log = [];
  // A stage just ended: its sound, and a solo best.
  if (prev && !welcomed && s.stageResult && prev.stageResult !== s.stageResult) {
    const sr = s.stageResult;
    const row = sr.rows.find((r) => r.id === shell.me);
    if (row && s.seats.length === 1) {
      const stage = STAGES[sr.stage];
      let best: number | null = null;
      let fresh = false;
      if (row.time >= 0) {
        const pb = personalBest(`best.${stage.id}`, `${s.code}:${s.run}`, -row.time);
        best = -pb.best;
        fresh = pb.fresh && (pb.prev === null || pb.prev < pb.best);
      } else best = savedBest(stage);
      if (!app.log.some((l) => l.match === s.match && l.stage === sr.stageNo))
        app.log.push({ match: s.match, stage: sr.stageNo, time: row.time, best, fresh });
    }
    if (s.phase === "results") {
      const mine = s.results?.rows.find((r) => r.id === shell.me);
      if (mine?.place === 1 && !s.results?.solo && mine.points > 0) sfx.win();
      else sfx.stageEnd();
    } else sfx.stageEnd();
  }
  board(s);
}

// ------------------------------------------------------------------ stepping (timers, not animation frames)

/** Steps your car to the clock and sends your inputs. Runs on a timer, so a hidden tab keeps up. */
function step(): void {
  const s = shell.state;
  if (!s) return;
  countdownSounds(s);
  const r = currentRace(s);
  const mine = r?.mine ?? null;
  const onScreen = shell.screen === "game";
  if (!r || !mine || !underway(s) || (s.phase !== "countdown" && s.phase !== "racing")) {
    engine.set(0, false, onScreen && !!mine && s.phase === "countdown");
    return;
  }
  const target = Math.min(Math.floor(clockNow(s)), stageEnd(s, r));
  r.advance(target, () => controls.bits(), onEvents);
  const now = performance.now();
  if (now - app.sentAt >= SEND_MS) {
    const msg = mine.message();
    if (shell.send(msg)) mine.sent(msg);
    app.sentAt = now;
  }
  const c = mine.car;
  const bits = controls.bits();
  engine.set((c.ws[0] + c.ws[1]) / 2, (bits & IN_GAS) !== 0 && c.finish < 0, onScreen && c.wreck === 0);
}

function countdownSounds(s: GameState): void {
  if (shell.screen !== "game" || !app.race?.mine) return;
  if (s.phase === "countdown" && s.phaseDeadline !== null) {
    const left = s.phaseDeadline - serverNow();
    const sec = Math.ceil(left / 1000);
    if (left > 0) {
      if (app.beepRun !== s.run || app.beepSec !== sec) {
        if (app.beepRun === s.run || sec <= 3) sfx.beep();
        app.beepRun = s.run;
        app.beepSec = sec;
      }
      return;
    }
  }
  if (underway(s) && app.beepRun === s.run && app.goRun !== s.run) {
    app.goRun = s.run;
    sfx.go();
    flash("GO!", "", 700, "go");
  }
}

function onEvents(c: Car): void {
  const s = shell.state;
  const stage = app.race?.stage;
  for (const e of c.events) {
    if (e.k === EV_WRECK) {
      if (e.i === WRECK_FELL) sfx.fell();
      else sfx.wreck();
    } else if (e.k === EV_RESPAWN) sfx.respawn();
    else if (e.k === EV_CHECKPOINT) {
      sfx.checkpoint();
      const n = stage ? stage.checkpoints.length - 1 : 0;
      flash(`Checkpoint ${e.i}${n ? ` of ${n}` : ""}`, formatTime(c.tick), 1400, "cp");
      if (stage && ready)
        view.particles.confetti(
          stage.checkpoints[e.i].x,
          stage.checkpoints[e.i].ground + 160,
          ["#59e6ff", "#ffffff", colorOf(shell.me)],
          26,
        );
    } else if (e.k === EV_FINISH) {
      sfx.finish();
      const best = stage && s?.seats.length === 1 ? savedBest(stage) : null;
      const sub = best !== null && e.i < best ? `${formatTime(e.i)} · new best!` : formatTime(e.i);
      flash("Finished!", sub, 2600, "finish");
    } else if (e.k === EV_LAND) {
      sfx.land(Math.min(1, e.i / 90));
      if (e.i >= 50 && c.wreck === 0 && (!app.flash || app.flash.kind === "air"))
        flash(`${(e.i / TICK_HZ).toFixed(1)} s air`, "", 900, "air");
    } else if (e.k === EV_FLIP) {
      sfx.flip();
      flash(e.i > 0 ? "Backflip!" : "Front flip!", "", 1000, "flip");
    }
  }
}

function flash(big: string, small: string, ms: number, kind: string): void {
  app.flash = { big, small, until: performance.now() + ms, kind };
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
ticker(step, 25);

// ------------------------------------------------------------------ drawing (animation frames: drawing only)

const prevView = emptyView();
const nowView = emptyView();
const myView = emptyView();

function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = app.lastFrame ? Math.min(0.25, (now - app.lastFrame) / 1000) : 0;
  app.lastFrame = now;
  if (shell.screen === "home") {
    if (ready) attract.frame(now);
    return;
  }
  if (shell.screen !== "game") {
    if (ready) view.rest();
    return;
  }
  step();
  hud();
  if (!ready) return;
  // Under the match's results the stage stops drawing once they've covered it.
  const covered = !$("results").hidden;
  app.coveredAt = covered ? app.coveredAt || now : 0;
  if (!covered || now - app.coveredAt < SETTLE_MS) draw(now, dt);
  else view.rest();
}
requestAnimationFrame(frame);

/** A rival's car now: drawn a little behind its newest frame, on its own smooth clock. */
function ghostView(id: string, r: ClientRace, dt: number): CarView | null {
  const g = r.ghosts.get(id);
  if (!g?.latest) return null;
  const target = g.tick - GHOST_LAG;
  let t = app.ghostClock.get(id);
  if (t === undefined || Math.abs(target - t) > 40) t = target;
  else {
    t += dt * TICK_HZ;
    t += (target - t) * Math.min(1, dt * 2.5);
  }
  t = Math.min(t, g.tick);
  app.ghostClock.set(id, t);
  return g.at(t);
}

function draw(now: number, dt: number): void {
  const s = shell.state;
  const r = currentRace(s) ?? app.race;
  if (!s || !r || !ready) return;
  view.setStage(r.stage);
  const cars: DrawCar[] = [];
  let focus: CarView | null = null;
  let moverClock = Math.max(0, clockNow(s) - (s.phase === "countdown" && !underway(s) ? 0 : GHOST_LAG));
  const mine = r.mine;
  let best: { v: CarView; cp: number } | null = null;
  for (const id of r.seats) {
    if (id === shell.me) continue;
    const v = ghostView(id, r, dt);
    if (!v) continue;
    cars.push({ id, view: v, color: colorOf(id), ghost: true });
    const done = v.finish >= 0 ? 1e6 - v.finish : 0;
    const score = done || v.cp * 1e5 + v.x;
    if (!best || score > best.cp) best = { v, cp: score };
  }
  if (mine) {
    viewOf(mine.prev, prevView);
    viewOf(mine.car, nowView);
    const f = s.startAt === null ? 1 : Math.max(0, Math.min(1, clockNow(s) - mine.car.tick));
    focus = lerpView(myView, prevView, nowView, f);
    moverClock = Math.max(0, mine.car.tick - 1 + f);
    cars.push({ id: shell.me, view: focus, color: colorOf(shell.me), ghost: false });
  } else focus = best?.v ?? null;
  const cp = mine ? (mine.car.finish >= 0 ? -2 : mine.car.cp) : -1;
  view.draw({ clock: moverClock, cars, focus, cp }, now);
  labels(cars);
}

/** Names over the rivals' cars. */
function labels(cars: DrawCar[]): void {
  const box = $("labels");
  const seen = new Set<string>();
  for (const c of cars) {
    if (!c.ghost) continue;
    seen.add(c.id);
    let el = box.querySelector<HTMLElement>(`[data-id="${CSS.escape(c.id)}"]`);
    if (!el) {
      el = document.createElement("div");
      el.className = "label-tag";
      el.dataset.id = c.id;
      box.appendChild(el);
    }
    const p = view.project(c.view.x, c.view.y + 62, -40);
    if (!p) {
      el.hidden = true;
      continue;
    }
    el.hidden = false;
    el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -100%)`;
    const away = c.view.flags & F_AWAY ? " · away" : "";
    setHtml(el, `<i style="background:${colorOf(c.id)}"></i>${nameOf(c.id)}${away}`);
  }
  for (const el of [...box.children] as HTMLElement[]) if (!seen.has(el.dataset.id ?? "")) el.remove();
}

// ------------------------------------------------------------------ the HUD

function show(id: string, on: boolean): HTMLElement {
  const el = $(id);
  if (el.hidden === on) el.hidden = !on;
  return el;
}

function hud(): void {
  const s = shell.state;
  if (!s) return;
  const r = currentRace(s);
  const now = serverNow();
  const stage = s.stages.length ? STAGES[s.stages[s.stageNo]] : null;
  const driving = s.phase === "countdown" || s.phase === "racing";
  const mine = r?.mine?.car ?? null;
  const clock = Math.max(0, clockNow(s));

  // Which stage.
  setText($("hud-stage-no"), stage ? `Stage ${s.stageNo + 1} of ${s.stages.length}` : "");
  setText($("hud-stage-name"), stage?.name ?? "");

  // Your time, and your best (solo) or place (a match).
  const end = r ? stageEnd(s, r) : 0;
  const t = mine ? (mine.finish >= 0 ? mine.finish : Math.min(mine.tick, end)) : r && driving ? Math.min(clock, end) : 0;
  setText($("hud-time"), formatTime(Math.max(0, Math.floor(t))));
  $("hud-time").classList.toggle("done", !!mine && mine.finish >= 0);
  const rows = r && s.seats.length > 1 ? standings(s, r) : [];
  if (stage && s.seats.length === 1) {
    const b = savedBest(stage);
    setText($("hud-best"), b === null ? "No best yet" : `Best ${formatTime(b)}`);
  } else {
    const i = rows.findIndex((x) => x.id === shell.me);
    setText($("hud-best"), i >= 0 ? `${ordinal(i + 1)} of ${rows.length}` : "");
  }

  // Checkpoints: one pip each, then the flag.
  if (r) {
    const n = r.stage.checkpoints.length - 1;
    const cp = mine ? mine.cp : -1;
    const pips: string[] = [];
    for (let i = 1; i <= n; i++) pips.push(`<i class="${cp >= i ? "on" : ""}" title="Checkpoint ${i}"></i>`);
    pips.push(`<b class="${mine && mine.finish >= 0 ? "on" : ""}" title="Finish">⚑</b>`);
    setHtml($("hud-cps"), mine ? `<span class="cps-label">Checkpoints ${Math.min(cp, n)}/${n}</span>${pips.join("")}` : "");
  } else setHtml($("hud-cps"), "");

  // The finish countdown (with who's home), or the time limit's last stretch.
  let alert = "";
  let urgent = false;
  if (r && s.phase === "racing") {
    if (s.stageEnd !== null && s.leader) {
      const left = Math.max(0, (s.stageEnd - clock) / TICK_HZ);
      const home = rows.filter((x) => x.finished).length;
      const who = s.leader.id === shell.me ? "You're home first" : `${nameOf(s.leader.id)} is home`;
      const more = home > 1 ? ` (+${home - 1})` : "";
      alert =
        mine && mine.finish >= 0 && s.leader.id !== shell.me
          ? `You're home! Stage ends in <b>${left.toFixed(1)} s</b>`
          : `${who}${more} · stage ends in <b>${left.toFixed(1)} s</b>`;
      urgent = left < 5;
    } else {
      const left = (r.stage.capTicks - clock) / TICK_HZ;
      if (left < 15) {
        alert = `Time limit · <b>${Math.max(0, left).toFixed(1)} s</b> left`;
        urgent = left < 5;
      }
    }
  }
  const al = show("hud-alert", !!alert);
  setHtml(al, alert);
  al.classList.toggle("urgent", urgent);

  // The banner: the countdown, or a moment.
  let big = "";
  let small = "";
  let kind = "";
  if (s.phase === "countdown" && s.phaseDeadline !== null && serverNow() < s.phaseDeadline) {
    const left = s.phaseDeadline - now;
    big = String(Math.ceil(left / 1000));
    small = stage ? `Stage ${s.stageNo + 1} of ${s.stages.length} · ${esc(stage.name)}` : "";
    if (mine && mine.tick > 0) small = "Going on from where you were";
    kind = "count";
  } else if (app.flash && performance.now() < app.flash.until && driving) {
    big = esc(app.flash.big);
    small = esc(app.flash.small);
    kind = app.flash.kind;
  }
  const banner = show("banner", !!big);
  if (big) {
    setHtml($("banner-big"), big);
    setHtml($("banner-small"), small);
    banner.dataset.kind = kind;
  }

  // The wreck's wait before you're put back.
  const wrecked = !!mine && mine.wreck > 0 && driving;
  show("wreck", wrecked);
  if (wrecked && mine) {
    const how = mine.wreckKind === WRECK_FELL ? "Into the pit!" : mine.wreckKind === WRECK_STUCK ? "Stuck!" : "Roof landing!";
    setText($("wreck-label"), how);
    setText(
      $("wreck-left"),
      `Back at ${mine.cp ? `checkpoint ${mine.cp}` : "the start"} in ${(mine.wreck / TICK_HZ).toFixed(1)} s`,
    );
    $("wreck-bar").style.width = `${(100 * mine.wreck) / TUNE.wreckTicks}%`;
  }

  // Watching: joined mid-match.
  const watching = isLive(s) && !!r && !r.mine;
  show("watching", watching);
  if (watching) setText($("watching"), "You joined mid-match, so you're watching this one. You'll drive from the next match.");

  // Standings.
  const st = $("standings");
  if (rows.length && (driving || s.phase === "stageResults")) {
    st.hidden = false;
    setHtml(
      st,
      rows
        .map((x, i) => {
          const pts = s.tally[x.id]?.points ?? 0;
          return `<li class="${x.id === shell.me ? "me" : ""}${x.finished ? " home" : ""}"><span class="pos">${i + 1}</span><i style="background:${colorOf(x.id)}"></i><span class="who">${nameOf(x.id)}</span><span class="what">${x.status}</span><span class="pts">${pts}</span></li>`;
        })
        .join(""),
    );
  } else st.hidden = true;

  // Keys hint and pedals.
  const touch = coarse.matches || controls.touched;
  show("keys-hint", !touch && !!mine && (s.phase === "countdown" || (s.phase === "racing" && clock < 5 * TICK_HZ)));
  show("pedals", touch && !!mine && driving);

  // The pause before the next stage.
  if (s.phase === "stageResults" && s.phaseDeadline !== null) {
    const left = Math.max(0, s.phaseDeadline - now);
    const next = s.stageNo + 1 < s.stages.length ? STAGES[s.stages[s.stageNo + 1]] : null;
    setText(
      $("sr-next"),
      next
        ? `Next: stage ${s.stageNo + 2}, ${next.name}, in ${Math.ceil(left / 1000)} s`
        : `Results in ${Math.ceil(left / 1000)} s`,
    );
    $("sr-bar").style.width = `${Math.min(100, (100 * left) / 6000)}%`;
  }
}

interface StandRow {
  id: string;
  finished: boolean;
  status: string;
  key: number;
}

/** Everyone in the stage, best first: home (fastest first), then by checkpoint and distance. */
function standings(s: GameState, r: ClientRace): StandRow[] {
  const out: StandRow[] = [];
  for (const id of r.seats) {
    let cp = 0;
    let x = 0;
    let finish = -1;
    let flags = 0;
    if (id === shell.me && r.mine) {
      const c = r.mine.car;
      cp = c.cp;
      x = c.x;
      finish = c.finish;
      flags = c.wreck > 0 ? F_WRECK : 0;
    } else {
      const g = r.ghosts.get(id)?.latest;
      if (!g) continue;
      cp = g.cp;
      x = g.x;
      finish = g.finish;
      flags = g.flags;
    }
    const home = finish >= 0 || (flags & F_FINISHED) !== 0;
    const status = home
      ? `✓ ${formatTime(finish)}`
      : flags & F_AWAY
        ? "away"
        : flags & F_WRECK
          ? "wrecked"
          : cp
            ? `CP ${cp}`
            : "";
    out.push({ id, finished: home, status, key: home ? 1e9 - finish : cp * 1e6 + x });
  }
  out.sort((a, b) => b.key - a.key);
  void s;
  return out;
}

// ------------------------------------------------------------------ between stages and after the match

function board(s: GameState): void {
  // A stage's results.
  const sr = s.stageResult;
  const open = s.phase === "stageResults" && !!sr;
  show("stage-results", open);
  if (open && sr) {
    const solo = s.seats.length === 1;
    $("stage-results").classList.toggle("solo", solo);
    setText($("sr-kicker"), `Stage ${sr.stageNo + 1} of ${s.stages.length}`);
    setText($("sr-title"), STAGES[sr.stage].name);
    const log = app.log.find((l) => l.match === s.match && l.stage === sr.stageNo);
    let best = "";
    if (solo && log) {
      if (log.time < 0)
        best = log.best === null ? "Not finished this time." : `Not finished this time. Your best: ${formatTime(log.best)}`;
      else if (log.fresh) best = `New best: <b>${formatTime(log.time)}</b>`;
      else if (log.best !== null) best = `${formatTime(log.time)} · your best is <b>${formatTime(log.best)}</b>`;
    } else if (!solo) {
      const me = sr.rows.find((x) => x.id === shell.me);
      if (me)
        best = me.place ? `You came <b>${ordinal(me.place)}</b> for <b>${me.points}</b> points` : "You didn't finish this one.";
    }
    setHtml($("sr-best"), best);
    setHtml(
      $("sr-rows"),
      sr.rows
        .map(
          (x) =>
            `<tr class="${x.id === shell.me ? "me" : ""}"><td class="place">${x.place ? ordinal(x.place) : "—"}</td><td class="who"><i style="background:${colorOf(x.id)}"></i>${nameOf(x.id)}</td><td>${formatTime(x.time)}</td><td>${x.wrecks}</td><td class="pts">+${x.points}</td><td class="pts">${s.tally[x.id]?.points ?? 0}</td></tr>`,
        )
        .join(""),
    );
  }

  // The match's results.
  const done = s.phase === "results" && !!s.results && shell.screen === "game";
  show("results", done);
  if (!done || !s.results) return;
  const res = s.results;
  const host = s.hostId === shell.me;
  setText($("results-title"), res.solo ? "Your run" : `Match ${s.match}: results`);
  if (res.solo) {
    const me = res.rows[0];
    setHtml(
      $("results-line"),
      me ? `${me.finished} of ${s.stages.length} stages finished${me.finished ? ` in <b>${formatTime(me.time)}</b>` : ""}.` : "",
    );
    setHtml($("results-head"), `<tr><th></th><th>Stage</th><th>Time</th><th>Your best</th></tr>`);
    const log = app.log.filter((l) => l.match === s.match);
    setHtml(
      $("results-rows"),
      s.stages
        .map((stageIx, i) => {
          const l = log.find((x) => x.stage === i);
          const st = STAGES[stageIx];
          const best = l?.best ?? savedBest(st);
          return `<tr><td class="place">${i + 1}</td><td class="who">${esc(st.name)}</td><td>${l ? formatTime(l.time) : "—"}</td><td>${best === null ? "—" : formatTime(best)}${l?.fresh ? ' <span class="new">new</span>' : ""}</td></tr>`;
        })
        .join(""),
    );
  } else {
    const top = res.rows[0];
    const tied = res.rows.filter((x) => x.place === 1).length > 1;
    const line = !top
      ? ""
      : tied
        ? "A tie at the top!"
        : top.id === shell.me
          ? `You win with <b>${top.points}</b> points!`
          : `${nameOf(top.id)} wins with <b>${top.points}</b> points.`;
    setHtml($("results-line"), line);
    setHtml($("results-head"), `<tr><th></th><th>Driver</th><th>Points</th><th>Stages</th><th>Time</th><th>Wins</th></tr>`);
    setHtml(
      $("results-rows"),
      res.rows
        .map(
          (x) =>
            `<tr class="${x.id === shell.me ? "me" : ""}"><td class="place">${ordinal(x.place)}</td><td class="who"><i style="background:${colorOf(x.id)}"></i>${nameOf(x.id)}</td><td class="pts">${x.points}</td><td>${x.finished}/${s.stages.length}</td><td>${x.finished ? formatTime(x.time) : "—"}</td><td>${playerById(x.id)?.wins ?? 0}</td></tr>`,
        )
        .join(""),
    );
  }
  $("results-again").hidden = !host;
  $("results-lobby").hidden = !host;
  setText($("results-wait"), host ? "" : `Waiting for ${playerById(s.hostId)?.name ?? "the host"} to start the next match…`);
}

// ------------------------------------------------------------------ the page

// Buttons on the game screen give the keys back once clicked.
$("screen-game").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (b) b.blur();
});
// Escape leaves the chat box, so the keys drive again.
$("chat-dock").addEventListener("keydown", (e) => {
  if (e.key === "Escape") (e.target as HTMLElement).blur();
});
const chatToggle = $("chat-toggle");
function setChat(open: boolean): void {
  $("chat-dock").classList.toggle("open", open);
  chatToggle.setAttribute("aria-expanded", String(open));
}
setChat(window.innerWidth >= 900);
chatToggle.addEventListener("click", () => setChat(!$("chat-dock").classList.contains("open")));
addEventListener("resize", () => ready && view.resize());

shell.start();

// A dev aid: the race on this screen, from the console; a way to hold keys from a script
// (`__bs.hold(["ArrowRight"])`); and the frame time.
(globalThis as { __bs?: unknown }).__bs = {
  get attract() {
    return attract;
  },
  app,
  shell,
  get view() {
    return view;
  },
  /** Whether the 3D view has loaded. */
  get ready() {
    return ready;
  },
  moverPose,
  hold(codes: string[]) {
    let b = 0;
    for (const c of codes) {
      if (GAS_KEYS.includes(c)) b |= IN_GAS;
      if (BRAKE_KEYS.includes(c)) b |= IN_BRAKE;
    }
    controls.hold(b);
  },
  perf: () => ({ frameMs: +view.frameTime.toFixed(2), pixelRatio: view.pixelRatio }),
  /** Draws one frame now (for scripts, when the page gets no animation frames). */
  frame() {
    const now = performance.now();
    draw(now, app.lastFrame ? Math.min(0.1, (now - app.lastFrame) / 1000) : 1 / 60);
    app.lastFrame = now;
  },
  /** Draws at a fixed size (null: back to the screen's), for captures. */
  size: (w: number | null, h = 0) => view.setFixedSize(w ? { w, h } : null),
  /** The frame as an image, reframed (see `View.frameCapture`). */
  snapshot(shift = 0, lift = 0, zoom = 0) {
    if (shift || lift || zoom) view.frameCapture(shift, lift, zoom);
    return view.snapshot();
  },
  /** Draws `n` frames back to back, waiting for the GPU after each: ms per frame. */
  bench(n = 120) {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      draw(t0 + i * 16.7, 1 / 60);
      view.sync();
    }
    return +((performance.now() - t0) / n).toFixed(2);
  },
};
