/**
 * A dev page for the game screen's HUD (ui.html, at /leg-up/ui.html in dev only: vite.config.ts
 * serves it). It mounts index.html's own game screen over a made-up `GameState`, with no shell
 * and no room, and a little panel flips between every state the HUD shows. The state is in the
 * address, so a screenshot can go straight to one: `/leg-up/ui.html#scene=cleared3&host=1&touch=0&panel=0`.
 */

import { $ } from "@warrick/kit/client/dom";
import pageHtml from "../../index.html?raw";
import { IN_DOWN, IN_GRAB, IN_JUMP, IN_LEFT, IN_RIGHT, IN_UP, PLAYER_COLORS, secs } from "../shared/constants";
import { LEVELS } from "../shared/levels";
import { bestKey, type Best, type GameState, type PlayerState, type Why } from "../shared/protocol";
import type { Count } from "../shared/types";
import { Controls } from "./controls";
import type { SoloMode } from "../shared/solo";
import { closeLevels, levelsOpen, openLevels, renderHud, renderLobbyLevel, wireHud } from "./hud";
import * as sfx from "./sfx";

// ------------------------------------------------------------------ the page

// The game screen and the level list, as index.html has them.
const doc = new DOMParser().parseFromString(pageHtml, "text/html");
for (const id of ["screen-game", "levels"]) document.body.append(document.importNode(doc.getElementById(id)!, true));
$("screen-game").hidden = false;
// The shell would fill these in.
$("mute").textContent = "🔊";
$("game-code-small").textContent = "LEGUP";
$("chat-toggle").addEventListener("click", () => $("chat-dock").classList.toggle("open"));
document.body.insertAdjacentHTML(
  "beforeend",
  `<div class="panel dev-lobby" id="dev-lobby" hidden><div class="panel-head"><h2>Level</h2></div><div id="dev-lobby-level" class="lobby-level-wrap"></div></div>
  <aside id="dev-panel" class="dev-panel"></aside>
  <div class="toast" id="toast" hidden></div>`,
);
const style = document.createElement("style");
style.textContent = `
  .dev-panel { position: fixed; left: 8px; bottom: 8px; z-index: 50; width: 260px; max-height: calc(100dvh - 16px); overflow: auto;
    padding: 10px; border-radius: 12px; background: rgb(0 0 0 / 0.82); color: #fff; font-size: 12px; }
  .dev-panel button { margin: 2px; padding: 3px 7px; border-radius: 6px; border: 1px solid #567; background: #234; color: #fff; font-size: 12px; cursor: pointer; }
  .dev-panel button.on { background: #ffbe4d; color: #222; }
  .dev-panel h3 { margin: 6px 0 2px; font-size: 11px; text-transform: uppercase; opacity: 0.7; }
  .dev-panel .bits { font-family: ui-monospace, monospace; }
  .dev-lobby { position: fixed; inset: 60px auto auto 50%; transform: translateX(-50%); width: min(460px, 94vw); z-index: 10; }
`;
document.head.append(style);

// ------------------------------------------------------------------ made-up states

const ME = "p-me";
const people: PlayerState[] = [
  { id: ME, name: "Alex", color: PLAYER_COLORS[3], cpu: null, connected: true, spectator: false, slot: 0, awaySince: null },
  { id: "p-sam", name: "Sam", color: PLAYER_COLORS[0], cpu: null, connected: true, spectator: false, slot: 1, awaySince: null },
  {
    id: "p-priya",
    name: "Priya",
    color: PLAYER_COLORS[1],
    cpu: null,
    connected: true,
    spectator: false,
    slot: 2,
    awaySince: null,
  },
  { id: "p-jo", name: "Jo", color: PLAYER_COLORS[2], cpu: null, connected: true, spectator: false, slot: 3, awaySince: null },
  { id: "p-kit", name: "Kit", color: PLAYER_COLORS[4], cpu: null, connected: true, spectator: false, slot: -1, awaySince: null },
];

/** Best times for the first `upTo` levels, for `count` (or solo). */
function bests(upTo: number, count: Count, solo: boolean): Record<string, Best> {
  const out: Record<string, Best> = {};
  for (let i = 0; i <= upTo && i < LEVELS.length; i++) {
    const def = LEVELS[i];
    const stars = [3, 2, 3, 1, 2, 3, 3, 2, 1, 3, 2, 3][i];
    const [three, two] = def.stars[count];
    const ticks = stars === 3 ? secs(three) - 40 - i * 7 : stars === 2 ? secs(two) - 30 : secs(two) + 200;
    out[bestKey(def.id, count, solo)] = { ticks, stars, names: ["Alex", "Sam"] };
  }
  return out;
}

