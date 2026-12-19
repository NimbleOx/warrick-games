/**
 * Fender Bender's screen: the kit's shell around a 3D arena (`view.ts`), the HUD, the touch
 * controls, sounds, and the timing that keeps it honest. The round (`predict.ts`) is brought up
 * to the room's clock on a timer, not on animation frames (a hidden tab gets none), and sends
 * your inputs from there; the render loop only draws.
 */

import { $, esc, setHtml, setText } from "@warrick/kit/client/dom";
import { formatClock } from "@warrick/kit/client/format";
import { Feed, showClock } from "@warrick/kit/client/hud";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { ARENAS, arenaById } from "../shared/arenas";
import { MAX_KARTS, PLAYER_COLORS, RESPAWN_TICKS, TICK_HZ, ticksToMs } from "../shared/constants";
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
  CAUSE_RAM,
  EV_BLAST,
  EV_BUMP,
  EV_END,
  EV_HIT,
  EV_KO,
  EV_PICKUP,
  EV_REFILL,
  EV_RESPAWN,
  EV_USE,
  EV_WALL,
  IN_GAS,
  ITEM_BOOST,
  ITEM_NAMES,
  ITEM_NONE,
  ITEM_ROCKET,
  ITEM_SHIELD,
  SHIELD,
  TUNE,
  compareScores,
  forwardSpeed,
  type Kart,
  type SimEvent,
} from "../shared/sim";
import { Attract } from "./attract";
import { Controls } from "./controls";
import { ITEM_COLORS, ITEM_ICONS } from "./items3d";
import { LocalGame } from "./local";
import { NetRound, type Pose } from "./predict";
import { Engine, sfx } from "./sfx";
import { View, type DrawFrame, type DrawKart } from "./view";

// ------------------------------------------------------------------ app state

/** Your kart runs this far ahead of the room, on top of half the round trip (ms). */
const LEAD_MARGIN_MS = 35;
/** The whole arena is shown for this long at the start of the countdown (ticks). */
const WIDE_TICKS = 70;
/** How long the arena keeps drawing under the results before it rests (ms). */
const SETTLE_MS = 700;

const app = {
  round: null as NetRound | null,
  /** Which round `round` is for (the state's round number and arena). */
  roundKey: "",
  /** A frame that came before the state saying which round it's for (the welcome's snap). */
  pending: null as Frame | null,
  /** Your kart's lead on the room (ticks), eased. */
  lead: 6,
  /** Who wrecked you last, and how. */
  wreckedBy: { by: -1, cause: -1 },
  /** A moment in the banner until a time. */
  flash: null as { big: string; small: string; until: number; kind: string } | null,
  beepSec: 0,
  goKey: "",
  endKey: "",
  coveredAt: 0,
  lastFrame: 0,
  /** When a frame last came (performance.now). */
  frameAt: 0,
};

const LEVELS: Record<string, string> = { easy: "Easy", normal: "Normal", hard: "Hard" };

const CONTROLS_LINE =
  "Arrows or WASD drive (brake reverses, and brake while turning slides); Space uses what you hold. On a phone: point the stick, and tap Use.";

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "fender-bender",
  title: "Fender Bender",
  prefix: "fb",
  logo: "FENDER<br />BENDER",
  tagline: "Bumper-kart battles for up to eight.<br />No accounts — just share a code.",
  placeholder: "Driver",
  footer: "Ram, rocket and bang your way to the most knockouts.",
  playersLabel: "Drivers",
  rules: [
    "Ram a kart nose first at full speed, or catch it in a blast, to take a heart. No hearts left and it's wrecked: a knockout for you.",
    "Drive over a pad to pick up a Bottle Rocket, a Banger, an Airbag or a Nitro, one at a time.",
    CONTROLS_LINE,
    "Most knockouts when the time runs out wins; fewest wrecks breaks a tie.",
  ],
  soloRules: [
    "You against CPU karts on a car-park roof. Ram one nose first at full speed, or catch it in a blast, to take a heart.",
    "Drive over a pad to pick up a Bottle Rocket, a Banger, an Airbag or a Nitro, one at a time.",
    CONTROLS_LINE,
    "Score as many knockouts as you can before the time runs out, and get wrecked as little as you can.",
  ],
  minPlayers: 1,
  colors: PLAYER_COLORS,
  settings: {
    roundSeconds: { label: "Round", fmt: (v: number) => `${v / 60} minutes` },
    fill: { label: "Fill with CPUs", fmt: (v: number) => (v ? `${v} karts` : "Off") },
    cpuLevel: { label: "CPU level", fmt: (v: string) => LEVELS[v] ?? v },
    arena: { label: "Arena", fmt: (v: string) => arenaById(v).name, when: () => ARENAS.length > 1 },
  },
  choices: SETTING_CHOICES,
  playerTags: (p) => (p.wins ? `<span class="tag">${p.wins} win${p.wins > 1 ? "s" : ""}</span>` : ""),
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s) => (s.phase === "playing" && mySlot() >= 0 ? "Leave this round? Your kart comes out of it." : null),
  isLive: (s) => s.phase === "playing",
});

