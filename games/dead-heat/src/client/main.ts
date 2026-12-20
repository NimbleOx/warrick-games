import { unlockAudio } from "@warrick/kit/client/audio";
import { $, $$, esc, setHtml, setText } from "@warrick/kit/client/dom";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { createPilot, pilotHeld, type Pilot } from "../shared/ai";
import { DOWN_TICKS, LIVES, SEND_MS, TICK_HZ } from "../shared/constants";
import { speedAt } from "../shared/course";
import {
  SETTING_CHOICES,
  rankPlayers,
  type ClientMsg,
  type GameState,
  type PlayerState,
  type RaceSnapshot,
  type ServerMsg,
} from "../shared/protocol";
import {
  E_BACK,
  E_CRASHED,
  E_FINISHED,
  E_JUMPED,
  E_LANDED,
  E_OUT,
  E_PICKUP,
  E_SOLID,
  E_SPRUNG,
  MIN_RISE,
  newRunner,
  type RunnerState,
} from "../shared/runner";
import { Attract } from "./attract";
import { fontHas } from "./font";
import { sfx } from "./audio";
import { Button } from "./input";
import { ClientRace, clockAt, type RaceEvent } from "./race";
import { DROP_DOWN_LEAD, Renderer, poseAt, type SceneDrop } from "./render";
import type { DrawRunner } from "./sprites";

// ------------------------------------------------------------------ app state

const app = {
  race: null as ClientRace | null,
  /** When this screen last sent its inputs. */
  sentAt: 0,
  /** When the last animation frame ran. */
  lastNow: 0,
  /** A message in the banner for a moment ("GO!", "You dropped an anvil…", "FASTER"). */
  flash: null as { html: string; until: number; cls: string; big: boolean } | null,
  /** The last countdown second shown, for its beep. */
  lastCount: 0,
  /** The speed step last announced. */
  speedStep: 0,
  /** Drops whose landing has been heard. */
  thudded: new Set<number>(),
  /** What each runner looks like on screen now (yours at the clock, the others behind it). */
  shown: new Map<string, RunnerState>(),
  /** A dev aid: a CPU pilot presses your button. */
  autopilot: null as Pilot | null,
  /** The round whose results were last cheered, so a reconnect doesn't cheer again. */
  cheered: "",
};

/** No animation frame for this long (ms): the page isn't animating (a hidden tab or pane). */
const STILL_MS = 200;
/** Speed steps announced as the pack speeds up, px per tick. */
const SPEED_STEPS = [3.5, 4, 4.5, 4.95];
/** More steps than this in one go (a tab coming back) and their sounds are left out. */
const QUIET_CATCHUP = 8;

/** What each droppable obstacle is called in a warning. */
const DROP_NAMES: Record<string, string> = { teeth: "slag teeth", anvil: "an anvil" };
const dropName = (kind: string): string => DROP_NAMES[kind] ?? `a ${kind}`;

/**
 * A ghost's tag on the course, in the tiny font: its name without a "CPU " in front (the roster
 * says that), five letters at most; and its initials, for a crowd.
 */
function tagOf(id: string): { name: string; initials: string } {
  const words = nameOf(id)
    .replace(/^cpu\s+/i, "")
    .toUpperCase()
    .split(/\s+/)
    .map((w) => Array.from(w).filter(fontHas).join(""))
    .filter(Boolean);
  const name = words.join(" ").slice(0, 5).trim();
  const initials = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "").slice(0, 2);
  const n = String(Math.max(1, (app.race?.runners.indexOf(id) ?? 0) + 1));
  return { name: name || n, initials: initials || n };
}

