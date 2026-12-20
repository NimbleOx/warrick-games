import { unlockAudio } from "@warrick/kit/client/audio";
import { $, esc, setHtml, setText, toast } from "@warrick/kit/client/dom";
import { showClock } from "@warrick/kit/client/hud";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { mulberry32, randomSeed } from "@warrick/kit/shared/rng";
import {
  MAX_SEATS,
  SETTING_CHOICES,
  seated,
  type ClientMsg,
  type GameState,
  type LastShot,
  type PlayerState,
  type ServerMsg,
  type Settings,
} from "../shared/protocol";
import {
  CELLS,
  HIT,
  MISS,
  SHIPS,
  SIZE,
  UNKNOWN,
  cellAt,
  cellName,
  cellX,
  cellY,
  fleetError,
  randomFleet,
  shipCells,
  shotError,
  type Board,
  type Fleet,
} from "../shared/rules";
import { Attract } from "./attract";
import { sfx } from "./audio";
import { GridView, type CellLook } from "./grid";
import {
  dragTo,
  grabAt,
  nudgeShip,
  placementOf,
  sameFleet,
  samePlacement,
  shipAt,
  shipErrors,
  turnShip,
  withShip,
  type Grab,
} from "./placing";

// ------------------------------------------------------------------ app state

interface Drag {
  pointerId: number;
  ship: number;
  grab: Grab;
  /** Where the pointer went down, to tell a drag from a tap. */
  x0: number;
  y0: number;
  moved: boolean;
}

/** How long a sent shot waits for its answer before the controls come back. */
const SHOT_WAIT_MS = 6000;
/** After a shot lands, the phone keeps showing that grid this long before it follows the turn. */
const HOLD_MS = 1300;
/** A reason for a square you can't fire at stays up this long. */
const NOTE_MS = 2600;

const app = {
  /** My fleet as the server has it (the direct `fleet` message, then each legal layout I send). */
  fleet: null as { game: number; fleet: Fleet } | null,
  /** The layout on screen while placing. It may be illegal for a while; only a legal one is sent. */
  draft: null as Fleet | null,
  draftGame: -1,
  /** The last legal layout the server was sent (or sent us). */
  sent: null as Fleet | null,
  /** Layouts sent that the server hasn't echoed yet. */
  placesOut: 0,
  drag: null as Drag | null,
  /** The pointer just dragged a ship: the click that follows isn't a tap to turn it. */
  dragged: false,
  /** A shot on its way: its square, and the shot count it was fired after. */
  pending: null as { cell: number; game: number; n: number } | null,
  /** The game on screen, and the last shot already shown. */
  gameNo: -1,
  seenN: 0,
  /** Whose turn it was, and a count of turn changes, so a hand flip on the phone lasts one turn. */
  turnId: null as string | null,
  turnSeq: 0,
  manual: null as { seq: number; pane: number } | null,
  hold: null as number | null,
  hideResults: false,
  /** A sentence under the grids for a moment: why that square can't be fired at. */
  note: "",
};

const rng = mulberry32(randomSeed());

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "depth-charge",
  title: "Depth Charge",
  prefix: "dc",
  logo: "DEPTH<br />CHARGE",
  tagline: "Hide your fleet. Hunt theirs.<br />No accounts — just share a code.",
  placeholder: "Captain",
  footer: "After <em>Battleships</em>, the pencil-and-paper game.",
  playersLabel: "Captains",
  rules: [
    "Each of you hides five ships on a 10 by 10 grid. Drag to move one, tap to turn it.",
    "Take turns firing at a square of their grid: hit, miss, or sunk (and which ship).",
    "Sink their whole fleet first to win.",
    "<b>Hit again</b>: a hit earns another shot. <b>Salvo</b>: one shot a turn for each ship you still have afloat.",
  ],
  minPlayers: 1,
  soloLabel: "Play the CPU",
  soloRules: [
    "On your own, you play a normal CPU. For an easy or a hard one, use Add CPU.",
    "Hide your five ships, then take turns firing at a square of the CPU's grid.",
    "Sink its whole fleet before it sinks yours. No clock against a CPU.",
  ],
  maxPlayers: MAX_SEATS,
  settings: {
    hitAgain: {
      label: "Hit again",
      fmt: (v: boolean) => (v ? "A hit fires again" : "Off"),
      when: (s: Settings) => !s.salvo,
    },
    salvo: { label: "Salvo", fmt: (v: boolean) => (v ? "A shot per ship afloat" : "Off") },
    turnSeconds: { label: "Shot timer", fmt: (v: number) => (v ? `${v} seconds` : "No limit") },
  },
  choices: SETTING_CHOICES,
  onWelcome: () => {
    clearPending();
    // A new socket: echoes owed to the old one aren't coming.
    app.placesOut = 0;
  },
  onMessage,
  onState,
  onScreen,
  onReset,
  isLive: (s) => s.phase === "placing" || s.phase === "playing",
  confirmLeave: (s): string | null =>
    (s.phase === "placing" || s.phase === "playing") && mySeat(s) >= 0 ? "Leave this game? You'll lose it." : null,
});
const attract = new Attract($<HTMLCanvasElement>("attract"));
const grids = [new GridView($("grid-0"), "Grid"), new GridView($("grid-1"), "Grid")];

