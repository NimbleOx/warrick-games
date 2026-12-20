import { unlockAudio } from "@warrick/kit/client/audio";
import { $, $$, esc, setHtml, setText, toast } from "@warrick/kit/client/dom";
import { formatSeconds } from "@warrick/kit/client/format";
import { showClock } from "@warrick/kit/client/hud";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import { AWAY_MS, HAND_SIZE, PASS_AWAY_MS, PASS_CLOCK_FACTOR } from "../shared/constants";
import {
  SETTING_CHOICES,
  rankPlayers,
  type ClientMsg,
  type DoneTrick,
  type GameState,
  type PlayerState,
  type ServerMsg,
} from "../shared/protocol";
import { QUEEN_OF_SPADES, cardName, passError, passSource, playError } from "../shared/rules";
import { Attract } from "./attract";
import { sfx } from "./audio";
import { SPRITE, cardHtml, miniCard } from "./cards";
import { LIFT, handLayout } from "./layout";
import { Outbox, passSettled, playSettled, type PlayedCard, type SentPass } from "./pending";
import {
  PASS_ARROWS,
  POSITIONS,
  cardErrors,
  isSeated,
  listNames,
  passButtonText,
  passTargetId,
  playContext,
  posOf,
  scoreSheet,
  seatsAround,
  standings,
  togglePick,
  trickView,
  turnPrompt,
  waitingReady,
  waitingToPass,
  type Pos,
} from "./view";

type HandMsg = Extract<ServerMsg, { t: "hand" }>;

// ------------------------------------------------------------------ app state

const app = {
  /** My own cards, as the server last sent them. Only used for the hand they belong to. */
  hand: null as HandMsg | null,
  /** The card lifted (or, while passing, the keyboard's cursor). */
  lifted: null as number | null,
  /** The cards picked to pass, and the hand they're for. */
  picked: [] as number[],
  pickedFor: 0,
  /** Why the last card tapped can't be played or picked: shown by the hand until the next tap. */
  why: "",
  /** A card that just refused (it shakes). */
  nope: null as number | null,
  /** The hand I've said I'm ready after. */
  readySent: 0,
  /** Showing the last trick in the middle of the table. */
  peek: false,
  /** The hand whose score panel was closed, and the game over panel. */
  handEndClosed: 0,
  gameoverClosed: false,
  sheetOpen: false,
  /** Cards that have just landed on the table (they slide in), until when. */
  fresh: new Map<number, number>(),
  /** A finished trick on its way to its taker. */
  collect: null as { trick: DoneTrick; key: string } | null,
  /** The queen of spades has just landed on someone. */
  sting: null as { id: string; until: number } | null,
  /** A line in the middle of the table for a moment (HTML). */
  note: null as { html: string; until: number } | null,
  /** The width the hand was last laid out for. */
  handWidth: 0,
};

/** A card I've played, until the table shows it. */
const played = new Outbox<PlayedCard>(6000, () => {
  toast("The server didn't answer. Your card is back in your hand: try again");
  rerender();
});
/** Three cards I've passed, until the server has them. */
const passing = new Outbox<SentPass>(6000, (p) => {
  app.picked = p.cards;
  toast("The server didn't answer. Try passing again");
  rerender();
});

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "short-suit",
  title: "Short Suit",
  prefix: "sh",
  logo: "SHORT<br />SUIT",
  tagline: "Duck the hearts. Dodge the queen.<br />Four at the table, no accounts — just share a code.",
  placeholder: "Savile Rowena",
  footer: "A trick-taking game after <em>Hearts</em>.",
  maxPlayers: 4,
  minPlayers: 1,
  soloLabel: "Play solo",
  rules: [
    "Four seats, 13 cards each. CPUs fill the empty seats; anyone else watches.",
    "Before each hand, pass three cards: left, then right, then across, then hold.",
    "The two of clubs leads. Follow suit if you can. No hearts or queen of spades on the first trick, and no leading hearts until one has been played.",
    "Each heart you take is <b>1 point</b>, the queen of spades <b>13</b>. Take all 26 and everyone else gets 26 instead.",
    "When someone reaches the target, the <b>lowest score wins</b>.",
  ],
  soloRules: [
    "You against three CPUs, at the level set in Settings.",
    "Pass three cards (left, right, across, hold), follow suit, and duck the points: hearts 1 each, the queen of spades 13.",
    "Take all 26 to shoot the moon. When someone reaches the target, the lowest score wins.",
  ],
  settings: {
    target: { label: "Play to", fmt: (v: number) => `${v} points` },
    turnSeconds: { label: "Turn timer", fmt: (v: number) => (v ? `${v} seconds` : "Off") },
    cpuLevel: { label: "CPUs fill empty seats", fmt: (v: string) => cap(v) },
  },
  choices: SETTING_CHOICES,
  onWelcome: () => {
    played.settle();
    passing.settle();
  },
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s): string | null => {
    if ((s.phase === "passing" || s.phase === "playing" || s.phase === "handEnd") && isSeated(s, shell.me))
      return "Leave this game? A CPU will take your seat.";
    return null;
  },
});
const attract = new Attract($<HTMLCanvasElement>("attract"));

const me = (s = shell.state): PlayerState | undefined => s?.players.find((p) => p.id === shell.me);
const player = (id: string | null | undefined) => shell.player(id);
/** A name as plain text ("You" for me). */
const plainName = (id: string | null | undefined, you = "You"): string =>
  id === shell.me ? you : (player(id)?.name ?? "someone who left");
