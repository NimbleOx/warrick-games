import { unlockAudio } from "@warrick/kit/client/audio";
import { $, $$, esc, setHtml, setText, toast } from "@warrick/kit/client/dom";
import { formatSeconds } from "@warrick/kit/client/format";
import { showClock } from "@warrick/kit/client/hud";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { DICE, ROLL_MS } from "../shared/constants";
import {
  SETTING_CHOICES,
  rankPlayers,
  type ClientMsg,
  type GameState,
  type PlayerState,
  type ServerMsg,
  type Turn,
} from "../shared/protocol";
import { bankError, bestPick, diceAfter, scorable } from "../shared/rules";
import { Attract } from "./attract";
import { sfx } from "./audio";
import { dieSvg, flameSvg } from "./dice";
import { Pending } from "./pending";
import { cleanPick, summarize, tapDie } from "./select";
import { comboLine, diceWord, heatLevel, num, rollLabel } from "./text";
import { clockLeft, isTumbling, seatNote, shownStage } from "./view";

// ------------------------------------------------------------------ app state

const app = {
  /** My selection from the roll on the table, while it's my turn. Others see it as `turn.pick`. */
  sel: [] as number[],
  /** The turn, throw and stage the selection belongs to: a new one starts it over. */
  selKey: "",
  /** Throws already rattled, landed and turned out (so each sound plays once). */
  rollHeard: "",
  landHeard: "",
  bustHeard: "",
  /** The turn whose "your turn" chime has played. */
  turnHeard: 0,
  /** The hot-streak banner is up until then (Date.now()). */
  flourishUntil: 0,
  gameoverClosed: false,
};

/** A roll or bank on its way to the server. */
const move = new Pending(6000, () => {
  render();
  // Either nothing came back, or the table had moved on and the server dropped the move as stale.
  toast("That move didn't go through: the server didn't answer, or the table had moved on. Try again.");
});

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "hot-streak",
  title: "Hot Streak",
  prefix: "hs",
  logo: "HOT<br />STREAK",
  tagline: "Roll six dice, keep what scores,<br />bank it before it burns. No accounts — just share a code.",
  placeholder: "Lady Luck",
  footer: "After <em>Farkle</em>, the push-your-luck dice game.",
  rules: [
    "Roll six dice. Set aside at least one that scores: a <b>1</b> is 100, a <b>5</b> is 50, three of a kind is 100 × the face.",
    "Then <b>bank</b> the turn's points, or roll the rest and try for more.",
    "Roll nothing that scores and you <b>bust</b>: the whole turn's points go up in smoke.",
    "Score with all six and they all come back: a <b>hot streak</b>. First to the target starts the final round.",
  ],
  settings: {
    target: { label: "First to", fmt: (v: number) => num(v) },
    opening: { label: "Opening score", fmt: (v: number) => (v ? num(v) : "Off") },
    turnSeconds: { label: "Turn timer", fmt: (v: number) => (v ? `${v}s` : "Off") },
  },
  choices: SETTING_CHOICES,
  onWelcome: () => {
    move.answered();
    // Take the selection from the server again: after a reload it's the one I'd made.
    app.selKey = "";
  },
  onMessage,
  onState,
  onScreen,
  onReset,
  isLive: (s) => s.phase === "playing",
  confirmLeave: (s): string | null => {
    const p = me(s);
    if (s.phase === "playing" && p && !p.spectator && !p.out)
      return "Leave this game? Your score stands, but you won't get another turn.";
    return null;
  },
});
const attract = new Attract($<HTMLCanvasElement>("attract"));

const me = (s = shell.state): PlayerState | undefined => s?.players.find((p) => p.id === shell.me);
const player = (id: string | null | undefined) => shell.player(id);
const seated = (s: GameState): boolean => {
  const p = me(s);
  return !!p && !p.spectator && s.order.includes(p.id);
};

/** It's my turn (whether or not the game is playing it for me). */
function myTurn(s = shell.state): boolean {
  return !!s && s.phase === "playing" && s.turn?.id === shell.me && seated(s);
}

/** The latest throw is still tumbling on screen. */
function tumbling(t: Turn | null | undefined): boolean {
  return isTumbling(t, shell.serverNow());
}

