/**
 * Bow Out's screen: the kit's shell around one canvas (`render.ts`), the round as this screen
 * knows it (`scene.ts`), the pointer's draw (`input.ts`), the dodge buttons and keys, the HUD,
 * sounds and the results. The room runs the round: this screen draws its snapshots and frames
 * and sends only what the player does. Your own bow arm and the arc preview follow the pointer
 * at once; everything else waits for the room.
 *
 * Frames and their events are applied as they arrive; countdown beeps and the draw's resends run
 * on a timer. Animation frames only draw.
 */

import { $, esc, setHtml, setText } from "@warrick/kit/client/dom";
import { Feed } from "@warrick/kit/client/hud";
import { formatClock } from "@warrick/kit/client/format";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { ARENAS } from "../shared/arenas";
import {
  A_HEAVY,
  ARROWS,
  DODGE_TICKS,
  DRAW_FULL_TICKS,
  NOCK_TICKS,
  PART_HEAD,
  PLAYER_COLORS,
  SIM_HZ,
  ST_DOWN,
  ST_DUCK,
  ST_GONE,
  ST_HOP,
  ST_OUT,
  ST_RISE,
  ST_STAND,
  chargeAt,
  type ArrowKind,
  type Dodge,
} from "../shared/constants";
import {
  SETTING_CHOICES,
  TEAMS,
  type ClientMsg,
  type GameState,
  type PlayerState,
  type ServerMsg,
  type Snapshot,
} from "../shared/protocol";
import { Attract } from "./attract";
import { Aimer } from "./input";
import { Renderer, kindColor, kindIcon, skyColor, type Look, type MyAim, type SeatLook } from "./render";
import { Scene, type SceneEvent } from "./scene";
import { hitSound, sfx } from "./sfx";

// ------------------------------------------------------------------ app state

/** The draws sent while the aim moves, at most this many a second. */
const DRAW_HZ = 12;
/** The last stretch of a round, when the clock goes red (ticks). */
const LOW_TICKS = 15 * SIM_HZ;

const app = {
  scene: null as Scene | null,
  /** Your draw: whether one is under way, the aim and power, and when it began (performance.now; 0: not yet). */
  aim: {
    active: false,
    angle: 0,
    power: 0,
    drawStart: 0,
    lastSent: 0,
    sentAngle: NaN,
    sentPower: NaN,
    /** The last tenth of the charge the creak sounded for. */
    creak: -1,
  },
  /** The countdown's beeps: the run they're for, the last second beeped, and the run "go" sounded for. */
  beepRun: -1,
  beepSec: 0,
  goRun: -1,
  /** When the round opened (performance.now), for the "Loose!" banner. */
  goAt: 0,
  /** How you went out this round, for the notice. */
  myOut: null as { run: number; text: string } | null,
  lastFrame: 0,
  /** The last round result that sounded. */
  heardLast: "",
};

const feed = new Feed("feed");