// ------------------------------------------------------------------ who's who

const me = (s = shell.state): PlayerState | undefined => s?.players.find((p) => p.id === shell.me);
/** My seat (0 or 1), or −1 watching. */
const mySeat = (s = shell.state): number => (s ? s.seats.indexOf(shell.me) : -1);
const isMyTurn = (s = shell.state): boolean => !!s && s.phase === "playing" && mySeat(s) >= 0 && s.turnPlayerId === shell.me;
const seatPlayer = (s: GameState, seat: number): PlayerState | undefined => shell.player(s.seats[seat]);
const seatName = (s: GameState, seat: number): string => seatPlayer(s, seat)?.name ?? "The other player";
/** Can I move my ships right now? */
const canPlace = (s = shell.state): boolean => !!s && s.phase === "placing" && mySeat(s) >= 0 && !me(s)?.ready && !!app.draft;

/**
 * The seat whose grid each pane shows. A player sees their waters (the other seat's grid, where
 * they fire) on the left and their own fleet on the right; a watcher sees the seats in order.
 */
function paneSeat(s: GameState, pane: number): number {
  const mine = mySeat(s);
  if (mine < 0) return pane;
  return pane === 0 ? 1 - mine : mine;
}

function seatPane(s: GameState, seat: number): number {
  return paneSeat(s, 0) === seat ? 0 : 1;
}

/** My fleet for this game: the reveal once it's over, otherwise what the server has. */
function ownFleet(s: GameState): Fleet | null {
  const mine = mySeat(s);
  if (mine < 0) return null;
  if (s.reveal?.[mine]) return s.reveal[mine];
  return app.fleet?.game === s.game ? app.fleet.fleet : null;
}

function boardOf(s: GameState, seat: number): Board | null {
  return s.boards[seat] ?? null;
}

/** The pane the phone shows when the player hasn't chosen: the grid being fired at. */
function autoPane(s: GameState): number {
  const mine = mySeat(s);
  if (s.phase === "placing") return mine < 0 ? 0 : 1;
  if (s.phase === "playing") {
    const shooter = s.seats.indexOf(s.turnPlayerId ?? "");
    if (shooter < 0) return 0;
    return seatPane(s, 1 - shooter);
  }
  return 0;
}

function currentPane(s: GameState): number {
  if (app.manual && app.manual.seq === app.turnSeq) return app.manual.pane;
  if (app.hold !== null) return app.hold;
  return autoPane(s);
}

// ------------------------------------------------------------------ shell hooks

function onScreen(screen: Screen): void {
  if (screen !== "game") $("gameover").hidden = true;
}

/** Left the game, or lost it for good: forget everything about it. */
function onReset(): void {
  app.fleet = null;
  app.draft = null;
  app.draftGame = -1;
  app.sent = null;
  app.placesOut = 0;
  app.drag = null;
  app.gameNo = -1;
  app.seenN = 0;
  app.turnId = null;
  app.manual = null;
  app.hold = null;
  app.hideResults = false;
  app.note = "";
  clearPending();
  for (const g of grids) g.clearEffects();
  $("gameover").hidden = true;
}

function onMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case "fleet":
      // The server echoes each layout it accepts. With a newer one of ours still on its way, this
      // echo is already out of date: taking it would put the ships back for a moment.
      if (app.placesOut > 0 && --app.placesOut > 0) break;
      app.fleet = { game: msg.game, fleet: msg.fleet.map((p) => ({ ...p })) };
      syncDraft();
      if (shell.state && shell.state.phase !== "lobby") render(shell.state);
      break;
    case "error":
      // The shell has shown the message.
      // A refused layout gets no echo, so stop counting on one.
      app.placesOut = 0;
      clearPending();
      sfx.nope();
      if (shell.state && shell.state.phase !== "lobby") render(shell.state);
      break;
  }
}

/**
 * Take the server's fleet as the draft when there's none for this game yet, or when the server
 * holds something other than what this page last sent (it missed a layout while we were away).
 * A fleet for another game (it can arrive before that game's state) waits for its state.
 */
