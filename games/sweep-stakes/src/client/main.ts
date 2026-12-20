import { $, esc, setHtml, setText } from "@warrick/kit/client/dom";
import { Feed, showClock } from "@warrick/kit/client/hud";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { CLEAR_POINTS, FINISH_MS, FOG_MS, PLACE_POINTS, PLAYER_COLORS, ROUNDS, freezeMs } from "../shared/constants";
import {
  COVERED,
  FLAG,
  SETTING_CHOICES,
  type Aim,
  type AttackKind,
  type ClientMsg,
  type GameState,
  type Mines,
  type Op,
  type RoundResult,
  type ServerMsg,
} from "../shared/protocol";
import { Attract } from "./attract";
import { sfx } from "./audio";
import { Input } from "./input";
import {
  applyBoard,
  applyDelta,
  applyHit,
  applyOp,
  around,
  canAct,
  canDig,
  chordReady,
  chordTargets,
  frozenFor,
  fromSnap,
  isOpen,
  markPending,
  minesLeft,
  mySeat,
  prune,
  refuseHere,
  resume,
  setFlag,
  type RoundModel,
  type SeatModel,
} from "./model";
import { BoardView, MiniView } from "./render";

// The page around the board: the shell, the HUD, the overlays on our board, the rivals' small
// boards, the scoreboard and the results. Every change to the round happens in the message
// handlers; the HUD is redrawn by a timer (a hidden tab runs no animation frames), and the
// canvases by animation frames.

// ------------------------------------------------------------------ words

const MINES_LABELS: Record<Mines, string> = { light: "Light", normal: "Normal", heavy: "Heavy" };
const AIM_LABELS: Record<Aim, string> = { random: "Anyone", leader: "The leader" };

/** Trouble by name, for the strip above the board and the feed. `what` fits one line on a phone. */
const TROUBLE: Record<AttackKind, { name: string; what: string }> = {
  fog: { name: "FOG", what: `Fogged for ${FOG_MS / 1000}s. You can still dig under it.` },
  cave: { name: "CAVE-IN", what: "Cells caved in: dig the rubble again." },
  magpie: { name: "MAGPIE", what: "A magpie took some of your flags." },
};

/** How long the trouble banner stays up (ms). */
const TROUBLE_SHOW_MS = 3200;
/** How long a rival's card shows what hit it (ms). */
const RIVAL_HIT_MS = 1400;
/** Once a round is over, the board shows with its mines for this long before the results cover it (ms). */
const RESULTS_DELAY_MS = 2600;
/** Cells on a phone shouldn't be smaller than this (CSS px), if the width allows. */
const MIN_TAP = 26;
/** Nor bigger than this anywhere. */
const MAX_CELL = 44;

const ordinal = (n: number): string => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
};

const pct = (cl: number, safe: number): number => (safe > 0 ? Math.floor((100 * cl) / safe) : 0);

/** The finishing bonus, as the rules say it: "100 for 1st, 60 for 2nd, 40 for 3rd and 25 for 4th or later". */
const PLACE_TEXT = PLACE_POINTS.map((p, i) =>
  i === PLACE_POINTS.length - 1 ? `${p} for ${ordinal(i + 1)} or later` : `${p} for ${ordinal(i + 1)}`,
)
  .join(", ")
  .replace(/, ([^,]*)$/, " and $1");

// ------------------------------------------------------------------ app state

const feed = new Feed();