const arenaName = (i: number) => ARENAS[i % ARENAS.length]?.name ?? "";

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "bow-out",
  title: "Bow Out",
  prefix: "bo",
  logo: "BOW<br />OUT",
  tagline: "A wobbly archery duel for 2 to 4.<br />No accounts — just share a code.",
  placeholder: "Archer",
  footer: "Draw, loose, hop and duck. Last archer standing takes the round.",
  playersLabel: "Archers",
  colors: PLAYER_COLORS,
  minPlayers: 1,
  maxPlayers: 4,
  soloLabel: "Play solo",
  rules: [
    "Drag back anywhere on the arena to draw, and let go to loose. The drag aims, its length sets the power, and a longer draw shoots harder.",
    "Hop (W, ↑ or Space) and an arrow passes under you; duck (S or ↓) and it passes over. One cooldown for both.",
    "Head shots hurt most. Knock an archer off their platform and they're out.",
    "Shoot a crate as it drifts down for a special arrow: an Anvil, a Fork or a Skipper.",
    "The last archer (or team) standing takes the round. First to the round target wins.",
  ],
  soloRules: [
    "You against CPU rivals: set how many and how good with Solo rivals.",
    "Drag back anywhere on the arena to draw, and let go to loose. The drag aims, its length sets the power.",
    "Hop (W, ↑ or Space) or duck (S or ↓) to dodge. Shoot crates for special arrows.",
  ],
  settings: {
    mode: { label: "Mode", fmt: (v: string) => (v === "teams" ? "Two teams" : "Free-for-all") },
    rounds: { label: "First to", fmt: (v: number) => `${v} rounds` },
    arena: { label: "Arena", fmt: (v: string) => (v === "shuffle" ? "Shuffle" : (ARENAS.find((a) => a.id === v)?.name ?? v)) },
    rivals: { label: "Solo rivals", fmt: (v: number) => `${v} rival${v === 1 ? "" : "s"}` },
    rivalLevel: { label: "Solo rival level", fmt: (v: string) => v[0].toUpperCase() + v.slice(1) },
  },
  choices: SETTING_CHOICES,
  playerTags: (p, s) => {
    if (s.settings.mode !== "teams" || p.spectator) return "";
    const team = TEAMS[p.team] ?? TEAMS[0];
    const can = p.id === shell.me || shell.canHost(s);
    const title = can ? `Move to ${TEAMS[1 - p.team]?.name ?? "the other team"}` : team.name;
    return `<button class="tag team-tag" data-team="${esc(p.id)}" style="--c:${team.color}" title="${esc(title)}" ${can ? "" : "disabled"}>${team.short}</button>`;
  },
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s): string | null => (isLive(s) && mySlot(s) >= 0 ? "Leave this match? Your archer comes out of it." : null),
  isLive: (s) => isLive(s),
});

const canvas = $<HTMLCanvasElement>("arena");
const renderer = new Renderer(canvas);
const attract = new Attract($<HTMLCanvasElement>("attract"));
const coarse = window.matchMedia("(pointer: coarse)");

function isLive(s = shell.state): boolean {
  return !!s && (s.phase === "countdown" || s.phase === "playing" || s.phase === "roundEnd");
}

/** Your slot in this match, or -1 (watching, or you left). */
function mySlot(s = shell.state): number {
  return s?.seats.find((x) => x.id === shell.me && !x.left)?.slot ?? -1;
}

/** The scene for the round on now (null before its snapshot arrives). */
function currentScene(s = shell.state): Scene | null {
  const sc = app.scene;
  return sc && s && sc.run === s.run ? sc : null;
}

function myArcher(s = shell.state) {
  const slot = mySlot(s);
  return slot >= 0 ? currentScene(s)?.archer(slot) : undefined;
}

function seatName(slot: number, s = shell.state): string {
  if (slot === mySlot(s)) return "You";
  return s?.seats[slot]?.name ?? "Someone";
}

function who(slot: number, s = shell.state): string {
  const seat = s?.seats[slot];
  return `<span class="who" style="color:${seat?.color ?? "#fff"}">${esc(seatName(slot, s))}</span>`;
}

function seatLooks(s: GameState): SeatLook[] {
  const out: SeatLook[] = [];
  for (const seat of s.seats) {
    const p: PlayerState | undefined = shell.player(seat.id);
    out[seat.slot] = {
      name: seat.name,
      color: seat.color,
      mark: s.settings.mode === "teams" ? (TEAMS[seat.side]?.color ?? seat.color) : seat.color,
      away: !seat.cpu && !seat.left && (!p || !p.connected),
    };
  }
  return out;
}

// ------------------------------------------------------------------ shell hooks

function onScreen(screen: Screen): void {
  attract.run(screen === "home" && document.visibilityState === "visible");
  if (screen === "game") {
    // The lobby's start button keeps the focus as its screen goes: give the keys to the game.
    const active = document.activeElement;
    if (active instanceof HTMLElement && !$("screen-game").contains(active)) active.blur();
  } else aimer.abort();
  const s = shell.state;
  if (s) board(s);
}