function syncDraft(): void {
  const s = shell.state;
  const f = app.fleet;
  if (!s || !f || f.game !== s.game) return;
  if (app.draftGame === s.game && app.draft && sameFleet(f.fleet, app.sent)) return;
  if (app.drag) return;
  app.draft = f.fleet.map((p) => ({ ...p }));
  app.sent = f.fleet.map((p) => ({ ...p }));
  app.draftGame = s.game;
}

function onState(s: GameState, prev: GameState | null): void {
  if (s.phase === "lobby") {
    app.gameNo = -1;
    clearPending();
    return;
  }
  if (s.game !== app.gameNo) {
    // A new game, or we just arrived: nothing animates, and the screen shows what's there.
    app.gameNo = s.game;
    app.seenN = s.last?.n ?? 0;
    app.hideResults = false;
    app.manual = null;
    app.hold = null;
    app.drag = null;
    app.note = "";
    if (app.draftGame !== s.game) {
      app.draft = null;
      app.sent = null;
    }
    for (const g of grids) g.clearEffects();
  } else if (s.last && s.last.n > app.seenN) {
    // Only the shot right after the one on screen animates; after a gap, just show the boards.
    if (s.last.n === app.seenN + 1 && document.visibilityState === "visible") landed(s, s.last);
    app.seenN = s.last.n;
  }
  syncDraft();

  if (app.pending && (s.game !== app.pending.game || (s.last?.n ?? 0) > app.pending.n || !isMyTurn(s))) clearPending();

  if (s.turnPlayerId !== app.turnId) {
    app.turnId = s.turnPlayerId;
    app.turnSeq++;
    // Your turn: a ping, after the sound of the shot that ended theirs.
    if (isMyTurn(s) && prev) window.setTimeout(() => isMyTurn() && sfx.ping(), prev.phase === "playing" ? 500 : 250);
  }

  if (prev && prev.game === s.game) {
    if (prev.phase === "placing" && s.phase === "playing") sfx.start();
    if (prev.phase === "playing" && s.phase === "gameover") {
      // The happy tune for the winner, and for anyone watching.
      const happy = s.winners.includes(shell.me) || mySeat(s) < 0;
      window.setTimeout(() => sfx.gameOver(happy), 700);
    }
  }
  if (s.phase !== "placing") app.drag = null;
  document.title = isMyTurn(s)
    ? "▶ Your turn — Depth Charge"
    : canPlace(s)
      ? "▶ Place your fleet — Depth Charge"
      : `Depth Charge · ${s.code}`;
  render(s);
}

/** A new shot landed: an effect on the square, a sound, and the ship's name if it went down. */
function landed(s: GameState, last: LastShot): void {
  const target = 1 - last.seat;
  const pane = seatPane(s, target);
  const grid = grids[pane];
  if (last.sunk !== null) {
    grid.effect(last.cell, "sunk");
    const ship = SHIPS[last.sunk].name;
    const mine = mySeat(s);
    const text =
      target === mine
        ? `Your ${ship} is sunk`
        : last.seat === mine
          ? `${ship} sunk!`
          : `${esc(seatName(s, target))}'s ${ship} is sunk`;
    grid.caption(`<span>${esc(text)}</span>`);
    sfx.sunk();
  } else if (last.hit) {
    grid.effect(last.cell, "hit");
    sfx.hit();
  } else {
    grid.effect(last.cell, "miss");
    sfx.splash();
  }
  // On a phone, stay on the grid that was hit long enough to see it, then follow the turn.
  app.hold = pane;
  window.clearTimeout(holdTimer);
  holdTimer = window.setTimeout(() => {
    app.hold = null;
    if (shell.state && shell.state.phase !== "lobby") render(shell.state);
  }, HOLD_MS);
}
let holdTimer = 0;

// ------------------------------------------------------------------ placing

let placeTimer = 0;

/** Send the draft soon, if it's legal and new (a burst of arrow keys sends once). */
function schedulePlace(): void {
  window.clearTimeout(placeTimer);
  placeTimer = window.setTimeout(flushPlace, 150);
}

/** Send the draft now, if it's legal and the server doesn't have it yet. */
function flushPlace(): void {
  window.clearTimeout(placeTimer);
  const s = shell.state;
  const draft = app.draft;
  if (!s || !draft || !canPlace(s) || fleetError(draft) || sameFleet(draft, app.sent)) return;
  if (!shell.send({ t: "place", fleet: draft })) return;
  app.sent = draft.map((p) => ({ ...p }));
  app.placesOut++;
  // The server keeps any legal layout it's sent, so this is now the fleet it holds.
  app.fleet = { game: s.game, fleet: draft.map((p) => ({ ...p })) };
}

function setDraft(fleet: Fleet): void {
  app.draft = fleet;
  schedulePlace();
  if (shell.state) render(shell.state);
}