const app = {
  model: null as RoundModel | null,
  flagMode: false,
  /** The cells drawn pressed under a held press. */
  press: [] as number[],
  /** Name and colour by player id, kept from every state seen, so a player who left still has a name. */
  looks: new Map<string, { name: string; color: string }>(),
  /** When the results may cover the board (performance.now()); 0: whenever the state says. */
  resultsAt: 0,
  /** The player chose to look at the board instead of the results. */
  resultsHidden: false,
  /** The sounds already played, by key, so the timer plays each once. */
  sounded: new Set<string>(),
  wasFrozen: false,
  /** What the rival cards were built for. */
  rivalsKey: "",
  rivals: new Map<number, { el: HTMLElement; view: MiniView }>(),
  /** The match's end has had its win or lose sound. */
  endSounded: "",
  stageWidth: 0,
};

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "sweep-stakes",
  title: "Sweep Stakes",
  prefix: "ss",
  logo: "SWEEP<br />STAKES",
  tagline: "A minesweeper race for friends.<br />No accounts, just share a code.",
  placeholder: "Sweeper",
  footer: "Same field, no guessing, and every cell you clear charges trouble for your rivals.",
  rules: [
    "Everyone races to clear their own copy of the same minefield, from the same opening. Every board can be solved by logic alone: you never have to guess.",
    "A number says how many mines touch that cell. Flag the mines; click a number whose flags add up to open the rest around it.",
    "Hit a mine and your board freezes: 3 seconds, then 5, 7 and longer each time. The mine is marked for you.",
    "Clearing cells charges your meter. When it's full it sends trouble to a rival: <b>fog</b> over their board, a <b>cave-in</b> that buries cells they'd opened, or a <b>magpie</b> that steals their flags.",
    `The first to clear the board gives everyone else ${FINISH_MS / 1000} seconds. Up to ${CLEAR_POINTS} points for how much you cleared, plus a bonus for clearing it: ${PLACE_TEXT}. ${ROUNDS} rounds on growing boards: most points wins.`,
  ],
  minPlayers: 1,
  soloLabel: "Play solo",
  soloRules: [
    "On your own, you race three CPUs (easy, normal and hard) on the same minefield. Every board can be solved by logic alone.",
    "A number says how many mines touch that cell. Flag the mines; click a number whose flags add up to open the rest around it.",
    "Hit a mine and your board freezes, longer each time. Clearing cells charges your trouble meter (the Meter at the top): when it's full it sends fog, cave-ins and magpies at the CPUs, and they send them back.",
    `The first to clear the board gives the rest ${FINISH_MS / 1000} seconds. ${ROUNDS} rounds on growing boards: most points wins. Invite a friend or add CPUs for a bigger race.`,
  ],
  colors: PLAYER_COLORS,
  settings: {
    mines: { label: "Mines", fmt: (v: Mines) => MINES_LABELS[v] },
    aim: { label: "Trouble goes to", fmt: (v: Aim) => AIM_LABELS[v] },
  },
  choices: SETTING_CHOICES,
  playerTags: (p) => (p.wins ? `<span class="tag">${p.wins} win${p.wins > 1 ? "s" : ""}</span>` : ""),
  onWelcome: (msg) => {
    if (msg.t !== "welcome") return;
    // Back on the round we were in: keep our board until the server's "board" comes.
    setModel(msg.snap ? resume(fromSnap(msg.snap, msg.you), app.model) : null);
  },
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s) =>
    s.phase === "playing" && (shell.mine?.slot ?? -1) >= 0 ? "Leave this match? You can't come back into it." : null,
  isLive: (s) => s.phase === "playing",
});

const board = new BoardView($<HTMLCanvasElement>("own-canvas"));
const attract = new Attract($<HTMLCanvasElement>("attract"));
const serverNow = (): number => shell.serverNow();

new Input($("own-canvas"), {
  active: () => shell.screen === "game" && !!app.model?.mine && !app.model.over && !!$("results").hidden,
  cellAt: (x, y) => board.cellAt(x, y),
  primary,
  secondary,
  press: (c) => {
    app.press = pressedBy(c);
  },
});

// ------------------------------------------------------------------ names

/** The player in a slot of this round, as a name and colour. */
function lookOf(slot: number): { name: string; color: string } {
  const id = app.model?.who[slot];
  return (id && app.looks.get(id)) || { name: "Someone", color: "#8d94b8" };
}

/** A player's name for the feed: "You" for us, otherwise in their colour. */
function who(slot: number): string {
  if (slot === app.model?.mySlot) return `<b>You</b>`;
  const l = lookOf(slot);
  return `<b style="color:${l.color}">${esc(l.name)}</b>`;
}

const isMe = (slot: number): boolean => slot === app.model?.mySlot;

// ------------------------------------------------------------------ shell hooks

function onScreen(screen: Screen): void {
  if (screen === "home") attract.resize();
  if (screen === "game") {
    buildRivals();
    layoutBoard();
  }
}

/** Left the game, or lost it for good: forget the round. */
function onReset(): void {
  setModel(null);
  $("results").hidden = true;
}

function onState(s: GameState, prev: GameState | null): void {
  for (const p of s.players) app.looks.set(p.id, { name: p.name, color: p.color });
  for (const r of s.results) for (const x of r.standings) if (!app.looks.has(x.id)) app.looks.set(x.id, x);
  if (s.phase === "lobby") {
    if (app.model) setModel(null);
    $("results").hidden = true;
    return;
  }
  // The match is over: a fanfare for the winner, once.
  const endKey = `${s.code}:${s.results.length}:${s.winnerId}`;
  if (s.phase === "results" && prev?.phase === "playing" && app.endSounded !== endKey) {
    app.endSounded = endKey;
    if ((shell.mine?.slot ?? -1) >= 0) {
      if (s.winnerId === shell.me) sfx.win();
      else sfx.lose();
    }
  }
  buildRivals();
  renderScoreboard();
  renderResults();
  renderHud();
}