document.addEventListener("visibilitychange", () => {
  attract.run(shell.screen === "home" && document.visibilityState === "visible");
});

function onReset(): void {
  app.scene = null;
  app.myOut = null;
  aimer.abort();
  resetAim();
  feed.clear();
}

function onWelcome(msg: ServerMsg): void {
  if (msg.t !== "welcome") return;
  // After a reconnect the snapshot replaces everything.
  const snap = (msg as unknown as { snap?: Snapshot | null }).snap ?? null;
  aimer.abort();
  resetAim();
  setScene(snap);
}

function onMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case "round":
      feed.clear();
      app.myOut = null;
      aimer.abort();
      resetAim();
      setScene(msg.snap);
      break;
    case "frame": {
      const sc = app.scene;
      if (!sc || sc.run !== msg.run) break;
      const now = performance.now();
      sc.frame(msg.f, now);
      correctDraw(now);
      break;
    }
  }
}

function setScene(snap: Snapshot | null): void {
  if (!snap) {
    app.scene = null;
    return;
  }
  const sc = new Scene(snap, performance.now());
  sc.listener = onEvent;
  app.scene = sc;
}

function onState(s: GameState, prev: GameState | null): void {
  if (s.phase === "lobby") app.scene = null;
  if (!isLive(s) || s.phase === "roundEnd") {
    aimer.abort();
    resetAim();
  }
  // A round (or the match) just ended: its sound.
  const key = s.last ? `${s.run}:${s.last.round}` : "";
  if (key && key !== app.heardLast) {
    const fresh = !!prev && prev.last?.round !== s.last?.round;
    app.heardLast = key;
    if (fresh && shell.screen === "game") {
      const side = s.seats[mySlot(s)]?.side ?? null;
      if (s.phase === "results" && s.results) {
        if (side === null) sfx.roundDraw();
        else if (s.results.side === side) sfx.matchWon();
        else sfx.matchLost();
      } else if (s.last!.side === null) sfx.roundDraw();
      else if (side === null) sfx.roundWon();
      else if (s.last!.side === side) sfx.roundWon();
      else sfx.roundLost();
    }
  }
  const stage = $("stage");
  stage.style.background = skyColor(ARENAS[s.arena % ARENAS.length]?.theme ?? 0);
  board(s);
}

// ------------------------------------------------------------------ events from the round

function onEvent(ev: SceneEvent): void {
  const s = shell.state;
  if (!s || shell.screen !== "game") return;
  const me = mySlot(s);
  switch (ev.e) {
    case "shot":
      sfx.loose(ev.pw / 100, ev.by === me, ev.kind);
      break;
    case "hit":
      hitSound(ev.part, ev.on === me || ev.by === me);
      if (ev.part === PART_HEAD && ev.by >= 0 && ev.by !== ev.on) feed.push(`${who(ev.by)} ➶ head shot on ${who(ev.on)}`);
      break;
    case "stick":
      sfx.stick(ev.kind === A_HEAVY);
      break;
    case "bounce":
      sfx.bounce();
      break;
    case "split":
      sfx.split();
      break;
    case "crate":
      sfx.crate();
      break;
    case "claim":
      sfx.claim(ev.by === me);
      feed.push(`${who(ev.by)} grabbed an <b style="color:${kindColor(ev.kind)}">${ARROWS[ev.kind].name}</b>`);
      break;
    case "dodge":
      if (ev.k === "hop") sfx.hop();
      else sfx.duck();
      break;
    case "down":
      sfx.down();
      break;
    case "land":
      sfx.land();
      break;
    case "out": {
      sfx.out(ev.on === me);
      const by = ev.by >= 0 && ev.by !== ev.on ? ev.by : -1;
      let line: string;
      if (ev.how === "left") line = `${who(ev.on)} left the match`;
      else if (ev.how === "fall") line = by >= 0 ? `${who(by)} knocked ${who(ev.on)} off` : `${who(ev.on)} fell off`;
      else line = by >= 0 ? `${who(by)} put ${who(ev.on)} out` : `${who(ev.on)} is out`;
      feed.push(line);
      if (ev.on === me) {
        const byName = by >= 0 ? esc(seatName(by, s)) : "";
        const text =
          ev.how === "fall"
            ? by >= 0
              ? `${byName} knocked you off your platform.`
              : "You fell off your platform."
            : by >= 0
              ? `${byName} put you out.`
              : "You're out.";
        app.myOut = { run: s.run, text };
      }
      break;
    }
    default:
      break;
  }
}

