/**
 * Everything on the game screen that isn't the canvas: the level chip, the clock and the times to
 * beat, who's home, the run banner (and why a level started again), who's away, the watching
 * notice, the solo chip, the buttons, the level list (also used in the lobby), the cleared card and
 * the results. All of it renders from the room's `GameState` and a few numbers main.ts passes in
 * (`HudInput`), and changes the DOM only where something changed (the kit's `setHtml`/`setText`),
 * so it can run on a timer many times a second.
 *
 * The run banner and the cleared card's star reveal keep their own little clocks here
 * (performance.now), since they're about when this screen first saw a run or a clear.
 */

import { $, esc, setHtml, setText } from "@warrick/kit/client/dom";
import { AWAY_MS, CLEARED_MS, PLAYER_COLORS, secs, ticksToMs } from "../shared/constants";
import { LEVELS } from "../shared/levels";
import { bestKey, type Best, type GameState, type PlayerState } from "../shared/protocol";
import type { SoloMode } from "../shared/solo";
import type { Count } from "../shared/types";
import * as sfx from "./sfx";

/** What the HUD shows, besides the room's state. */
export interface HudInput {
  s: GameState;
  /** This screen's player id. */
  me: string;
  /** This screen may do the host's things (`shell.canHost`). */
  host: boolean;
  /** The room's clock now (`shell.serverNow()`). */
  now: number;
  /** Play ticks of the run on now (`playTicks(world)`), or null before its world is here. */
  ticks: number | null;
  /** Who is inside the exit, by slot. */
  home: readonly boolean[];
  /** Touch controls are showing (the key hint hides). */
  touch: boolean;
  /** Solo: the character(s) being moved; null in a game for several. */
  solo: SoloMode | null;
}

/** What the HUD's buttons do. */
export interface HudActions {
  ping(): void;
  restart(): void;
  /** Play level `i` (the host). */
  pick(i: number): void;
  /** On to the next level now (the host, on the cleared card). */
  next(): void;
}

/** How long the run banner stays up: longer when it has to say why the level started again. */
const BANNER_MS = 3200;
const BANNER_WHY_MS = 5500;
/** A second tap on Restart within this long starts the level again. */
const RESTART_CONFIRM_MS = 3000;

const hud = {
  actions: null as HudActions | null,
  /** The last input rendered, so the level list can render when it opens. */
  last: null as HudInput | null,
  /** The lobby's last state, for the level list opened from the lobby. */
  lobby: null as { s: GameState; me: string; host: boolean } | null,
  bannerRun: -1,
  bannerAt: 0,
  /** The clear whose stars are showing (run:level), and when this screen first saw it. */
  clearKey: "",
  clearAt: 0,
  starTimers: [] as number[],
  restartArmed: 0,
  restartTimer: 0,
};

// ------------------------------------------------------------------ small helpers