function shuffle(): void {
  if (!canPlace()) return;
  app.draft = randomFleet(rng);
  flushPlace();
  sfx.shuffle();
  if (shell.state) render(shell.state);
}

function toggleReady(): void {
  const s = shell.state;
  if (!s || s.phase !== "placing" || mySeat(s) < 0) return;
  if (me(s)?.ready) {
    shell.send({ t: "ready", ready: false });
    return;
  }
  const err = app.draft ? fleetError(app.draft) : "Your fleet hasn't arrived yet";
  if (err) {
    sfx.nope();
    toast(err);
    return;
  }
  flushPlace();
  if (shell.send({ t: "ready", ready: true })) sfx.ready();
  else toast("Not connected — reconnecting, try again in a moment");
}

// ------------------------------------------------------------------ firing

let shotTimer = 0;

function clearPending(): void {
  app.pending = null;
  window.clearTimeout(shotTimer);
}

/** Why the player can't fire at this square of this pane, or null if they can. */
function fireError(s: GameState, pane: number, cell: number): string | null {
  if (s.phase === "gameover") return "The game is over";
  if (s.phase !== "playing") return null;
  const mine = mySeat(s);
  if (mine < 0) return "You're watching this game";
  if (paneSeat(s, pane) === mine) return "That's your own fleet: fire at their waters";
  if (!isMyTurn(s)) return `It's ${shell.player(s.turnPlayerId)?.name ?? "the other player"}'s turn`;
  if (app.pending) return `Wait for the shot at ${cellName(app.pending.cell)} to land`;
  const board = boardOf(s, paneSeat(s, pane));
  return board ? shotError(board, cell) : "The grid isn't ready yet";
}

function tapCell(pane: number, cell: number): void {
  const s = shell.state;
  if (!s || s.phase === "placing" || s.phase === "lobby") return;
  unlockAudio();
  const err = fireError(s, pane, cell);
  if (err) {
    sfx.nope();
    note(err);
    return;
  }
  if (!shell.send({ t: "fire", cell })) {
    toast("Not connected — reconnecting, try again in a moment");
    return;
  }
  // Shown as on its way, not as a hit or a miss: the state says which.
  app.pending = { cell, game: s.game, n: s.last?.n ?? 0 };
  app.note = "";
  sfx.fire();
  window.clearTimeout(shotTimer);
  shotTimer = window.setTimeout(() => {
    if (!app.pending) return;
    app.pending = null;
    if (shell.state) render(shell.state);
    toast("The server didn't answer — try again");
  }, SHOT_WAIT_MS);
  render(s);
}

let noteTimer = 0;
function note(text: string): void {
  app.note = text;
  window.clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => {
    app.note = "";
    if (shell.state && shell.state.phase !== "lobby") renderHint(shell.state);
  }, NOTE_MS);
  if (shell.state) renderHint(shell.state);
}

// ------------------------------------------------------------------ drawing

function render(s: GameState): void {
  if (s.phase === "lobby") return;
  const col = $("sea-col");
  const mine = mySeat(s);
  col.dataset.phase = s.phase;
  col.dataset.role = mine >= 0 ? "player" : "watcher";
  const pane = currentPane(s);
  $("boards").dataset.pane = String(pane);
  // While you place, only your own grid shows.
  $("pane-0").hidden = s.phase === "placing" && mine >= 0;
  for (let p = 0; p < 2; p++) {
    renderPane(s, p);
    const tab = $(`switch-${p}`);
    tab.setAttribute("aria-selected", String(p === pane));
    tab.classList.toggle("on", p === pane);
  }
  renderStatus(s);
  renderHint(s);
  renderPlaceTools(s);
  renderWatchers(s);
  renderGameOver(s);
  tickClock();
}

function paneTitle(s: GameState, pane: number): string {
  const seat = paneSeat(s, pane);
  if (mySeat(s) >= 0) return pane === 0 ? "Their waters" : "Your fleet";
  return `${seatName(s, seat)}'s fleet`;
}

function hits(board: Board | null): number {
  return board ? board.shots.filter((v) => v === HIT).length : 0;
}