/** "A", "A and B", "A, B and C". */
function listOf(items: string[]): string {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "dead-heat",
  title: "Dead Heat",
  prefix: "dh",
  logo: "DEAD<br />HEAT",
  tagline: "A one-button runner race through the night-shift foundry.<br />Three lives. Last imp standing.",
  placeholder: "Imp",
  footer: "Hop, hold, survive. No accounts — just share a code.",
  playersLabel: "Runners",
  minPlayers: 1,
  soloLabel: "Run solo",
  rules: [
    "Everyone runs the same course at once. The others are ghosts: you can't bump them.",
    "One button: tap to hop, hold to jump higher. Space, a click or a tap.",
    "Three lives. A crash costs one; you blink back in and can't be hurt for a moment.",
    "Grab a hot rivet and something drops on everyone else.",
    "Last one standing wins the round: 1 point a second lasted, 10 for the win.",
  ],
  soloRules: [
    "You against three CPUs: one easy, one normal, one hard.",
    "One button: tap to hop, hold to jump higher. Space, a click or a tap.",
    "Three lives. Outlast them all: 1 point a second lasted, 10 for the win.",
  ],
  settings: {
    rounds: { label: "Rounds", fmt: (v: number) => `${v} rounds` },
    pickups: { label: "Pickups", fmt: (v: boolean) => (v ? "On" : "Off") },
  },
  choices: SETTING_CHOICES,
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s): string | null =>
    s.phase !== "lobby" && s.phase !== "gameover" ? "Leave this match? You'll drop out of the standings." : null,
  isLive: (s) => isLive(s),
});

const renderer = new Renderer($<HTMLCanvasElement>("game-canvas"));
const attract = new Attract($<HTMLCanvasElement>("attract"));
const button = new Button($("stage"), onKey, () => unlockAudio());
const coarse = window.matchMedia("(pointer: coarse)");

const serverNow = () => shell.serverNow();
const playerById = (id: string | null | undefined): PlayerState | undefined => shell.player(id);
const nameOf = (id: string): string => playerById(id)?.name ?? "someone";
const colorOf = (id: string): string => playerById(id)?.color ?? "#e8e8e8";

function isLive(s = shell.state): boolean {
  return !!s && (s.phase === "countdown" || s.phase === "running");
}

/** The race on screen, if it's the state's. */
function currentRace(s = shell.state): ClientRace | null {
  const r = app.race;
  return r && s && r.run === s.run ? r : null;
}

/** Whether runners are moving: running, or the countdown is over and the state saying so is on its way. */
function racing(s: GameState): boolean {
  return s.phase === "running" || (s.phase === "countdown" && !!s.timer && serverNow() >= s.timer.at);
}

/** The round's clock as drawn now (fractional ticks): held at the countdown's end, stopped at the round's. */
function viewTick(s: GameState, race: ClientRace): number {
  let t = clockAt(serverNow(), race.startAt);
  if (!racing(s)) {
    if (s.phase === "countdown" && s.timer) t = clockAt(s.timer.at, race.startAt);
    else if (s.endTick !== null) t = Math.min(t, s.endTick);
  }
  if (race.ended && race.mine) t = Math.min(t, race.mine.runner.tick - 1);
  if (s.endTick !== null && !isLive(s)) t = Math.min(t, s.endTick);
  return Math.max(0, t);
}

// ------------------------------------------------------------------ shell hooks

function onScreen(screen: Screen): void {
  button.capture = screen === "game";
  if (screen === "game") {
    // The lobby's start button keeps the focus as its screen goes: give the keys to the game.
    const active = document.activeElement;
    if (active instanceof HTMLElement && !$("screen-game").contains(active)) active.blur();
  } else {
    button.enabled = false;
    button.release();
  }
}

/** Left the game, or lost it for good. */
function onReset(): void {
  app.race = null;
  app.shown.clear();
  $("results").hidden = true;
  $("gameover").hidden = true;
}

function onWelcome(msg: ServerMsg): void {
  if (msg.t !== "welcome") return;
  setRace(msg.race);
}

function onMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case "race":
      setRace(msg.race);
      break;
    case "f": {
      const race = app.race;
      if (!race || race.run !== msg.run) return;
      race.frame(msg, clockAt(serverNow(), race.startAt), (e) => raceEvent(e, performance.now(), true));
      break;
    }
  }
}

function setRace(snap: RaceSnapshot | null): void {
  if (!snap) {
    app.race = null;
    return;
  }
  const fresh = app.race?.run !== snap.run;
  app.race = new ClientRace(snap, shell.me, app.race);
  if (fresh) {
    app.thudded.clear();
    app.shown.clear();
    app.speedStep = 0;
    app.flash = null;
    button.clear();
  }
  // Drops already settled are old news: don't thud for ones that are down already.
  const tick = clockAt(serverNow(), snap.startAt);
  for (const [i] of app.race.settled) {
    const o = app.race.course.pickups[i]?.drop;
    if (o && o.at - DROP_DOWN_LEAD <= tick) app.thudded.add(i);
  }
}

