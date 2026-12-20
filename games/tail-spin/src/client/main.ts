import { unlockAudio } from "@warrick/kit/client/audio";
import { $, $$, esc, personalBest, setHtml, setText } from "@warrick/kit/client/dom";
import { Feed, showClock } from "@warrick/kit/client/hud";
import { Shell, type Screen } from "@warrick/kit/client/shell";
import {
  FREEZE_SECONDS,
  GHOST_SECONDS,
  PLAYER_COLORS,
  RESPAWN_SECONDS,
  SHEARS_SECONDS,
  SHIELD_SECONDS,
  SPRINT_MIN_LEN,
} from "../shared/constants";
import { LAYOUTS } from "../shared/layouts";
import {
  SETTING_CHOICES,
  SOLO_SNAKES,
  rankPlayers,
  type ClientMsg,
  type GameState,
  type PlayerState,
  type ServerMsg,
} from "../shared/protocol";
import { Sim, lengthOf, type Dir, type Frame, type Op, type PickupKind, type Snake, type Snapshot } from "../shared/sim";
import { Attract } from "./attract";
import { sfx } from "./audio";
import { wireInput } from "./input";
import { Renderer, type View } from "./render";

// ------------------------------------------------------------------ words

const PICKUP_NAMES: Record<PickupKind, string> = { ghost: "Ghost Pepper", freeze: "Snow Cone", shears: "Shears" };

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function ord(n: number): string {
  const t = n % 100;
  const suffix = t >= 11 && t <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}