const view = new View();
const attract = new Attract(view);
const engine = new Engine();
const feed = new Feed("feed");
const controls = new Controls(
  () => shell.screen === "game" && !!app.round?.mine,
  () => step(),
  {
    root: $("touch"),
    zone: $("stick-zone"),
    stick: $("stick"),
    knob: $("stick-knob"),
    brake: $("btn-brake"),
    use: $("btn-use"),
  },
);
/** `?local`: a round in this page against CPUs, no server (`&delay=75` adds that much each way). */
const local = import.meta.env.DEV && new URLSearchParams(location.search).has("local") ? new LocalGame() : null;

// ------------------------------------------------------------------ who's who

/** The player in each slot this round. */
let bySlot: (PlayerState | null)[] = Array<PlayerState | null>(MAX_KARTS).fill(null);

function mySlot(): number {
  return shell.mine?.slot ?? -1;
}
const nameOf = (slot: number) => esc(bySlot[slot]?.name ?? "Someone");
const colorOf = (slot: number) => bySlot[slot]?.color ?? PLAYER_COLORS[slot % PLAYER_COLORS.length];
const dot = (slot: number) => `<i class="dot" style="background:${colorOf(slot)}"></i>`;

/** The room's tick now (with fractions), or null with no round on. */
function present(s = shell.state): number | null {
  if (!s || s.startAt === null) return null;
  return ((serverNow() - s.startAt) * TICK_HZ) / 1000;
}
const serverNow = () => (local ? local.now() : shell.serverNow());
const send = (msg: ClientMsg) => (local ? local.send(msg) : shell.send(msg));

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
  } else engine.stop();
  if (shell.state) results(shell.state);
}

function onReset(): void {
  app.round = null;
  app.roundKey = "";
  app.pending = null;
  app.flash = null;
  feed.clear();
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
  if (prev && prev.phase === "playing" && s.phase === "results" && s.results) {
    const mine = s.results.rows.find((r) => r.id === shell.me);
    if (mine && s.results.winnerId === shell.me) sfx.win();
  }
  results(s);
}

/** The round for this state: a new one when the round (or its arena) changes. */
function ensureRound(s: GameState): NetRound {
  const key = `${s.round}:${s.arena}`;
  if (!app.round || app.roundKey !== key) {
    const arena = arenaById(s.arena);
    app.round = new NetRound(arena);
    app.roundKey = key;
    app.wreckedBy = { by: -1, cause: -1 };
    app.flash = null;
    feed.clear();
    view.setArena(arena);
    view.clearEffects();
    view.snap();
  }
  return app.round;
}

function onFrame(f: Frame): void {
  const s = shell.state;
  if (!s || s.phase !== "playing") {
    app.pending = f;
    return;
  }
  let r = ensureRound(s);
  // A round recovered after a restart starts its ticks again.
  if (r.started && f.k < r.view.tick - 30) {
    app.roundKey = "";
    r = ensureRound(s);
  }
  if (!r.frame(f, mySlot())) return;
  app.frameAt = performance.now();
  view.events(f.e, colorOf);
  onEvents(f.e, r);
}

// ------------------------------------------------------------------ what happened

function nearness(x: number, y: number): number {
  const r = app.round;
  const me = r?.mine?.cur;
  const cx = me ? me.x : (r?.arena.w ?? 0) / 2;
  const cy = me ? me.y : (r?.arena.h ?? 0) / 2;
  return Math.max(0, Math.min(1, 1 - Math.hypot(x - cx, y - cy) / 1500));
}