/** A play time as m:ss.t (tenths), from ticks. */
export function formatTime(ticks: number): string {
  const ms = Math.max(0, ticksToMs(ticks));
  const tenths = Math.floor(ms / 100);
  const s = Math.floor(tenths / 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}.${tenths % 10}`;
}

/** A star time from a level's table (whole seconds) as m:ss. */
function formatSecs(sec: number): string {
  return `${Math.floor(sec / 60)}:${String(Math.round(sec) % 60).padStart(2, "0")}`;
}

/** "Level 4" for an index into LEVELS. */
export const levelNo = (i: number): string => `Level ${i + 1}`;

/** The player whose id this is. */
const playerOf = (s: GameState, id: string | undefined): PlayerState | undefined => s.players.find((p) => p.id === id);

/** The host's name (or "the host", if they've gone). */
export function hostName(s: GameState): string {
  return playerOf(s, s.hostId)?.name ?? "the host";
}

/** The players in the game (not watching). */
const playing = (s: GameState): PlayerState[] => s.players.filter((p) => !p.spectator);

/**
 * One character as the screen shows it: its slot, whose it is, its name tag and colour, and
 * whether it's yours. (The view's `Cast` is the same without `id`.)
 */
export interface CastMember {
  slot: number;
  id: string;
  name: string;
  color: string;
  mine: boolean;
}

/**
 * The run's characters by slot: names and colours. On your own, the second character takes the
 * next colour along from yours, so the two can be told apart.
 */
export function castOf(s: GameState, me: string): CastMember[] {
  return s.seats.map((id, slot) => {
    const p = playerOf(s, id);
    const name = p?.name ?? "Someone";
    let color = p?.color ?? PLAYER_COLORS[slot % PLAYER_COLORS.length];
    if (s.solo && slot === 1) {
      const at = PLAYER_COLORS.indexOf(color as (typeof PLAYER_COLORS)[number]);
      color = PLAYER_COLORS[(at + 1 + PLAYER_COLORS.length) % PLAYER_COLORS.length];
    }
    return { slot, id, name: s.solo ? `${name} ${slot + 1}` : name, color, mine: id === me };
  });
}

/** This screen's slots in the run (none when watching; two on your own). */
export function mySlots(s: GameState, me: string): number[] {
  return s.seats.flatMap((id, slot) => (id === me ? [slot] : []));
}

/** For how many the level is now: "for 3", or "on your own". */
const forWhom = (s: GameState): string => (s.solo ? "on your own" : `for ${s.count}`);

/** Why the run on now started, in plain words, or "" when there's nothing to tell. */
export function whyText(s: GameState): string {
  const w = s.why;
  if (!w) return "";
  const who = esc(w.name);
  switch (w.kind) {
    case "joined":
      return `${who} joined: starting again ${forWhom(s)}`;
    case "left":
      return `${who} left: starting again ${forWhom(s)}`;
    case "away":
      return `${who} dropped out: starting again without them`;
    case "back":
      return `${who} is back: starting again ${forWhom(s)}`;
    case "deploy":
      return "The game was updated: starting this level again";
    // On your own it was you, so there's nothing to tell.
    case "restart":
      return s.solo ? "" : `${who} started the level again`;
    case "picked":
      return s.solo ? "" : `${who} picked this level`;
  }
}

/** The best times are kept for this many characters, or solo. */
function bestFor(s: GameState): { count: Count; solo: boolean } {
  if (s.phase !== "lobby") return { count: s.count, solo: s.solo };
  const n = playing(s).length;
  return { count: Math.min(4, Math.max(2, n)) as Count, solo: n <= 1 };
}

function bestOf(s: GameState, i: number): Best | undefined {
  const { count, solo } = bestFor(s);
  const def = LEVELS[i];
  return def ? s.best[bestKey(def.id, count, solo)] : undefined;
}

/** Three stars, `n` of them lit. */
function starsHtml(n: number, cls = ""): string {
  return `<span class="mini-stars ${cls}" aria-label="${n} of 3 stars">${[1, 2, 3].map((i) => `<i class="${i <= n ? "on" : ""}">★</i>`).join("")}</span>`;
}

function show(id: string, on: boolean): HTMLElement {
  const el = $(id);
  if (el.hidden === on) el.hidden = !on;
  return el;
}

// ------------------------------------------------------------------ wiring

/** Wire the game screen's buttons and the level list to `actions`. Call once. */
export function wireHud(actions: HudActions): void {
  hud.actions = actions;
  $("btn-ping").addEventListener("click", () => actions.ping());
  $("btn-restart").addEventListener("click", () => restartTap());
  $("btn-levels").addEventListener("click", () => openLevels());
  $("cleared-levels").addEventListener("click", () => openLevels());
  $("results-levels").addEventListener("click", () => openLevels());
  $("cleared-go").addEventListener("click", () => actions.next());
  $("cleared-again").addEventListener("click", () => {
    const s = hud.last?.s;
    if (s?.cleared) actions.pick(s.cleared.level);
  });
  $("results-again").addEventListener("click", () => actions.pick(0));
  $("levels-close").addEventListener("click", () => closeLevels());
  $("levels").addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeLevels();
    const card = (e.target as HTMLElement).closest<HTMLElement>("[data-pick]");
    if (card && !card.hasAttribute("disabled")) {
      actions.pick(Number(card.dataset.pick));
      closeLevels();
    }
  });
  // The lobby's "Choose level" button is drawn afresh with the lobby, so it's caught here.
  document.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("#lobby-pick")) openLevels();
  });
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && levelsOpen()) closeLevels();
  });
}

/** Restart: the first tap asks, a second within 3 s does it. */
function restartTap(): void {
  const b = $("btn-restart");
  if (performance.now() - hud.restartArmed < RESTART_CONFIRM_MS) {
    hud.restartArmed = 0;
    clearTimeout(hud.restartTimer);
    paintRestart();
    hud.actions?.restart();
    return;
  }
  hud.restartArmed = performance.now();
  paintRestart();
  clearTimeout(hud.restartTimer);
  hud.restartTimer = window.setTimeout(() => {
    hud.restartArmed = 0;
    paintRestart();
  }, RESTART_CONFIRM_MS);
  b.blur();
}

function paintRestart(): void {
  const b = $("btn-restart");
  const armed = hud.restartArmed > 0;
  b.classList.toggle("armed", armed);
  setHtml(b, armed ? "Tap again to restart" : `Restart<span class="wide"> level</span>`);
}

// ------------------------------------------------------------------ the HUD

/** Render the whole game screen's HUD. Cheap when nothing changed: call it on every state and on a timer. */
export function renderHud(h: HudInput): void {
  hud.last = h;
  const { s } = h;
  const inLevel = s.phase === "playing" || s.phase === "cleared";
  const def = LEVELS[s.level];

  // The level: number, name and idea.
  setText($("lv-no"), def ? String(s.level + 1) : "");
  setText($("lv-name"), def?.name ?? "");
  setText($("lv-idea"), def?.idea ?? "");
  show("level-chip", inLevel && !!def);

  renderClock(h);
  renderHome(h);
  renderBanner(h);
  renderAway(h);
  renderNotice(h);
  renderSolo(h);

  const mine = mySlots(s, h.me).length > 0;
  show("btn-ping", s.phase === "playing" && mine && !h.touch);
  const restart = $<HTMLButtonElement>("btn-restart");
  restart.disabled = !(s.phase === "playing" && mine);
  restart.title = restart.disabled
    ? mine
      ? "There's no level on to restart"
      : "Only the players can restart the level"
    : "Start this level again (tap twice)";
  const pad = h.touch && mine && s.phase === "playing";
  show("touch", pad).classList.toggle("solo", !!h.solo);
  // Notices keep clear of the touch controls while they show.
  $("stage").classList.toggle("pad-on", pad);
  show("keys-hint", !h.touch && mine && s.phase === "playing");
  show("keys-solo", !!h.solo);

  renderCleared(h);
  renderResults(h);
  if (levelsOpen()) renderLevels();
}

function renderClock(h: HudInput): void {
  const { s } = h;
  const def = LEVELS[s.level];
  const on = s.phase === "playing" && !!def && h.ticks !== null;
  show("clock-chip", on);
  if (!on || !def) return;
  const ticks = h.ticks ?? 0;
  const [three, two] = def.stars[s.count];
  const tier = ticks <= secs(three) ? 3 : ticks <= secs(two) ? 2 : 1;
  const clock = $("clock");
  setText(clock, formatTime(ticks));
  clock.dataset.tier = String(tier);
  setHtml(
    $("targets"),
    `<span class="target ${tier < 3 ? "gone" : ""}" title="Three stars: home by ${formatSecs(three)}"><i>★★★</i>${formatSecs(three)}</span>` +
      `<span class="target ${tier < 2 ? "gone" : ""}" title="Two stars: home by ${formatSecs(two)}"><i>★★</i>${formatSecs(two)}</span>`,
  );
}

function renderHome(h: HudInput): void {
  const { s } = h;
  const on = s.phase === "playing" && s.seats.length > 0;
  show("home-chip", on);
  if (!on) return;
  const cast = castOf(s, h.me);
  const n = cast.filter((_, slot) => h.home[slot]).length;
  setText($("home-label"), `Home ${n}/${cast.length}`);
  setHtml(
    $("home-pips"),
    cast
      .map(
        (c, slot) =>
          `<i class="${h.home[slot] ? "on" : ""}" style="--c:${c.color}" title="${esc(c.name)}: ${h.home[slot] ? "at the exit" : "not there yet"}"></i>`,
      )
      .join(""),
  );
}

/**
 * At the start of every run: the level's name and idea, and why it started. The big card is up
 * only during the intro, while nobody can move; once play starts (or for someone arriving later)
 * only the why stays, as a slim line under the HUD, so the card never sits over the characters.
 */
function renderBanner(h: HudInput): void {
  const { s } = h;
  const now = performance.now();
  if (s.phase === "playing" && s.run !== hud.bannerRun) {
    hud.bannerRun = s.run;
    hud.bannerAt = now;
  }
  const why = whyText(s);
  const def = LEVELS[s.level];
  const started = h.ticks !== null && h.ticks > 0;
  const on = s.phase === "playing" && !!def && now - hud.bannerAt < (why ? BANNER_WHY_MS : BANNER_MS) && (!started || !!why);
  const el = show("banner", on);
  if (!on || !def) return;
  el.classList.toggle("slim", started);
  setHtml($("banner-why"), why);
  setText($("banner-big"), `${levelNo(s.level)} · ${def.name}`);
  setText($("banner-small"), def.idea);
  el.classList.toggle("has-why", !!why);
}

/** Who's dropped out mid-level, and how long until the level starts again without them. */
function renderAway(h: HudInput): void {
  const { s } = h;
  const lines =
    s.phase === "playing"
      ? s.players
          .filter((p) => p.awaySince !== null && s.seats.includes(p.id))
          .map((p) => {
            const left = (p.awaySince ?? 0) + AWAY_MS - h.now;
            const when = left > 500 ? `in ${Math.ceil(left / 1000)}s` : "now";
            return `<li><i style="background:${p.color}"></i><span><b>${esc(p.name)}</b> dropped out. Starting again without them ${when}.</span></li>`;
          })
      : [];
  setHtml($("away"), lines.join(""));
}

/** Watching, and why: a spectator, or sat out of this run. */
function renderNotice(h: HudInput): void {
  const { s } = h;
  const me = playerOf(s, h.me);
  let text = "";
  if (me && (s.phase === "playing" || s.phase === "cleared") && mySlots(s, h.me).length === 0) {
    text = me.spectator
      ? "You're watching: four are playing, and four is the most. You'll get a seat when one frees up."
      : s.phase === "cleared"
        ? "You're watching this one. You'll play from the next level."
        : "You're watching: the level started without you while you were away. It starts again with you now you're back.";
  }
  const n = show("notice", !!text);
  setText(n, text);
}

function renderSolo(h: HudInput): void {
  const { s } = h;
  const on = !!h.solo && s.phase === "playing";
  const el = show("solo-chip", on);
  if (!on) return;
  const cast = castOf(s, h.me);
  const chip = (slot: number, label: string, active: boolean) =>
    `<span class="solo-who ${active ? "on" : ""}"><i style="background:${cast[slot]?.color ?? "#fff"}"></i>${label}</span>`;
  const mode = h.solo;
  const keys = h.touch ? "" : `<span class="solo-keys"><kbd>Q</kbd> swap · <kbd>T</kbd> both</span>`;
  setHtml(
    el,
    `<span class="solo-label">Moving</span>${chip(0, "1", mode === "first" || mode === "both")}${chip(1, "2", mode === "second" || mode === "both")}${keys}`,
  );
}