/** A name as HTML. */
const nameOf = (id: string | null | undefined, you = "You"): string => esc(plainName(id, you));
const seated = (s = shell.state) => !!s && isSeated(s, shell.me);
const isMyTurn = (s = shell.state) => !!s && s.phase === "playing" && s.turnId === shell.me && seated(s);

/** My cards this hand, as the server has them, once it has sent them. */
function myCards(s: GameState): number[] | null {
  return app.hand && app.hand.hand === s.hand && seated(s) ? app.hand.cards : null;
}

/** The three cards I've passed this hand, while the others are still choosing. */
function myPass(s: GameState): number[] | null {
  if (s.phase !== "passing") return null;
  if (app.hand?.hand === s.hand && app.hand.pass) return app.hand.pass;
  const sent = passing.value;
  return sent && sent.hand === s.hand ? sent.cards : null;
}

/** The cards drawn in my hand: the server's, less a card on its way to the table and a pass that's gone. */
function shownHand(s: GameState): number[] {
  const cards = myCards(s) ?? [];
  const out = new Set<number>(myPass(s) ?? []);
  const p = played.value;
  if (p && p.hand === s.hand) out.add(p.card);
  return cards.filter((c) => !out.has(c));
}

function mark(p: PlayerState | undefined): string {
  return p ? `<span class="mark" style="--pc:${p.color}" aria-hidden="true"></span>` : "";
}

function rerender(): void {
  if (shell.state && shell.state.phase !== "lobby") renderGame(shell.state);
}

// ------------------------------------------------------------------ shell hooks

function onScreen(screen: Screen): void {
  if (screen !== "game") for (const id of ["gameover", "handend", "scores-modal"]) $(id).hidden = true;
}

function onReset(): void {
  app.hand = null;
  app.lifted = null;
  app.picked = [];
  app.why = "";
  app.readySent = 0;
  app.peek = false;
  app.handEndClosed = 0;
  app.gameoverClosed = false;
  app.sheetOpen = false;
  app.collect = null;
  app.sting = null;
  app.note = null;
  app.fresh.clear();
  played.settle();
  passing.settle();
  onScreen("home");
}

function onMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case "hand":
      // Keep the latest, whatever its number: a new game starts again at hand 1. It's only shown
      // while it matches the state's hand.
      app.hand = msg;
      if (msg.pass && passing.value?.hand === msg.hand) passing.settle();
      rerender();
      break;
    case "error":
      // The shell has shown the message. Whatever was on its way comes back.
      if (played.value) app.lifted = played.value.card;
      if (passing.value) app.picked = passing.value.cards;
      played.settle();
      passing.settle();
      app.readySent = 0;
      rerender();
      break;
  }
}

function onState(s: GameState, prev: GameState | null): void {
  const p = played.value;
  if (p && playSettled(s, shell.me, p)) played.settle();
  const sent = passing.value;
  if (sent && passSettled(s, shell.me, sent)) passing.settle();
  if (s.phase === "lobby") {
    app.gameoverClosed = false;
    app.handEndClosed = 0;
    onScreen("lobby");
    return;
  }
  if (prev && (prev.phase === "gameover" || s.hand < prev.hand)) {
    // A new game counts its hands from 1 again, so nothing kept by hand number may carry over.
    app.handEndClosed = 0;
    app.readySent = 0;
  }
  if (app.pickedFor !== s.hand) {
    app.pickedFor = s.hand;
    app.picked = [];
    app.lifted = null;
    app.why = "";
    app.peek = false;
  }
  if (prev?.turnId !== s.turnId) app.why = "";
  events(s, prev);
  document.title = isMyTurn(s) ? "▶ Your turn — Short Suit" : `Short Suit · ${s.code}`;
  renderGame(s);
}

/** What just happened, from the last state to this one: sounds and the moments worth a beat. */
function events(s: GameState, prev: GameState | null): void {
  if (!prev) return;
  if (isMyTurn(s) && prev.turnId !== s.turnId) sfx.turn();
  if (prev.phase === "lobby" || prev.hand !== s.hand) {
    // A new deal.
    if (s.phase === "passing" || s.phase === "playing") sfx.trick();
    return;
  }
  const now = Date.now();
  // New cards on the table (in this trick).
  if (s.tricks.length === prev.tricks.length && s.trick.length > prev.trick.length) {
    const plays = s.trick.slice(prev.trick.length);
    for (const t of plays) {
      if (t.by === shell.me) continue; // Mine made its sound when I played it.
      app.fresh.set(t.card, now + 420);
      sfx.card();
      // Her own red glow on the table says it; a note in the middle would cover her.
      if (t.card === QUEEN_OF_SPADES) sfx.queen();
    }
  }
  // The "♥ broken" tag appears in the status bar (with a pulse); no note over the cards.
  if (s.heartsBroken && !prev.heartsBroken) sfx.hearts();
  // A trick taken.
  if (s.tricks.length > prev.tricks.length) {
    const done = s.tricks[s.tricks.length - 1];
    startCollect(done, `${s.hand}:${s.tricks.length}`);
    sfx.trick();
    if (done.plays.some((t) => t.card === QUEEN_OF_SPADES)) {
      app.sting = { id: done.winnerId, until: now + 1800 };
      setTimeout(rerender, 1850);
      sfx.queen();
      flashNote(`<b>${nameOf(done.winnerId)}</b> ${done.winnerId === shell.me ? "take" : "takes"} the queen: <b>+13</b>`, 1400);
    }
    app.peek = false;
  }
  if (prev.phase === "passing" && s.phase === "playing") sfx.pass();
  if (s.phase === "handEnd" && prev.phase !== "handEnd") {
    if (s.results.at(-1)?.moonId) sfx.moon();
    else sfx.handEnd();
  }
  if (s.phase === "gameover" && prev.phase !== "gameover") {
    app.gameoverClosed = false;
    if (s.winnerIds.includes(shell.me)) sfx.win();
    else if (seated(s)) sfx.lose();
    if (s.results.at(-1)?.moonId) sfx.moon();
  }
}

