import { $, esc, setHtml, setText, store } from "@warrick/kit/client/dom";
import { formatClock } from "@warrick/kit/client/format";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import type { CpuLevel } from "../shared/ai";
import { BRICKS, CATCH_COOL, HOLD_MAX, PADDLE_R, QUARTER, ROUND_MAX, SHRINK_START, TICK_MS } from "../shared/constants";
import {
  MAX_KEEPS,
  SETTING_CHOICES,
  rankPlayers,
  type ClientMsg,
  type GameState,
  type PackedWorld,
  type ServerMsg,
} from "../shared/protocol";
import { cornerX, cornerY, countBricks, type SimEvent, type World } from "../shared/sim";
import { sfx } from "./audio";
import { Controls } from "./input";
import { LocalMatch } from "./local";
import { NetRound, fromView, toView, turnsFor, type DrawState } from "./predict";
import { Renderer, type SeatLook } from "./render";

// ------------------------------------------------------------------ helpers

/**
 * Dev aid: `?as=bob` makes this tab a separate player (its own token, name and last game), so one browser
 * can be several players. Kept in sessionStorage, which is per tab, so it survives navigation and reloads.
 */
const devAs = (() => {
  if (!import.meta.env.DEV) return "";
  try {
    const as = new URLSearchParams(location.search).get("as") ?? sessionStorage.getItem("ka.as") ?? "";
    if (as) sessionStorage.setItem("ka.as", as);
    return as.replace(/\W/g, "").slice(0, 16);
  } catch {
    return "";
  }
})();

const RULES = [
  "Slide your paddle round your keep with <kbd>←</kbd><kbd>→</kbd>, the mouse, or the slider on a phone.",
  "A ball that gets past breaks a brick. One that reaches the core in the corner brings the whole keep down.",
  "Where the ball meets your paddle steers it: the ends send it off at an angle.",
  "Hold <kbd>Space</kbd> to catch a ball, aim, and let go: it flies off fast, and the brick it hits takes its neighbours with it.",
  "More balls arrive as the round goes on, and after 40 seconds the paddles start to shrink.",
  "Last keep standing takes the round.",
];

// ------------------------------------------------------------------ app state

const app = {
  round: null as NetRound | null,
  /** The round in progress that came with the welcome: it's started once the welcome's state is in. */
  welcome: null as { world: PackedWorld | null } | null,
  /** Who has which corner this round, and how to draw them. */
  looks: [] as (SeatLook | null)[],
  /** Local time until which a status banner (GO!, your keep fell) stays up. */
  flash: { html: "", until: 0 },
  lastCount: -1,
  /** What the HUD and the keeps list last showed of the round (who stands, with how many bricks). */
  liveKey: "",
  /** The round's warnings already given: paddles shrinking, paddles gone. */
  told: 0,
  /** Whether this player's keep stood when the world was last drawn. */
  stood: false,
  sandbox: null as LocalMatch | null,
  /** When the game over covered the arena (performance.now()), or -1. */
  coveredAt: -1,
  /** When input last went to the room, and the timer for one that's waiting its turn. */
  sentAt: 0,
  sendTimer: 0,
};

/** How long the arena keeps drawing under the game over, so the last keep's fall settles. */
const SETTLE_MS = 1200;
/** Pointer moves go to the room at most this often; key and catch changes go at once. */
const SEND_EVERY_MS = 33;

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "keep-away",
  title: "Keep Away",
  prefix: devAs ? `ka.${devAs}` : "ka",
  // Each ?as= player keeps a name of their own.
  shareName: !devAs,
  logo: "KEEP<br />AWAY",
  tagline: "Guard your keep. Bounce the ball into theirs.<br />No accounts — just share a code.",
  placeholder: "Warden",
  footer: "A bat-and-ball siege for two to four keeps.",
  playersLabel: "Wardens",
  maxPlayers: MAX_KEEPS,
  rules: RULES,
  settings: {
    target: { label: "First to", fmt: (v: number) => `${v} round${v === 1 ? "" : "s"}` },
    balls: { label: "Balls", fmt: (v: number) => (v === 1 ? "1 — just the one" : `${v} — one more every 8 seconds`) },
  },
  choices: SETTING_CHOICES,
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s) =>
    s.phase !== "lobby" && s.phase !== "gameover" && !shell.mine?.spectator
      ? "Leave this game? Your keep falls and your rounds go with you."
      : null,
  isLive: (s) => s.phase === "playing",
});