function onState(s: GameState, prev: GameState | null): void {
  if (s.phase === "lobby") app.race = null;
  // Cheers, once per round (not again on a reconnect into the results).
  const key = `${s.code}:${s.run}:${s.phase}`;
  if (prev && prev.phase !== s.phase && app.cheered !== key) {
    app.cheered = key;
    const mine = s.players.find((p) => p.id === shell.me);
    if (s.phase === "roundover" && mine?.won) sfx.roundWin();
    if (s.phase === "gameover" && mine && !mine.spectator) {
      const ranked = s.players.filter((p) => !p.spectator).sort(rankPlayers);
      if (ranked[0]?.id === shell.me) sfx.matchWin();
    }
  }
  if (s.phase !== "running" && s.phase !== "countdown") button.release();
  render();
}

// ------------------------------------------------------------------ the loop

function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = app.lastNow ? Math.min(250, now - app.lastNow) : 16;
  app.lastNow = now;
  if (shell.screen === "home") {
    attract.frame(now);
    return;
  }
  if (shell.screen !== "game") return;
  step(now);
  const covered = !$("results").hidden || !$("gameover").hidden;
  if (!covered) draw(now, dt);
  hud(now);
}

/** Steps your runner to the clock and sends your inputs. */
function step(now: number): void {
  const s = shell.state;
  const race = currentRace(s);
  const mine = race?.mine ?? null;
  const running = !!s && !!mine && isLive(s) && !race!.ended;
  button.enabled = running && mine!.runner.phase !== "out" && mine!.runner.phase !== "done";
  if (!s || !race || !mine || !running) return;
  if (!racing(s)) {
    // Presses during the countdown don't queue up: the button as it is at GO counts.
    button.clear();
    return;
  }
  const target = Math.floor(clockAt(serverNow(), race.startAt)) + 1;
  const pilot = app.autopilot;
  const read = pilot ? (r: Readonly<RunnerState>) => pilotHeld(pilot, race.course, r, mine.drops) : () => button.read();
  const quiet = target - mine.runner.tick > QUIET_CATCHUP;
  race.advance(target, read, (e) => raceEvent(e, now, !quiet));
  if (now - app.sentAt >= SEND_MS) {
    const msg = race.message();
    if (msg && shell.send(msg)) race.sent(msg);
    app.sentAt = now;
  }
}

/** Sounds and banners for what happened. */
function raceEvent(e: RaceEvent, now: number, loud: boolean): void {
  const race = app.race;
  if (!race) return;
  switch (e.k) {
    case "step": {
      if (!loud) return;
      const ev = e.ev;
      // Held past a hop: it's a long jump.
      if (e.r.rise === MIN_RISE + 3 && e.r.held) sfx.long();
      if (!ev) return;
      if (ev & E_CRASHED) {
        if (ev & E_OUT) sfx.out();
        else sfx.crash();
      } else if (ev & E_SPRUNG) sfx.spring();
      else if (ev & E_JUMPED) sfx.hop();
      else if (ev & E_LANDED) sfx.land();
      if (ev & E_BACK) sfx.back();
      if (ev & E_SOLID) sfx.solid();
      if (ev & E_PICKUP) sfx.touch();
      if (ev & E_FINISHED) {
        sfx.finish();
        flash(`<b>FINISHED</b> most lives left wins`, now, 2000);
      }
      break;
    }
    case "drop": {
      if (!loud) return;
      sfx.warn();
      break;
    }
    case "took": {
      const o = race.course.pickups[e.i]?.drop;
      const others = e.takers.filter((id) => id !== shell.me).map((id) => esc(nameOf(id)));
      const who = listOf(["You", ...others]);
      const on = others.length ? "everyone else" : "everyone";
      if (loud) sfx.took();
      flash(`<b>RIVET!</b> ${who} dropped ${esc(dropName(o?.kind ?? ""))} on ${on}`, now, 2000, "good");
      break;
    }
    case "corrected": {
      if (loud && e.after.lives < e.before.lives) sfx.crash();
      break;
    }
    case "settled":
      break;
  }
}

/** A message for a moment: a slim line in the HUD's band, or (`big`, GO! only) the big banner. */
function flash(html: string, now: number, ms: number, cls = "", big = false): void {
  app.flash = { html, until: now + ms, cls, big };
}