function renderPane(s: GameState, pane: number): void {
  const seat = paneSeat(s, pane);
  const board = boardOf(s, seat);
  const owner = seatPlayer(s, seat);
  const mine = mySeat(s);
  const own = seat === mine;
  const grid = grids[pane];
  const placing = s.phase === "placing";
  const title = paneTitle(s, pane);
  grid.sea.setAttribute("aria-label", title);

  // The head: whose grid, and (placing) whether its captain is ready, (playing) whether it's under fire.
  const shooter = s.seats.indexOf(s.turnPlayerId ?? "");
  const underFire = s.phase === "playing" && shooter >= 0 && shooter !== seat;
  let tag = "";
  if (placing) tag = owner?.ready ? `<span class="tag tag-ok">ready</span>` : `<span class="tag">placing</span>`;
  else if (underFire) tag = `<span class="tag tag-fire">${shooter === mine ? "your shot" : "under fire"}</span>`;
  const who = owner
    ? `<span class="chip" style="background:${owner.color}"></span><span class="pname"${owner.cpu ? ` title="A ${owner.cpu} CPU"` : ""}>${esc(owner.name)}</span>${!owner.cpu && !owner.connected ? `<span class="tag">offline</span>` : ""}`
    : "";
  setHtml($(`pane-head-${pane}`), `<h2>${esc(title)}</h2><span class="who">${mine >= 0 && pane === 0 ? who : ""}</span>${tag}`);
  $(`pane-${pane}`).classList.toggle("under-fire", underFire);

  // The switch's label for this pane, with a little summary of it.
  const sunk = board?.sunk.length ?? 0;
  const summary = placing
    ? owner?.ready
      ? "ready"
      : "placing"
    : `${hits(board)} hit${hits(board) === 1 ? "" : "s"} · ${sunk} sunk`;
  setHtml($(`switch-${pane}`), `<span class="tab-name">${esc(title)}</span><span class="tab-sum">${summary}</span>`);

  // The squares.
  const fleet = own ? (placing ? app.draft : ownFleet(s)) : null;
  const sunkAt = new Map<number, number>();
  for (const k of board?.sunk ?? []) for (const c of k.cells) sunkAt.set(c, k.ship);
  const aiming = isMyTurn(s) && !own && !app.pending;
  for (let c = 0; c < CELLS; c++) grid.setCell(c, cellLook(c, board, fleet, sunkAt, aiming, own));
  grid.setTabbable(!(placing && own));
  grid.sea.classList.toggle("placing", placing && own && canPlace(s));
  grid.sea.classList.toggle("aiming", aiming);

  // The hulls: your own ships, ships sunk, and at the end the ships nobody found.
  const errs = placing && own && app.draft ? shipErrors(app.draft) : null;
  for (let i = 0; i < SHIPS.length; i++) {
    const down = board?.sunk.find((k) => k.ship === i);
    if (fleet) {
      const p = fleet[i];
      const cls = [
        down ? "sunk" : "",
        errs?.[i] ? "bad" : "",
        app.drag?.ship === i ? "lift" : "",
        placing && me(s)?.ready ? "locked" : "",
      ].join(" ");
      const where = `${cellName(cellAt(p.x, p.y))} ${p.v ? "down" : "across"}`;
      grid.setHull(i, {
        at: p,
        cls,
        live: placing && canPlace(s),
        label: `${SHIPS[i].name}, ${SHIPS[i].len} squares, from ${where}${errs?.[i] ? `: ${errs[i]}` : ""}. Arrow keys move it, R turns it.`,
      });
    } else if (down) {
      grid.setHull(i, { at: placementOf(down.cells), cls: "sunk" });
    } else if (s.reveal?.[seat]) {
      grid.setHull(i, { at: s.reveal[seat][i], cls: "ghost" });
    } else {
      grid.setHull(i, { at: null, cls: "" });
    }
  }

  // The fleet's roster: five hulls by name, struck through when sunk (and, on your own, the hits).
  const roster = SHIPS.map((k, i) => {
    const down = !!board?.sunk.some((d) => d.ship === i);
    const cells = fleet ? shipCells(i, fleet[i]) : null;
    const pips = Array.from({ length: k.len }, (_, j) => {
      const hit = down || (cells && board ? board.shots[cells[j]] === HIT : false);
      return `<i class="pip${hit ? " hit" : ""}"></i>`;
    }).join("");
    return `<li class="${down ? "down" : ""}" title="${k.name}, ${k.len} squares${down ? ", sunk" : ""}"><span class="pips">${pips}</span><span class="rname">${k.name}</span></li>`;
  }).join("");
  setHtml($(`roster-${pane}`), roster);
}

function cellLook(
  c: number,
  board: Board | null,
  fleet: Fleet | null,
  sunkAt: Map<number, number>,
  aiming: boolean,
  own: boolean,
): CellLook {
  const name = cellName(c);
  const st = board?.shots[c] ?? UNKNOWN;
  const ship = fleet ? shipAt(fleet, c) : -1;
  const yours = own && ship >= 0 ? `, your ${SHIPS[ship].name}` : "";
  if (st === MISS) return { cls: "miss", label: `${name}, miss` };
  if (st === HIT) {
    const k = sunkAt.get(c);
    if (k !== undefined) return { cls: "hit sunk", label: `${name}, hit, ${own ? "your " : ""}${SHIPS[k].name} sunk` };
    return { cls: "hit", label: `${name}${yours}, hit` };
  }
  if (app.pending && !own && app.pending.cell === c) return { cls: "pending", label: `${name}, firing…` };
  return { cls: aiming ? "open" : "", label: `${name}${yours}, not fired at` };
}