if (devAs && !store("name")) store("name", devAs);
const renderer = new Renderer($<HTMLCanvasElement>("game-canvas"), { brick: brickSound, fall: () => sfx.fall() });
const attractRenderer = new Renderer($<HTMLCanvasElement>("attract"));
const attract = new LocalMatch(attractRenderer, { human: false, cpus: ["hard", "normal", "hard", "normal"], balls: 3 });

const serverNow = () => shell.serverNow();
const playerById = (id: string | null | undefined) => shell.player(id);
const canHost = (s: GameState) => shell.canHost(s);

/** The seat the controls play from: this player's, or the sandbox's keyboard corner. */
const mySeat = () => (app.sandbox ? app.sandbox.me : (app.round?.me ?? -1));

const controls = new Controls(
  {
    change: (now) => {
      if (app.sandbox) {
        app.sandbox.input = { tgt: controls.target, catch: controls.catch };
        return;
      }
      app.round?.setInput(controls.target, controls.catch);
      sendInput(now);
    },
    active: () =>
      shell.screen === "game" &&
      (app.sandbox ? app.sandbox.myAngle !== null : shell.state?.phase === "playing" && !!app.round?.myAlive),
    angle: () => (app.sandbox ? app.sandbox.myAngle : app.round?.myAlive ? app.round.angleAt(performance.now()) : null),
    aim: (clientX, clientY) => {
      const seat = mySeat();
      if (seat < 0) return null;
      const p = renderer.pagePoint(clientX, clientY);
      const w = fromView(turnsFor(seat), p.x, p.y);
      const lx = Math.max(0, cornerX(seat, w.x));
      const ly = Math.max(0, cornerY(seat, w.y));
      if (lx === 0 && ly === 0) return null;
      return Math.round((Math.atan2(ly, lx) * QUARTER * 2) / Math.PI);
    },
    lowEndIsLeft: () => {
      // Angle 0 runs along one of the corner's two walls. Drawn with the corner at the bottom
      // left, that wall is either the left one (its points have x = 0) or the bottom one.
      const seat = Math.max(0, mySeat());
      return toView(turnsFor(seat), cornerX(seat, PADDLE_R), cornerY(seat, 0)).x < 1;
    },
  },
  { stage: $("stage"), slide: $("slide"), knob: $("slide-knob"), button: $("touch-catch") },
);

// ------------------------------------------------------------------ shell hooks

function onScreen(screen: Screen): void {
  if (screen === "game") {
    $("touch").hidden = !matchMedia("(pointer: coarse)").matches;
    layoutStage();
  } else {
    controls.releaseAll();
  }
  if (screen === "home") resizeAttract();
}

/** Left the game, or lost it for good. */
function onReset(): void {
  app.round = null;
  app.welcome = null;
  $("gameover").hidden = true;
}

// ------------------------------------------------------------------ messages

function onWelcome(msg: ServerMsg): void {
  if (msg.t !== "welcome") return;
  app.round = null;
  app.welcome = { world: msg.world };
}

function onMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case "round":
      startRound(msg.world);
      break;
    case "f":
      app.round?.frame(msg, performance.now());
      break;
  }
}

function onState(s: GameState, prev: GameState | null): void {
  if (s.phase === "lobby") app.round = null;
  if (prev?.phase !== s.phase) onPhase(prev, s);
  document.title = s.phase === "lobby" ? `Keep Away · ${s.code}` : `Round ${s.round} · Keep Away`;
  setLooks(s);
  render();
  const welcome = app.welcome;
  if (welcome) {
    app.welcome = null;
    if (welcome.world) startRound(welcome.world);
  }
}

function onPhase(prev: GameState | null, s: GameState): void {
  if (s.phase === "playing" && prev?.phase === "countdown") {
    sfx.go();
    flash(`<span class="big">GO!</span>`, 700);
  }
  if (s.phase === "roundover" && s.roundWinnerId === shell.me) sfx.win();
}