// ------------------------------------------------------------------ messages

function onMessage(msg: ServerMsg): void {
  const t = performance.now();
  switch (msg.t) {
    case "snap":
      setModel(fromSnap(msg.snap, shell.me));
      break;
    case "board":
      if (app.model) applyBoard(app.model, msg);
      break;
    case "d": {
      const m = app.model;
      if (!m || msg.r !== m.n) break;
      // Moves still in flight when the round ended for us come back empty: no sound for them.
      const late = m.over || !!mySeat(m)?.place;
      applyDelta(m, msg, t);
      if (late) break;
      const opened = msg.o.length / 2;
      if (msg.x.length) sfx.boom();
      else if (opened) sfx.spread(opened);
      else sfx.refused();
      break;
    }
    case "hit": {
      const m = app.model;
      if (!m || msg.r !== m.n) break;
      applyHit(m, msg, t);
      sfx.hit(msg.kind);
      feed.push(`${who(msg.from)} sent you ${TROUBLE[msg.kind].name.toLowerCase()}`);
      break;
    }
    case "f": {
      const m = app.model;
      if (!m || msg.r !== m.n) break;
      for (const op of msg.o) {
        applyOp(m, op, t);
        onOp(m, op);
      }
      renderScoreboard();
      break;
    }
    default:
      return;
  }
  renderHud();
}

/** Sounds and feed lines for what everyone hears about. The model has already taken it in. */
function onOp(m: RoundModel, op: Op): void {
  switch (op.k) {
    case "fz":
      feed.push(`${who(op.s)} hit a mine: frozen ${freezeMs(op.hits) / 1000}s`);
      break;
    case "atk":
      if (isMe(op.from)) sfx.send(op.kind);
      // Trouble onto us is told by the "hit" that comes with it.
      if (!isMe(op.to)) feed.push(`${who(op.from)} sent ${TROUBLE[op.kind].name.toLowerCase()} to ${who(op.to)}`);
      break;
    case "fin":
      if (isMe(op.s)) sfx.finish(op.place);
      feed.push(`${who(op.s)} cleared the board: ${ordinal(op.place)} in ${(op.at / 1000).toFixed(1)}s`);
      break;
    case "end": {
      // Everyone still digging (and anyone watching) hears the countdown begin.
      if (!mySeat(m)?.place) sfx.hurry();
      break;
    }
    case "out":
      feed.push(`${who(op.s)} left`);
      break;
    case "over":
      sfx.roundEnd();
      app.resultsAt = performance.now() + RESULTS_DELAY_MS;
      app.press = [];
      break;
    case "p":
      break;
  }
}

/** A new round (or none): rebuild what's shown for it. */
function setModel(m: RoundModel | null): void {
  const fresh = !m || !app.model || app.model.n !== m.n || app.model.goAt !== m.goAt;
  app.model = m;
  app.press = [];
  if (fresh) {
    feed.clear();
    app.resultsHidden = false;
    // A round already over (we came back to it between rounds) shows its results straight away.
    app.resultsAt = 0;
    app.wasFrozen = false;
  }
  buildRivals();
  layoutBoard();
  renderScoreboard();
  renderResults();
  renderHud();
}

// ------------------------------------------------------------------ our moves

/** The cells a held press on `c` shows pressed: the cell, or what a chord on it would dig. */
function pressedBy(c: number): number[] {
  const m = app.model;
  if (c < 0 || !m?.mine || !canAct(m, serverNow())) return [];
  const ch = m.mine.cells[c];
  // A number shows what's around it pressed, whether its flags add up or not.
  if (isOpen(ch)) return around(m, c);
  if (app.flagMode) return [];
  return canDig(ch) ? [c] : [];
}

/** Say why the board isn't taking moves: the freeze, or the countdown, pulses. */
function refuse(m: RoundModel): void {
  const now = serverNow();
  const seat = mySeat(m);
  const el = seat && frozenFor(seat, now) > 0 ? $("freeze") : now < m.goAt ? $("banner") : null;
  if (!el) return;
  sfx.refused();
  el.classList.remove("pulse");
  void el.offsetWidth; // restart the animation
  el.classList.add("pulse");
}

function primary(c: number): void {
  const m = app.model;
  if (!m?.mine || c < 0) return;
  if (!canAct(m, serverNow())) return refuse(m);
  const ch = m.mine.cells[c];
  if (isOpen(ch)) {
    // A number whose flags don't add up can't be chorded: say so, and flash what's around it.
    if (ch !== "0" && !chordReady(m, c)) {
      refuseHere(m, around(m, c), performance.now());
      sfx.refused();
      return;
    }
    return chord(m, c);
  }
  // In flag mode a tap on covered ground flags it, and a tap on a flag takes it up.
  if (app.flagMode && (ch === COVERED || ch === FLAG)) return toggleFlag(m, c);
  if (canDig(ch)) dig(m, c);
}