/** I may act now: my turn, not played for me, not waiting on a move, the dice at rest. */
function canAct(s = shell.state): boolean {
  const t = s?.turn;
  return !!s && !!t && myTurn(s) && !t.auto && !move.waiting && !tumbling(t) && (t.stage === "ready" || t.stage === "rolled");
}

/** The selection to show: mine while I'm choosing, otherwise the one the server shows everyone. */
function shownPick(s: GameState): number[] {
  const t = s.turn;
  if (!t || t.stage !== "rolled") return [];
  if (myTurn(s) && !t.auto) return app.sel;
  return cleanPick(t.roll, t.pick);
}

/** Dice in hand before a throw: whatever isn't set aside, or all six after a hot streak. */
function handCount(t: Turn): number {
  const kept = t.kept.reduce((n, k) => n + k.dice.length, 0);
  return kept >= DICE ? DICE : DICE - kept;
}

const turnKey = (t: Turn | null | undefined): string => (t ? `${t.n}:${t.rollN}:${t.stage}` : "");

function nameOf(id: string | null | undefined, you = "You"): string {
  if (id === shell.me) return you;
  return esc(player(id)?.name ?? "?");
}

function chip(p: PlayerState | undefined): string {
  return p ? `<span class="chip" style="background:${p.color}"></span>` : "";
}

// ------------------------------------------------------------------ shell hooks

let shownScreen: Screen | null = null;

function onScreen(screen: Screen): void {
  const arrived = screen !== shownScreen;
  shownScreen = screen;
  if (screen !== "game") {
    $("gameover").hidden = true;
    $("scoring").hidden = true;
    return;
  }
  // The log can't follow new lines while its screen is hidden (a hidden list has no height to
  // scroll), so coming back from the lobby it would sit where the last game left it. Only on
  // arriving: the shell calls this with every state, and someone reading back mustn't be yanked down.
  if (arrived) for (const ol of $$("#screen-game [data-log]")) ol.scrollTop = ol.scrollHeight;
}

function forgetHeard(): void {
  app.sel = [];
  app.selKey = "";
  app.rollHeard = "";
  app.landHeard = "";
  app.bustHeard = "";
  app.turnHeard = 0;
  app.flourishUntil = 0;
}

function onReset(): void {
  forgetHeard();
  app.gameoverClosed = false;
  move.answered();
  $("gameover").hidden = true;
  $("scoring").hidden = true;
}

function onMessage(msg: ServerMsg): void {
  if (msg.t === "error") {
    // The shell has shown the message.
    move.answered();
    render();
  }
}

function onState(s: GameState, prev: GameState | null): void {
  const t = s.turn;
  if (s.phase !== "playing" || !t) move.answered();
  else move.settle(turnKey(t));
  if (s.phase === "lobby") {
    app.gameoverClosed = false;
    return;
  }
  // A new game numbers its turns and throws from 1 again: forget what was heard in the last one.
  const pt0 = prev?.turn;
  if ((prev && prev.phase !== "playing" && s.phase === "playing") || (t && pt0 && t.n < pt0.n)) forgetHeard();

  // A new throw, stage or turn starts the selection over (from the server's, after a reload).
  const key = turnKey(t);
  if (key !== app.selKey) {
    app.selKey = key;
    app.sel = t && myTurn(s) && t.stage === "rolled" ? cleanPick(t.roll, t.pick) : [];
  }

  const pt = prev?.phase === "playing" ? prev.turn : null;
  if (t && pt && pt.n === t.n) {
    if (t.streaks > pt.streaks) {
      app.flourishUntil = Date.now() + 1900;
      sfx.streak();
    }
    if (t.stage === "banked" && pt.stage !== "banked") sfx.bank();
  }
  if (t && myTurn(s) && !t.auto && t.stage === "ready" && app.turnHeard !== t.n) {
    app.turnHeard = t.n;
    sfx.turn();
  }
  if (prev && prev.phase === "playing" && s.finalBy && !prev.finalBy) sfx.final();
  if (prev?.phase === "playing" && s.phase === "gameover") {
    app.gameoverClosed = false;
    if (s.winnerId === shell.me) sfx.win();
  }

  render();
}