/** Who has which corner, and their colour and name, for the renderer. */
function setLooks(s: GameState): void {
  app.looks = (s.setup?.seats ?? []).map((id) => {
    if (!id) return null;
    const p = playerById(id);
    // Someone who left mid-round: their keep's rubble stays, in grey.
    return { color: p?.color ?? "#777c94", name: p?.name ?? "Gone" };
  });
}

function startRound(world: PackedWorld): void {
  const s = shell.state;
  if (!s?.setup) return;
  const r = new NetRound(s.setup, world, shell.me, { event: simEvent });
  app.round = r;
  setLooks(s);
  renderer.reset();
  app.lastCount = -1;
  app.liveKey = "";
  app.told = 0;
  app.stood = r.myAlive;
  // The controls pick up where the paddle is headed (the middle of its arc, as a round starts).
  if (r.me >= 0) controls.setTarget(r.base.seats[r.me].tgt);
  layoutStage();
  render();
}

/** Something the simulation did as the drawn moment reached it. Bricks and keeps are the renderer's to notice. */
function simEvent(ev: SimEvent, world: World): void {
  const now = performance.now();
  const ball = world.balls.find((b) => b.id === ev.b);
  switch (ev.k) {
    case "wall":
      quietly("wall", 70, () => sfx.wall());
      break;
    case "paddle":
      if (ball) renderer.spark(ball.x, ball.y, app.looks[ev.seat]?.color ?? "#ffffff", now);
      quietly("paddle", 40, () => sfx.paddle());
      break;
    case "catch":
      sfx.catch();
      break;
    case "launch":
      if (ball) renderer.burst(ball.x, ball.y, "#ffb060", 10, 0.3, now);
      sfx.launch();
      break;
  }
}

const lastSound: Record<string, number> = {};
/** Play a sound unless the same one played a moment ago (three balls can bounce at once). */
function quietly(key: string, gapMs: number, play: () => void): void {
  const now = performance.now();
  if (now - (lastSound[key] ?? 0) < gapMs) return;
  lastSound[key] = now;
  play();
}

function brickSound(): void {
  quietly("brick", 50, () => sfx.brick());
}

/** Send the controls to the room: at once if `urgent`, else no more often than SEND_EVERY_MS. */
function sendInput(urgent: boolean): void {
  const go = () => {
    window.clearTimeout(app.sendTimer);
    app.sendTimer = 0;
    app.sentAt = performance.now();
    shell.send({ t: "in", a: controls.target, ...(controls.catch ? { c: 1 as const } : {}) });
  };
  const wait = SEND_EVERY_MS - (performance.now() - app.sentAt);
  if (urgent || wait <= 0) go();
  else if (!app.sendTimer) app.sendTimer = window.setTimeout(go, wait);
}

function flash(html: string, ms: number): void {
  app.flash = { html, until: performance.now() + ms };
}

// ------------------------------------------------------------------ frame loop

function frame(now: number): void {
  requestAnimationFrame(frame);
  if (shell.screen === "home") {
    attract.frame(now);
    return;
  }
  if (shell.screen !== "game") return;
  if (app.sandbox) {
    app.sandbox.frame(now);
    renderSandboxHud();
    return;
  }
  const r = app.round;
  const s = shell.state;
  // Under the game over, whose blurred backdrop the browser would redo for every frame drawn
  // beneath it, the arena keeps its last frame once it has settled (unless a layout wiped it).
  const covered = !$("gameover").hidden;
  if (!covered) app.coveredAt = -1;
  else if (app.coveredAt < 0) app.coveredAt = now;
  const still = covered && now - app.coveredAt > SETTLE_MS && !renderer.blank;
  if (r && s) {
    const state = r.view(now, s.phase === "playing", shell.rtt);
    if (!still) {
      renderer.draw(
        {
          state,
          looks: app.looks,
          turns: turnsFor(r.me),
          me: r.me,
          names: s.phase !== "playing",
          findMe: s.phase === "countdown",
        },
        now,
      );
    }
    renderLive(s, r, state);
  }
  renderBanner(now);
}