let lastDrawTick = 0;

function draw(now: number, dt: number): void {
  const s = shell.state;
  const race = currentRace(s);
  if (!s || !race) return;
  const tick = viewTick(s, race);
  lastDrawTick = tick;
  const camX = Renderer.camX(tick);
  const moving = racing(s);
  const runners: DrawRunner[] = [];
  app.shown.clear();

  // The others, each a little behind the clock, where the course was then.
  for (const g of race.ghosts.values()) {
    if (moving) g.ease(dt);
    const gt = moving ? Math.max(0, tick - g.delay) : tick;
    const cache = new Map<number, RunnerState>();
    const lookup = (t: number): RunnerState => {
      let r = cache.get(t);
      if (!r) {
        r = g.stateAt(t, newRunner());
        cache.set(t, r);
      }
      return r;
    };
    const pose = poseAt(lookup, gt, camX, { color: colorOf(g.id), ghost: true, ...tagOf(g.id) });
    if (pose) runners.push(pose);
    app.shown.set(g.id, lookup(Math.floor(gt)));
  }
  // You, at the clock.
  const mine = race.mine;
  if (mine) {
    const lookup = (t: number) => mine.stateAt(t) ?? (t >= mine.runner.tick ? mine.runner : undefined);
    const pose = poseAt(lookup, Math.min(tick, mine.runner.tick), camX, { color: colorOf(shell.me), ghost: false });
    if (pose) runners.push(pose);
    app.shown.set(shell.me, mine.runner);
  }

  // Drops: the ones on your course (or, watching, every one), falling as they come.
  const drops: SceneDrop[] = [];
  for (const [i, takers] of race.settled) {
    if (!takers.length) continue;
    const o = race.course.pickups[i]?.drop;
    if (!o) continue;
    const onMe = !!mine && !takers.includes(shell.me);
    if (mine && !onMe) continue;
    drops.push({ o, mine: onMe || !mine });
    if (!app.thudded.has(i) && tick >= o.at - DROP_DOWN_LEAD) {
      app.thudded.add(i);
      if (onMe) sfx.thud();
    }
  }
  // Pickups not settled (and not touched by you yet) still hang there.
  const pickups = race.course.pickups
    .filter((p) => !race.takersOf(p.i) && !(mine && mine.runner.got & (1 << p.i)) && tick <= p.until + 30)
    .map((p) => ({ x: p.x, y: p.y }));

  renderer.draw({ course: race.course, tick, runners, drops, pickups, now });
}

// ------------------------------------------------------------------ HUD

function hud(now: number): void {
  const s = shell.state;
  if (!s) return;
  const race = currentRace(s);
  renderRoster(s, race);
  const tick = race ? Math.max(0, viewTick(s, race)) : 0;
  setHtml($("hud-round"), s.round ? `Round <b>${s.round}/${s.settings.rounds}</b>` : "");
  setText($("hud-clock"), race ? formatTicks(Math.min(tick, race.course.ticks)) : "");
  const speed = speedAt(Math.floor(tick));
  const step = SPEED_STEPS.filter((v) => speed >= v).length;
  const bars = "▮".repeat(step + 1) + "▯".repeat(SPEED_STEPS.length - step);
  setHtml($("hud-speed"), race && isLive(s) ? `Speed <span class="bars">${bars}</span>` : "");
  if (race && racing(s) && step > app.speedStep) {
    app.speedStep = step;
    if (tick > 60) flash(`<b>FASTER</b> the pack is speeding up`, now, 1200);
  }
  const left = $("hud-left");
  if (race && isLive(s)) {
    const toGo = Math.max(0, (race.course.ticks - tick) / TICK_HZ);
    setHtml(left, `<span class="togo">${toGo.toFixed(0)} s to the end</span>`);
  } else setHtml(left, "");
  renderWarn(s, race, tick);
  renderBanner(s, race, now);
}

/** m:ss.t for a tick count. */
function formatTicks(ticks: number): string {
  const tenths = Math.floor((Math.max(0, ticks) * 10) / TICK_HZ);
  const m = Math.floor(tenths / 600);
  const sec = Math.floor((tenths % 600) / 10);
  return `${m}:${String(sec).padStart(2, "0")}.${tenths % 10}`;
}