// ------------------------------------------------------------------ rendering

function render(): void {
  const s = shell.state;
  if (!s || s.phase === "lobby" || shell.screen !== "game") return;
  renderStatus(s);
  renderFinal(s);
  renderBoard(s);
  renderTable(s);
  renderControls(s);
  renderGameOver(s);
  if (!$("scoring").hidden) renderScoring(s);
  const title = canAct(s) ? "▶ Your turn — Hot Streak" : `Hot Streak · ${s.code}`;
  if (document.title !== title) document.title = title;
}

function renderStatus(s: GameState): void {
  const { target, opening } = s.settings;
  setHtml($("status-target"), `First to <b>${num(target)}</b>${opening ? ` · Opening <b>${num(opening)}</b>` : ""}`);
  setText($("board-target"), `to ${num(target)}`);
}

/** The seat the final round has to beat: the best score still at the table. */
function leader(s: GameState): PlayerState | undefined {
  return s.order
    .map((id) => player(id))
    .filter((p): p is PlayerState => !!p && !p.out)
    .sort(rankPlayers)[0];
}

function renderFinal(s: GameState): void {
  const el = $("final-banner");
  el.hidden = !(s.phase === "playing" && s.finalBy);
  if (el.hidden) return;
  const lead = leader(s);
  if (!lead) return;
  const left = s.finalLeft.filter((id) => id !== lead.id);
  let line: string;
  if (lead.id === shell.me) line = `<b>Final round:</b> you lead with ${num(lead.score)}. Hold on!`;
  else {
    line = `<b>Final round:</b> beat ${esc(lead.name)}'s ${num(lead.score)}`;
    if (myTurn(s)) line += ". This is your last turn!";
    else if (s.finalLeft.includes(shell.me)) line += ". You get one more turn.";
  }
  const still = left.length
    ? `<span class="final-left">Still to go: ${left.map((id) => `${chip(player(id))}${nameOf(id)}`).join(", ")}</span>`
    : "";
  setHtml(el, `${flameSvg()}<span>${line}</span>${still}`);
}

function renderBoard(s: GameState): void {
  const t = s.phase === "playing" ? s.turn : null;
  const target = s.settings.target;
  const html = s.order
    .map((id) => {
      const p = player(id);
      if (!p) return "";
      const you = id === shell.me;
      const turn = t?.id === id;
      const away = !p.cpu && !p.connected && !p.out;
      const pickPts = turn && t?.stage === "rolled" ? summarize(t.roll, shownPick(s)).points : 0;
      // A bust stays a secret until its dice land (the server has already counted it).
      const rolling = turn && !!t && tumbling(t);
      const risk = turn && t && (t.stage === "ready" || t.stage === "rolled" || rolling) ? t.points + pickPts : 0;
      const pct = (n: number) => Math.min(100, (n / target) * 100).toFixed(1);
      const tags = [
        you ? `<span class="tag tag-you">you</span>` : "",
        p.cpu ? `<span class="tag">CPU ${esc(p.cpu)}</span>` : "",
        away ? `<span class="tag tag-away">away</span>` : "",
        p.out ? `<span class="tag">left</span>` : "",
        s.finalBy === id && s.phase === "playing" ? `<span class="tag tag-final">set the mark</span>` : "",
        s.phase === "playing" && s.finalLeft.includes(id) ? `<span class="tag tag-last">last turn</span>` : "",
        s.winnerId === id ? `<span class="tag tag-host">winner</span>` : "",
      ].join("");
      const n = seatNote({
        turn,
        shown: turn && t ? shownStage(t, shell.serverNow()) : null,
        risk,
        points: t?.points ?? 0,
        opening: s.settings.opening,
        score: p.score,
        out: p.out,
        last: p.last,
      });
      const note =
        n.kind === "risk"
          ? `<span class="live" data-heat="${heatLevel(n.points)}">${flameSvg()}+${num(n.points)}</span>`
          : n.kind === "bust" || n.kind === "last-bust"
            ? `<span class="last bust">bust</span>`
            : n.kind === "gain"
              ? `<span class="last gain">+${num(n.points)}</span>`
              : n.kind === "last-bank"
                ? `<span class="last">+${num(n.points)}</span>`
                : n.kind === "board"
                  ? `<span class="muted">not on the board</span>`
                  : n.kind === "rolling"
                    ? `<span class="muted">rolling…</span>`
                    : n.kind === "choosing"
                      ? `<span class="muted">choosing…</span>`
                      : n.kind === "up"
                        ? `<span class="muted">up</span>`
                        : "";
      const cls = [
        "seat",
        turn ? "turn" : "",
        you ? "me" : "",
        p.out ? "out" : "",
        away ? "away" : "",
        s.winnerId === id ? "winner" : "",
        turn && t?.stage === "banked" ? "gain" : "",
        turn && t?.stage === "bust" && !tumbling(t) ? "busted" : "",
      ].join(" ");
      return `<li class="${cls}" style="--pc:${p.color}">
        <div class="seat-top">${chip(p)}<span class="pname">${esc(p.name)}</span>${tags}<span class="spacer"></span><span class="seat-clock"></span><b class="score">${num(p.score)}</b></div>
        <div class="bar"><span class="bar-risk" style="width:${pct(p.score + risk)}%"></span><span class="bar-fill" style="width:${pct(p.score)}%"></span></div>
        <div class="seat-note">${note}</div>
      </li>`;
    })
    .join("");
  setHtml($("board"), html);
  const watching = s.players.filter((p) => p.spectator || !s.order.includes(p.id));
  const w = $("watchers");
  w.hidden = !watching.length;
  setText(w, watching.length ? `Watching: ${watching.map((p) => p.name).join(", ")}` : "");
}