function andList(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

const CONTROLS_RULE = `Steer with the arrow keys or WASD, or swipe. Hold Space or Shift (or the button) to sprint at double speed: it sheds length, and you need ${SPRINT_MIN_LEN} to do it.`;
const CRASH_RULE = `Hit a wall, a hedge, a body or yourself and your body turns to food. You're back ${RESPAWN_SECONDS} seconds later, short, and safe for ${SHIELD_SECONDS}.`;
const PICKUP_RULE = `Ghost Pepper: pass through bodies for ${GHOST_SECONDS}s. Snow Cone: everyone else at half speed for ${FREEZE_SECONDS}s. Shears: cut the next rival you cross.`;

// ------------------------------------------------------------------ app state

const app = {
  /** The arena on screen. The renderer applies each frame to it. */
  sim: null as Sim | null,
  view: null as View | null,
  /** The state being applied came with a welcome (joining or reconnecting), not a change of phase. */
  welcomed: false,
  /** The countdown number last shown (for its beep). */
  lastCount: 0,
  /** A short banner (GO!, a crash) shows until this time (performance.now()). */
  flashUntil: 0,
  /** When the game over covered the arena (performance.now()), or -1. */
  coveredAt: -1,
  /** The stage's last size, so a resize only happens when it changes. */
  stageSize: "",
};

/** Names and colours of every snake seen, so one whose player has gone still has them. */
const known = new Map<string, { name: string; color: string; cpu: boolean }>();

/** How long the arena keeps drawing under the game over, so the last moves settle. */
const SETTLE_MS = 1000;

const shell: Shell<GameState, ClientMsg, ServerMsg> = new Shell({
  slug: "tail-spin",
  title: "Tail Spin",
  prefix: "ts",
  logo: "TAIL<br />SPIN",
  tagline: "A snake arena for up to eight.<br />No accounts — just share a code.",
  placeholder: "Snake",
  footer: "Eat, grow, sprint and snip. The longest snake at the buzzer wins.",
  playersLabel: "Snakes",
  colors: PLAYER_COLORS,
  minPlayers: 1,
  soloLabel: "Play solo",
  rules: [
    "Eat food to grow. The longest snake when the clock runs out wins the round.",
    CRASH_RULE,
    CONTROLS_RULE,
    PICKUP_RULE,
    "Every snake scores by its place each round. Most points after the last round wins.",
  ],
  soloRules: [
    `You against CPU snakes (at least ${SOLO_SNAKES - 1} of them). Eat food to grow; be the longest when the clock runs out.`,
    CRASH_RULE,
    CONTROLS_RULE,
    PICKUP_RULE,
    "You score by your place each round. Your longest snake is kept as your best.",
  ],
  settings: {
    rounds: { label: "Rounds", fmt: (v: number) => String(v) },
    minutes: { label: "Round length", fmt: (v: number) => plural(v, "minute") },
    speed: {
      label: "Speed",
      fmt: (v: string) => ({ chill: "Chill", classic: "Classic", quick: "Quick" })[v] ?? v,
    },
    pickups: { label: "Pickups", fmt: (v: boolean) => (v ? "On" : "Off") },
    fill: { label: "Fill with CPUs", fmt: (v: number) => (v ? `${v} snakes` : "Off") },
    cpuLevel: {
      label: "CPU level",
      fmt: (v: string) => ({ easy: "Easy", normal: "Normal", hard: "Hard" })[v] ?? v,
    },
  },
  choices: SETTING_CHOICES,
  playerTags: (p) => (p.wins ? `<span class="tag">${plural(p.wins, "win")}</span>` : ""),
  onWelcome,
  onMessage,
  onState,
  onScreen,
  onReset,
  confirmLeave: (s): string | null =>
    s.phase !== "lobby" && s.phase !== "gameover" && !shell.mine?.spectator
      ? "Leave this game? Your snake comes off the plot until you come back."
      : null,
  isLive: (s) => isLive(s),
});
const renderer = new Renderer($<HTMLCanvasElement>("game-canvas"));
const attract = new Attract($<HTMLCanvasElement>("attract"));
const coarse = window.matchMedia("(pointer: coarse)");
const feed = new Feed("feed");

const serverNow = () => shell.serverNow();
const me = (s = shell.state): PlayerState | undefined => s?.players.find((p) => p.id === shell.me);

function isLive(s = shell.state): boolean {
  return !!s && (s.phase === "countdown" || s.phase === "playing");
}

/** Your snake in the arena on screen, or null if you haven't one (watching, sitting out). */
function mySnake(): Snake | null {
  const i = app.view?.me ?? -1;
  return i >= 0 ? (app.sim?.snakes[i] ?? null) : null;
}

/** Whole seconds until tick `until` (0 once it has come). */
function secsTo(until: number): number {
  const sim = app.sim;
  if (!sim) return 0;
  return Math.max(0, Math.ceil((until - sim.tick) / sim.cfg.tps));
}

function info(id: string): { name: string; color: string; cpu: boolean } {
  return known.get(id) ?? { name: "?", color: "#9a8b74", cpu: false };
}

/** A snake's name in its colour, for the feed and the banners. */
function nameHtml(i: number): string {
  const sn = app.sim?.snakes[i];
  if (!sn) return "?";
  const p = info(sn.id);
  return `<b style="color:${p.color}">${esc(p.name)}</b>`;
}

// ------------------------------------------------------------------ shell hooks

function onScreen(screen: Screen): void {
  if (screen === "home") attract.start();
  else attract.stop();
  if (screen === "game") {
    app.stageSize = "";
    layoutStage();
  }
}

/** Left the game, or lost it for good. */
function onReset(): void {
  input.release();
  setSim(null);
  feed.clear();
  $("gameover").hidden = true;
}

// ------------------------------------------------------------------ messages

function onWelcome(msg: ServerMsg): void {
  if (msg.t !== "welcome") return;
  app.welcomed = true;
  remember(msg.state);
  setSim(msg.snap);
}

function onMessage(msg: ServerMsg): void {
  switch (msg.t) {
    case "snap":
      setSim(msg.snap);
      feed.clear();
      input.resend();
      render();
      break;
    case "frame":
      onFrame(msg.f);
      break;
  }
}

function remember(s: GameState): void {
  for (const p of s.players) known.set(p.id, { name: p.name, color: p.color, cpu: !!p.cpu });
  // Keep the renderer's names and colours current (a player renamed, or a seat taken over).
  const v = app.view;
  const sim = app.sim;
  if (!v || !sim) return;
  sim.snakes.forEach((sn, i) => {
    const p = info(sn.id);
    v.names[i] = p.name;
    v.colors[i] = p.color;
  });
}

function setSim(snap: Snapshot | null): void {
  app.sim = snap ? new Sim(snap) : null;
  const sim = app.sim;
  app.view = sim
    ? {
        sim,
        colors: sim.snakes.map((sn) => info(sn.id).color),
        names: sim.snakes.map((sn) => info(sn.id).name),
        me: sim.index(shell.me),
      }
    : null;
  renderer.setView(app.view);
  renderer.showNames(shell.state?.phase === "countdown");
  app.stageSize = "";
  if (shell.screen === "game") layoutStage();
}

/** One tick: the renderer moves the arena on, and the HUD, sounds and feed follow from its ops. */
function onFrame(f: Frame): void {
  const sim = app.sim;
  if (!sim || f.n <= sim.tick) return;
  renderer.applyFrame(f, 1000 / sim.cfg.tps);
  showOps(f.e);
  const s = shell.state;
  if (s && shell.screen === "game") renderRound(s);
}

/** The sounds, feed lines and banners for one tick's ops (already applied to the arena). */
function showOps(ops: Op[]): void {
  const mine = app.view?.me ?? -1;
  const headOn = new Set<string>();
  for (const op of ops) {
    switch (op.k) {
      case "eat":
        if (op.i === mine) sfx.eat();
        break;
      case "crash": {
        if (op.why === "away") break;
        sfx.crash(op.i === mine);
        if (op.i === mine) {
          const by = op.by >= 0 && op.by !== op.i ? ` into ${nameHtml(op.by)}` : "";
          flash(`<span class="big">SPLAT</span>You crashed${by}. Back in ${RESPAWN_SECONDS}s`, 1600);
        }
        const who = nameHtml(op.i);
        if (op.why === "wall") feed.push(`${who} hit the wall`);
        else if (op.why === "self") feed.push(`${who} bit its own tail`);
        else if (op.why === "body") feed.push(`${who} ran into ${nameHtml(op.by)}`);
        else if (op.why === "head") {
          const both = ops.some((o) => o.k === "crash" && o.i === op.by && o.by === op.i);
          const key = [op.i, op.by].sort().join(":");
          if (!both) feed.push(`${who} ran head-first into ${nameHtml(op.by)}`);
          else if (!headOn.has(key)) {
            headOn.add(key);
            feed.push(`${who} and ${nameHtml(op.by)} met head-on`);
          }
        }
        break;
      }
      case "spawn":
        if (op.i === mine) sfx.respawn();
        break;
      case "take":
        sfx.pickup(op.i === mine);
        feed.push(`${nameHtml(op.i)} took the ${PICKUP_NAMES[op.kind]}`);
        if (op.kind === "freeze" && mine >= 0 && op.i !== mine && mySnake()?.alive) {
          sfx.frozen();
          flash(`<span class="big">FROZEN</span>${nameHtml(op.i)}'s Snow Cone: half speed for ${FREEZE_SECONDS}s`, 1600);
        } else if (op.i === mine) {
          const what =
            op.kind === "ghost"
              ? `Pass through bodies for ${GHOST_SECONDS}s`
              : op.kind === "freeze"
                ? `Everyone else at half speed for ${FREEZE_SECONDS}s`
                : `Cross a rival's body in the next ${SHEARS_SECONDS}s to cut it`;
          flash(`<span class="big">${PICKUP_NAMES[op.kind].toUpperCase()}</span>${what}`, 1600);
        }
        break;
      case "cut":
        sfx.cut();
        feed.push(`${nameHtml(op.i)} snipped ${nameHtml(op.j)}'s tail`);
        break;
      case "sprint":
        if (op.i === mine && op.on) sfx.sprint();
        break;
    }
  }
}

/** The shell has shown the lobby or the game screen (and drawn the lobby). */
function onState(s: GameState, prev: GameState | null): void {
  remember(s);
  // A welcome's state isn't a change of phase: you've just (re)joined, so don't replay its effects.
  const welcomed = app.welcomed;
  app.welcomed = false;
  if (s.phase === "lobby" && app.sim) {
    setSim(null);
    feed.clear();
  }
  if (!isLive(s)) input.release();
  renderer.showNames(s.phase === "countdown");
  if (prev && !welcomed && prev.phase !== s.phase) {
    if (s.phase === "playing") {
      sfx.go();
      flash(`<span class="count">GO!</span>`, 700, "count-banner");
    } else if (s.phase === "roundover") {
      app.flashUntil = 0;
      sfx.roundEnd(!!s.result?.rows.some((r) => r.place === 1 && r.id === shell.me));
    }
  }
  if (s.phase !== "countdown") app.lastCount = 0;
  render();
}

// ------------------------------------------------------------------ drawing and clocks

/** Draws the arena. Nothing the game needs waits on this: a hidden tab doesn't run it. */
function frame(now: number): void {
  requestAnimationFrame(frame);
  if (shell.screen !== "game" || !app.view) return;
  // Under the game over, whose blurred backdrop the browser redoes for every frame drawn beneath
  // it, the arena keeps its last frame once it has settled.
  const covered = !$("gameover").hidden;
  if (!covered) app.coveredAt = -1;
  else if (app.coveredAt < 0) app.coveredAt = now;
  if (covered && now - app.coveredAt > SETTLE_MS) return;
  renderer.draw(now);
}

/** The clocks and countdowns, on a timer so they run in a background tab too. */
function tickClocks(): void {
  const s = shell.state;
  if (!s || shell.screen !== "game") return;
  renderClock(s);
  if (s.phase === "countdown") renderBanner(s);
  if (s.phase === "roundover") {
    const secs = s.phaseDeadline ? Math.max(0, Math.ceil((s.phaseDeadline - serverNow()) / 1000)) : 0;
    for (const el of $$("[data-countdown]")) setText(el, String(secs));
  }
  if (app.flashUntil && performance.now() > app.flashUntil) {
    app.flashUntil = 0;
    renderBanner(s);
  }
  feed.age(performance.now());
}

function renderClock(s: GameState): void {
  const sim = app.sim;
  const el = $("hud-clock");
  if (!sim || s.phase === "lobby" || s.phase === "gameover") {
    showClock(el, null, 0);
    setText(el, "—");
    return;
  }
  const left = s.phase === "roundover" ? 0 : Math.max(0, ((sim.cfg.roundTicks - sim.tick) / sim.cfg.tps) * 1000);
  showClock(el, left, 15_000);
}

// ------------------------------------------------------------------ rendering

function render(): void {
  const s = shell.state;
  if (!s || shell.screen !== "game") return;
  renderRound(s);
  renderBanner(s);
  renderRoundOver(s);
  renderGameOver(s);
}

/** Everything that moves with the ticks. */
function renderRound(s: GameState): void {
  renderHud(s);
  renderBoard(s);
  renderControls(s);
  renderLegend(s);
}

function renderHud(s: GameState): void {
  const p = me(s);
  const sn = mySnake();
  const live = isLive(s);
  let status = "";
  let cls = "";
  if (s.phase === "countdown") status = sn ? "Get ready…" : "Round starting…";
  else if (s.phase === "playing") {
    if (!sn) status = p?.spectator ? "Watching" : "Sitting this round out";
    else if (sn.away) status = "Away";
    else if (!sn.alive) {
      const secs = secsTo(sn.backAt);
      [status, cls] = [secs > 0 ? `Down — back in ${secs}s` : "Down — back soon", "down"];
    } else if (app.sim?.on(sn.shield)) [status, cls] = [`Safe for ${secsTo(sn.shield)}s`, "safe"];
    else if (app.sim?.on(sn.slow)) [status, cls] = [`Frozen for ${secsTo(sn.slow)}s`, "frozen"];
    else if (app.sim?.on(sn.ghost)) [status, cls] = [`Ghost for ${secsTo(sn.ghost)}s`, "ghost"];
    else if (app.sim?.on(sn.shears)) [status, cls] = [`Shears for ${secsTo(sn.shears)}s`, "shears"];
    else status = "Eat to grow";
  } else if (s.phase === "roundover") status = `Round ${s.round} over`;
  else if (s.phase === "gameover") status = "Game over";
  const chip = sn && p ? `<span class="chip" style="background:${p.color}"></span>` : "";
  setHtml($("hud-status"), `${chip}<span class="who ${cls}">${status}</span>`);

  const len = sn?.alive ? lengthOf(sn) : null;
  setText($("hud-length"), len === null ? (sn && live ? "0" : "—") : String(len));

  const sprint = $("hud-sprint");
  let text = "—";
  let state = "";
  if (sn && live) {
    if (s.phase === "countdown") text = "Soon";
    else if (!sn.alive) text = "—";
    else if (sn.sprint) [text, state] = ["On", "on"];
    else if (lengthOf(sn) < SPRINT_MIN_LEN) [text, state] = [`Need ${SPRINT_MIN_LEN}`, "short"];
    else [text, state] = [coarse.matches ? "Ready" : "Hold Space", "ready"];
  }
  setText(sprint, text);
  sprint.dataset.state = state;
  sprint.title =
    state === "short"
      ? `A snake shorter than ${SPRINT_MIN_LEN} can't sprint. Eat to grow.`
      : "Sprinting doubles your speed and sheds length.";
  setText($("hud-round"), s.round ? `${s.round}/${s.settings.rounds}` : "—");
  renderClock(s);
}

/** Every snake: its colour, name, length and points, longest first, and what it's up to. */
function renderBoard(s: GameState): void {
  const sim = app.sim;
  const scores = new Map(s.players.map((p) => [p.id, p.score]));
  let rows: string[];
  if (sim && s.phase !== "lobby") {
    const order = sim.snakes
      .map((sn, i) => ({ sn, i, len: lengthOf(sn), score: scores.get(sn.id) ?? 0 }))
      .sort((a, b) => b.len - a.len || b.score - a.score || a.i - b.i);
    rows = order.map(({ sn, i, len, score }) => {
      const p = info(sn.id);
      const you = i === app.view?.me;
      const tags = snakeTags(sn, sim)
        .map(([c, t]) => `<span class="st st-${c}">${t}</span>`)
        .join("");
      const tag = you ? `<span class="tag tag-you">you</span>` : p.cpu ? `<span class="tag">CPU</span>` : "";
      const cls = [you ? "you" : "", sn.alive ? "" : "out"].join(" ");
      return `<li class="${cls}">
        <span class="chip" style="background:${p.color}"></span>
        <span class="bname"><span class="nm">${esc(p.name)}</span>${tag}</span>
        <b class="blen" title="Length">${len}</b>
        <span class="bpts" title="Points">${score}<small>pt</small></span>
        <span class="btags">${tags}</span>
      </li>`;
    });
  } else {
    rows = s.players
      .filter((p) => !p.spectator)
      .sort(rankPlayers)
      .map(
        (p) => `<li class="${p.id === shell.me ? "you" : ""}">
        <span class="chip" style="background:${p.color}"></span>
        <span class="bname"><span class="nm">${esc(p.name)}</span></span>
        <b class="blen">—</b>
        <span class="bpts">${p.score}<small>pt</small></span>
        <span class="btags"></span>
      </li>`,
      );
  }
  const watching = s.players.filter((p) => p.spectator);
  if (watching.length) rows.push(`<li class="watchers">Watching: ${watching.map((p) => esc(p.name)).join(", ")}</li>`);
  setHtml($("board"), rows.join(""));
}

/** What a snake is up to, as [kind, text] pairs: down, away, safe, ghost, shears, frozen, sprinting. */
function snakeTags(sn: Snake, sim: Sim): [string, string][] {
  if (sn.away) return [["away", "away"]];
  if (!sn.alive) {
    const secs = secsTo(sn.backAt);
    return [["down", secs > 0 ? `down ${secs}s` : "down"]];
  }
  const out: [string, string][] = [];
  if (sim.on(sn.shield)) out.push(["safe", `safe ${secsTo(sn.shield)}s`]);
  if (sim.on(sn.ghost)) out.push(["ghost", `ghost ${secsTo(sn.ghost)}s`]);
  if (sim.on(sn.shears)) out.push(["shears", `shears ${secsTo(sn.shears)}s`]);
  if (sim.on(sn.slow)) out.push(["frozen", `frozen ${secsTo(sn.slow)}s`]);
  if (sn.sprint) out.push(["sprint", "sprint"]);
  return out;
}

/** The d-pad and sprint button (on touch), and why you have none if you're watching. */
function renderControls(s: GameState): void {
  const p = me(s);
  const sn = mySnake();
  const live = isLive(s);
  const has = live && !!sn;
  const play = $("play");
  if (play.classList.contains("controls") !== has) {
    play.classList.toggle("controls", has);
    if (!has) input.release();
    app.stageSize = "";
    layoutStage();
  }
  $("keys-hint").hidden = !has;
  const waiting = $("waiting");
  waiting.hidden = !live || !!sn;
  if (live && !sn) {
    setText(
      waiting,
      p?.spectator
        ? "You're watching this game. You'll get a snake when the host starts the next one."
        : "You're sitting this round out.",
    );
  }
  $("dpad").classList.toggle("off", !sn?.alive);

  const btn = $("sprint");
  let main = "SPRINT";
  let sub = "hold";
  let state = "";
  if (!sn || !live) state = "off";
  else if (s.phase === "countdown") [sub, state] = ["get ready", "off"];
  else if (sn.away) [sub, state] = ["away", "off"];
  else if (!sn.alive) {
    const secs = secsTo(sn.backAt);
    [main, sub, state] = ["DOWN", secs > 0 ? `back in ${secs}s` : "back soon", "off"];
  } else if (lengthOf(sn) < SPRINT_MIN_LEN) [main, sub, state] = ["TOO SHORT", `need ${SPRINT_MIN_LEN} long`, "off"];
  else if (sn.sprint) [sub, state] = ["sprinting", "on"];
  setText($("sprint-main"), main);
  setText($("sprint-sub"), sub);
  btn.dataset.state = state;
  btn.setAttribute("aria-disabled", String(state === "off"));
}

/** The pickups' legend: which is on the plot now and how long it has left, or that they're off. */
function renderLegend(s: GameState): void {
  const sim = app.sim;
  const on = s.settings.pickups;
  const pk = sim && isLive(s) ? sim.pickup : null;
  for (const li of $$("#legend li")) li.classList.toggle("on-plot", li.dataset.kind === pk?.kind);
  $("legend").classList.toggle("off", !on);
  setText($("legend-note"), !on ? "off this match" : pk ? `${PICKUP_NAMES[pk.kind]} out · ${secsTo(pk.until)}s` : "");
}

function flash(html: string, ms: number, cls = ""): void {
  app.flashUntil = performance.now() + ms;
  const el = $("banner");
  delete el.dataset.key;
  el.innerHTML = html;
  el.className = `banner flash ${cls}`;
  el.hidden = false;
}

function renderBanner(s: GameState): void {
  const el = $("banner");
  if (s.phase === "countdown") {
    const secs = Math.max(1, Math.ceil(((s.phaseDeadline ?? 0) - serverNow()) / 1000));
    if (secs !== app.lastCount) {
      app.lastCount = secs;
      sfx.count();
    }
    const p = me(s);
    const sn = mySnake();
    const arena = app.sim ? ` · ${LAYOUTS[app.sim.cfg.layout % LAYOUTS.length].name}` : "";
    const you =
      sn && p
        ? `<span class="you-are">You are <span class="chip" style="background:${p.color}"></span><b style="color:${p.color}">${esc(p.name)}</b></span>`
        : `<span class="you-are">You're watching</span>`;
    const hint = sn ? (coarse.matches ? "Swipe or use the pad to steer" : "Arrows / WASD steer · hold Space to sprint") : "";
    const html = `<span class="small-head">Round ${s.round} of ${s.settings.rounds}${arena}</span><span class="count">${secs}</span>${you}${hint ? `<span class="hint-line">${hint}</span>` : ""}`;
    const key = `count:${html}`;
    if (el.dataset.key !== key) {
      el.dataset.key = key;
      el.innerHTML = html;
      el.className = "banner count-banner";
    }
    el.hidden = false;
    return;
  }
  if (app.flashUntil && s.phase === "playing") return; // a short banner is still up
  app.flashUntil = 0;
  el.hidden = true;
  delete el.dataset.key;
}

// ------------------------------------------------------------------ round over and game over

function renderRoundOver(s: GameState): void {
  const res = s.result;
  const open = s.phase === "roundover" && !!res;
  $("roundover").hidden = !open;
  if (!open || !res) return;
  const name = (id: string) => {
    const p = info(id);
    return `<b style="color:${p.color}">${id === shell.me && s.solo ? "You" : esc(p.name)}</b>`;
  };
  const firsts = res.rows.filter((r) => r.place === 1);
  let title: string;
  if (!firsts.length) title = `Round ${res.round} over`;
  else if (firsts.length > 1) title = `${andList(firsts.map((r) => name(r.id)))} share round ${res.round}`;
  else if (firsts[0].id === shell.me) title = `You win round ${res.round}!`;
  else title = `${name(firsts[0].id)} wins round ${res.round}`;
  setHtml($("roundover-title"), title);
  setHtml(
    $("roundover-rows"),
    res.rows
      .map((r) => {
        const p = info(r.id);
        const total = s.players.find((q) => q.id === r.id)?.score ?? r.points;
        const you = r.id === shell.me;
        return `<tr class="${r.place === 1 ? "winner" : ""} ${you ? "you" : ""}">
          <td>${ord(r.place)}</td>
          <td><span class="pcell"><span class="chip" style="background:${p.color}"></span>${esc(p.name)}${you ? ` <span class="tag tag-you">you</span>` : ""}</span></td>
          <td>${r.length || "down"}</td><td>+${r.points}</td><td>${total}</td></tr>`;
      })
      .join(""),
  );
  const next = s.round >= s.settings.rounds ? "Final results" : `Round ${s.round + 1}`;
  const nextHtml = `${next} in <span data-countdown></span>s`;
  if ($("roundover-next").dataset.key !== nextHtml) {
    $("roundover-next").dataset.key = nextHtml;
    $("roundover-next").innerHTML = nextHtml;
  }
  tickClocks();
}

function renderGameOver(s: GameState): void {
  const open = s.phase === "gameover";
  $("gameover").hidden = !open;
  if (!open) return;
  const ranked = s.players.filter((p) => !p.spectator).sort(rankPlayers);
  const mine = me(s);
  let line = "";
  if (s.solo && mine) {
    const place = ranked.findIndex((p) => rankPlayers(p, mine) === 0) + 1;
    const run = `${s.code}:${s.createdAt}:${ranked.map((p) => `${p.score}/${p.best}`).join(",")}`;
    const pb = personalBest("best", run, mine.best);
    const fresh = pb.fresh && (pb.prev === null || mine.best > pb.prev);
    const best = fresh
      ? pb.prev === null
        ? ` Your longest snake: <span class="best">${mine.best}</span>.`
        : ` Your longest snake: <span class="best">${mine.best}, a new best!</span>`
      : ` Your longest snake: ${mine.best} (your best is ${pb.best}).`;
    line = `You finished <b>${ord(place)}</b> of ${ranked.length}.${best}`;
  } else if (ranked.length) {
    const top = ranked.filter((p) => rankPlayers(p, ranked[0]) === 0);
    const names = top.map((p) => `<b style="color:${p.color}">${esc(p.name)}</b>`);
    line = top.length > 1 ? `${andList(names)} tie for the win.` : `${names[0]} wins the match!`;
  }
  setHtml($("gameover-winner"), line);
  setHtml(
    $("gameover-rows"),
    ranked
      .map((p) => {
        const place = ranked.findIndex((q) => rankPlayers(q, p) === 0) + 1;
        return `<tr class="${place === 1 ? "winner" : ""}">
        <td>${ord(place)}</td>
        <td><span class="pcell"><span class="chip" style="background:${p.color}"></span>${esc(p.name)}${p.id === shell.me ? ` <span class="tag tag-you">you</span>` : p.cpu ? ` <span class="tag">CPU</span>` : ""}</span></td>
        <td>${p.score}</td><td>${p.wins}</td><td>${p.best}</td></tr>`;
      })
      .join(""),
  );
  const back = $<HTMLButtonElement>("gameover-lobby");
  const host = shell.canHost(s);
  back.disabled = !host;
  back.textContent = host ? "Back to lobby" : `Waiting for ${shell.player(s.hostId)?.name ?? "the host"}…`;
}

// ------------------------------------------------------------------ controls

/** Steering and sprinting do something: a round is on and you have a snake in it. */
function active(): boolean {
  return isLive() && !!mySnake();
}

function steer(dir: Dir): void {
  const sn = mySnake();
  if (!sn?.alive) return;
  unlockAudio();
  if (shell.send({ t: "turn", dir })) renderer.hintTurn(dir);
}

function sprint(on: boolean): void {
  if (on && !active()) return;
  shell.send({ t: "sprint", on });
}

const input = wireInput(
  { active, steer, sprint },
  { screen: $("screen-game"), stage: $("stage"), pad: $("dpad"), sprint: $("sprint") },
);

// ------------------------------------------------------------------ layout

/**
 * Size the arena to the space there is, keeping its shape: as wide as its column, and no taller
 * than what's left of the window below what's above it and the controls under it.
 */
function layoutStage(): void {
  if (shell.screen !== "game") return;
  const box = $("stage-box");
  const stage = $("stage");
  const cfg = app.sim?.cfg ?? { w: 36, h: 24 };
  const aspect = cfg.w / cfg.h;
  const boxRect = box.getBoundingClientRect();
  const top = boxRect.top + window.scrollY;
  let below = 14;
  const dpad = $("dpad");
  if (dpad.offsetParent && dpad.getBoundingClientRect().top >= boxRect.bottom - 1) below += dpad.offsetHeight + 10;
  const hint = $("keys-hint");
  if (hint.offsetParent) below += hint.offsetHeight + 10;
  // The stage's border (2px each side) is outside the size given to it.
  const availW = box.clientWidth - 4;
  const availH = Math.max(150, window.innerHeight - top - below - 4);
  const w = Math.floor(Math.min(availW, availH * aspect));
  const h = Math.floor(w / aspect);
  const size = `${w}x${h}`;
  if (size === app.stageSize || w <= 0) return;
  app.stageSize = size;
  stage.style.width = `${w}px`;
  stage.style.height = `${h}px`;
  renderer.resize();
}

// ------------------------------------------------------------------ wiring

function wire(): void {
  const relayout = () => {
    app.stageSize = "";
    layoutStage();
  };
  window.addEventListener("resize", relayout);
  window.addEventListener("orientationchange", relayout);
  coarse.addEventListener("change", () => {
    relayout();
    render();
  });
  const ro = new ResizeObserver(() => layoutStage());
  for (const id of ["stage-box", "hud", "board"]) ro.observe($(id));
  setInterval(tickClocks, 100);
}

wire();
shell.start();
requestAnimationFrame(frame);

if (import.meta.env.DEV) Object.assign(window, { __ts: { app, shell, renderer } });