// ------------------------------------------------------------------ the cleared card

function renderCleared(h: HudInput): void {
  const { s } = h;
  const c = s.cleared;
  const on = s.phase === "cleared" && !!c;
  show("cleared", on);
  if (!on || !c) return;
  const def = LEVELS[c.level];
  const last = c.level >= LEVELS.length - 1;

  // The stars appear one by one, each with its note, the first time this screen sees this clear.
  const key = `${s.run}:${c.level}:${c.ticks}`;
  if (key !== hud.clearKey) {
    hud.clearKey = key;
    hud.clearAt = performance.now();
    for (const t of hud.starTimers) clearTimeout(t);
    hud.starTimers = [];
    for (let i = 1; i <= c.stars; i++) hud.starTimers.push(window.setTimeout(() => sfx.star(i), 350 + i * 420));
    setHtml(
      $("cleared-stars"),
      [1, 2, 3]
        .map((i) => `<i class="star ${i <= c.stars ? "on" : ""}" style="animation-delay:${(350 + i * 420) / 1000}s">★</i>`)
        .join(""),
    );
    $("cleared-stars").setAttribute("aria-label", `${c.stars} of 3 stars`);
  }

  setText($("cleared-kicker"), `${levelNo(c.level)} done!`);
  setText($("cleared-title"), def?.name ?? "");
  setText($("cleared-time"), formatTime(c.ticks));
  const best = $("cleared-best");
  const fresh = c.before === null || c.ticks < c.before;
  best.classList.toggle("new", fresh);
  const who = c.solo ? "on your own" : `for ${c.count}`;
  setText(
    best,
    c.before === null
      ? `New best! The first time ${who}.`
      : fresh
        ? `New best! The old one was ${formatTime(c.before)}.`
        : `Best to beat ${who}: ${formatTime(c.before)}`,
  );

  // The countdown to the next level.
  const left = s.phaseDeadline === null ? 0 : Math.max(0, s.phaseDeadline - h.now);
  $("cleared-fill").style.width = `${Math.min(100, (left / CLEARED_MS) * 100).toFixed(1)}%`;
  const secsLeft = Math.ceil(left / 1000);
  const next = last ? "Results" : levelNo(c.level + 1);
  setText(
    $("cleared-next"),
    h.host
      ? `${next} in ${secsLeft}s.`
      : `${next} in ${secsLeft}s. ${hostName(s)}, the host, can go on sooner or play this one again.`,
  );
  show("cleared-btns", h.host);
  setText($("cleared-go"), last ? "See results" : "Next level");
}