/** What's going on, for whoever is looking. */
function tellHtml(s: GameState): string {
  const t = s.turn;
  if (s.phase === "gameover") {
    const w = player(s.winnerId);
    const who = w ? `${chip(w)}<b>${s.winnerId === shell.me ? "You win!" : `${esc(w.name)} wins!`}</b>` : "Game over.";
    return `${who} <button class="btn btn-small" id="show-results">Results</button>`;
  }
  if (!t) return "";
  const p = player(t.id);
  const mine = t.id === shell.me;
  const who = `${chip(p)}<b>${nameOf(t.id)}</b>`;
  // A throw in the air reads the same whatever it turns out to be, auto turn or not.
  if (tumbling(t)) return `${who} ${mine ? "roll" : "rolls"} ${diceWord(t.roll.length)}…`;
  if (t.auto && (t.stage === "ready" || t.stage === "rolled")) {
    if (mine) return "<b>Out of time:</b> the game is banking for you.";
    if (p && !p.cpu && !p.connected) return `${who} is away: the game is banking for them.`;
    return `Out of time: the game is banking for ${who}.`;
  }
  switch (t.stage) {
    case "ready":
      return mine ? "<b>Your turn:</b> roll!" : `${who} is up, ${diceWord(handCount(t))} in hand`;
    case "rolled": {
      if (mine) return "<b>Your turn:</b> pick the dice to set aside.";
      const sum = summarize(t.roll, shownPick(s));
      return sum.combos ? `${who} is choosing… <b>${num(sum.points)}</b> picked` : `${who} is choosing…`;
    }
    case "bust":
      return t.points
        ? `<b>Bust!</b> Nothing scores: ${mine ? "you lose" : `${who} loses`} ${num(t.points)}.`
        : `<b>Bust!</b> Nothing scores for ${mine ? "you" : who}.`;
    case "banked":
      return `${who} ${mine ? "bank" : "banks"} <b>${num(t.points)}</b>${t.streaks ? ` after ${t.streaks === 1 ? "a hot streak" : `${t.streaks} hot streaks`}` : ""}.`;
  }
}

const randFace = () => 1 + Math.floor(Math.random() * 6);