function causeText(by: number, cause: number, victim: number): string {
  const me = mySlot();
  const who = by === victim ? (victim === me ? "your own" : "their own") : by === me ? "your" : `${nameOf(by)}’s`;
  if (cause === CAUSE_RAM) return by === me ? "rammed by you" : `rammed by ${nameOf(by)}`;
  return `${who} ${ITEM_NAMES[cause] ?? "blast"}`;
}

function onEvents(events: SimEvent[], r: NetRound): void {
  const me = mySlot();
  for (const e of events) {
    switch (e[0]) {
      case EV_BUMP:
        if (e[1] !== me && e[2] !== me) sfx.bump(Math.min(1, e[3] / 700), nearness(e[4], e[5]) * 0.7);
        break;
      case EV_WALL:
        if (e[1] !== me) sfx.wall(Math.min(1, e[2] / 600), nearness(e[3], e[4]) * 0.5);
        break;
      case EV_USE:
        if (e[1] !== me && e[2] === ITEM_ROCKET) {
          const k = r.view.karts[e[1]];
          if (k && nearness(k.x, k.y) > 0.4) sfx.use(ITEM_ROCKET);
        }
        break;
      case EV_BLAST:
        sfx.blast(nearness(e[1], e[2]));
        break;
      case EV_HIT:
        if (e[1] === me) {
          if (e[5]) sfx.saved();
          else if (e[4] > 0) sfx.hurt();
          // The hit that took your last heart says who wrecked you, and how.
          else app.wreckedBy = { by: e[2], cause: e[3] };
        }
        break;
      case EV_KO: {
        const [, victim, credit, cause] = e;
        const icon =
          cause === CAUSE_RAM
            ? `<span class="ko-icon">💥</span>`
            : `<span class="ko-icon ko-item">${ITEM_ICONS[cause] ?? ""}</span>`;
        const line =
          credit >= 0 && credit !== victim
            ? `${dot(credit)}<b>${nameOf(credit)}</b> ${icon} ${dot(victim)}<b>${nameOf(victim)}</b>`
            : `${dot(victim)}<b>${nameOf(victim)}</b> ${icon} wrecked`;
        feed.push(`<span class="${credit === me || victim === me ? "mine" : ""}">${line}</span>`);
        if (victim === me) sfx.wrecked();
        else if (credit === me) {
          sfx.knockout();
          flash("Knockout!", `${nameOf(victim)} is wrecked`, 1300, "ko");
        }
        break;
      }
      case EV_RESPAWN:
        if (e[1] === me) sfx.respawn();
        break;
      case EV_PICKUP:
        if (e[1] === me) sfx.pickup();
        break;
      case EV_REFILL: {
        const pad = r.arena.pads[e[1]];
        if (pad) sfx.refill(nearness(pad.x, pad.y));
        break;
      }
      case EV_END:
        break;
    }
  }
}

/** Your own kart's sounds, from the steps taken here (so they come at once). */
function ownSounds(r: NetRound): void {
  for (const e of r.ownEvents) {
    if (e[0] === EV_USE) sfx.use(e[2]);
    else if (e[0] === EV_WALL) sfx.wall(Math.min(1, e[2] / 600), 1);
    else if (e[0] === EV_BUMP) sfx.bump(Math.min(1, e[3] / 700), 1);
  }
  r.ownEvents.length = 0;
}

function flash(big: string, small: string, ms: number, kind: string): void {
  app.flash = { big, small, until: performance.now() + ms, kind };
}

// ------------------------------------------------------------------ stepping (timers, not animation frames)

/** Brings the round up to the room's clock and sends your inputs. Runs on a timer, so a hidden tab keeps up. */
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
  ownSounds(r);
  countdown(s, r, P);
  const me = r.mine?.cur;
  const onScreen = shell.screen === "game" && !!me && me.down <= 0 && P >= r.view.go && P < r.view.end;
  engine.set(me ? forwardSpeed(me) : 0, !!me && (me.last & IN_GAS) !== 0, !!me && me.boost > 0, onScreen);
}