function secondary(c: number): void {
  const m = app.model;
  if (!m?.mine || c < 0) return;
  if (!canAct(m, serverNow())) return refuse(m);
  const ch = m.mine.cells[c];
  // In flag mode the long press (or right click) digs instead, rubble too.
  if (app.flagMode && canDig(ch)) return dig(m, c);
  if (ch === COVERED || ch === FLAG) toggleFlag(m, c);
}

function dig(m: RoundModel, c: number): void {
  if (!shell.send({ t: "open", r: m.n, c })) return unsent(m, [c]);
  markPending(m, [c]);
  sfx.dig();
}

function chord(m: RoundModel, c: number): void {
  const targets = chordTargets(m, c);
  if (!targets.length) return;
  if (!shell.send({ t: "chord", r: m.n, c })) return unsent(m, targets);
  markPending(m, targets);
  sfx.dig();
}

function toggleFlag(m: RoundModel, c: number): void {
  const ch = m.mine?.cells[c];
  if (ch !== COVERED && ch !== FLAG) return;
  const on = ch === COVERED;
  // Shown at once, but only once it's gone to the server.
  if (!shell.send({ t: "flag", r: m.n, c, on })) return unsent(m, [c]);
  setFlag(m, c, on);
  sfx.flag(on);
  renderHud();
}

/** A move that couldn't go out (the connection is down): the board says no, and the connection's note shakes. */
function unsent(m: RoundModel, cells: number[]): void {
  refuseHere(m, cells, performance.now());
  sfx.refused();
  const el = $("game-conn");
  el.classList.remove("pulse");
  void el.offsetWidth; // restart the animation
  el.classList.add("pulse");
}

function setFlagMode(on: boolean): void {
  app.flagMode = on;
  const b = $("flag-mode");
  b.setAttribute("aria-pressed", String(on));
  b.classList.toggle("on", on);
  setText($("flag-mode-text"), on ? "Flag mode: ON" : "Flag mode: off");
  renderHint();
}

function renderHint(): void {
  const touch = window.matchMedia?.("(pointer: coarse)").matches;
  const html = touch
    ? app.flagMode
      ? "Flag mode: tap flags or unflags · hold digs · tap a number to open around it"
      : "Tap digs · hold flags · tap a number whose flags add up to open around it"
    : app.flagMode
      ? "Flag mode: left click flags · right click digs · click a number to open around it · <kbd>F</kbd> switches"
      : "Left click digs · right click flags · click a number whose flags add up to open around it · <kbd>F</kbd> flag mode";
  setHtml($("keys-hint"), html);
}

// ------------------------------------------------------------------ layout

/** Fit our board to the space it has: on a phone, as wide as the screen (the page scrolls if it must). */
function layoutBoard(): void {
  const m = app.model;
  const own = $("own");
  own.hidden = $("board-note").hidden = !m?.mine;
  if (!m?.mine || shell.screen !== "game") return;
  const stage = $("stage");
  const W = stage.clientWidth;
  if (!W) return;
  app.stageWidth = W;
  const narrow = W < 640 || !!window.matchMedia?.("(pointer: coarse)").matches;
  const top = own.getBoundingClientRect().top + window.scrollY;
  const below = $("board-tools").offsetHeight + $("keys-hint").offsetHeight + 28;
  const maxW = Math.min(W, m.w * MAX_CELL);
  let maxH = Math.min(window.innerHeight - top - below, m.h * MAX_CELL);
  // On a phone the width decides: cells as big as it allows, never shrunk below a comfortable tap.
  if (narrow) maxH = Math.max(maxH, m.h * Math.min(MAX_CELL, Math.max(MIN_TAP, Math.floor(maxW / m.w))));
  maxH = Math.max(maxH, m.h * 12);
  board.layout(m.w, m.h, maxW, maxH);
  // The strip above the board is as wide as the board.
  $("board-note").style.width = $("own-canvas").style.width;
}

// ------------------------------------------------------------------ rivals

/** The slots shown small: everyone but us (everyone, when we're watching). */
function rivalSlots(m: RoundModel): number[] {
  return m.seats.filter((s): s is SeatModel => !!s && s.slot !== m.mySlot).map((s) => s.slot);
}