function renderTable(s: GameState): void {
  const t = s.turn;
  const now = shell.serverNow();
  setHtml($("tell"), tellHtml(s));
  const felt = $("felt");
  if (!t) {
    setHtml($("roll"), "");
    setHtml($("tray"), "");
    $("stamp").hidden = true;
    $("flourish").hidden = true;
    return;
  }
  const tum = tumbling(t);
  const act = canAct(s);

  // The dice on the table.
  let html: string;
  if (t.stage === "ready") {
    html = Array.from({ length: handCount(t) }, () => dieSvg(0, "in-hand")).join("");
  } else if (t.roll.length === 0) {
    // Banked with every die set aside: nothing is left on the table.
    html = "";
  } else if (tum) {
    html = t.roll.map(() => `<span class="slot">${dieSvg(randFace(), "tumbling")}</span>`).join("");
  } else {
    const pick = new Set(shownPick(s));
    const ok = t.stage === "rolled" ? scorable(t.roll) : t.roll.map(() => false);
    // Just landed: a little bounce (decoration only, and only once: the class goes after).
    const fresh = now < t.rollAt + ROLL_MS + 450 ? " landed" : "";
    html = t.roll
      .map((d, i) => {
        const state =
          t.stage === "bust" ? "ash" : t.stage === "banked" ? "left" : pick.has(i) ? "picked" : ok[i] ? "live" : "dim";
        const face = dieSvg(d);
        if (act && t.stage === "rolled" && ok[i])
          return `<button class="slot die-btn ${state}${fresh}" data-i="${i}" aria-pressed="${pick.has(i)}" aria-label="Die ${i + 1}: ${d}${pick.has(i) ? ", picked" : ""}">${face}</button>`;
        return `<span class="slot ${state}${fresh}" aria-label="${d}${state === "dim" ? ", doesn't score" : ""}">${face}</span>`;
      })
      .join("");
  }
  setHtml($("roll"), html);
  felt.classList.toggle("mine", act);
  felt.classList.toggle("bust", t.stage === "bust" && !tum);

  // BUST, or the bank flying to the score.
  const stamp = $("stamp");
  if (t.stage === "bust" && !tum) {
    stamp.hidden = false;
    stamp.className = "stamp stamp-bust";
    setHtml(stamp, `BUST${t.points ? `<small>−${num(t.points)}</small>` : ""}`);
  } else if (t.stage === "banked") {
    stamp.hidden = false;
    stamp.className = "stamp stamp-bank";
    setHtml(stamp, `+${num(t.points)}<small>banked</small>`);
  } else stamp.hidden = true;
  $("flourish").hidden = Date.now() >= app.flourishUntil;

  // The points at risk, hotter as they climb.
  const sum = t.stage === "rolled" && !tum ? summarize(t.roll, shownPick(s)) : null;
  const pending = sum?.combos ? sum.points : 0;
  const risk = $("risk");
  const lost = t.stage === "bust" && !tum;
  risk.dataset.heat = String(lost ? 0 : heatLevel(t.points + pending));
  risk.classList.toggle("lost", lost);
  risk.classList.toggle("banked", t.stage === "banked");
  setText($("risk-num"), num(t.points));
  setHtml($("risk-flame"), lost ? "" : flameSvg());
  setHtml(
    $("risk-label"),
    lost ? "lost" : t.stage === "banked" ? "banked" : pending ? `<b class="plus">+${num(pending)}</b> at risk` : "at risk",
  );

  // What's set aside: earlier hot streaks' points, then each group from this run of six.
  const keptPts = t.kept.reduce((n, k) => n + k.points, 0);
  const carried = t.points - keptPts;
  const groups = t.kept.map(
    (k) =>
      `<div class="kept"><span class="kept-dice">${k.dice.map((d) => dieSvg(d)).join("")}</span><b>${num(k.points)}</b></div>`,
  );
  if (t.streaks && carried > 0)
    groups.unshift(
      `<div class="kept carried">${flameSvg()}<span>${t.streaks === 1 ? "Hot streak" : `Hot streak ×${t.streaks}`}</span><b>${num(carried)}</b></div>`,
    );
  setHtml($("tray"), groups.length ? groups.join("") : `<span class="tray-empty muted small">Nothing set aside yet</span>`);
  $("tray").classList.toggle("ash", lost);
}