// ------------------------------------------------------------------ your draw

function resetAim(): void {
  const a = app.aim;
  a.active = false;
  a.drawStart = 0;
  a.sentAngle = NaN;
  a.sentPower = NaN;
  a.creak = -1;
}

/** Whether you can press to draw now (and why not, for the notice). */
function canDraw(s = shell.state): boolean {
  if (!s || s.phase !== "playing" || shell.screen !== "game") return false;
  const a = myArcher(s);
  return !!a && (a.s === ST_STAND || a.s === ST_HOP || a.s === ST_DUCK || a.s === ST_RISE);
}

function latency(): number {
  return Math.min(400, shell.rtt ?? 120);
}

/** What's left of your nock wait now, in ticks. */
function nockLeft(now: number): number {
  const sc = currentScene();
  const a = myArcher();
  if (!sc || !a) return 0;
  return Math.max(0, a.nk - ((now - sc.latestAt) * SIM_HZ) / 1000);
}

/** Send the draw if the aim moved (at most DRAW_HZ a second), or again while the room isn't drawing yet. */
function pushDraw(now: number): void {
  const a = app.aim;
  if (!a.active) return;
  if (now - a.lastSent < 1000 / DRAW_HZ) return;
  const me = myArcher();
  const moved = !(Math.abs(a.angle - a.sentAngle) < 0.004 && Math.abs(a.power - a.sentPower) < 0.01);
  const waiting = !me || me.dr === 0;
  if (!moved && !(waiting && now - a.lastSent > 150)) return;
  if (!shell.send({ t: "draw", a: Math.round(a.angle * 1000), p: Math.round(a.power * 100) })) return;
  a.lastSent = now;
  a.sentAngle = a.angle;
  a.sentPower = a.power;
  // The draw counts from now, once the bow is nocked.
  if (!a.drawStart && nockLeft(now) <= 0) a.drawStart = now;
}

/** A frame came: bring your draw's clock in line with the room's. */
function correctDraw(now: number): void {
  const a = app.aim;
  const me = myArcher();
  if (!a.active || !me) return;
  if (me.dr > 0 && me.dr < 100) {
    const ticks = (me.dr * DRAW_FULL_TICKS) / 100;
    const est = now - latency() - (ticks * 1000) / SIM_HZ;
    if (!a.drawStart || Math.abs(est - a.drawStart) > 70) a.drawStart = a.drawStart ? (a.drawStart + est) / 2 : est;
  } else if (me.dr === 0 && a.drawStart && now - a.drawStart > latency() + 200) {
    // The room isn't drawing (still nocking, or getting up): count again once it is.
    a.drawStart = 0;
  }
}

function drawTicks(now: number): number {
  const a = app.aim;
  return a.drawStart ? Math.max(0, ((now - a.drawStart) * SIM_HZ) / 1000) : 0;
}

const aimer = new Aimer(canvas, {
  can: () => canDraw(),
  move: (angle, power) => {
    const a = app.aim;
    if (!a.active) {
      resetAim();
      a.active = true;
      a.lastSent = 0;
    }
    a.angle = angle;
    a.power = power;
    pushDraw(performance.now());
  },
  release: (angle, power) => {
    if (app.aim.active) shell.send({ t: "loose", a: Math.round(angle * 1000), p: Math.round(power * 100) });
    resetAim();
  },
  cancel: () => {
    if (app.aim.active) shell.send({ t: "cancel" });
    resetAim();
  },
});