function countdown(s: GameState, r: NetRound, P: number): void {
  if (shell.screen !== "game") return;
  const key = `${s.code}:${app.roundKey}:${r.view.go}`;
  const left = r.view.go - P;
  if (left > 0) {
    const sec = Math.ceil(left / TICK_HZ);
    if (sec !== app.beepSec && sec <= 3) sfx.beep();
    app.beepSec = sec;
    return;
  }
  app.beepSec = 0;
  if (app.goKey !== key && left > -30) {
    app.goKey = key;
    sfx.go();
    flash("GO!", "", 800, "go");
  } else if (app.goKey !== key) app.goKey = key;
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
const frameIn: DrawFrame = { karts: drawn, rockets: [], mines: [], pads: [], focus: null };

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
  step();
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
  const me = mySlot();
  drawn.length = 0;
  let focus: DrawFrame["focus"] = null;
  for (let slot = 0; slot < MAX_KARTS; slot++) {
    const mine = slot === me && r.mine;
    const tr = mine ? r.mine : r.others[slot];
    if (!tr) continue;
    const pose = mine ? r.myPose(P, app.lead, poses[slot])! : r.otherPose(slot, P, poses[slot])!;
    drawn.push({ slot, pose, k: tr.cur, color: colorOf(slot) });
    if (mine) focus = { x: pose.x, y: pose.y, vx: tr.cur.vx, vy: tr.cur.vy };
  }
  // The whole arena while you watch, and for a moment at the start of the countdown.
  if (P < Math.min(r.view.go, WIDE_TICKS)) focus = null;
  frameIn.focus = focus;
  frameIn.rockets = r.rockets.map((x) => ({ id: x.id, owner: x.owner, pose: r.rocketPose(x, P) }));
  frameIn.mines = r.mines;
  frameIn.pads = r.pads;
  view.draw(frameIn, now);
  labels(drawn, me);
}