function renderControls(s: GameState): void {
  const controls = $("controls");
  const waiting = $("waiting");
  const sit = seated(s) && !me(s)?.out;
  controls.hidden = !sit || s.phase !== "playing";
  waiting.hidden = sit || s.phase !== "playing";
  if (!seated(s)) waiting.textContent = "You're watching this game. You'll get a seat when the host starts the next one.";
  else if (me(s)?.out) waiting.textContent = "You've left this game. Your score stands.";
  if (controls.hidden) return;

  const t = s.turn;
  const rollBtn = $<HTMLButtonElement>("roll-btn");
  const bankBtn = $<HTMLButtonElement>("bank-btn");
  const act = canAct(s);
  const mine = myTurn(s);
  let worth = "";
  let why = "";
  let rollText = "Roll";
  let bankText = "Bank";
  let rollOk = false;
  let bankOk = false;

  if (t && t.stage === "rolled" && !tumbling(t)) {
    const pick = shownPick(s);
    const sum = summarize(t.roll, pick);
    const best = bestPick(t.roll);
    const whose = mine && !t.auto ? "" : `${nameOf(t.id)}: `;
    if (sum.combos) worth = `${whose}${comboLine(sum.combos)}`;
    else if (mine && !t.auto && !pick.length) worth = `<span class="muted">Tap the dice you want to set aside</span>`;
    if (act && best && (best.points !== sum.points || !sum.combos))
      worth += ` <button class="link-btn best-btn" id="best-btn">Best: ${num(best.points)}</button>`;
    if (mine && !t.auto) {
      const total = t.points + sum.points;
      const left = pick.length ? diceAfter(t.roll.length, pick.length) : t.roll.length;
      rollText = pick.length ? rollLabel(left, pick.length === t.roll.length) : "Roll";
      bankText = sum.combos ? `Bank ${num(total)}` : "Bank";
      const bankErr = sum.error ? null : bankError(me(s)?.score ?? 0, total, s.settings.opening);
      rollOk = act && !sum.error;
      bankOk = act && !sum.error && !bankErr;
      why = sum.error ?? (bankErr ? `Can't bank yet: ${bankErr}.` : "");
    }
  } else if (t && t.stage === "ready" && mine && !t.auto) {
    rollText = rollLabel(handCount(t), handCount(t) === DICE);
    rollOk = act;
    why = act ? "Roll to start your turn." : "";
  }

  if (!t) why = "";
  else if (mine && t.auto) why = "Out of time: the game is banking for you. You're back in control next turn.";
  else if (mine && move.waiting) why = "Sending…";
  else if (mine && tumbling(t)) why = "Rolling…";
  else if (!mine && (t.stage === "ready" || t.stage === "rolled" || tumbling(t))) why = `Waiting for ${nameOf(t.id)}…`;
  else if (!mine) why = "";

  setText(rollBtn, rollText);
  setText(bankBtn, bankText);
  rollBtn.disabled = !rollOk;
  bankBtn.disabled = !bankOk;
  setHtml($("worth"), worth);
  setHtml($("why"), why);
  controls.classList.toggle("active", act);
}

function renderGameOver(s: GameState): void {
  const t = s.turn;
  // Let a last bust land before the results cover it.
  const settled = !t || shell.serverNow() >= t.rollAt + ROLL_MS + 900;
  const open = s.phase === "gameover" && !app.gameoverClosed && settled;
  $("gameover").hidden = !open;
  if (!open) return;
  const ranked = s.players.filter((p) => s.order.includes(p.id)).sort(rankPlayers);
  const w = player(s.winnerId);
  setHtml(
    $("gameover-winner"),
    w
      ? `<b style="color:${w.color}">${esc(w.name)}</b> ${s.winnerId === shell.me ? "(you!) " : ""}wins with ${num(w.score)} in ${w.turns} turns.`
      : "",
  );
  setHtml(
    $("gameover-rows"),
    ranked
      .map(
        (p) => `<tr class="${p.id === s.winnerId ? "winner" : ""}">
        <td>${p.place ?? ""}</td>
        <td><span class="pcell">${chip(p)}${esc(p.name)}${p.id === shell.me ? ` <span class="tag tag-you">you</span>` : ""}${p.out ? ` <span class="tag">left</span>` : ""}</span></td>
        <td><b>${num(p.score)}</b></td>
        <td>${p.turns}</td>
        <td>${p.busts}</td>
        <td>${num(p.best)}</td>
        <td>${p.streaks}</td></tr>`,
      )
      .join(""),
  );
  const back = $<HTMLButtonElement>("gameover-lobby");
  const host = shell.canHost(s);
  back.disabled = !host;
  setText(back, host ? "Back to lobby" : `Waiting for ${player(s.hostId)?.name ?? "the host"}…`);
}