function flashNote(html: string, ms: number): void {
  app.note = { html, until: Date.now() + ms };
  setTimeout(renderNote, ms + 20);
}

function startCollect(trick: DoneTrick, key: string): void {
  app.collect = { trick, key };
  setTimeout(() => {
    if (app.collect?.key !== key) return;
    app.collect = null;
    if (shell.state) renderCollect(shell.state);
  }, 650);
}

// ------------------------------------------------------------------ rendering

function renderGame(s: GameState): void {
  renderStatus(s);
  renderSeats(s);
  renderTrick(s);
  renderCollect(s);
  renderNote();
  renderPrompt(s);
  renderHand(s);
  renderScores(s);
  renderHandEnd(s);
  renderGameOver(s);
  renderSheetModal(s);
  tickClocks();
}

function renderStatus(s: GameState): void {
  const dir = s.passDir === "hold" ? "hold hand" : `<span class="pw">pass </span><span class="dw">${s.passDir}</span>`;
  const trick =
    s.phase === "playing"
      ? `<span class="trick-n"> · trick <b>${Math.min(HAND_SIZE, s.tricks.length + 1)}</b>/${HAND_SIZE}</span>`
      : "";
  setHtml(
    $("status-hand"),
    s.hand
      ? `Hand <b>${s.hand}</b> · ${s.passDir === "hold" ? "" : `<span class="dir">${PASS_ARROWS[s.passDir]}</span> `}${dir}${trick}`
      : "",
  );
  const watching = s.players.filter((p) => p.spectator);
  const tags = [
    `<span class="tag tag-target" title="The game ends when someone reaches this; lowest score wins">to ${s.settings.target}</span>`,
    s.heartsBroken && s.phase === "playing"
      ? `<span class="tag tag-hearts" title="Hearts can be led now">♥&#xFE0E; broken</span>`
      : "",
    watching.length
      ? `<span class="tag" title="Watching: ${watching.map((p) => esc(p.name)).join(", ")}">${watching.length} watching</span>`
      : "",
  ];
  setHtml($("status-tags"), tags.join(""));
  const last = $<HTMLButtonElement>("btn-last");
  const canPeek = s.phase === "playing" && s.tricks.length > 0;
  last.disabled = !canPeek;
  last.title = canPeek ? "Show the last trick taken" : "No trick has been taken this hand yet";
  last.setAttribute("aria-pressed", String(app.peek && canPeek));
}

function seatHtml(s: GameState, id: string, pos: Pos): string {
  const p = player(id);
  if (!p) return "";
  const you = id === shell.me && seated(s);
  const turn = s.phase === "playing" && s.turnId === id;
  const away = !p.cpu && !p.connected;
  const stung = app.sting && app.sting.id === id && Date.now() < app.sting.until;
  const timed = s.turnDeadline !== null && ((turn && s.phase === "playing") || (s.phase === "passing" && !p.passed));
  const cls = [
    "seat",
    `pos-${pos}`,
    turn ? "turn" : "",
    you ? "me" : "",
    away ? "away" : "",
    stung ? "stung" : "",
    s.phase === "gameover" && s.winnerIds.includes(id) ? "winner" : "",
  ].join(" ");
  const tags = [
    you ? `<span class="tag tag-you">you</span>` : "",
    p.cpu ? `<span class="tag" title="${p.auto ? "The game seated a CPU here" : "A CPU player"}">CPU · ${p.cpu}</span>` : "",
    away ? `<span class="tag tag-away" title="Not connected: a CPU plays for them">away</span>` : "",
  ].join("");
  let flag = "";
  if (s.phase === "passing") flag = p.passed ? `<span class="ok">✓ passed</span>` : `<span class="muted">choosing…</span>`;
  else if (s.phase === "handEnd" && !p.cpu)
    flag = p.ready ? `<span class="ok">✓ ready</span>` : `<span class="muted">reading…</span>`;
  else if (turn) flag = `<span class="go">${you ? "your turn" : p.cpu || away ? "thinking…" : "to play"}</span>`;
  else if (s.phase === "gameover" && p.place) flag = `<span class="${p.place === 1 ? "ok" : "muted"}">${ordinal(p.place)}</span>`;
  const showFan = !(pos === "bottom" && you);
  const n = Math.max(0, Math.min(HAND_SIZE, p.cards));
  const fan = showFan
    ? `<span class="fan" title="${p.cards} cards left">${"<i></i>".repeat(n)}</span><span class="count">${p.cards}<span class="unit"> cards</span></span>`
    : `<span class="count" title="Cards left">${p.cards} cards</span>`;
  return `<div class="${cls}" style="--pc:${p.color}" data-id="${id}">
    ${turn ? `<span class="pin" aria-hidden="true"></span>` : ""}
    <div class="seat-head">${mark(p)}<span class="pname">${esc(p.name)}</span></div>
    <div class="seat-tags">${tags}</div>
    <div class="seat-score" title="Score ${p.score}, ${p.handPoints} taken this hand">
      <b class="chalk">${p.score}</b><span class="hp${p.handPoints ? " has" : ""}">+${p.handPoints}</span>
    </div>
    <div class="seat-cards">${s.phase === "playing" || s.phase === "passing" ? fan : ""}</div>
    <div class="seat-flag">${flag}</div>
    ${timed ? `<span class="tape" aria-hidden="true"><i></i></span>` : ""}
    ${stung ? `<span class="sting">+13</span>` : ""}
  </div>`;
}