function renderStatus(s: GameState): void {
  const mine = mySeat(s);
  const status = $("status");
  let text = "";
  if (s.phase === "placing") {
    if (mine < 0) text = "The captains are laying out their fleets.";
    else if (me(s)?.ready) text = "Ready. Waiting for the other fleet…";
    else text = "Lay out your fleet, then press Ready.";
  } else if (s.phase === "playing") {
    const shooter = shell.player(s.turnPlayerId);
    const salvo = s.turnShots > 1 ? ` · shot ${s.turnShots - s.shotsLeft + 1} of ${s.turnShots}` : "";
    const again = s.settings.hitAgain && !s.settings.salvo && s.last && s.seats[s.last.seat] === s.turnPlayerId && s.last.hit;
    if (isMyTurn(s)) {
      if (app.pending) text = `Firing at ${cellName(app.pending.cell)}…`;
      else if (s.turnShots > 1) text = `Your salvo: shot ${s.turnShots - s.shotsLeft + 1} of ${s.turnShots}`;
      else if (again) text = "A hit: fire again";
      else text = "Your turn: fire at their waters";
    } else {
      const name = shooter?.name ?? "Someone";
      text = `${name} ${again ? "hit: firing again" : "is firing"}${salvo}${shooter?.cpu ? "…" : ""}`;
    }
  } else if (s.phase === "gameover") {
    const w = shell.player(s.winners[0]);
    text = w ? (w.id === shell.me ? "You win!" : `${w.name} wins.`) : "Game over.";
  }
  setText(status, text);
  status.classList.toggle("mine", isMyTurn(s) || canPlace(s));
  $("show-results").hidden = !(s.phase === "gameover" && app.hideResults);
}

/** The line under the grids: a reason, what's wrong with the layout, or the last shot. */
function renderHint(s: GameState): void {
  const el = $("hint");
  let text = "";
  let tone = "";
  if (app.note) {
    text = app.note;
    tone = "bad";
  } else if (s.phase === "placing") {
    const mine = mySeat(s) >= 0;
    const err = app.draft ? fleetError(app.draft) : null;
    if (!mine) text = "";
    else if (!app.draft) text = "Waiting for your fleet…";
    else if (err && !me(s)?.ready) {
      text = err;
      tone = "bad";
    } else if (me(s)?.ready) text = "Your fleet is locked in. Press Change to move it again.";
    else text = "Drag a ship to move it, tap it to turn it.";
  } else if (s.last) {
    text = shotLine(s, s.last);
    tone = s.last.hit ? "hit" : "";
  } else if (s.phase === "playing") {
    const first = shell.player(s.turnPlayerId);
    text = first?.id === shell.me ? "You fire first." : `${first?.name ?? "They"} fires first.`;
  }
  setText(el, text);
  el.classList.toggle("bad", tone === "bad");
  el.classList.toggle("hit", tone === "hit");
}

/** "Ada fired at B7: a hit, and sank your Narwhal." */
function shotLine(s: GameState, last: LastShot): string {
  const mine = mySeat(s);
  const shooter = last.seat === mine ? "You" : seatName(s, last.seat);
  const target = 1 - last.seat;
  const result =
    last.sunk !== null
      ? `a hit, and ${target === mine ? "your" : last.seat === mine ? "their" : `${seatName(s, target)}'s`} ${SHIPS[last.sunk].name} went down`
      : last.hit
        ? "a hit"
        : "a miss";
  const at = cellName(last.cell);
  if (last.auto) {
    const forWhom = last.seat === mine ? "you" : seatName(s, last.seat);
    return `The game fired for ${forWhom} at ${at}: ${result}.`;
  }
  return `${shooter} fired at ${at}: ${result}.`;
}

function renderPlaceTools(s: GameState): void {
  const mine = mySeat(s);
  const show = s.phase === "placing" && mine >= 0;
  $("place-tools").hidden = !show;
  $("keys-hint").hidden = !show || !!me(s)?.ready;
  if (!show) return;
  const ready = !!me(s)?.ready;
  const err = app.draft ? fleetError(app.draft) : "Your fleet hasn't arrived yet";
  const btn = $<HTMLButtonElement>("ready");
  setText(btn, ready ? "Change" : "Ready");
  btn.disabled = !ready && !!err;
  btn.title = ready ? "Unlock your fleet to move it again" : (err ?? "Lock your fleet in");
  btn.classList.toggle("btn-primary", !ready);
  const shuf = $<HTMLButtonElement>("shuffle");
  shuf.disabled = !canPlace(s);
  shuf.title = ready ? "Press Change first to move your fleet" : "Deal a new random fleet";
  const other = seatPlayer(s, 1 - mine);
  // Away while placing: the server puts their fleet in as it is when `placeAwayAt` comes.
  const doing = other?.ready
    ? "is ready"
    : other?.placeAwayAt
      ? "is away: their fleet goes in as it is soon"
      : "is still placing";
  setText($("other-status"), other ? `${other.name} ${doing}` : "");
  $("other-status").classList.toggle("ok", !!other?.ready);
}