let run = 1;

interface Opts {
  scene: string;
  host: boolean;
  touch: boolean;
  panel: boolean;
}

/** The scene's state and the HUD's numbers. */
function sceneOf(o: Opts): { s: GameState; ticks: number | null; home: boolean[]; solo: SoloMode | null; lobby?: boolean } {
  const now = Date.now();
  const count: Count = 3;
  const base: GameState = {
    code: "LEGUP",
    createdAt: now,
    lastActive: now,
    phase: "playing",
    hostId: o.host ? ME : "p-sam",
    settings: {},
    players: people.slice(0, 3).map((p) => ({ ...p })),
    nextPlayerNum: 5,
    level: 3,
    reached: 5,
    best: bests(4, count, false),
    run,
    count,
    solo: false,
    seats: [ME, "p-sam", "p-priya"],
    startAt: now - 8000,
    why: null,
    cleared: null,
    phaseDeadline: null,
  };
  const why = (kind: Why["kind"], name: string, n: Count = count, players = 3): GameState => ({
    ...base,
    why: { kind, name },
    count: n,
    players: people.slice(0, players).map((p) => ({ ...p })),
    seats: people.slice(0, n).map((p) => p.id),
  });
  const cleared = (stars: number, fresh: boolean): GameState => {
    const def = LEVELS[3];
    const [three, two] = def.stars[count];
    const ticks = stars === 3 ? secs(three) - 22 : stars === 2 ? secs(two) - 50 : secs(two) + 140;
    return {
      ...base,
      phase: "cleared",
      cleared: { level: 3, count, solo: false, ticks, stars, before: fresh ? ticks + 95 : ticks - 61 },
      phaseDeadline: now + 6400,
    };
  };
  const play = { ticks: 1234, home: [false, true, false], solo: null };
  switch (o.scene) {
    case "playing":
      return { s: base, ...play };
    case "intro":
      return { s: base, ticks: 0, home: [false, false, false], solo: null };
    case "why-joined":
      return { s: why("joined", "Jo", 4, 4), ticks: 0, home: [false, false, false, false], solo: null };
    case "why-left":
      return { s: why("left", "Priya", 2, 2), ticks: 0, home: [false, false], solo: null };
    case "why-left-solo":
      return { s: { ...why("left", "Sam", 2, 1), solo: true, seats: [ME, ME] }, ticks: 0, home: [false, false], solo: "first" };
    case "why-away":
      return { s: why("away", "Priya", 2, 3), ticks: 0, home: [false, false], solo: null };
    case "why-back":
      return { s: why("back", "Priya"), ticks: 0, home: [false, false, false], solo: null };
    case "why-deploy":
      return { s: why("deploy", ""), ticks: 0, home: [false, false, false], solo: null };
    case "why-restart":
      return { s: why("restart", "Priya"), ticks: 0, home: [false, false, false], solo: null };
    case "why-picked":
      return { s: why("picked", "Sam"), ticks: 0, home: [false, false, false], solo: null };
    case "away": {
      const s = {
        ...base,
        players: base.players.map((p) => (p.id === "p-priya" ? { ...p, connected: false, awaySince: now - 6200 } : p)),
      };
      return { s, ...play, ticks: 2650 };
    }
    case "away2": {
      const s = {
        ...why("joined", "Jo", 4, 4),
        why: null,
        players: people
          .slice(0, 4)
          .map((p) =>
            p.id === "p-priya"
              ? { ...p, connected: false, awaySince: now - 6200 }
              : p.id === "p-jo"
                ? { ...p, connected: false, awaySince: now - 13100 }
                : { ...p },
          ),
      };
      return { s, ...play, home: [true, true, false, false] };
    }
    case "home-all":
      return { s: base, ticks: 3300, home: [true, true, true], solo: null };
    case "cleared1":
      return { s: cleared(1, false), ticks: null, home: [], solo: null };
    case "cleared2":
      return { s: cleared(2, false), ticks: null, home: [], solo: null };
    case "cleared3":
      return { s: cleared(3, true), ticks: null, home: [], solo: null };
    case "cleared-first": {
      const s = cleared(3, true);
      s.cleared!.before = null;
      return { s, ticks: null, home: [], solo: null };
    }
    case "cleared-last": {
      const s = { ...cleared(2, true), level: 11, reached: 11 };
      s.cleared!.level = 11;
      return { s, ticks: null, home: [], solo: null };
    }
    case "results":
      return {
        s: { ...base, phase: "results", level: 0, reached: 11, best: bests(11, count, false) },
        ticks: null,
        home: [],
        solo: null,
      };
    case "spectator": {
      const s = {
        ...why("joined", "Jo", 4, 4),
        why: null,
        players: people.map((p) => ({ ...p, spectator: p.id === ME, slot: p.id === ME ? -1 : p.slot })),
      };
      s.seats = ["p-sam", "p-priya", "p-jo", "p-kit"];
      return { s, ...play, home: [false, true, false, true] };
    }
    case "satout": {
      const s = { ...why("away", "Alex", 2, 3), seats: ["p-sam", "p-priya"] };
      s.players = s.players.map((p) => (p.id === ME ? { ...p, slot: -1 } : p));
      return { s, ...play, home: [false, false] };
    }
    case "solo":
      return {
        s: { ...base, count: 2, solo: true, seats: [ME, ME], players: [{ ...people[0] }], hostId: ME, best: bests(4, 2, true) },
        ticks: 860,
        home: [true, false],
        solo: "first",
      };
    case "solo-both":
      return {
        s: { ...base, count: 2, solo: true, seats: [ME, ME], players: [{ ...people[0] }], hostId: ME, best: bests(4, 2, true) },
        ticks: 860,
        home: [false, false],
        solo: "both",
      };
    case "lobby":
      return { s: { ...base, phase: "lobby", level: 2, startAt: null }, ticks: null, home: [], solo: null, lobby: true };
    case "lobby-solo":
      return {
        s: { ...base, phase: "lobby", level: 0, reached: 0, best: {}, players: [{ ...people[0] }], hostId: ME, startAt: null },
        ticks: null,
        home: [],
        solo: null,
        lobby: true,
      };
    default:
      return { s: base, ...play };
  }
}