// ------------------------------------------------------------------ game

/** The shell draws the lobby; this draws the game screen. */
function render(): void {
  const s = shell.state;
  if (s && s.phase !== "lobby" && shell.screen === "game") renderGame(s);
}

function renderGame(s: GameState): void {
  renderHud(s);
  renderPlayers(s);
  renderGameOver(s);
}

/** The parts of the game screen that follow the world as it's drawn: the clock, the catch meter, who's standing. */
function renderLive(s: GameState, r: NetRound, state: DrawState): void {
  const playing = s.phase === "playing";
  // The clock, and the limits it brings.
  const shrinking = state.tick > SHRINK_START;
  const gone = state.half <= 0;
  setText($("hud-clock"), s.phase === "countdown" ? "0:00" : formatClock(state.tick * TICK_MS));
  setText($("hud-clock-label"), gone ? "No paddles!" : shrinking ? "Paddles shrinking" : "Time");
  $("hud-clock").classList.toggle("low", shrinking);
  if (playing && shrinking && app.told < 1) {
    app.told = 1;
    sfx.shrink();
    flash(`<span class="big">PADDLES SHRINKING</span>`, 1600);
  }
  if (playing && gone && app.told < 2) {
    app.told = 2;
    sfx.shrink();
    const left = Math.max(0, Math.ceil(((ROUND_MAX - state.tick) * TICK_MS) / 1000));
    flash(`<span class="big">NO PADDLES</span>Most bricks left wins in ${left} seconds.`, 2200);
  }

  // Catch: ready, holding a ball (until it flies off), or recharging.
  const me = r.me >= 0 ? state.seats[r.me] : null;
  const held = state.balls.find((b) => b.held === r.me);
  let label = "Catch";
  let fill = 0;
  let cls = "off";
  if (me?.alive && !gone) {
    if (held) {
      label = "Let go to fire";
      fill = 1 - held.hold / HOLD_MAX;
      cls = "holding";
    } else if (me.cool > 0) {
      label = "Recharging";
      fill = 1 - me.cool / CATCH_COOL;
      cls = "cooling";
    } else {
      label = me.catch ? "Catch set" : "Catch ready";
      fill = 1;
      cls = me.catch ? "armed" : "ready";
    }
  } else if (me?.alive) {
    label = "No paddle";
  }
  setText($("hud-catch-label"), label);
  $("hud-catch").className = `hud-stat hud-catch ${cls}`;
  $("hud-catch-fill").style.width = `${Math.round(Math.max(0, Math.min(1, fill)) * 100)}%`;
  $("touch-catch").classList.toggle("out", cls === "cooling" || cls === "off");

  if (app.stood && me && !me.alive && playing) {
    flash(`<span class="big">YOUR KEEP FELL</span>You're out of this round.`, 2200);
  }
  app.stood = !!me?.alive;

  // Keeps fall and bricks break between state messages; keep the HUD and the list in step.
  const key = state.seats.map((k) => (k.alive ? countBricks(k.bricks) : "x")).join();
  if (key !== app.liveKey) {
    app.liveKey = key;
    renderHud(s);
    renderPlayers(s, state);
  }
}

function renderHud(s: GameState): void {
  $("hud-round").textContent = s.round ? String(s.round) : "—";
  $("hud-target").textContent = String(s.settings.target);
  const r = app.round;
  const mine = shell.mine;
  const left = r?.aliveCount ?? 0;
  let html: string;
  if (mine?.spectator) {
    const full = s.players.filter((p) => !p.spectator).length >= MAX_KEEPS;
    html = full
      ? `<span class="dim">Watching — the game is full (${MAX_KEEPS} keeps)</span>`
      : `<span class="dim">Watching — you're in from the next round</span>`;
  } else if (s.phase === "countdown") {
    html = `<span class="who">Round ${s.round}</span><span class="dim">Your keep is bottom left. Get ready…</span>`;
  } else if (s.phase === "playing") {
    if (r && r.me >= 0 && !r.myAlive)
      html = `<span class="who">Your keep fell</span><span class="dim">${left} keep${left === 1 ? "" : "s"} left — you're back next round</span>`;
    else if (r && r.me < 0) html = `<span class="dim">You sat this round out — you're in next round</span>`;
    else html = `<span class="who">Round ${s.round}</span><span class="dim">${left} keeps standing</span>`;
  } else if (s.phase === "roundover") {
    const w = playerById(s.roundWinnerId);
    html = w
      ? `<span class="chip" style="background:${w.color}"></span><span class="who">${esc(w.name)} takes the round</span>`
      : `<span class="who">A draw</span>`;
  } else {
    html = `<span class="who">Game over</span>`;
  }
  setHtml($("hud-status"), html);
}