/** "1 point", "20 points". */
const pts = (n: number) => `${n} point${n === 1 ? "" : "s"}`;

function ordinal(n: number): string {
  return n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`;
}

function renderSeats(s: GameState): void {
  const around = seatsAround(s.order, shell.me);
  POSITIONS.forEach((pos, k) => setHtml($(`seat-${pos}`), around[k] ? seatHtml(s, around[k], pos) : ""));
}

const DIRS: Record<Pos, [number, number]> = { bottom: [0, 1], left: [-1, 0], top: [0, -1], right: [1, 0] };

function renderTrick(s: GameState): void {
  const now = Date.now();
  for (const [c, until] of app.fresh) if (until < now - 5000) app.fresh.delete(c);
  const last = s.tricks[s.tricks.length - 1];
  const peek = app.peek && s.phase === "playing" && !!last;
  const plays = peek ? last.plays : s.phase === "playing" ? [...s.trick] : [];
  const p = played.value;
  if (!peek && p && p.hand === s.hand && s.phase === "playing" && !s.trick.some((t) => t.by === shell.me))
    plays.push({ by: shell.me, card: p.card });
  const views = trickView(s, shell.me, plays);
  const full = plays.length === 4;
  const html = views
    .map((v) => {
      const [dx, dy] = DIRS[v.pos];
      const fresh = !peek && (app.fresh.get(v.card) ?? 0) > now;
      const high = plays.length > 1 && v.high ? (full ? "taker" : "high") : "";
      return cardHtml(v.card, {
        cls: `slot-${v.pos} ${fresh ? "fresh" : ""} ${high}`,
        attrs: `style="--dx:${dx};--dy:${dy}"`,
      });
    })
    .join("");
  const el = $("trick");
  setHtml(el, html);
  el.classList.toggle("peek", peek);
}

function renderCollect(s: GameState): void {
  const c = app.collect;
  if (!c) {
    setHtml($("collect"), "");
    return;
  }
  const to = posOf(s.order, shell.me, c.trick.winnerId) ?? "bottom";
  const [tx, ty] = DIRS[to];
  const html = trickView(s, shell.me, c.trick.plays)
    .map((v) => cardHtml(v.card, { cls: `slot-${v.pos} going`, attrs: `style="--tx:${tx};--ty:${ty}"` }))
    .join("");
  setHtml($("collect"), `<div class="collect-set" data-key="${c.key}">${html}</div>`);
}

function renderNote(): void {
  const n = app.note && app.note.until > Date.now() ? app.note.html : "";
  setHtml($("trick-note"), n ? `<span class="flash">${n}</span>` : "");
}

function renderPrompt(s: GameState): void {
  const cards = myCards(s);
  let text = turnPrompt(s, shell.me, cards, (id) => plainName(id));
  const mine = isMyTurn(s) && !played.waiting;
  if (isMyTurn(s) && played.waiting) text = "Playing…";
  if (s.phase === "passing" && passing.waiting) text = "Passing…";
  const el = $("prompt");
  setHtml(el, mine ? `<span class="yt">Your turn</span> ${esc(text)}` : esc(text));
  el.classList.toggle("mine", mine);
}

function renderHand(s: GameState): void {
  const sit = seated(s);
  const live = s.phase === "passing" || s.phase === "playing";
  const box = $("handbox");
  box.hidden = !sit || !live;
  const waiting = $("waiting");
  waiting.hidden = sit || s.phase === "gameover";
  if (!sit) waiting.textContent = "You're watching this game. You'll get a seat when the host starts the next one.";
  renderKeysHint(s);
  if (box.hidden) {
    setHtml($("aside-cards"), "");
    return;
  }

  const cards = myCards(s);
  const handEl = $("hand");
  const width = handEl.clientWidth || app.handWidth || 340;
  app.handWidth = width;
  // The hand keeps the height of a full hand all the way through, so nothing under it moves.
  // Short windows get smaller cards (never a narrower tap strip: that's `MIN_STEP`).
  const { clientWidth: vw, clientHeight: vh } = document.documentElement;
  const maxCard = vw > 860 && vh < 820 ? 80 : vw <= 560 && vh < 640 ? 60 : undefined;
  const full = handLayout(width, HAND_SIZE, maxCard);
  handEl.style.height = `${full.height}px`;
  if (!cards) {
    setHtml(handEl, `<p class="dealing muted">Dealing…</p>`);
    setText($("why"), "");
    setHtml($("aside-cards"), "");
    const act = $<HTMLButtonElement>("act-btn");
    act.hidden = false;
    act.disabled = true;
    act.textContent = "Dealing…";
    return;
  }

  const shown = shownHand(s);
  const lay = handLayout(width, shown.length, maxCard);
  const myTurn = isMyTurn(s) && !played.waiting;
  const errors = myTurn ? cardErrors(playContext(s, cards)) : null;
  const pass = myPass(s);
  const choosing = s.phase === "passing" && !pass && !me(s)?.passed;
  const got = s.phase === "playing" && cards.length === HAND_SIZE ? new Set(app.hand?.received ?? []) : new Set<number>();
  if (app.lifted !== null && !shown.includes(app.lifted)) app.lifted = null;

  const html = shown
    .map((c, i) => {
      const slot = lay.slots[i];
      const err = errors?.get(c);
      const cls = [
        errors ? (err ? "illegal" : "legal") : "",
        s.phase === "playing" && app.lifted === c ? "lifted" : "",
        s.phase === "passing" && app.lifted === c ? "cursor" : "",
        choosing && app.picked.includes(c) ? "picked" : "",
        got.has(c) ? "got" : "",
        app.nope === c ? "nope" : "",
        slot.row > 0 ? "lower" : "",
      ].join(" ");
      const title = err ? ` title="${esc(err)}"` : "";
      return cardHtml(c, {
        tag: "button",
        cls,
        attrs: `style="left:${slot.x}px;top:${slot.y}px;z-index:${i + 1}"${title}`,
      });
    })
    .join("");
  handEl.style.setProperty("--cw", `${lay.cardW}px`);
  handEl.style.setProperty("--lift", `${LIFT}px`);
  setHtml(handEl, html);

  // The cards I passed (while the others choose), or the ones passed to me (until I play).
  const aside = $("aside-cards");
  let asideHtml = "";
  const to = passTargetId(s, shell.me);
  const last = s.tricks[s.tricks.length - 1];
  if (app.peek && s.phase === "playing" && last) {
    // Said here, not over the cards in the middle.
    asideHtml = `<span>Last trick: <b>${nameOf(last.winnerId)}</b> took it${last.points ? ` (+${last.points})` : ""}</span>`;
  } else if (s.phase === "passing" && pass) {
    const waitingFor = waitingToPass(s).filter((id) => id !== shell.me);
    asideHtml = `<span><span class="lw">You passed ${s.passDir} </span>to <b>${nameOf(to)}</b>:</span> ${pass.map(miniCard).join("")}
      <span class="muted lw">${waitingFor.length ? `Waiting for ${listNames(waitingFor.map((id) => nameOf(id)))}` : "Swapping…"}</span>`;
  } else if (got.size && s.passDir !== "hold") {
    const from = s.order[passSource(s.order.indexOf(shell.me), s.passDir)];
    asideHtml = `<span><span class="lw">Passed to you </span>from <b>${nameOf(from)}</b>:</span> ${[...got].map(miniCard).join("")}`;
  }
  setHtml(aside, asideHtml);

  setText($("why"), app.why);

  // The button under the hand.
  const act = $<HTMLButtonElement>("act-btn");
  act.hidden = false;
  act.classList.remove("btn-primary");
  if (s.phase === "passing") {
    if (choosing) {
      act.textContent = passButtonText(app.picked.length, s.passDir, plainName(to));
      act.disabled = app.picked.length !== 3 || passing.waiting;
      act.dataset.do = "pass";
      act.classList.add("btn-primary");
    } else {
      act.disabled = true;
      act.dataset.do = "";
      act.textContent = passing.waiting ? "Passing…" : "Passed: waiting for the others";
    }
  } else if (myTurn && app.lifted !== null && errors && !errors.get(app.lifted)) {
    act.textContent = `Play the ${cardName(app.lifted)}`;
    act.disabled = false;
    act.dataset.do = "play";
    act.classList.add("btn-primary");
  } else {
    act.disabled = true;
    act.dataset.do = "";
    act.textContent = myTurn
      ? "Tap a card twice to play it"
      : s.turnId && s.trick.length < 4
        ? `Waiting for ${plainName(s.turnId)}`
        : "Waiting…";
  }
}

/** The keys for what this phase lets you do (screens with a keyboard only: CSS hides it on touch). */
function renderKeysHint(s: GameState): void {
  let html = "";
  if (seated(s) && s.phase === "passing" && !myPass(s) && !me(s)?.passed)
    html = `<kbd>←</kbd><kbd>→</kbd> choose · <kbd>Space</kbd> pick or put back · <kbd>Enter</kbd> pass three`;
  else if (seated(s) && s.phase === "playing")
    html = `<kbd>←</kbd><kbd>→</kbd> choose · <kbd>Enter</kbd> play · <kbd>Esc</kbd> put down`;
  else if (seated(s) && s.phase === "handEnd") html = `<kbd>Enter</kbd> ready`;
  setHtml($("keys-hint"), html);
}

function boardHtml(s: GameState): string {
  const ids = seatsAround(s.order, shell.me);
  const low = Math.min(...ids.map((id) => player(id)?.score ?? 0));
  return ids
    .map((id) => {
      const p = player(id);
      if (!p) return "";
      const lead = s.results.length > 0 && p.score === low;
      const bar = Math.min(100, (p.score / s.settings.target) * 100);
      return `<li class="${lead ? "lead" : ""}" title="${lead ? "Lowest score: in the lead" : ""}">
        ${mark(p)}<span class="pname">${nameOf(id)}</span>
        <span class="spacer"></span>
        <span class="hp${p.handPoints ? " has" : ""}" title="Taken this hand">+${p.handPoints}</span>
        <b class="chalk" title="Score">${p.score}</b>
        <span class="meter" title="${p.score} of ${s.settings.target}"><i style="width:${bar}%"></i></span>
      </li>`;
    })
    .join("");
}

function sheetHtml(s: GameState): string {
  const ids = seatsAround(s.order, shell.me);
  const rows = scoreSheet(s.results, ids);
  if (!rows.length) return `<p class="muted small">No hands finished yet. Scores go here after each hand.</p>`;
  const head = ids.map((id) => `<th title="${nameOf(id)}">${mark(player(id))}<span>${nameOf(id)}</span></th>`).join("");
  const body = rows
    .map(
      (r) =>
        `<tr><td class="hn" title="Hand ${r.hand}: ${r.passDir === "hold" ? "hold" : `passed ${r.passDir}`}">${r.hand}<span class="dir">${PASS_ARROWS[r.passDir]}</span></td>${r.cells
          .map(
            (c) =>
              `<td class="${c.moon ? "moon" : ""}" title="${c.moon ? "Shot the moon: everyone else took 26" : `Took ${c.taken}`}">
                <span class="pts">${c.moon ? "☾" : c.points ? `+${c.points}` : "0"}</span><span class="run">${c.total}</span></td>`,
          )
          .join("")}</tr>`,
    )
    .join("");
  return `<table class="sheet"><thead><tr><th>#</th>${head}</tr></thead><tbody>${body}</tbody></table>
    <p class="muted small sheet-key">Each cell: points that hand, then the running total. ☾ shot the moon.</p>`;
}

function renderScores(s: GameState): void {
  setText($("score-target"), `first to ${s.settings.target} ends it · low wins`);
  setHtml($("scoreboard"), boardHtml(s));
  setHtml($("side-sheet"), sheetHtml(s));
}

function renderSheetModal(s: GameState): void {
  const open = app.sheetOpen;
  $("scores-modal").hidden = !open;
  if (!open) return;
  setHtml($("modal-board"), boardHtml(s));
  setHtml($("modal-sheet"), sheetHtml(s));
}

function renderHandEnd(s: GameState): void {
  const open = s.phase === "handEnd" && app.handEndClosed !== s.hand;
  $("handend").hidden = !open;
  if (!open) return;
  const r = s.results[s.results.length - 1];
  setText($("handend-title"), `Hand ${s.hand}`);
  const moon = $("handend-moon");
  moon.hidden = !r?.moonId;
  if (r?.moonId)
    setHtml(
      moon,
      r.moonId === shell.me
        ? `☾ <b>You shot the moon!</b> You took every point, so everyone else scores 26.`
        : `☾ <b>${nameOf(r.moonId)} shot the moon!</b> They took every point, so everyone else scores 26.`,
    );
  setText($("handend-target"), String(s.settings.target));
  const rows = seatsAround(s.order, shell.me)
    .map((id) => {
      const p = player(id);
      if (!p || !r) return "";
      const bar = Math.min(100, (p.score / s.settings.target) * 100);
      return `<tr class="${r.moonId === id ? "winner" : ""}">
        <td><span class="pcell">${mark(p)}${nameOf(id)}${p.ready && !p.cpu ? ` <span class="ok small">✓</span>` : ""}</span></td>
        <td>${r.taken[id] ?? 0}</td>
        <td>${r.moonId === id ? "0 ☾" : `+${r.points[id] ?? 0}`}</td>
        <td><b class="chalk">${p.score}</b></td>
        <td class="bar-cell"><span class="meter"><i style="width:${bar}%"></i></span></td>
      </tr>`;
    })
    .join("");
  setHtml($("handend-rows"), rows);
  const waiting = waitingReady(s);
  setHtml(
    $("handend-wait"),
    waiting.length
      ? `The next hand starts when everyone here is ready. Waiting for ${listNames(waiting.map((id) => nameOf(id, "you")))}.`
      : "Everyone's ready.",
  );
  const ready = $<HTMLButtonElement>("ready-btn");
  const mine = me(s);
  const done = !!mine?.ready || app.readySent === s.hand;
  ready.hidden = !seated(s);
  ready.disabled = done;
  ready.textContent = done ? "Ready ✓" : "Ready";
}

function renderGameOver(s: GameState): void {
  const open = s.phase === "gameover" && !app.gameoverClosed;
  $("gameover").hidden = !open;
  if (!open) return;
  const ranked = standings(s, rankPlayers);
  const winners = s.winnerIds.map((id) => player(id)).filter((p): p is PlayerState => !!p);
  const low = winners[0]?.score ?? 0;
  let line = "";
  if (winners.length === 1)
    line =
      winners[0].id === shell.me
        ? `<b style="color:${winners[0].color}">You win</b> with ${pts(low)}!`
        : `<b style="color:${winners[0].color}">${esc(winners[0].name)}</b> wins with ${pts(low)}.`;
  else if (winners.length > 1)
    line = `${listNames(winners.map((p) => `<b style="color:${p.color}">${nameOf(p.id)}</b>`))} share the win on ${pts(low)}.`;
  setHtml(
    $("gameover-winner"),
    `${line} <span class="muted">After ${s.results.length} hand${s.results.length === 1 ? "" : "s"}, playing to ${s.settings.target}.</span>`,
  );
  setHtml(
    $("gameover-rows"),
    ranked
      .map((p) => {
        const moons = s.results.filter((r) => r.moonId === p.id).length;
        return `<tr class="${s.winnerIds.includes(p.id) ? "winner" : ""}">
          <td>${p.place ? ordinal(p.place) : ""}</td>
          <td><span class="pcell">${mark(p)}${esc(p.name)}${p.id === shell.me ? ` <span class="tag tag-you">you</span>` : ""}${p.cpu ? ` <span class="tag">CPU · ${p.cpu}</span>` : ""}</span></td>
          <td><b class="chalk">${p.score}</b></td>
          <td>${moons ? "☾".repeat(Math.min(moons, 5)) : "—"}</td>
        </tr>`;
      })
      .join(""),
  );
  setHtml($("gameover-sheet"), sheetHtml(s));
  const host = shell.canHost(s);
  $<HTMLButtonElement>("gameover-again").disabled = !host;
  $<HTMLButtonElement>("gameover-lobby").disabled = !host;
  setText(
    $("gameover-note"),
    host
      ? "Play again keeps these seats and settings. Back to lobby lets people join, leave or change the settings."
      : `Waiting for ${plainName(s.hostId, "you")} to play again or go back to the lobby.`,
  );
}

// ------------------------------------------------------------------ clocks

/** Runs a few times a second (a timer, so it keeps time in a background tab too). */
function tickClocks(): void {
  const s = shell.state;
  if (!s || shell.screen !== "game" || s.phase === "lobby") return;
  const live = s.phase === "passing" || s.phase === "playing";
  const left = live && s.turnDeadline ? Math.max(0, s.turnDeadline - shell.serverNow()) : null;
  showClock($("clock"), left, 6000, formatSeconds);

  // The tape under each seat whose clock is running runs down with it.
  let total = s.settings.turnSeconds * 1000 * (s.phase === "passing" ? PASS_CLOCK_FACTOR : 1);
  if (!total) total = s.phase === "passing" ? PASS_AWAY_MS : AWAY_MS;
  const frac = left === null ? 1 : Math.max(0, Math.min(1, left / total));
  for (const el of $$<HTMLElement>(".seat .tape i")) {
    el.style.width = `${(frac * 100).toFixed(1)}%`;
    el.classList.toggle("low", left !== null && left < 6000);
  }

  let note = "";
  if (left !== null) {
    const turn = player(s.turnId);
    if (s.phase === "passing" && seated(s) && !me(s)?.passed && !passing.waiting)
      note = `At 0s a CPU picks<span class="lw"> your three</span>`;
    else if (isMyTurn(s)) note = `At 0s a CPU plays<span class="lw"> for you</span>`;
    else if (s.phase === "playing" && turn && !turn.cpu && !turn.connected)
      note = `${esc(turn.name)} is away<span class="lw">: a CPU plays for them</span>`;
  }
  // The parts in .lw drop out on short screens.
  setHtml($("clock-note"), note);

  if (s.phase === "handEnd") {
    const at = s.timer?.kind === "hand" ? s.timer.at : null;
    setText($("handend-count"), at ? `Next hand in ${formatSeconds(Math.max(0, at - shell.serverNow()))}` : "");
  }
}

// ------------------------------------------------------------------ moves

function nope(c: number, why: string): void {
  app.why = why;
  app.nope = c;
  sfx.nope();
  setTimeout(() => {
    if (app.nope !== c) return;
    app.nope = null;
    rerender();
  }, 420);
}

/** A tap (or click) on a card in my hand. */
function tapCard(c: number, fromKey = false): void {
  const s = shell.state;
  if (!s || !seated(s)) return;
  unlockAudio();
  if (s.phase === "passing") {
    if (myPass(s) || me(s)?.passed) {
      app.why = "You've passed your three. Waiting for the others.";
    } else {
      const r = togglePick(app.picked, c);
      if (r.error) nope(c, r.error);
      else {
        app.picked = r.picked;
        app.why = "";
        sfx.pick();
      }
      app.lifted = c;
    }
  } else if (s.phase === "playing") {
    if (played.waiting) return;
    const cards = myCards(s);
    if (!cards) return;
    if (!isMyTurn(s)) {
      app.lifted = app.lifted === c && !fromKey ? null : c;
      app.why =
        s.turnId && s.trick.length < 4
          ? `Not your turn yet: ${plainName(s.turnId)} is playing`
          : "Wait for the trick to be taken.";
      sfx.pick();
    } else {
      const err = playError(playContext(s, cards), c);
      if (err) {
        app.lifted = null;
        nope(c, err);
      } else if (app.lifted === c) {
        play(c);
        return;
      } else {
        app.lifted = c;
        app.why = "";
        sfx.pick();
      }
    }
  }
  renderGame(s);
}

function play(c: number): void {
  const s = shell.state;
  if (!s || !isMyTurn(s) || played.waiting) return;
  if (!shell.send({ t: "play", card: c })) {
    toast("Not connected — reconnecting, try again in a moment");
    return;
  }
  played.send({ card: c, hand: s.hand });
  app.lifted = null;
  app.why = "";
  app.fresh.set(c, Date.now() + 420);
  sfx.card();
  if (c === QUEEN_OF_SPADES) sfx.queen();
  renderGame(s);
}

function sendPass(): void {
  const s = shell.state;
  if (!s || s.phase !== "passing" || !seated(s) || passing.waiting || myPass(s)) return;
  const cards = myCards(s);
  if (!cards) return;
  const err = app.picked.length === 3 ? passError(cards, app.picked) : `Pick ${3 - app.picked.length} more to pass`;
  if (err) {
    app.why = err;
    renderGame(s);
    return;
  }
  if (!shell.send({ t: "pass", cards: app.picked })) {
    toast("Not connected — reconnecting, try again in a moment");
    return;
  }
  passing.send({ cards: app.picked, hand: s.hand });
  app.picked = [];
  app.lifted = null;
  app.why = "";
  sfx.pass();
  renderGame(s);
}

function sendReady(): void {
  const s = shell.state;
  if (!s || s.phase !== "handEnd" || !seated(s) || me(s)?.ready) return;
  if (!shell.send({ t: "ready" })) {
    toast("Not connected — reconnecting, try again in a moment");
    return;
  }
  app.readySent = s.hand;
  renderHandEnd(s);
}

/** Move the lifted card (or the cursor) along the hand with the arrow keys. */
function step(delta: number): void {
  const s = shell.state;
  if (!s) return;
  const shown = shownHand(s);
  if (!shown.length) return;
  const i = app.lifted === null ? (delta > 0 ? -1 : shown.length) : shown.indexOf(app.lifted);
  const next = shown[Math.max(0, Math.min(shown.length - 1, i + delta))];
  app.lifted = next;
  // Say straight away why a card can't be played, as a tap would.
  app.why = "";
  if (isMyTurn(s) && s.phase === "playing") {
    const cards = myCards(s);
    const err = cards ? playError(playContext(s, cards), next) : null;
    if (err) app.why = err;
  }
  sfx.pick();
  renderGame(s);
}

// ------------------------------------------------------------------ wiring

function wire(): void {
  document.body.insertAdjacentHTML("afterbegin", SPRITE);

  const hand = $("hand");
  hand.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-card]");
    if (el) tapCard(Number(el.dataset.card));
  });
  $("act-btn").addEventListener("click", (e) => {
    const what = (e.currentTarget as HTMLElement).dataset.do;
    if (what === "pass") sendPass();
    else if (what === "play" && app.lifted !== null) play(app.lifted);
  });
  $("btn-last").addEventListener("click", () => {
    app.peek = !app.peek;
    if (app.peek) {
      const key = shell.state?.tricks.length;
      setTimeout(() => {
        if (app.peek && shell.state?.tricks.length === key) {
          app.peek = false;
          rerender();
        }
      }, 4000);
    }
    rerender();
  });
  $("btn-scores").addEventListener("click", () => {
    const s = shell.state;
    if (!s) return;
    if (s.phase === "gameover") app.gameoverClosed = false;
    else if (s.phase === "handEnd" && app.handEndClosed === s.hand) app.handEndClosed = 0;
    else app.sheetOpen = true;
    renderGame(s);
  });
  $("scores-close").addEventListener("click", () => {
    app.sheetOpen = false;
    $("scores-modal").hidden = true;
  });
  $("scores-modal").addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      app.sheetOpen = false;
      $("scores-modal").hidden = true;
    }
  });
  $("handend-close").addEventListener("click", () => {
    app.handEndClosed = shell.state?.hand ?? 0;
    $("handend").hidden = true;
  });
  $("ready-btn").addEventListener("click", sendReady);
  $("gameover-close").addEventListener("click", () => {
    app.gameoverClosed = true;
    $("gameover").hidden = true;
  });

  // Game buttons never keep the focus, so Space and Enter go back to the game after a click.
  for (const el of [hand, ...$$("#screen-game .status button"), $("act-btn")])
    el.addEventListener("mousedown", (e) => e.preventDefault());
  for (const el of $$("#screen-game button")) el.addEventListener("click", () => el.blur());

  window.addEventListener("keydown", (e) => {
    if (shell.screen !== "game" || e.metaKey || e.ctrlKey || e.altKey) return;
    const s = shell.state;
    if (!s) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, select, textarea")) return;
    if (e.key === "Escape") {
      app.sheetOpen = false;
      app.lifted = null;
      app.why = "";
      rerender();
      return;
    }
    // A focused button handles its own Space/Enter.
    if ((e.key === " " || e.key === "Enter") && target.closest("button")) return;
    if (!seated(s)) return;
    if (s.phase === "handEnd") {
      if (e.key === "Enter") sendReady();
      else return;
    } else if (s.phase === "passing" || s.phase === "playing") {
      if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
      else if (e.key === "Enter" || e.key === " ") {
        if (s.phase === "passing") {
          if (e.key === "Enter" && app.picked.length === 3) sendPass();
          else if (app.lifted !== null) tapCard(app.lifted, true);
        } else if (app.lifted !== null) {
          if (isMyTurn(s) && app.lifted !== null) {
            const cards = myCards(s);
            const err = cards ? playError(playContext(s, cards), app.lifted) : null;
            if (err) nope(app.lifted, err);
            else play(app.lifted);
            rerender();
          } else tapCard(app.lifted, true);
        }
      } else return;
    } else return;
    e.preventDefault();
  });

  // Lay the hand out again when its width changes (rotating a phone, resizing a window).
  new ResizeObserver(() => {
    const w = $("hand").clientWidth;
    if (w && Math.abs(w - app.handWidth) > 2 && shell.state) renderHand(shell.state);
  }).observe($("hand"));
  // A short window takes smaller cards (see renderHand). The media queries catch a resize that
  // sends no resize event (device emulation).
  const relayout = () => {
    if (shell.state && shell.screen === "game") renderHand(shell.state);
  };
  window.addEventListener("resize", relayout);
  for (const q of ["(max-height: 639px)", "(max-height: 819px)", "(max-width: 560px)", "(max-width: 860px)"]) {
    matchMedia(q).addEventListener("change", relayout);
  }
}

function frame(now: number): void {
  requestAnimationFrame(frame);
  if (shell.screen === "home") attract.frame(now);
}

wire();
shell.start();
setInterval(tickClocks, 250);
requestAnimationFrame(frame);

if (import.meta.env.DEV) Object.assign(window, { __sh: { app, played, passing, shell, renderGame } });