/** (Re)build the rivals' cards when who's in the round changes. */
function buildRivals(): void {
  const m = app.model;
  const slots = m ? rivalSlots(m) : [];
  const key = m ? `${m.n}|${m.goAt}|${m.w}x${m.h}|${m.mySlot}|${slots.map((s) => `${s}:${lookOf(s).color}`).join()}` : "";
  $("rivals-panel").hidden = !slots.length;
  if (key === app.rivalsKey) return;
  app.rivalsKey = key;
  $("rivals-title").textContent = m && m.mySlot < 0 ? "Boards" : "Rivals";
  const box = $("rivals");
  box.innerHTML = "";
  app.rivals.clear();
  if (!m) return;
  for (const slot of slots) {
    const look = lookOf(slot);
    const el = document.createElement("div");
    el.className = "rival";
    el.dataset.slot = String(slot);
    el.style.setProperty("--pc", look.color);
    el.innerHTML = `<div class="rival-name" title="${esc(look.name)}">${esc(look.name)}</div>
      <div class="rival-board" style="aspect-ratio:${m.w} / ${m.h}"><canvas></canvas><span class="rival-flag"></span></div>
      <div class="meter meter-small"><i></i></div>
      <div class="rival-status"></div>`;
    box.append(el);
    app.rivals.set(slot, { el, view: new MiniView(el.querySelector("canvas")!) });
  }
}

/** The text around each rival's small board: share cleared, meter, freeze, place, trouble. */
function renderRivals(m: RoundModel, now: number, t: number): void {
  for (const [slot, { el }] of app.rivals) {
    const s = m.seats[slot];
    if (!s) continue;
    const fill = el.querySelector<HTMLElement>(".meter i")!;
    const w = `${s.place ? 0 : Math.min(100, (100 * s.m) / Math.max(1, m.full))}%`;
    if (fill.style.width !== w) fill.style.width = w;
    const frozen = frozenFor(s, now);
    // The share cleared leads, so it shows even where the rest is cut short.
    const share = `${pct(s.cl, m.safe)}%`;
    const status = s.place
      ? `${ordinal(s.place)} · ${(s.at / 1000).toFixed(1)}s`
      : s.gone
        ? `${share} · left`
        : frozen > 0
          ? `${share} · frozen ${(frozen / 1000).toFixed(1)}s`
          : share;
    const hit = s.hitKind && t - s.hitT < RIVAL_HIT_MS ? s.hitKind : null;
    // What just hit it, on the status line too (a phone's small board is too small for the word).
    setText(el.querySelector<HTMLElement>(".rival-status")!, hit && !s.place ? `${share} · ${TROUBLE[hit].name}!` : status);
    setText(el.querySelector<HTMLElement>(".rival-flag")!, hit ? `${TROUBLE[hit].name}!` : "");
    el.classList.toggle("frozen", frozen > 0 && !s.place && !s.gone);
    el.classList.toggle("done", !!s.place);
    el.classList.toggle("gone", s.gone);
    el.classList.toggle("hit", !!hit);
  }
}

// ------------------------------------------------------------------ HUD

function renderHud(): void {
  if (shell.screen !== "game") return;
  const s = shell.state;
  const m = app.model;
  const now = serverNow();
  const seat = m ? mySeat(m) : null;
  const me = shell.mine;

  setText($("hud-round"), m ? `${m.n}/${ROUNDS}` : s && s.round ? `${s.round}/${ROUNDS}` : "—");
  setText($("hud-mines"), m ? String(minesLeft(m)) : "—");
  setText($("hud-points"), me && me.slot >= 0 ? String(me.score) : "—");
  setText($("hud-cleared"), m && seat ? `${pct(seat.cl, m.safe)}%` : "—");

  // The clock: the 3-2-1, then the time to the cap, then (once someone has finished) the last 15
  // seconds. Labels are at most 7 characters, so they fit the HUD's narrowest cell (see style.css).
  const clock = $("hud-clock");
  let label = "Time";
  if (!m) showClock(clock, null, 0);
  else if (m.over) {
    const next = s?.nextAt ?? null;
    label = next !== null ? "Next" : "Over";
    showClock(clock, next !== null ? Math.max(0, next - now) : null, 0);
  } else if (now < m.goAt) {
    label = "Go in";
    showClock(clock, m.goAt - now, 0);
  } else if (m.endAt !== null) {
    label = seat?.place ? "Ends" : "Hurry!";
    showClock(clock, Math.max(0, m.endAt - now), Infinity);
  } else {
    const cap = m.capAt - now;
    showClock(clock, Math.max(0, cap), 30_000);
  }
  setText($("hud-clock-label"), label);
  $("hud").classList.toggle("hurry", !!m && !m.over && m.endAt !== null);

  // Our meter.
  const fill = $("hud-meter-fill");
  const w = `${seat && m && !seat.place ? Math.min(100, (100 * seat.m) / Math.max(1, m.full)) : 0}%`;
  if (fill.style.width !== w) fill.style.width = w;
  setText($("hud-meter-label"), !seat || !m ? "Meter" : seat.place ? "Meter done" : `Meter ${seat.m}/${m.full}`);
  $("hud-meter").classList.toggle("charged", !!seat && !!m && seat.m >= m.full);

  // The way back to the standings once they've been put away (for watchers too).
  $("results-show").hidden = !(app.resultsHidden && resultsReady() && !!s?.results.length);

  // Watching.
  const watch = $("watching");
  const watching = !!s && s.phase !== "lobby" && (!m || !m.mine);
  watch.hidden = !watching;
  if (watching)
    setText(
      watch,
      me?.spectator
        ? "You're watching: you'll get a seat next match."
        : m
          ? "You're watching this round."
          : "Waiting for the round…",
    );
}