// ------------------------------------------------------------------ the controls, live

let soloMode: SoloMode = "first";
const controls = new Controls(
  {
    active: () => !levelsOpen(),
    ping: () => {
      sfx.ping(true);
      log("ping");
    },
    swap: () => {
      soloMode = soloMode === "first" ? "second" : "first";
      log(`swap → ${soloMode}`);
      render();
    },
    both: () => {
      soloMode = soloMode === "both" ? "first" : "both";
      log(`both → ${soloMode}`);
      render();
    },
    solo: () => opts().scene.startsWith("solo"),
    change: () => paintBits(),
  },
  {
    root: $("touch"),
    pad: $("pad"),
    jump: $("t-jump"),
    grab: $("t-grab"),
    ping: $("t-ping"),
    swap: $("t-swap"),
    both: $("t-both"),
  },
);

wireHud({
  ping: () => log("ping"),
  restart: () => {
    sfx.restart();
    log("restart");
  },
  pick: (i) => log(`pick level ${i + 1}`),
  next: () => log("next"),
});

const said: string[] = [];
function log(text: string): void {
  said.unshift(text);
  said.length = Math.min(said.length, 4);
  paintPanel();
}

function paintBits(): void {
  const b = controls.bits();
  const names = [
    [IN_LEFT, "L"],
    [IN_RIGHT, "R"],
    [IN_JUMP, "J"],
    [IN_GRAB, "G"],
    [IN_UP, "U"],
    [IN_DOWN, "D"],
  ] as const;
  const el = document.querySelector(".dev-panel .bits");
  if (el) el.textContent = `bits ${names.map(([bit, n]) => (b & bit ? n : "·")).join("")}`;
}

// ------------------------------------------------------------------ the panel and the address

function opts(): Opts {
  const q = new URLSearchParams(location.hash.slice(1));
  return {
    scene: q.get("scene") ?? "playing",
    host: q.get("host") !== "0",
    touch: q.get("touch") === "1",
    panel: q.get("panel") !== "0",
  };
}

function setOpts(o: Partial<Opts>): void {
  const n = { ...opts(), ...o };
  location.hash = `scene=${n.scene}&host=${n.host ? 1 : 0}&touch=${n.touch ? 1 : 0}&panel=${n.panel ? 1 : 0}`;
}

const SCENES = [
  ["Playing", ["playing", "intro", "home-all", "away", "away2"]],
  ["Why", ["why-joined", "why-left", "why-left-solo", "why-away", "why-back", "why-deploy", "why-restart", "why-picked"]],
  ["Cleared", ["cleared1", "cleared2", "cleared3", "cleared-first", "cleared-last", "results"]],
  ["Watching", ["spectator", "satout"]],
  ["Solo", ["solo", "solo-both"]],
  ["Lobby", ["lobby", "lobby-solo"]],
] as const;