// ------------------------------------------------------------------ the results

function renderResults(h: HudInput): void {
  const { s } = h;
  const on = s.phase === "results";
  show("results", on);
  if (!on) return;
  let total = 0;
  const rows = LEVELS.map((def, i) => {
    const b = bestOf(s, i);
    total += b?.stars ?? 0;
    const cls = i > s.reached ? "locked" : "";
    return `<li class="${cls}"><span class="no">${i + 1}</span><span class="name">${esc(def.name)}</span>${b ? starsHtml(b.stars) : `<span class="mini-stars">—</span>`}<span class="time">${b ? formatTime(b.ticks) : "—"}</span></li>`;
  });
  setHtml($("results-rows"), rows.join(""));
  const { count, solo } = bestFor(s);
  setHtml(
    $("results-line"),
    `<b>${total}</b> of ${LEVELS.length * 3} stars ${solo ? "on your own" : `for ${count}`}. ${total >= LEVELS.length * 3 ? "Every last one!" : "Any level can be played again for more."}`,
  );
  show("results-again", h.host);
  show("results-lobby", h.host);
  show("results-levels", h.host);
  setText($("results-wait"), h.host ? "" : `${hostName(s)}, the host, picks what's next.`);
}

// ------------------------------------------------------------------ the level list

export function levelsOpen(): boolean {
  return !$("levels").hidden;
}