/** The draw's creak as it charges. */
function creak(now: number): void {
  const a = app.aim;
  if (!a.active || !a.drawStart) return;
  const c = chargeAt(drawTicks(now));
  const step = Math.floor(c * 10);
  if (step <= a.creak) return;
  a.creak = step;
  if (step >= 10) sfx.full();
  else if (step >= 2) sfx.creak(c);
}

// ------------------------------------------------------------------ dodging

function canDodge(s = shell.state): { ok: boolean; cd: number } {
  const a = myArcher(s);
  const sc = currentScene(s);
  if (!s || !a || !sc || s.phase !== "playing") return { ok: false, cd: 0 };
  const cd = Math.max(0, a.cd - ((performance.now() - sc.latestAt) * SIM_HZ) / 1000);
  return { ok: a.s === ST_STAND && cd <= 0, cd };
}

function dodge(k: Dodge): void {
  if (!canDodge().ok) return;
  shell.send({ t: "dodge", k });
}

for (const b of [$("btn-hop"), $("btn-duck")]) {
  const k = b.dataset.dodge as Dodge;
  b.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    b.classList.add("down");
    dodge(k);
  });
  const up = () => b.classList.remove("down");
  b.addEventListener("pointerup", up);
  b.addEventListener("pointerleave", up);
  b.addEventListener("pointercancel", up);
  // A keyboard press on the focused button (Space or Enter) is a click with no pointer.
  b.addEventListener("click", (e) => {
    if (e.detail === 0) dodge(k);
    else b.blur();
  });
}

const HOP_KEYS = new Set(["KeyW", "ArrowUp", "Space"]);
const DUCK_KEYS = new Set(["KeyS", "ArrowDown"]);

window.addEventListener("keydown", (e) => {
  if (shell.screen !== "game") return;
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
  // A focused button owns Space and Enter.
  if (t instanceof HTMLButtonElement && (e.code === "Space" || e.code === "Enter")) return;
  if (e.code === "Escape") {
    aimer.abort();
    return;
  }
  const hop = HOP_KEYS.has(e.code);
  const duck = DUCK_KEYS.has(e.code);
  if (!hop && !duck) return;
  e.preventDefault();
  if (e.repeat) return;
  dodge(hop ? "hop" : "duck");
});

// ------------------------------------------------------------------ timers (not animation frames)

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

function tick(): void {
  const now = performance.now();
  const s = shell.state;
  if (!s) return;
  if (app.aim.active && !canDraw(s)) {
    aimer.abort();
    resetAim();
  }
  pushDraw(now);
  creak(now);
  countdownSounds(s);
}
ticker(tick, 25);

function countdownSounds(s: GameState): void {
  const sc = currentScene(s);
  if (shell.screen !== "game" || !sc) return;
  const k = sc.kNow(performance.now());
  if (s.phase === "countdown" && k < s.goTick) {
    const sec = Math.ceil((s.goTick - k) / SIM_HZ);
    if (sec >= 1 && sec <= 3 && (app.beepRun !== s.run || app.beepSec !== sec)) {
      sfx.beep();
      app.beepRun = s.run;
      app.beepSec = sec;
    }
    return;
  }
  if ((s.phase === "playing" || s.phase === "countdown") && k >= s.goTick && app.goRun !== s.run && k - s.goTick < 30) {
    app.goRun = s.run;
    app.goAt = performance.now();
    sfx.go();
  }
}

// ------------------------------------------------------------------ drawing (animation frames: drawing only)

function loop(now: number): void {
  requestAnimationFrame(loop);
  const dt = app.lastFrame ? Math.min(0.1, (now - app.lastFrame) / 1000) : 0;
  app.lastFrame = now;
  if (shell.screen === "home") {
    attract.frame(now, dt);
    return;
  }
  if (shell.screen !== "game") return;
  const s = shell.state;
  if (!s) return;
  draw(s, now, dt);
  hud(s, now);
  feed.age(now);
}
requestAnimationFrame(loop);