/** Names and hearts over every kart. */
/** The HUD panels showing now, in the stage's coordinates: a kart's tag never draws over one. */
const PANELS = [
  ".clock-chip",
  "#board",
  "#me-panel",
  "#feed > li",
  "#chat-dock",
  "#wreck",
  "#watching",
  "#keys-hint",
  "#banner",
  "#btn-brake",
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

function labels(karts: DrawKart[], me: number): void {
  const box = $("labels");
  const seen = new Set<string>();
  const panels = panelRects();
  for (const d of karts) {
    const id = String(d.slot);
    seen.add(id);
    let el = box.querySelector<HTMLElement>(`[data-slot="${id}"]`);
    if (!el) {
      el = document.createElement("div");
      el.className = "kart-tag";
      el.dataset.slot = id;
      box.appendChild(el);
    }
    const p = d.k.down > 0 ? null : view.project(d.pose.x, d.pose.y, 58);
    if (!p) {
      el.hidden = true;
      continue;
    }
    const pl = bySlot[d.slot];
    const away = pl && !pl.cpu && !pl.connected ? `<em>away</em>` : "";
    const name = d.slot === me ? "You" : nameOf(d.slot);
    // The tag's box, near enough: its name, a dot and a row of hearts above the point.
    const w = 30 + (name.length + (away ? 5 : 0)) * 7.5;
    const over = panels.some((r) => p.x + w / 2 > r.left && p.x - w / 2 < r.right && p.y > r.top && p.y - 40 < r.bottom);
    if (over) {
      el.hidden = true;
      continue;
    }
    el.hidden = false;
    el.classList.toggle("me", d.slot === me);
    el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -100%)`;
    setHtml(
      el,
      `<span class="tag-name">${dot(d.slot)}${name}${away}</span><span class="tag-hearts">${hearts(d.k.hearts, "")}</span>`,
    );
  }
  for (const el of [...box.children] as HTMLElement[]) if (!seen.has(el.dataset.slot ?? "")) el.remove();
}

function hearts(n: number, cls: string): string {
  let h = "";
  for (let i = 0; i < TUNE.hearts; i++) h += `<i class="heart${i < n ? "" : " lost"}${cls ? ` ${cls}` : ""}"></i>`;
  return h;
}

// ------------------------------------------------------------------ the HUD

function show(id: string, on: boolean): HTMLElement {
  const el = $(id);
  if (el.hidden === on) el.hidden = !on;
  return el;
}

function hud(now: number): void {
  const s = shell.state;
  const r = app.round;
  feed.age(now);
  const playing = s?.phase === "playing";
  const P = present(s);
  const v = r?.view;
  const me = r?.mine?.cur ?? null;

  // The clock: play time left (all of it during the countdown), low in the last 10 s.
  if (v && P !== null && r?.started) {
    const left = Math.max(0, v.end - Math.max(P, v.go));
    showClock($("hud-clock"), ticksToMs(left), 10_000, formatClock);
    setText($("hud-sub"), P < v.go ? "Get ready" : P >= v.end ? "Time!" : arenaById(s!.arena).name);
  } else if (s) {
    showClock($("hud-clock"), s.settings.roundSeconds * 1000, 0, formatClock);
    setText($("hud-sub"), "");
  }

  // The scoreboard: every kart, best first.
  if (v && r?.started && playing) {
    const rows: { slot: number; k: Kart }[] = [];
    for (let slot = 0; slot < MAX_KARTS; slot++) {
      const k = slot === mySlot() && r.mine ? r.mine.cur : v.karts[slot];
      if (k) rows.push({ slot, k });
    }
    rows.sort((a, b) => compareScores(a.k, b.k) || a.slot - b.slot);
    const mine = mySlot();
    setHtml(
      $("board"),
      rows
        .map(({ slot, k }, i) => {
          const pl = bySlot[slot];
          const status =
            k.down > 0
              ? `<span class="st out">wrecked</span>`
              : pl && !pl.cpu && !pl.connected
                ? `<span class="st">away</span>`
                : `<span class="st"></span>`;
          const cls = [slot === mine ? "me" : "", i >= 3 && slot !== mine ? "extra" : ""].join(" ").trim();
          return `<li class="${cls}"><span class="pos">${i + 1}</span>${dot(slot)}<span class="who">${slot === mine ? "You" : nameOf(slot)}</span>${status}<span class="hp">${hearts(k.down > 0 ? 0 : k.hearts, "sm")}</span><span class="kos" title="Knockouts">${k.kos}</span></li>`;
        })
        .join(""),
    );
    show("board", true);
  } else show("board", false);

  // Your hearts, what you hold and how long an Airbag or Nitro has left.
  const panel = show("me-panel", !!me && playing);
  if (me && panel) {
    setHtml($("my-hearts"), hearts(me.down > 0 ? 0 : me.hearts, "big"));
    const item = me.item;
    const how =
      controls.last === "touch" ? "tap <b>Use</b>" : controls.last === "pad" ? "press <kbd>X</kbd>" : "press <kbd>Space</kbd>";
    setHtml($("held-icon"), item ? ITEM_ICONS[item] : "");
    $("held").classList.toggle("empty", item === ITEM_NONE);
    ($("held") as HTMLElement).style.setProperty("--item", ITEM_COLORS[item]);
    setText($("held-name"), item ? ITEM_NAMES[item] : "Nothing held");
    setHtml($("held-key"), item ? how : "drive over a pad");
    setHtml($("btn-use-icon"), item ? ITEM_ICONS[item] : "");
    $("btn-use").classList.toggle("empty", item === ITEM_NONE);
    const timer =
      me.boost > 0
        ? { label: "Nitro", left: me.boost, max: BOOST.ticks, item: ITEM_BOOST }
        : me.shield > 0
          ? { label: "Airbag", left: me.shield, max: SHIELD.ticks, item: ITEM_SHIELD }
          : null;
    show("timer", !!timer && me.down <= 0);
    if (timer) {
      setText($("timer-label"), `${timer.label} ${(timer.left / TICK_HZ).toFixed(1)} s`);
      $("timer-bar").style.width = `${(100 * timer.left) / timer.max}%`;
      $("timer").style.setProperty("--item", ITEM_COLORS[timer.item]);
    }
  }

  // The banner: the countdown, a moment, or TIME.
  let big = "";
  let small = "";
  let kind = "";
  if (v && P !== null && playing && r?.started) {
    if (P < v.go) {
      big = String(Math.max(1, Math.ceil((v.go - P) / TICK_HZ)));
      small = me ? (v.tick > 0 && (me.kos || me.wrecks) ? "Going on where you left off" : "Get ready") : "Get ready to watch";
      kind = "count";
    } else if (P >= v.end) {
      big = "TIME!";
      small = "";
      kind = "time";
    } else if (app.flash && performance.now() < app.flash.until) {
      big = esc(app.flash.big);
      small = app.flash.small;
      kind = app.flash.kind;
    }
  }
  const banner = show("banner", !!big);
  if (big) {
    setHtml($("banner-big"), big);
    setHtml($("banner-small"), small);
    banner.dataset.kind = kind;
  }

  // Wrecked: by whom, how, and when you're back.
  const wrecked = !!me && me.down > 0 && playing && P !== null && P < (v?.end ?? 0);
  show("wreck", wrecked);
  if (wrecked && me && r) {
    const w = app.wreckedBy;
    const how =
      w.cause < 0
        ? "Wrecked!"
        : w.by >= 0
          ? `Wrecked: ${causeText(w.by, w.cause, mySlot())}`
          : `Wrecked by a ${ITEM_NAMES[w.cause] ?? "blast"}`;
    setHtml($("wreck-label"), how);
    // The room's countdown, coasted to now.
    const room = r.view.karts[mySlot()];
    const left = Math.max(0, (room?.down ?? me.down) - Math.max(0, (P ?? 0) - r.view.tick));
    setText($("wreck-left"), `Back in ${(left / TICK_HZ).toFixed(1)} s`);
    $("wreck-bar").style.width = `${(100 * left) / RESPAWN_TICKS}%`;
  }

  // Watching: why, and when you'll play.
  const watching = playing && !!r?.started && !r.mine;
  const mine = shell.mine;
  show("watching", watching);
  if (watching)
    setText(
      $("watching"),
      mine?.spectator
        ? "You're watching: you came in after the round started and every kart was taken. You'll drive in the next round."
        : "You're watching this round: all eight karts are taken. You'll drive in the next one.",
    );

  // Keys hint and touch controls.
  const touch = controls.touched;
  show("keys-hint", controls.last === "keys" && !!me && !!v && P !== null && P < v.go + 6 * TICK_HZ && playing);
  show("touch", touch && !!me && playing && P !== null && v !== undefined && P < v.end);
  $("stage").classList.toggle("touching", touch);
}

// ------------------------------------------------------------------ after the round

function results(s: GameState): void {
  const done = s.phase === "results" && !!s.results && shell.screen === "game";
  show("results", done);
  if (!done || !s.results) return;
  const res = s.results;
  const host = shell.canHost(s);
  setText($("results-title"), res.solo ? "Your round" : `Round ${res.round}: results`);
  const me = res.rows.find((x) => x.id === shell.me);
  const top = res.rows[0];
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  let line = "";
  if (res.solo) {
    line = me
      ? `You scored <b>${plural(me.kos, "knockout")}</b> and were wrecked ${plural(me.wrecks, "time")}. ${me.place === 1 ? "Top of the roof!" : `That's ${ordinal(me.place)} of ${res.rows.length}.`}`
      : "";
  } else if (!top) line = "";
  else if (res.winnerId === null) line = `A draw at the top, on <b>${plural(top.kos, "knockout")}</b>!`;
  else if (res.winnerId === shell.me) line = `You win with <b>${plural(top.kos, "knockout")}</b>!`;
  else line = `${esc(top.name)} wins with <b>${plural(top.kos, "knockout")}</b>.`;
  setHtml($("results-line"), line);
  const wins = (x: ResultRow) => (x.filler ? "—" : String(shell.player(x.id)?.wins ?? 0));
  setHtml(
    $("results-rows"),
    res.rows
      .map(
        (x) =>
          `<tr class="${x.id === shell.me ? "me" : ""}"><td class="place">${ordinal(x.place)}</td><td class="who"><i style="background:${x.color}"></i>${esc(x.name)}${x.cpu ? ` <span class="cpu">CPU</span>` : ""}</td><td class="pts">${x.kos}</td><td>${x.wrecks}</td><td>${wins(x)}</td></tr>`,
      )
      .join(""),
  );
  $("results-again").hidden = !host;
  $("results-lobby").hidden = !host;
  const hostName = shell.player(s.hostId)?.name ?? "the host";
  setText($("results-wait"), host ? "" : `Waiting for ${hostName} to start the next round…`);
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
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

// A dev aid: the round on this screen, a way to hold keys from a script (`__fb.hold(bits)`), and the frame time.
(globalThis as { __fb?: unknown }).__fb = {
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