// ------------------------------------------------------------------ the scoring table

function dice(faces: number[]): string {
  return `<span class="eg">${faces.map((f) => dieSvg(f)).join("")}</span>`;
}

function renderScoring(s: GameState): void {
  const { target, opening } = s.settings;
  const row = (faces: number[], what: string, pts: string) => `<tr><td>${dice(faces)}</td><td>${what}</td><td>${pts}</td></tr>`;
  setHtml(
    $("scoring-body"),
    `<table class="score-table">
      ${row([1], "A single 1", "100")}
      ${row([5], "A single 5", "50")}
      ${row([4, 4, 4], "Three of a kind: 100 × the face", "400")}
      ${row([1, 1, 1], "Three 1s", "1,000")}
      ${row([4, 4, 4, 4], "Four of a kind: double three", "800")}
      ${row([4, 4, 4, 4, 4], "Five of a kind: double again", "1,600")}
      ${row([4, 4, 4, 4, 4, 4], "Six of a kind: double again", "3,200")}
      ${row([1, 2, 3, 4, 5, 6], "A straight, 1 to 6", "1,500")}
      ${row([2, 2, 3, 3, 6, 6], "Three pairs (four of a kind and a pair counts)", "1,500")}
    </table>
    <ul class="rules">
      <li>Combinations only count within one roll. Every die you set aside has to score.</li>
      <li><b>Hot streak:</b> score with all six dice and you get all six back, to roll again or bank.</li>
      <li><b>Bust:</b> a roll with nothing that scores loses the whole turn's points.</li>
      <li><b>This game:</b> first to bank ${num(target)} starts the final round: everyone else gets one more turn, and has to beat the leader to win.</li>
      <li>${opening ? `<b>Opening:</b> to get on the board, bank at least ${num(opening)} in one turn.` : "<b>Opening:</b> off. Any bank gets you on the board."}</li>
    </ul>`,
  );
}

function openScoring(): void {
  const s = shell.state;
  if (!s) return;
  renderScoring(s);
  $("scoring").hidden = false;
  $("scoring-close").focus();
}

function closeScoring(): void {
  $("scoring").hidden = true;
}

// ------------------------------------------------------------------ timers

/**
 * Runs on a timer, not on animation frames: a background tab still moves the tumble on, lands
 * the dice, shows BUST and keeps the clock (browsers slow timers there, never stop them).
 */
function tick(): void {
  const s = shell.state;
  if (!s || shell.screen !== "game" || s.phase === "lobby") return;
  const t = s.turn;
  const now = shell.serverNow();
  if (t && t.roll.length && t.rollN > 0) {
    const key = `${t.n}:${t.rollN}`;
    // Sounds only for what's happening now, not a throw we arrived in the middle of.
    if (key !== app.rollHeard) {
      app.rollHeard = key;
      if (now - t.rollAt < ROLL_MS * 0.6) sfx.roll(t.roll.length);
    }
    if (!tumbling(t) && key !== app.landHeard) {
      app.landHeard = key;
      const fresh = now - t.rollAt - ROLL_MS < 700;
      if (fresh && t.stage === "bust" && app.bustHeard !== key) {
        app.bustHeard = key;
        sfx.bust();
      } else if (fresh) sfx.land();
    }
  }
  render();
  const left = clockLeft(s.phase === "playing" ? s.turnDeadline : null, t ? shownStage(t, now) : null, now);
  const text = showClock($("clock"), left, 6000, formatSeconds);
  const seatClock = document.querySelector<HTMLElement>("#board .turn .seat-clock");
  if (seatClock) setText(seatClock, text);
}

function frame(now: number): void {
  requestAnimationFrame(frame);
  if (shell.screen === "home") attract.frame(now);
}

// ------------------------------------------------------------------ moves

function send(msg: ClientMsg): void {
  const s = shell.state;
  if (!s || !canAct(s)) return;
  unlockAudio();
  if (!shell.send(msg)) {
    toast("Not connected — reconnecting, try again in a moment");
    return;
  }
  move.start(turnKey(s.turn));
  render();
}