/** Open the level list (in the game, or in the lobby after `renderLobbyLevel`). */
export function openLevels(): void {
  show("levels", true);
  renderLevels();
  // The chosen level's card takes the focus, or the close button.
  const focus = $("level-grid").querySelector<HTMLElement>(".lvcard.current[data-pick]") ?? $("levels-close");
  focus.focus({ preventScroll: true });
}

export function closeLevels(): void {
  show("levels", false);
  const active = document.activeElement;
  if (active instanceof HTMLElement && $("levels").contains(active)) active.blur();
}

function renderLevels(): void {
  const src = hud.last ?? hud.lobby;
  if (!src) return;
  const { s, host } = src;
  const { count, solo } = bestFor(s);
  const lobby = s.phase === "lobby";
  setHtml(
    $("levels-sub"),
    `Best times ${solo ? "on your own" : `for ${count}`}. ` +
      (host ? "Tap a level to play it." : `Only <b>${esc(hostName(s))}</b>, the host, picks the level.`),
  );
  const cards = LEVELS.map((def, i) => {
    const locked = i > s.reached;
    const current = i === s.level;
    const b = bestOf(s, i);
    const tag = current
      ? `<span class="lv-tag">${lobby ? "Chosen" : s.phase === "playing" ? "Playing now" : "Just played"}</span>`
      : "";
    const foot = locked
      ? `<span class="lv-lock">🔒 <span class="lk-long">Clear level ${i} first</span><span class="lk-short">After level ${i}</span></span>`
      : b
        ? `${starsHtml(b.stars)}<span class="lv-best">${formatTime(b.ticks)}</span>`
        : `<span class="lv-none">Not cleared yet</span>`;
    const body = `<span class="lv-num">${i + 1}</span><span class="lv-text"><b>${esc(def.name)}</b><small>${esc(def.idea)}</small></span>${tag}<span class="lv-foot">${foot}</span>`;
    const cls = `lvcard${current ? " current" : ""}${locked ? " locked" : ""}`;
    return host && !locked
      ? `<button class="${cls}" data-pick="${i}" title="Play ${esc(def.name)}">${body}</button>`
      : `<div class="${cls}" ${locked ? `title="Clear level ${i} to unlock"` : ""}>${body}</div>`;
  });
  setHtml($("level-grid"), cards.join(""));
}