/** Every runner's lives, all the time. */
function renderRoster(s: GameState, race: ClientRace | null): void {
  const ids = race ? race.runners : s.players.filter((p) => !p.spectator).map((p) => p.id);
  const rows = ids.map((id) => {
    const p = playerById(id);
    const r = app.shown.get(id) ?? (race?.mine && id === shell.me ? race.mine.runner : undefined);
    const lives = r ? r.lives : LIVES;
    const phase = r?.phase ?? "run";
    const pips = Array.from({ length: LIVES }, (_, i) => `<i class="${i < lives ? "on" : ""}"></i>`).join("");
    const tags = [
      id === shell.me ? `<span class="tag tag-you">you</span>` : "",
      p?.cpu ? `<span class="tag">CPU</span>` : "",
      p && !p.cpu && !p.connected ? `<span class="tag">away</span>` : "",
      !p ? `<span class="tag">left</span>` : "",
    ].join("");
    const state =
      phase === "out" ? "out" : phase === "blink" ? "blink" : phase === "down" ? "down" : phase === "done" ? "done" : "";
    const label = { out: "OUT", blink: "blinking", down: "crashed", done: "finished", "": "" }[state];
    return `<li class="${state} ${id === shell.me ? "you" : ""}" title="${esc(p?.name ?? "")}: ${lives} ${lives === 1 ? "life" : "lives"}${label ? `, ${label}` : ""}">
      <span class="who"><span class="chip" style="background:${p?.color ?? "#888"}"></span><span class="pname" title="${esc(p?.name ?? "")}">${esc(p ? (p.cpu ? p.name.replace(/^cpu\s+/i, "") : p.name) : "Gone")}</span></span>
      <span class="life"><span class="pips" aria-label="${lives} lives">${pips}</span>${label ? `<span class="pstate">${label}</span>` : `<span class="tags">${tags}</span>`}</span>
    </li>`;
  });
  // At most four to a row: eight runners make two rows.
  const roster = $("roster");
  const cols = String(ids.length <= 4 ? Math.max(1, ids.length) : Math.ceil(ids.length / 2));
  if (roster.style.getPropertyValue("--cols") !== cols) roster.style.setProperty("--cols", cols);
  setHtml(roster, rows.join(""));
}

/** Something dropping on you: what, from whom, and how soon. */
function renderWarn(s: GameState, race: ClientRace | null, tick: number): void {
  const el = $("warn");
  const mine = race?.mine;
  // Only for a runner it can still land on: not out, not over the line. The seconds count to
  // the tick the pack reaches the slot (the drop's `at`).
  if (!race || !mine || !isLive(s) || mine.runner.phase === "out" || mine.runner.phase === "done") {
    el.hidden = true;
    return;
  }
  const lines: string[] = [];
  for (const [i, takers] of race.settled) {
    if (!takers.length || takers.includes(shell.me)) continue;
    const o = race.course.pickups[i]?.drop;
    if (!o || tick > o.at) continue;
    const secs = Math.max(0, (o.at - tick) / TICK_HZ);
    const from = listOf(takers.map((id) => `<b style="color:${colorOf(id)}">${esc(nameOf(id))}</b>`));
    lines.push(
      `<span class="warn-mark">!</span> ${esc(dropName(o.kind)).toUpperCase()} from ${from} <span class="warn-secs">${secs.toFixed(1)} s</span>`,
    );
  }
  el.hidden = lines.length === 0;
  if (lines.length) setHtml(el, lines.join("<br />"));
}