/** The overlays on our board: countdown, freeze, trouble, finished. Runs from the timer. */
function renderOverlays(m: RoundModel, now: number, t: number): void {
  const seat = mySeat(m);
  // Freeze.
  const left = seat && !m.over ? frozenFor(seat, now) : 0;
  const fz = $("freeze");
  fz.hidden = left <= 0;
  if (left > 0 && seat) {
    setText($("freeze-secs"), `${(left / 1000).toFixed(1)}s`);
    const bar = $("freeze-bar");
    const w = `${Math.min(100, (100 * left) / freezeMs(seat.hits))}%`;
    if (bar.style.width !== w) bar.style.width = w;
  }
  if (app.wasFrozen && left <= 0 && !m.over) sfx.thaw();
  app.wasFrozen = left > 0;

  // Trouble that just landed, in the strip above the board.
  const hit = m.mine?.lastHit;
  const tr = $("trouble");
  const showHit = !!hit && t - hit.t < TROUBLE_SHOW_MS && !m.over;
  tr.hidden = !showHit;
  if (showHit && hit) {
    const from = lookOf(hit.from);
    setHtml(
      tr,
      `<div class="trouble-big">${TROUBLE[hit.kind].name} <small>from</small> <span style="color:${from.color}">${esc(from.name)}</span></div>` +
        `<div class="trouble-sub">${TROUBLE[hit.kind].what}</div>`,
    );
    tr.dataset.kind = hit.kind;
  }

  // The big banner: 3-2-1 and GO, cleared, round over.
  let big = "";
  let sub = "";
  const counting = now < m.goAt && !m.over;
  // The round's hint goes above the board, not over the opening the player is studying.
  setText(
    $("round-note"),
    counting && !showHit ? (m.n === 1 ? "Clear every safe cell. No guessing needed." : `Round ${m.n}: a bigger field`) : "",
  );
  if (counting) {
    const n = Math.ceil((m.goAt - now) / 1000);
    big = String(n);
    once(`count-${m.n}-${m.goAt}-${n}`, () => sfx.count());
  } else if (!m.over && now - m.goAt < 800 && now >= m.goAt) {
    big = "GO!";
    once(`go-${m.n}-${m.goAt}`, () => sfx.go());
  } else if (seat?.place) {
    big = `CLEARED! ${ordinal(seat.place)}`;
    sub = m.over ? "" : "Waiting for the others…";
  } else if (m.over) {
    big = "ROUND OVER";
    sub = seat ? `You cleared ${pct(seat.cl, m.safe)}%` : "";
  }
  // The last five seconds of the countdown tick.
  if (!m.over && m.endAt !== null) {
    const secs = Math.ceil((m.endAt - now) / 1000);
    if (secs > 0 && secs <= 5) once(`tick-${m.n}-${m.goAt}-${secs}`, () => sfx.tick());
  }
  const banner = $("banner");
  banner.hidden = !big;
  banner.classList.toggle("small", !!seat?.place || m.over);
  banner.classList.toggle("count", counting);
  setHtml(banner, big ? `<div class="big">${esc(big)}</div>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}` : "");
}

/** Run `fn` once for this key (sounds the timer would otherwise repeat). */
function once(key: string, fn: () => void): void {
  if (app.sounded.has(key)) return;
  app.sounded.add(key);
  if (app.sounded.size > 200) app.sounded = new Set([key]);
  fn();
}

// ------------------------------------------------------------------ scoreboard