function renderPlayers(s: GameState, state?: DrawState): void {
  const r = app.round;
  const seats = state?.seats ?? r?.base.seats;
  const ranked = [...s.players].sort((a, b) => Number(a.spectator) - Number(b.spectator) || rankPlayers(a, b));
  const html = ranked
    .map((p) => {
      const seat = r ? r.setup.seats.indexOf(p.id) : -1;
      const keep = seat >= 0 ? seats?.[seat] : undefined;
      const out = s.phase !== "lobby" && !keep?.alive;
      const tags = [
        p.id === shell.me ? `<span class="tag tag-you">you</span>` : "",
        p.cpu ? `<span class="tag">CPU</span>` : "",
        p.spectator ? `<span class="tag">next round</span>` : "",
        !p.cpu && !p.connected ? `<span class="tag">away</span>` : "",
      ].join("");
      const left = keep?.alive ? countBricks(keep.bricks) : 0;
      const pips = p.spectator
        ? ""
        : `<span class="bricks" aria-label="${left} of ${BRICKS.length} bricks left">${Array.from(
            { length: BRICKS.length },
            (_, i) => `<i style="${i < left ? `background:${p.color}` : ""}"></i>`,
          ).join("")}</span>`;
      return `<li class="${[out ? "dead" : "", p.id === shell.me ? "me" : "", !p.cpu && !p.connected ? "offline" : ""].join(" ")}">
        <span class="chip" style="background:${p.color}"></span>
        <span class="pname">${esc(p.name)} ${tags}</span>
        <span class="pts" title="Rounds won">${p.score}<small>/${s.settings.target}</small></span>
        ${pips}</li>`;
    })
    .join("");
  setHtml($("game-players"), html);
}

function renderBanner(now: number): void {
  const s = shell.state;
  const el = $("banner");
  let html = "";
  let cls = "banner";
  if (s?.phase === "countdown" && s.phaseDeadline) {
    const secs = Math.max(1, Math.ceil((s.phaseDeadline - serverNow()) / 1000));
    if (secs !== app.lastCount) {
      app.lastCount = secs;
      sfx.beep();
    }
    html = `<span class="big">${secs}</span><span class="sub">Round ${s.round}</span>`;
    cls += " count";
  } else if (s?.phase === "roundover") {
    const w = playerById(s.roundWinnerId);
    const champ = s.players.find((p) => !p.spectator && p.score >= s.settings.target);
    const next = s.phaseDeadline ? Math.max(0, Math.ceil((s.phaseDeadline - serverNow()) / 1000)) : 0;
    const how = s.roundEnd === "time" ? "Time! Most bricks left: " : "";
    const title = w ? (w.id === shell.me ? `${how}you take the round!` : `${how}${esc(w.name)} takes the round`) : "A draw!";
    const sub = champ
      ? `…and that's the game.`
      : w
        ? `${w.score} of ${s.settings.target} · next round in ${next}`
        : `Nobody scores · next round in ${next}`;
    html = `<span class="big" style="${w ? `color:${w.color}` : ""}">${title}</span><span class="sub">${sub}</span>`;
  } else if (app.flash.until > now) {
    html = app.flash.html;
    cls += " flash";
  }
  if (el.dataset.html === html + cls) return;
  el.dataset.html = html + cls;
  el.className = cls;
  el.innerHTML = html;
  el.hidden = !html;
}