function draw(s: GameState, now: number, dt: number): void {
  const sc = currentScene(s);
  if (!sc) {
    renderer.drawEmpty(ARENAS[s.arena % ARENAS.length]?.theme ?? 0, now);
    return;
  }
  const me = mySlot(s);
  const a = me >= 0 ? sc.archer(me) : undefined;
  let aim: MyAim | null = null;
  const d = aimer.drag;
  if (app.aim.active && a && d) {
    aim = {
      angle: app.aim.angle,
      power: app.aim.power,
      ticks: drawTicks(now),
      nock: Math.min(1, nockLeft(now) / NOCK_TICKS),
      kind: a.h as ArrowKind,
      drag: { x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1 },
    };
  }
  const look: Look = { seats: seatLooks(s), me, aim, labels: true };
  renderer.draw(sc, look, now, dt);
  canvas.classList.toggle("no-aim", !canDraw(s));
}

// ------------------------------------------------------------------ the HUD

function show(id: string, on: boolean): HTMLElement {
  const el = $(id);
  if (el.hidden === on) el.hidden = !on;
  return el;
}

function hud(s: GameState, now: number): void {
  const sc = currentScene(s);
  const me = mySlot(s);
  const mine = me >= 0 ? sc?.archer(me) : undefined;
  const k = sc ? sc.kNow(now) : 0;
  const teams = s.settings.mode === "teams";
  const mySide = me >= 0 ? s.seats[me]?.side : undefined;
  const inRound = s.phase === "countdown" || s.phase === "playing" || s.phase === "roundEnd";

  // The score: each side's round wins as pips, and every archer's health.
  const target = s.settings.rounds;
  const member = (slot: number, named: boolean) => {
    const seat = s.seats[slot];
    const a = sc?.archer(slot);
    const gone = !a || a.s === ST_OUT || a.s === ST_GONE || seat?.left;
    const hp = gone ? 0 : Math.max(0, a!.hp);
    const cls = hp > 50 ? "" : hp > 25 ? "mid" : "low";
    const name = slot === me ? "You" : esc(seat?.name ?? "?");
    const tag = seat?.left ? "left" : a?.s === ST_OUT || a?.s === ST_GONE ? "out" : "";
    const label = named ? `${name}${tag ? ` · ${tag}` : ""}` : tag || `${hp}`;
    return `<div class="member${gone ? " out" : ""}${named ? "" : " bare"}"><i style="background:${seat?.color}"></i><span class="mname">${label}</span><span class="hp" title="Health ${hp}"><b class="${cls}" style="width:${hp}%"></b></span></div>`;
  };
  const sideHtml = s.sides
    .map((side, i) => {
      const pips = Array.from({ length: target }, (_, j) => `<i class="${j < side.wins ? "on" : ""}"></i>`).join("");
      const members = s.seats.filter((seat) => seat.side === i).map((seat) => member(seat.slot, teams));
      const label = teams ? esc(side.name) : i === me ? "You" : esc(side.name);
      return `<div class="side${i === mySide ? " mine" : ""}" style="--c:${side.color}"><div class="side-head"><span class="side-name">${label}</span><span class="pips" title="${side.wins} of ${target} rounds">${pips}</span></div>${members.join("")}</div>`;
    })
    .join("");
  setHtml($("score"), s.phase === "lobby" ? "" : sideHtml);

  // Round, arena and clock.
  setText($("hud-round"), inRound ? `Round ${s.round} · ${arenaName(s.arena)}` : "");
  const clock = $("hud-clock");
  if (sc && (s.phase === "playing" || s.phase === "countdown")) {
    const left = Math.max(0, s.capTick - Math.max(k, s.goTick));
    setText(clock, formatClock(Math.ceil(left / SIM_HZ) * 1000));
    clock.classList.toggle("low", s.phase === "playing" && left < LOW_TICKS);
  } else {
    setText(clock, "");
    clock.classList.remove("low");
  }

  // The banner: the countdown, "Loose!", or the round's end.
  let big = "";
  let small = "";
  let kind = "";
  if (s.phase === "countdown" && sc && k < s.goTick) {
    big = String(Math.max(1, Math.ceil((s.goTick - k) / SIM_HZ)));
    small = `Round ${s.round} · ${esc(arenaName(s.arena))}`;
    kind = "count";
  } else if (s.phase === "playing" && app.goRun === s.run && now - app.goAt < 800) {
    big = "Loose!";
    kind = "go";
  } else if (s.phase === "roundEnd" && s.last) {
    const last = s.last;
    const side = last.side === null ? null : s.sides[last.side];
    if (!side) {
      big = "Draw!";
      small =
        last.how === "time" ? "Time's up with the health level: nobody scores" : "Everyone went down together: nobody scores";
      kind = "draw";
    } else {
      const you = last.side === mySide;
      big = you && !teams ? `You take round ${last.round}!` : `${esc(side.name)} takes round ${last.round}${you ? "!" : ""}`;
      small = last.how === "time" ? "Most health left when time ran out" : teams ? "Last team standing" : "Last one standing";
      kind = mySide === undefined ? "win" : you ? "win" : "lose";
    }
    if (s.nextTick !== null && sc) {
      const secs = Math.max(0, Math.ceil((s.nextTick - k) / SIM_HZ));
      const won = s.sides.some((x) => x.wins >= target);
      small += won ? ` · results in ${secs}` : ` · next round in ${secs}`;
    }
  }
  const banner = show("banner", !!big);
  if (big) {
    setHtml($("banner-big"), big);
    setHtml($("banner-small"), small);
    banner.dataset.kind = kind;
  }

  // What you can't do now, and why.
  let notice = "";
  let outNote = false;
  if (inRound && me < 0) notice = "You joined mid-match, so you're watching this one. You'll play from the next match.";
  else if (inRound && mine) {
    if (mine.s === ST_OUT || mine.s === ST_GONE) {
      outNote = true;
      const why = app.myOut?.run === s.run ? app.myOut.text : "You're out.";
      notice = s.phase === "roundEnd" ? why : `${why} Watch the rest of the round.`;
    } else if (s.phase === "countdown") notice = "Get ready: your bow opens when the countdown ends.";
    else if (s.phase === "playing" && (mine.s === ST_DOWN || mine.s === ST_RISE))
      notice = "Knocked down! You can draw again once you're up.";
  } else if (inRound && !sc) notice = "Joining the round…";
  const n = show("notice", !!notice);
  setText(n, notice);
  n.classList.toggle("out", outNote);

  // The held special arrow.
  const held = mine && mine.h && mine.s !== ST_OUT && mine.s !== ST_GONE ? (mine.h as ArrowKind) : 0;
  show("held", !!held);
  if (held) {
    const icon = $("held-icon");
    if (icon.dataset.kind !== String(held)) {
      icon.dataset.kind = String(held);
      icon.innerHTML = kindIcon(held);
      icon.style.setProperty("--c", kindColor(held));
    }
    setText($("held-name"), `${ARROWS[held].name} nocked`);
    setText($("held-blurb"), ARROWS[held].blurb);
  }

  // Dodge buttons, with the cooldown filling back up.
  const playingMe =
    me >= 0 && (s.phase === "countdown" || s.phase === "playing") && !!mine && mine.s !== ST_OUT && mine.s !== ST_GONE;
  show("dodges", playingMe);
  if (playingMe && mine) {
    const d = canDodge(s);
    const p = d.cd > 0 ? 1 - d.cd / DODGE_TICKS : 1;
    for (const b of [$("btn-hop"), $("btn-duck")]) {
      b.style.setProperty("--p", p.toFixed(3));
      b.classList.toggle("ready", d.ok);
      b.classList.toggle("cooling", d.cd > 0);
      b.classList.toggle("off", !d.ok && d.cd <= 0);
      const why =
        s.phase !== "playing"
          ? "after the countdown"
          : d.cd > 0
            ? "cooling down"
            : mine.s !== ST_STAND
              ? "only while standing"
              : "";
      b.title = why
        ? `${b.dataset.dodge === "hop" ? "Hop" : "Duck"}: ${why}`
        : b.dataset.dodge === "hop"
          ? "Hop (W)"
          : "Duck (S)";
    }
  }

  // The keys, for a mouse, early in a round.
  const touch = coarse.matches || aimer.touched;
  show("keys-hint", !touch && playingMe && (s.phase === "countdown" || (k - s.goTick < 8 * SIM_HZ && !notice && !held)));
}