function paintPanel(): void {
  const o = opts();
  const p = $("dev-panel");
  p.hidden = !o.panel;
  p.innerHTML =
    SCENES.map(
      ([head, list]) =>
        `<h3>${head}</h3>${list.map((sc) => `<button data-scene="${sc}" class="${o.scene === sc ? "on" : ""}">${sc}</button>`).join("")}`,
    ).join("") +
    `<h3>Options</h3>
    <button data-host class="${o.host ? "on" : ""}">host</button>
    <button data-touch class="${o.touch ? "on" : ""}">touch</button>
    <button data-levels>level list</button>
    <button data-reached="0">reached 1</button><button data-reached="5">reached 6</button><button data-reached="11">reached 12</button>
    <button data-panel>hide panel (\`)</button>
    <h3>Controls</h3><div class="bits"></div><div>${said.join("<br />")}</div>`;
  paintBits();
}

let reachedOverride: number | null = null;

$("dev-panel").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (!b) return;
  if (b.dataset.scene) {
    setOpts({ scene: b.dataset.scene });
  } else if (b.hasAttribute("data-host")) setOpts({ host: !opts().host });
  else if (b.hasAttribute("data-touch")) setOpts({ touch: !opts().touch });
  else if (b.hasAttribute("data-panel")) setOpts({ panel: false });
  else if (b.dataset.reached) {
    reachedOverride = Number(b.dataset.reached);
    render();
    openLevels();
  } else if (b.hasAttribute("data-levels")) openLevels();
  b.blur();
});
addEventListener("keydown", (e) => {
  if (e.key === "`") setOpts({ panel: !opts().panel });
});
addEventListener("hashchange", () => {
  // Each change is a new run, so the run banner shows again.
  run++;
  soloMode = opts().scene === "solo-both" ? "both" : "first";
  closeLevels();
  render();
});

// ------------------------------------------------------------------ rendering, on a timer

function render(): void {
  const o = opts();
  controls.setTouch(o.touch);
  const sc = sceneOf(o);
  if (reachedOverride !== null) sc.s.reached = reachedOverride;
  if (sc.s.solo && sc.solo) sc.solo = soloMode;
  const lobby = !!sc.lobby;
  $("dev-lobby").hidden = !lobby;
  $("screen-game").hidden = lobby;
  if (lobby) renderLobbyLevel($("dev-lobby-level"), sc.s, ME, o.host);
  else
    renderHud({ s: sc.s, me: ME, host: o.host, now: Date.now(), ticks: sc.ticks, home: sc.home, touch: o.touch, solo: sc.solo });
  $("stage").classList.toggle("touch-on", o.touch);
  paintPanel();
}

/** A stand-in level behind the HUD: a dusk sky, far trees, and a few wooden platforms. */
function drawBackdrop(): void {
  const c = $<HTMLCanvasElement>("view");
  const r = c.getBoundingClientRect();
  c.width = Math.max(1, Math.round(r.width));
  c.height = Math.max(1, Math.round(r.height));
  const g = c.getContext("2d")!;
  const sky = g.createLinearGradient(0, 0, 0, c.height);
  sky.addColorStop(0, "#3d6170");
  sky.addColorStop(0.55, "#e9a35f");
  sky.addColorStop(1, "#f6d08a");
  g.fillStyle = sky;
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#2f4a3e";
  for (let x = -40; x < c.width + 80; x += 90) {
    g.beginPath();
    g.arc(x, c.height * 0.78, 70 + ((x * 7) % 40), Math.PI, 0);
    g.fill();
  }
  g.fillStyle = "#7a4b2a";
  const ground = c.height - 60;
  g.fillRect(0, ground, c.width, 60);
  g.fillRect(c.width * 0.35, ground - 110, 160, 18);
  g.fillRect(c.width * 0.62, ground - 200, 140, 18);
  const chars = [
    [0.3, PLAYER_COLORS[3]],
    [0.46, PLAYER_COLORS[0]],
    [0.68, PLAYER_COLORS[1]],
  ] as const;
  chars.forEach(([fx, col], i) => {
    g.fillStyle = col;
    const y = i === 1 ? ground - 110 : i === 2 ? ground - 200 : ground;
    g.beginPath();
    g.roundRect(c.width * fx, y - 44, 28, 44, 10);
    g.fill();
  });
}

drawBackdrop();
addEventListener("resize", drawBackdrop);
render();
setInterval(render, 100);

(globalThis as { __lu?: unknown }).__lu = { controls, hold: (codes: string[]) => controls.hold(codes) };
