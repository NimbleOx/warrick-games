/**
 * The HUD over the table: both sides the whole time (names, whose shot is next on a team, their
 * group and their balls still on the table), whose turn it is with the shot clock, what the last
 * shot did, the hint for what to do now, and the results after a rack.
 */

import { $, esc, setHtml, setText } from "@warrick/kit/client/dom";
import type { GameState } from "../shared/protocol";
import { groupFor, remaining } from "../shared/rules";
import { EIGHT, groupOf, type Balls, type Side } from "../shared/types";
import { ballCss } from "./balls";
import { endWords, groupLabel, nameOf, sideName, type Words } from "./words";

function miniBall(id: number, gone = false): string {
  const kind = id === EIGHT ? "eight" : id > 8 ? "stripe" : "";
  return `<i class="mb ${kind}${gone ? " gone" : ""}" style="--c:${ballCss(id)}" title="${id}"></i>`;
}

/**
 * One side's panel. `balls` are the balls as they lie on screen now (they drop as a shot plays
 * out); `up` is whether this side shoots now.
 */
export function sidePanel(s: GameState, side: Side, balls: Balls, me: string, up: boolean): void {
  const el = $(`side-${side}`);
  const ids = s.sides[side];
  const color = s.players.find((p) => p.id === ids[0])?.color ?? "#888";
  el.style.setProperty("--pc", color);
  el.classList.toggle("up", up);
  const next = ids[s.upNext[side] ?? 0];
  const names = ids
    .map((id) => {
      const p = s.players.find((q) => q.id === id);
      const away = p && !p.cpu && !p.connected;
      const cls = `pn${ids.length > 1 && id === next ? " next" : ids.length === 1 ? " next" : ""}${away ? " away" : ""}`;
      const tag = p?.cpu && !/^cpu\b/i.test(p.name) ? " <small>(CPU)</small>" : away ? " <small>(away)</small>" : "";
      return `<span class="${cls}"><i style="background:${p?.color ?? "#888"}"></i>${nameOf(s, id, me)}${tag}</span>`;
    })
    .join("");
  const rack = s.rack;
  let ballsHtml = "";
  let group = "";
  if (rack) {
    const g = groupFor(rack, side);
    group = esc(groupLabel(s, side));
    if (g) {
      // Every ball of the group: those still on the table bright, the potted ones faded.
      const view = { ...rack, balls };
      const left = remaining(view, side);
      const all = [1, 2, 3, 4, 5, 6, 7].map((k) => (g === "solids" ? k : k + 8));
      ballsHtml = all.map((id) => miniBall(id, !left.includes(id))).join("");
      if (!left.length && balls[EIGHT]?.on) {
        ballsHtml = miniBall(EIGHT);
        group = `${esc(groupLabel(s, side))} · <b>on the 8</b>`;
      }
    } else if (!rack.breaking) {
      const open = balls.filter((b, id) => b.on && groupOf(id) !== null).length;
      ballsHtml = `<span class="side-meta">${open} balls left</span>`;
    }
  }
  const wins = ids.reduce((n, id) => n + (s.players.find((p) => p.id === id)?.wins ?? 0), 0);
  const winsText = wins ? ` · ${wins} rack${wins === 1 ? "" : "s"} won` : "";
  setHtml(
    el,
    `<div class="side-names">${names || `<span class="pn">${sideName(s, side, me)}</span>`}</div>` +
      `<div class="side-group">${group}${winsText}</div>` +
      `<div class="side-balls">${ballsHtml}</div>`,
  );
}

/** How long the word on a shot stays up: long enough to read, then the table is clear again. */
const CALLOUT_MS = 4500;
let calloutAt = 0;
let calloutKey = "";

/** What the last shot did. `key` tells one shot's words from the next's (the same words can repeat). */
export function callout(w: Words | null, key = ""): void {
  const el = $("callout");
  const k = w ? key + w.kind + w.big + w.small : "";
  const fresh = k !== calloutKey;
  calloutKey = k;
  if (fresh) calloutAt = performance.now();
  if (!w || performance.now() - calloutAt > CALLOUT_MS) {
    if (!el.hidden) el.hidden = true;
    return;
  }
  if (fresh) {
    el.className = `callout ${w.kind}`;
    setHtml($("callout-big"), w.big);
    setHtml($("callout-small"), w.small);
    // Replay the drop-in for a new message.
    el.hidden = true;
    void el.offsetWidth;
  }
  el.hidden = false;
}

export function hint(html: string, kind = ""): void {
  const el = $("hint");
  el.hidden = !html;
  if (!html) return;
  setHtml(el, html);
  el.className = `hint ${kind}`;
}

/** The results after a rack. */
export function results(s: GameState, me: string, host: boolean, open: boolean): void {
  const el = $("results");
  if (el.hidden === open) el.hidden = !open;
  if (!open) return;
  const w = endWords(s, me);
  const winner = s.rack?.winner ?? null;
  const mySide = s.sides[0].includes(me) ? 0 : s.sides[1].includes(me) ? 1 : null;
  setText(
    $("results-title"),
    winner === null ? "Rack over" : mySide === null ? stripTags(w.big) : mySide === winner ? "You win!" : "You lose",
  );
  setHtml($("results-line"), w.small);
  const rows: string[] = [];
  for (const side of [0, 1] as Side[]) {
    const g = s.rack ? groupFor(s.rack, side) : null;
    for (const id of s.sides[side]) {
      const p = s.players.find((q) => q.id === id);
      if (!p) continue;
      rows.push(
        `<tr class="${id === me ? "me" : ""}${winner === side ? " won" : ""}"><td class="who"><i style="background:${p.color}"></i>${nameOf(s, id, me)}${p.cpu && !/^cpu\b/i.test(p.name) ? " (CPU)" : ""}</td><td>${g ? g[0].toUpperCase() + g.slice(1) : "Side " + (side + 1)}${winner === side ? " ✓" : ""}</td><td>${p.wins}</td></tr>`,
      );
    }
  }
  setHtml($("results-rows"), rows.join(""));
  $("results-again").hidden = !host;
  $("results-lobby").hidden = !host;
  const hostName = s.players.find((p) => p.id === s.hostId)?.name ?? "the host";
  setText($("results-wait"), host ? "" : `Waiting for ${hostName} to rack them up again…`);
}

function stripTags(html: string): string {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d.textContent ?? "";
}