function renderBanner(s: GameState, race: ClientRace | null, now: number): void {
  const el = $("banner");
  const show = (html: string, cls = "") => {
    setHtml(el, html);
    el.className = `banner ${cls}`;
    el.hidden = false;
  };
  const mine = race?.mine ?? null;
  const me = playerById(shell.me);
  if (s.phase === "countdown" && race && !racing(s)) {
    const secs = Math.max(1, Math.ceil(((s.timer?.at ?? 0) - serverNow()) / 1000));
    if (secs !== app.lastCount) {
      app.lastCount = secs;
      sfx.count();
    }
    const resuming = (mine?.runner.tick ?? 0) > 0;
    const hint = !mine
      ? "You'll run from the next round"
      : resuming
        ? "Going on from where you were"
        : coarse.matches
          ? "Tap to hop · hold to jump higher"
          : "Space or click to jump · hold to jump higher";
    show(`<span class="count">${secs}</span>${hint}`);
    return;
  }
  if (app.lastCount) {
    app.lastCount = 0;
    if (isLive(s)) {
      sfx.go();
      flash(`<span class="count">GO!</span>`, now, 600, "", true);
    }
  }
  const ticker = $("ticker");
  const line = (html: string, cls = "") => {
    setHtml(ticker, html);
    ticker.className = `ticker ${cls}`;
    ticker.hidden = false;
  };
  ticker.hidden = true;
  if (!isLive(s) || !race) {
    el.hidden = true;
    return;
  }
  // GO! is the countdown's last word: big, for a moment, over the clear run-up.
  if (app.flash?.big && now < app.flash.until) return show(app.flash.html, app.flash.cls);
  // Out, or watching: the big banner, out of the way at the bottom.
  if (!mine || mine.runner.phase === "out") {
    const running = race.runners.filter((id) => {
      const r = app.shown.get(id);
      return r && r.phase !== "out" && r.phase !== "done";
    }).length;
    const why = mine
      ? "<b>OUT</b> · watching the rest"
      : me?.spectator
        ? "Watching"
        : "Watching · you'll run from the next round";
    show(`${why}<small>${running} still running</small>`, "watching");
    return;
  }
  el.hidden = true;
  // While you run: one slim line in the HUD's top band, never over the road ahead.
  const r = mine.runner;
  if (r.phase === "down") {
    const left = Math.max(0, (DOWN_TICKS - r.pt) / TICK_HZ);
    return line(`<b>CRASHED</b> ${r.lives} ${r.lives === 1 ? "life" : "lives"} left · back in ${left.toFixed(1)} s`, "bad");
  }
  if (app.flash && now < app.flash.until) return line(app.flash.html, app.flash.cls);
  if (r.phase === "blink") return line(`<b>BLINKING</b> can't be hurt till the road clears`, "blink");
  if (r.phase === "done") return line(`<b>FINISHED</b> waiting for the round to end`);
}

// ------------------------------------------------------------------ results and standings

function render(): void {
  const s = shell.state;
  if (!s || shell.screen !== "game") return;
  renderResults(s);
  renderGameOver(s);
}

interface Row {
  p: PlayerState;
  place: number;
}

/** The round's runners in order: winners, then how long they lasted, then lives. */
function roundRows(s: GameState): Row[] {
  const ran = s.players.filter((p) => p.lasted !== null && (s.runners.includes(p.id) || !p.spectator));
  ran.sort((a, b) => Number(b.won) - Number(a.won) || (b.lasted ?? 0) - (a.lasted ?? 0) || b.livesLeft - a.livesLeft);
  const rows: Row[] = [];
  ran.forEach((p, i) => {
    const prev = ran[i - 1];
    const tie = prev && prev.won === p.won && prev.lasted === p.lasted && prev.livesLeft === p.livesLeft;
    rows.push({ p, place: tie ? rows[i - 1].place : i + 1 });
  });
  return rows;
}

function renderResults(s: GameState): void {
  const open = s.phase === "roundover";
  $("results").hidden = !open;
  if (!open) return;
  const rows = roundRows(s);
  const winners = s.winners.map((id) => playerById(id)).filter((p): p is PlayerState => !!p);
  const heat = winners.length > 1;
  setHtml($("results-title"), heat ? "DEAD HEAT" : `Round ${s.round} of ${s.settings.rounds}`);
  const names = (ps: PlayerState[]) =>
    listOf(ps.map((p) => `<b style="color:${p.color}">${p.id === shell.me ? "You" : esc(p.name)}</b>`));
  setHtml(
    $("results-line"),
    winners.length === 0
      ? "Nobody made it."
      : heat
        ? `${names(winners)} share round ${s.round}.`
        : `${names(winners)} ${winners[0].id === shell.me ? "are" : "is"} the last one standing.`,
  );
  setHtml(
    $("results-rows"),
    rows
      .map(({ p, place }) => {
        const pips = Array.from({ length: LIVES }, (_, i) => `<i class="${i < p.livesLeft ? "on" : ""}"></i>`).join("");
        return `<tr class="${p.won ? "winner" : ""} ${p.id === shell.me ? "you" : ""}">
          <td>${place}</td>
          <td><span class="pcell"><span class="chip" style="background:${p.color}"></span>${esc(p.name)}${p.won ? ` <span class="crown" title="Won the round">★</span>` : ""}</span></td>
          <td>${formatTicks(p.lasted ?? 0)}</td>
          <td><span class="pips">${pips}</span></td>
          <td>${p.gained ? `+${p.gained}` : "0"}</td>
          <td>${p.score}</td></tr>`;
      })
      .join(""),
  );
  const last = s.round >= s.settings.rounds;
  setHtml($("results-next"), `${last ? "Final standings" : `Round ${s.round + 1}`} in <span data-countdown></span> s`);
  tickResults(s);
}