// ------------------------------------------------------------------ the match's results

function board(s: GameState): void {
  const done = s.phase === "results" && !!s.results && shell.screen === "game";
  show("results", done);
  if (!done || !s.results) return;
  const res = s.results;
  const me = mySlot(s);
  const mySide = s.seats.find((x) => x.id === shell.me)?.side;
  const side = s.sides[res.side];
  const host = shell.canHost(s);
  const teams = s.settings.mode === "teams";
  const youWon = mySide !== undefined && res.side === mySide;
  setText(
    $("results-title"),
    youWon
      ? teams
        ? `${side?.name ?? "Your team"} win!`
        : "You win the match!"
      : `${side?.name ?? "Someone"} ${teams ? "win" : "wins"} the match`,
  );
  const score = s.sides.map((x) => x.wins).join("–");
  setHtml(
    $("results-line"),
    `First to <b>${s.settings.rounds}</b> rounds · ${s.sides.length > 2 ? "rounds won" : "final score"} <b>${score}</b>${res.solo && mySide !== undefined && !youWon ? " · have another go?" : ""}`,
  );
  const rows = [...s.seats].sort((a, b) => {
    const wa = s.sides[a.side]?.wins ?? 0;
    const wb = s.sides[b.side]?.wins ?? 0;
    return wb - wa || (s.tally[b.slot]?.damage ?? 0) - (s.tally[a.slot]?.damage ?? 0);
  });
  setHtml(
    $("results-rows"),
    rows
      .map((seat) => {
        const t = s.tally[seat.slot] ?? { shots: 0, hits: 0, heads: 0, outs: 0, damage: 0, crates: 0 };
        const cls = [seat.slot === me ? "me" : "", seat.side === res.side ? "win" : "", seat.left ? "left" : ""].join(" ");
        const extra = seat.left ? "<small>left</small>" : seat.cpu ? `<small>CPU · ${seat.cpu}</small>` : "";
        return `<tr class="${cls}"><td class="who"><i style="background:${seat.color}"></i>${esc(seat.id === shell.me ? "You" : seat.name)}${extra}</td><td>${s.sides[seat.side]?.wins ?? 0}</td><td>${t.shots}</td><td>${t.hits}</td><td>${t.heads}</td><td>${t.outs}</td><td>${Math.round(t.damage)}</td><td>${t.crates}</td></tr>`;
      })
      .join(""),
  );
  $("results-again").hidden = !host;
  $("results-lobby").hidden = !host;
  setText($("results-wait"), host ? "" : `Waiting for ${shell.player(s.hostId)?.name ?? "the host"} to start the next match…`);
}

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
// Closed to begin with: open, it covers the arena's top left corner, where an archer may stand.
// A dot on the button says somebody has said something since (the feed shows the game's events).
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

// Teams in the lobby: a click on a team tag moves that player to the other team.
$("lobby-players").addEventListener("click", (e) => {
  const id = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-team]")?.dataset.team;
  if (id) shell.send({ t: "team", id });
});

shell.start();

// A dev aid: the round on this screen, from the console.
(globalThis as { __bo?: unknown }).__bo = { app, shell, renderer, attract, aimer };