function renderGameOver(s: GameState): void {
  const open = s.phase === "gameover";
  $("gameover").hidden = !open;
  if (!open) return;
  const ranked = s.players.filter((p) => !p.spectator).sort(rankPlayers);
  const best = ranked[0];
  $("gameover-winner").innerHTML = best ? `<b style="color:${best.color}">${esc(best.name)}</b> holds the field.` : "";
  $("gameover-rows").innerHTML = ranked
    .map(
      (p, i) => `<tr>
        <td>${i + 1}</td>
        <td><span class="pcell"><span class="chip" style="background:${p.color}"></span>${esc(p.name)}</span></td>
        <td>${p.score}</td><td>${p.razed}</td><td>${p.bricks}</td></tr>`,
    )
    .join("");
  const back = $<HTMLButtonElement>("gameover-lobby");
  const host = canHost(s);
  back.disabled = !host;
  back.textContent = host ? "Back to lobby" : `Waiting for ${playerById(s.hostId)?.name ?? "host"}…`;
  $("gameover-hint").textContent = host ? "" : "Only the host can take everyone back to the lobby.";
}

// ------------------------------------------------------------------ layout

function layoutStage(): void {
  if (shell.screen !== "game") return;
  const col = $("stage-col");
  const stage = $("stage");
  const top = stage.getBoundingClientRect().top;
  const touch = $("touch");
  const below = (touch.hidden ? 0 : touch.offsetHeight + 10) + ($("keys-hint").offsetHeight || 0) + 28;
  renderer.fit(col.clientWidth - 4, Math.max(200, window.innerHeight - Math.max(0, top) - below));
}

function resizeAttract(): void {
  // The canvas covers the window, with the whole arena in the middle of it.
  attractRenderer.fitCentred(window.innerWidth, window.innerHeight);
  attractRenderer.canvas.style.width = "100%";
  attractRenderer.canvas.style.height = "100%";
}

// ------------------------------------------------------------------ sandbox (dev only)

function startSandbox(params: URLSearchParams): void {
  const cpus = (params.get("cpus") ?? "normal,normal,normal").split(",").filter(Boolean) as CpuLevel[];
  app.sandbox = new LocalMatch(renderer, {
    human: true,
    cpus,
    balls: Number(params.get("balls")) || 3,
    event: (ev, world) => simEvent(ev, world),
  });
  app.looks = [];
  shell.showScreen("game");
  $("hud-target").textContent = "—";
  window.addEventListener("keydown", (e) => {
    if (e.code === "KeyR" && app.sandbox) app.sandbox.newRound(performance.now());
  });
}

function renderSandboxHud(): void {
  const sb = app.sandbox!;
  $("hud-round").textContent = String(sb.round);
  setText($("hud-clock"), formatClock(sb.world.tick * TICK_MS));
  setHtml($("hud-status"), `<span class="dim">Sandbox · R for a new round · wins ${sb.wins.join(" / ")}</span>`);
  const me = sb.world.seats[sb.me];
  setText($("hud-catch-label"), me.cool > 0 ? "Recharging" : "Catch ready");
  $("hud-catch-fill").style.width = `${Math.round((1 - me.cool / CATCH_COOL) * 100)}%`;
}

// ------------------------------------------------------------------ wiring

function wire(): void {
  window.addEventListener("resize", () => (shell.screen === "home" ? resizeAttract() : layoutStage()));
  new ResizeObserver(() => layoutStage()).observe($("stage-col"));
  new MutationObserver(() => {
    if ($("game-conn").dataset.status === "open") {
      // A new socket: the room has this player's controls as they were, so say how they are now.
      if (app.round?.myAlive) sendInput(true);
    } else {
      // While the connection is down no frames come, so the clock's idea of the server's timing goes stale.
      app.round?.clock.reset();
    }
  }).observe($("game-conn"), { attributes: true, attributeFilter: ["data-status"] });

  // Clicking the stage shouldn't leave a button focused (it would swallow Space).
  $("stage").addEventListener("pointerdown", () => (document.activeElement as HTMLElement | null)?.blur());
}

wire();
shell.start();
const params = new URLSearchParams(location.search);
if (import.meta.env.DEV && params.has("sandbox")) startSandbox(params);
requestAnimationFrame(frame);

if (import.meta.env.DEV) Object.assign(window, { __ka: { app, shell, renderer, controls } });