// ------------------------------------------------------------------ the lobby's level picker

/**
 * The lobby's level picker, in the panel the kit leaves for settings (Leg Up has none): the
 * chosen level for everyone to see, and for the host a button to choose another. `mount` is the
 * element it renders into (main.ts adds it to the lobby).
 */
export function renderLobbyLevel(mount: HTMLElement, s: GameState, me: string, host: boolean): void {
  hud.lobby = { s, me, host };
  hud.last = null;
  const def = LEVELS[s.level];
  const b = bestOf(s, s.level);
  const best = b ? `${starsHtml(b.stars)} <span class="lv-best">${formatTime(b.ticks)}</span>` : "";
  const unlocked = s.reached + 1;
  setHtml(
    mount,
    `<div class="lobby-level">
      <span class="lv-num">${s.level + 1}</span>
      <span class="lv-text"><b>${esc(def?.name ?? "")}</b><small>${esc(def?.idea ?? "")}</small>${best ? `<span class="lv-foot">${best}</span>` : ""}</span>
    </div>
    <div class="lobby-level-row">
      ${host ? `<button class="btn btn-small" id="lobby-pick" aria-haspopup="dialog">Choose level</button>` : ""}
      <span class="hint">${host ? `${unlocked} of ${LEVELS.length} levels open.` : `${esc(hostName(s))}, the host, picks the level.`}</span>
    </div>`,
  );
  if (levelsOpen()) renderLevels();
}