function toggleDie(i: number): void {
  const s = shell.state;
  const t = s?.turn;
  if (!s || !t || !canAct(s) || t.stage !== "rolled" || i >= t.roll.length) return;
  if (!scorable(t.roll)[i]) {
    toast("That die can't score in this roll", "info");
    return;
  }
  setPick(tapDie(t.roll, app.sel, i), !app.sel.includes(i));
}

function setPick(pick: number[], on: boolean): void {
  const s = shell.state;
  if (!s) return;
  if (pick.join() === app.sel.join()) return;
  app.sel = pick;
  sfx.pick(on);
  // Everyone watches the choice as it's made.
  const t = s.turn;
  if (t) shell.send({ t: "pick", pick, n: t.n, rollN: t.rollN });
  render();
}

function pickBest(): void {
  const t = shell.state?.turn;
  if (!t || !canAct() || t.stage !== "rolled") return;
  const best = bestPick(t.roll);
  if (best) setPick(best.pick, true);
}

function doRoll(): void {
  const s = shell.state;
  const t = s?.turn;
  if (!s || !t || !canAct(s)) return;
  if (t.stage === "ready") {
    sfx.click();
    send({ t: "roll", pick: [], n: t.n, rollN: t.rollN });
    return;
  }
  const sum = summarize(t.roll, app.sel);
  if (sum.error) {
    toast(sum.error, "info");
    return;
  }
  sfx.click();
  send({ t: "roll", pick: app.sel, n: t.n, rollN: t.rollN });
}

function doBank(): void {
  const s = shell.state;
  const t = s?.turn;
  if (!s || !t || !canAct(s) || t.stage !== "rolled") return;
  const sum = summarize(t.roll, app.sel);
  const err = sum.error ?? bankError(me(s)?.score ?? 0, t.points + sum.points, s.settings.opening);
  if (err) {
    toast(err, "info");
    return;
  }
  sfx.click();
  send({ t: "bank", pick: app.sel, n: t.n, rollN: t.rollN });
}

// ------------------------------------------------------------------ wiring

function wire(): void {
  $("roll").addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-i]");
    if (el) toggleDie(Number(el.dataset.i));
  });
  $("roll-btn").addEventListener("click", doRoll);
  $("bank-btn").addEventListener("click", doBank);
  $("worth").addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("#best-btn")) pickBest();
  });
  $("felt").addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("#show-results")) {
      app.gameoverClosed = false;
      render();
    }
  });
  $("gameover-close").addEventListener("click", () => {
    app.gameoverClosed = true;
    $("gameover").hidden = true;
  });
  $("scoring-btn").addEventListener("click", openScoring);
  $("scoring-close").addEventListener("click", closeScoring);
  $("scoring").addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeScoring();
  });

  // Clicking a game button shouldn't leave it focused, or Space would press it again.
  for (const id of ["roll", "controls", "felt"])
    $(id).addEventListener("mousedown", (e) => {
      if ((e.target as HTMLElement).closest("button")) e.preventDefault();
    });
  $("screen-game").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (b && !b.closest(".modal")) b.blur();
  });

  window.addEventListener("keydown", (e) => {
    if (shell.screen !== "game" || e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, select, textarea")) return;
    if (e.key === "Escape" && !$("scoring").hidden) {
      closeScoring();
      e.preventDefault();
      return;
    }
    // A focused button handles its own Space/Enter.
    if ((e.key === " " || e.key === "Enter") && target.closest("button")) return;
    if (e.key === "?") {
      if ($("scoring").hidden) openScoring();
      else closeScoring();
      e.preventDefault();
      return;
    }
    if (!$("scoring").hidden || !$("gameover").hidden || !canAct()) return;
    const key = e.key.toLowerCase();
    if (/^[1-6]$/.test(key)) toggleDie(Number(key) - 1);
    else if (key === " " || key === "enter" || key === "r") doRoll();
    else if (key === "b") doBank();
    else return;
    e.preventDefault();
  });
}

wire();
shell.start();
setInterval(tick, 80);
requestAnimationFrame(frame);

if (import.meta.env.DEV) Object.assign(window, { __hs: { app, move, shell, render } });