function tickResults(s = shell.state): void {
  if (!s || s.phase !== "roundover") return;
  const secs = s.timer ? Math.max(0, Math.ceil((s.timer.at - serverNow()) / 1000)) : 0;
  for (const el of $$("[data-countdown]")) setText(el, String(secs));
}

function renderGameOver(s: GameState): void {
  const open = s.phase === "gameover";
  $("gameover").hidden = !open;
  if (!open) return;
  const ranked = s.players.filter((p) => !p.spectator).sort(rankPlayers);
  const top = ranked.filter((p) => ranked[0] && rankPlayers(p, ranked[0]) === 0);
  setHtml(
    $("gameover-winner"),
    top.length === 0
      ? ""
      : top.length > 1
        ? `A dead heat: ${listOf(top.map((p) => `<b style="color:${p.color}">${esc(p.name)}</b>`))} share the match.`
        : `<b style="color:${top[0].color}">${esc(top[0].name)}</b> ${top[0].id === shell.me ? "win" : "wins"} the match.`,
  );
  let place = 0;
  setHtml(
    $("gameover-rows"),
    ranked
      .map((p, i) => {
        if (i === 0 || rankPlayers(p, ranked[i - 1]) !== 0) place = i + 1;
        return `<tr class="${place === 1 ? "winner" : ""} ${p.id === shell.me ? "you" : ""}">
        <td>${place}</td>
        <td><span class="pcell"><span class="chip" style="background:${p.color}"></span>${esc(p.name)}${p.cpu ? ` <span class="tag">CPU</span>` : ""}</span></td>
        <td>${p.score}</td><td>${p.wins}</td></tr>`;
      })
      .join(""),
  );
  const back = $<HTMLButtonElement>("gameover-lobby");
  const host = shell.canHost(s);
  back.disabled = !host;
  back.textContent = host ? "Back to lobby" : `Waiting for ${playerById(s.hostId)?.name ?? "the host"}…`;
}

// ------------------------------------------------------------------ keys and buttons

function onKey(_code: string): void {
  if (shell.screen === "game") unlockAudio();
}

function wire(): void {
  // Buttons on the game screen give the keys back to the game once clicked.
  $("screen-game").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (b && !b.closest("form")) b.blur();
  });
}

wire();
shell.start();
requestAnimationFrame(frame);

// A hidden tab or pane doesn't run animation frames: keep your runner on the clock (and inputs
// going) from a timer, and the HUD with it.
setInterval(() => {
  const now = performance.now();
  if (shell.screen === "game" && now - app.lastNow > STILL_MS) {
    step(now);
    hud(now);
  }
  tickResults();
}, 50);

if (import.meta.env.DEV) {
  Object.assign(window, {
    __dh: {
      app,
      shell,
      renderer,
      button,
      /** A CPU pilot presses your button ("easy", "normal", "hard"), or your hands again with null. */
      autopilot(level: CpuLevel | null) {
        app.autopilot = level ? createPilot(level, 1) : null;
      },
      /** The race as this screen has it: your runner (packed), the ghosts, the drops, the clock. */
      state() {
        const s = shell.state;
        const race = app.race;
        return {
          phase: s?.phase,
          round: s?.round,
          run: s?.run,
          drawTick: Math.round(lastDrawTick),
          clock: race ? Math.round(clockAt(serverNow(), race.startAt)) : null,
          mine: race?.mine
            ? { tick: race.mine.runner.tick, lives: race.mine.runner.lives, phase: race.mine.runner.phase, y: race.mine.runner.y }
            : null,
          race: race?.describe() ?? null,
          rtt: shell.rtt,
        };
      },
    },
  });
}