function renderScoreboard(): void {
  const s = shell.state;
  const m = app.model;
  if (!s || shell.screen !== "game") return;
  const players = s.players.filter((p) => p.slot >= 0);
  const seatOf = (slot: number) => (m ? m.seats[slot] : null);
  players.sort((a, b) => b.score - a.score || (seatOf(b.slot)?.cl ?? 0) - (seatOf(a.slot)?.cl ?? 0) || a.slot - b.slot);
  const html = players
    .map((p) => {
      const seat = seatOf(p.slot);
      const you = p.id === shell.me;
      const now = m && seat ? (seat.place ? `${ordinal(seat.place)}` : seat.gone ? "left" : `${pct(seat.cl, m.safe)}%`) : "";
      return `<li class="${you ? "me" : ""} ${seat?.gone ? "gone" : ""}">
        <span class="chip" style="background:${p.color}"></span>
        <span class="pname">${esc(p.name)}${you ? ` <span class="tag tag-you">you</span>` : ""}${p.cpu ? ` <span class="tag">CPU</span>` : ""}</span>
        <span class="pts">${p.score}</span>
        <span class="meta">${now ? `this round: ${now}` : ""}${p.rounds.length ? ` · rounds ${p.rounds.join(" + ")}` : ""}</span>
      </li>`;
    })
    .join("");
  setHtml($("scoreboard"), html);
  setText($("round-label"), m ? `Round ${m.n} of ${ROUNDS}${s.solo ? " · solo" : ""}` : "");
}

// ------------------------------------------------------------------ results

/** Whether the round's results are in and may show: the state has them and the board has had its moment. */
function resultsReady(): boolean {
  const s = shell.state;
  if (!s || s.phase === "lobby") return false;
  const between = s.phase === "playing" && s.nextAt !== null;
  if (!between && s.phase !== "results") return false;
  // A new round's snap can come before the state that ends the gap: its board, not old results.
  if (app.model && !app.model.over) return false;
  return !app.resultsAt || performance.now() >= app.resultsAt;
}

function renderResults(): void {
  const s = shell.state;
  const open = resultsReady() && !app.resultsHidden && !!s?.results.length;
  const back = $("results");
  if (back.hidden !== !open) back.hidden = !open;
  if (!open || !s) return;
  const last: RoundResult = s.results[s.results.length - 1];
  const end = s.phase === "results";
  const you = (id: string) => (id === shell.me ? ` <span class="tag tag-you">you</span>` : "");
  const name = (x: { id: string; name: string; color: string }) =>
    `<span class="pcell"><span class="chip" style="background:${x.color}"></span>${esc(x.name)}${you(x.id)}</span>`;

  setText($("results-title"), end ? "Match over" : `Round ${last.round} of ${ROUNDS}`);
  let line: string;
  if (end) {
    const winner = last.standings.find((x) => x.id === s.winnerId);
    if (winner) {
      line =
        winner.id === shell.me
          ? `<b style="color:${winner.color}">You</b> win the match with <b>${winner.total}</b> points!`
          : `<b style="color:${winner.color}">${esc(winner.name)}</b> wins the match with <b>${winner.total}</b> points.`;
    } else {
      const top = Math.max(...last.standings.map((x) => x.total));
      const tied = last.standings.filter((x) => x.total === top);
      line = `A tie at the top on <b>${top}</b>: ${tied.map((x) => `<b style="color:${x.color}">${esc(x.name)}</b>`).join(" and ")}.`;
    }
  } else {
    const first = last.standings[0];
    line = first
      ? first.finished
        ? `${first.id === shell.me ? "<b>You</b>" : `<b style="color:${first.color}">${esc(first.name)}</b>`} cleared it first, in ${first.secs?.toFixed(1)}s.`
        : "Nobody cleared the board this time."
      : "";
  }
  setHtml($("results-winner"), line);

  setHtml(
    $("results-rows"),
    last.standings
      .map(
        (x) => `<tr class="${x.place === 1 ? "winner" : ""}">
        <td>${ordinal(x.place)}</td><td>${name(x)}</td>
        <td>${x.finished && x.secs !== null ? `${x.secs.toFixed(1)}s` : `${pct(x.cleared, x.safe)}%`}</td>
        <td>${x.hits}</td><td>${x.sent}</td><td>+${x.points}</td><td><b>${x.total}</b></td></tr>`,
      )
      .join(""),
  );

  // At the match's end: every round's points.
  $("results-match").hidden = !end;
  if (end) {
    setHtml($("match-head"), `<th></th><th>Player</th>${s.results.map((r) => `<th>R${r.round}</th>`).join("")}<th>Total</th>`);
    const rows = [...last.standings].sort((a, b) => b.total - a.total || a.place - b.place);
    let rank = 0;
    let prevTotal = -1;
    setHtml(
      $("match-rows"),
      rows
        .map((x, i) => {
          if (x.total !== prevTotal) rank = i + 1;
          prevTotal = x.total;
          const cells = s.results
            .map((r) => {
              const y = r.standings.find((z) => z.id === x.id);
              return `<td>${y ? y.points : "—"}</td>`;
            })
            .join("");
          return `<tr class="${x.id === s.winnerId ? "winner" : ""}"><td>${ordinal(rank)}</td><td>${name(x)}</td>${cells}<td><b>${x.total}</b></td></tr>`;
        })
        .join(""),
    );
  }

  renderResultsClock();
  const host = shell.canHost();
  const again = $<HTMLButtonElement>("results-again");
  const lobby = $<HTMLButtonElement>("results-lobby");
  again.hidden = lobby.hidden = !end || !host;
  const enough = s.players.some((p) => p.cpu || p.connected);
  again.disabled = !enough;
  setText(
    $("results-wait"),
    !end
      ? ""
      : host
        ? enough
          ? ""
          : "Nobody's here to play another match."
        : `Waiting for ${shell.player(s.hostId)?.name ?? "the host"} to start the next match…`,
  );
}