function renderWatchers(s: GameState): void {
  const watchers = s.players.filter((p) => !s.seats.includes(p.id));
  const el = $("watchers");
  el.hidden = !watchers.length;
  setHtml(el, watchers.length ? `Watching: ${watchers.map((p) => esc(p.name)).join(", ")}` : "");
}

function renderGameOver(s: GameState): void {
  const open = s.phase === "gameover" && !app.hideResults;
  $("gameover").hidden = !open;
  if (s.phase !== "gameover") return;
  const players = seated(s);
  const winner = players.find((p) => s.winners.includes(p.id));
  const loser = players.find((p) => p !== winner);
  const name = (p: PlayerState | undefined) => (p ? `<b style="color:${p.color}">${esc(p.name)}</b>` : "");
  const mine = mySeat(s) >= 0;
  setText(
    $("gameover-title"),
    !winner ? "Game over" : winner.id === shell.me ? "You win!" : mine ? "You lose" : `${winner.name} wins`,
  );
  const stats = (seat: number) => {
    const b = boardOf(s, 1 - seat);
    const shots = b ? b.shots.filter((v) => v !== UNKNOWN).length : 0;
    const h = hits(b);
    return { shots, hits: h, sunk: b?.sunk.length ?? 0, acc: shots ? `${Math.round((h / shots) * 100)}%` : "–" };
  };
  let line = "";
  if (s.ending === "left") line = `${name(loser)} left the game.`;
  else if (winner) line = `${name(winner)} sank the whole fleet in ${stats(s.seats.indexOf(winner.id)).shots} shots.`;
  setHtml($("gameover-winner"), line);
  const rows = [...players]
    .sort((a, b) => Number(s.winners.includes(b.id)) - Number(s.winners.includes(a.id)))
    .map((p) => {
      const st = stats(s.seats.indexOf(p.id));
      return `<tr class="${s.winners.includes(p.id) ? "winner" : ""}">
        <td><span class="pcell"><span class="chip" style="background:${p.color}"></span>${esc(p.name)}</span></td>
        <td>${st.shots}</td><td>${st.hits}</td><td>${st.acc}</td><td>${st.sunk}/${SHIPS.length}</td></tr>`;
    })
    .join("");
  setHtml($("gameover-rows"), rows);
  const host = shell.canHost(s);
  const again = $<HTMLButtonElement>("gameover-again");
  const back = $<HTMLButtonElement>("gameover-lobby");
  again.hidden = !host;
  back.disabled = !host;
  back.textContent = host ? "Back to lobby" : `Waiting for ${shell.player(s.hostId)?.name ?? "the host"}…`;
}

/** The shot clock, or the placing clock. Ticked by a timer, not animation frames. */
function tickClock(): void {
  const s = shell.state;
  const el = $("clock");
  if (!s || shell.screen !== "game") return;
  const now = shell.serverNow();
  let left: number | null = null;
  if (s.phase === "playing" && s.turnDeadline && !shell.player(s.turnPlayerId)?.cpu) left = Math.max(0, s.turnDeadline - now);
  else if (s.phase === "placing" && s.placeDeadline) left = Math.max(0, s.placeDeadline - now);
  showClock(el, left, 10_000);
  el.hidden = left === null;
}

// ------------------------------------------------------------------ input

function capture(el: Element, pointerId: number): void {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Not an active pointer any more.
  }
}

/** The ship a pointer or key event is on, in your own grid while you can move it. */
function hullOf(e: Event): number {
  const h = (e.target as HTMLElement).closest<HTMLElement>(".hull");
  return h && canPlace() ? Number(h.dataset.ship) : -1;
}

function wireGrid(pane: number): void {
  const grid = grids[pane];
  const sea = grid.sea;

  sea.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const hull = t.closest<HTMLElement>(".hull");
    if (hull) {
      // A tap on one of your ships turns it; the click after a drag doesn't.
      if (app.dragged) {
        app.dragged = false;
        return;
      }
      const ship = hullOf(e);
      if (ship < 0 || !app.draft) return;
      setDraft(turnShip(app.draft, ship));
      sfx.knock();
      return;
    }
    const cell = t.closest<HTMLElement>(".cell");
    if (!cell) return;
    tapCell(pane, Number(cell.dataset.cell));
    // A click with the pointer hands the keyboard back; a key press keeps its place on the grid.
    if ((e as MouseEvent).detail > 0) cell.blur();
  });

  sea.addEventListener("pointerdown", (e) => {
    app.dragged = false;
    const ship = hullOf(e);
    if (ship < 0 || e.button > 0 || !app.draft) return;
    unlockAudio();
    const sq = grid.squareAt(e.clientX, e.clientY);
    const cell = cellAt(Math.max(0, Math.min(SIZE - 1, sq.x)), Math.max(0, Math.min(SIZE - 1, sq.y)));
    app.drag = {
      pointerId: e.pointerId,
      ship,
      grab: grabAt(ship, app.draft[ship], cell),
      x0: e.clientX,
      y0: e.clientY,
      moved: false,
    };
    // The hull keeps the pointer (not the name inside it), so the drag follows a finger off the grid.
    capture((e.target as HTMLElement).closest(".hull")!, e.pointerId);
    e.preventDefault();
  });
  sea.addEventListener("pointermove", (e) => {
    const d = app.drag;
    if (!d || d.pointerId !== e.pointerId || !app.draft || !canPlace()) return;
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > 6) {
      d.moved = true;
      sfx.knock();
    }
    if (!d.moved) return;
    const sq = grid.squareAt(e.clientX, e.clientY);
    const p = dragTo(d.ship, app.draft[d.ship], d.grab, sq.x, sq.y);
    if (samePlacement(p, app.draft[d.ship])) return;
    // Moving keeps sending until the drop: only send then.
    app.draft = withShip(app.draft, d.ship, p);
    if (shell.state) render(shell.state);
  });
  const drop = (e: PointerEvent) => {
    const d = app.drag;
    if (!d || d.pointerId !== e.pointerId) return;
    app.drag = null;
    if (d.moved) {
      app.dragged = true;
      sfx.knock();
      schedulePlace();
    }
    if (shell.state) render(shell.state);
  };
  sea.addEventListener("pointerup", drop);
  sea.addEventListener("pointercancel", drop);

  sea.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const ship = hullOf(e);
    if (ship >= 0 && app.draft) {
      const moves: Record<string, [number, number]> = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      };
      const m = moves[e.key];
      if (m) {
        setDraft(nudgeShip(app.draft, ship, m[0], m[1]));
      } else if (e.key === "r" || e.key === "R" || e.key === " " || e.key === "Enter") {
        setDraft(turnShip(app.draft, ship));
        sfx.knock();
      } else return;
      e.preventDefault();
      return;
    }
    // The arrow keys move between squares.
    const cell = (e.target as HTMLElement).closest<HTMLElement>(".cell");
    if (!cell) return;
    const c = Number(cell.dataset.cell);
    let x = cellX(c);
    let y = cellY(c);
    if (e.key === "ArrowLeft") x--;
    else if (e.key === "ArrowRight") x++;
    else if (e.key === "ArrowUp") y--;
    else if (e.key === "ArrowDown") y++;
    else return;
    e.preventDefault();
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
    grid.focusCell(cellAt(x, y));
  });
}

function wire(): void {
  wireGrid(0);
  wireGrid(1);

  const tool = (id: string, fn: () => void) => {
    $(id).addEventListener("click", (e) => {
      fn();
      (e.currentTarget as HTMLElement).blur();
    });
  };
  tool("shuffle", shuffle);
  tool("ready", toggleReady);
  tool("gameover-board", () => {
    app.hideResults = true;
    if (shell.state) render(shell.state);
  });
  tool("show-results", () => {
    app.hideResults = false;
    if (shell.state) render(shell.state);
  });
  // Straight into the next game: back to the lobby and start, with the other player firing first.
  tool("gameover-again", () => {
    shell.send({ t: "lobby" });
    shell.send({ t: "start" });
  });
  for (const p of [0, 1]) {
    tool(`switch-${p}`, () => {
      app.manual = { seq: app.turnSeq, pane: p };
      app.hold = null;
      if (shell.state) render(shell.state);
    });
  }

  window.setInterval(tickClock, 250);
  document.addEventListener("visibilitychange", () => {
    // Back from a hidden tab: drop any effect that was left, and show the boards as they are.
    if (document.visibilityState === "visible" && shell.state && shell.state.phase !== "lobby") render(shell.state);
  });
}

// The home screen's sonar runs on animation frames: it's only decoration, and it works out what
// to draw from the time, so a tab that skips frames loses nothing.
function frame(now: number): void {
  requestAnimationFrame(frame);
  if (shell.screen === "home") attract.frame(now);
}

wire();
shell.start();
requestAnimationFrame(frame);