/** "Round 2 starts in 7…", from the timer. */
function renderResultsClock(): void {
  const s = shell.state;
  const next = s?.phase === "playing" ? s.nextAt : null;
  setText(
    $("results-next"),
    next !== null && next !== undefined
      ? `Round ${s!.round + 1} starts in ${Math.max(0, Math.ceil((next - serverNow()) / 1000))}…`
      : "",
  );
}

// ------------------------------------------------------------------ loops

/** The HUD and overlays, ten times a second: right the moment a hidden tab is shown again. */
function tick(): void {
  if (shell.screen !== "game") return;
  const t = performance.now();
  const now = serverNow();
  const m = app.model;
  if (m) {
    prune(m, now, t);
    renderOverlays(m, now, t);
    renderRivals(m, now, t);
  }
  renderHud();
  if (app.resultsAt && t >= app.resultsAt) {
    app.resultsAt = 0;
    renderResults();
  } else if (!$("results").hidden) {
    renderResultsClock();
  }
  feed.age(t);
}

/** The canvases, every animation frame. */
function frame(t: number): void {
  requestAnimationFrame(frame);
  if (shell.screen === "home") {
    attract.frame(t);
    return;
  }
  if (shell.screen !== "game") return;
  const m = app.model;
  if (!m) return;
  const now = serverNow();
  prune(m, now, t);
  if (m.mine) {
    const color = (m.mySlot >= 0 && lookOf(m.mySlot).color) || PLAYER_COLORS[0];
    board.draw(m, now, t, { color, press: app.press, flagMode: app.flagMode });
  }
  for (const [slot, { view }] of app.rivals) {
    const s = m.seats[slot];
    if (s) view.draw(s, m, lookOf(slot).color, now, t);
  }
}

// ------------------------------------------------------------------ wiring

function wire(): void {
  window.addEventListener("resize", () => (shell.screen === "home" ? attract.resize() : layoutBoard()));
  window.addEventListener("orientationchange", () => layoutBoard());
  new ResizeObserver(() => {
    if (shell.screen === "game" && $("stage").clientWidth !== app.stageWidth) layoutBoard();
  }).observe($("stage"));

  $("own").addEventListener("contextmenu", (e) => e.preventDefault());

  const flagBtn = $("flag-mode");
  flagBtn.addEventListener("click", () => {
    setFlagMode(!app.flagMode);
    flagBtn.blur();
  });
  window.addEventListener("keydown", (e) => {
    if (shell.screen !== "game" || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
    if (e.key === "f" || e.key === "F") {
      e.preventDefault();
      setFlagMode(!app.flagMode);
    } else if (e.key === "Escape" && !$("results").hidden) {
      hideResults();
    }
  });

  $("results-hide").addEventListener("click", (e) => {
    hideResults();
    (e.currentTarget as HTMLElement).blur();
  });
  $("results-show").addEventListener("click", (e) => {
    app.resultsHidden = false;
    renderResults();
    renderHud();
    (e.currentTarget as HTMLElement).blur();
  });
  // A click on the backdrop looks at the board too.
  $("results").addEventListener("click", (e) => e.target === e.currentTarget && hideResults());
  // Buttons on the game screen hand the keyboard back to the game once clicked.
  $("screen-game").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (b && !b.closest(".modal")) b.blur();
  });
}

function hideResults(): void {
  app.resultsHidden = true;
  $("results").hidden = true;
  renderHud();
}

wire();
setFlagMode(false);
shell.start();
window.setInterval(tick, 100);
requestAnimationFrame(frame);

if (import.meta.env.DEV) Object.assign(window, { __ss: { app, board, shell } });
