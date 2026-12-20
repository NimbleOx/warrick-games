/**
 * The dev aid's match in this tab (`__lg.demo()`): a real `Match` stepped here, with no room,
 * so the screen can be played against the real rules before (or without) a server. Your orders
 * go straight to the match; the CPU nations (slot 2 on) play with the real CPU minds, and the
 * away player in slot 1 sits still unless something gives it orders (`__lg.match` is the match,
 * for that).
 */

import { NATION_NAMES, NONE, PLAYER_COLORS, TICKS_PER_SEC } from "../shared/constants";
import { MAP_DEFS, getMap } from "../shared/maps";
import type { ClientMsg, GameState } from "../shared/protocol";
import { newBrain, think, type Brain } from "../shared/ai";
import { Match } from "../shared/sim";

/** A room's state for a made-up match: you in slot 0, a second player who's away in slot 1, CPUs for the rest. */
export function demoState(nations: number): GameState {
  const now = Date.now();
  const seats = Array.from({ length: nations }, (_, i) => ({
    slot: i,
    pid: i === 0 ? "me" : i === 1 ? "p2" : null,
    name: i === 0 ? "You" : i === 1 ? "Sam" : NATION_NAMES[i],
    color: PLAYER_COLORS[i],
    cpu: i > 1 ? ("normal" as const) : null,
  }));
  return {
    code: "DEMO1",
    createdAt: now,
    lastActive: now,
    phase: "playing",
    hostId: "me",
    settings: { minutes: 8, nations, cpu: "normal", map: MAP_DEFS[0].id },
    players: [
      { id: "me", name: "You", color: PLAYER_COLORS[0], cpu: null, connected: true, spectator: false, slot: 0, wins: 0 },
      { id: "p2", name: "Sam", color: PLAYER_COLORS[1], cpu: null, connected: false, spectator: false, slot: 1, wins: 0 },
    ],
    nextPlayerNum: 3,
    round: 1,
    seats,
    results: null,
  };
}

export function demoMatch(nations: number, minutes = 8): Match {
  return new Match(getMap(MAP_DEFS[0].id), nations, minutes * 60 * TICKS_PER_SEC, Math.floor(Math.random() * 1e9));
}

/** The demo's CPU minds: one for each nation from slot 2 on (the first two are people). */
export function demoBrains(nations: number): (Brain | null)[] {
  return Array.from({ length: nations }, (_, i) => (i > 1 ? newBrain("normal", i * 7919 + 1) : null));
}

/** Let the CPU nations think, then step the match, as the room does each tick. */
export function demoStep(m: Match, brains: (Brain | null)[]) {
  brains.forEach((b, i) => b && think(m, i, b));
  return m.step();
}

/** Give an order from slot `me` to the match, as the room would. Returns null, or why it was refused. */
export function demoOrder(m: Match, me: number, msg: ClientMsg): string | null {
  switch (msg.t) {
    case "spawn":
      return m.pickSpawn(me, msg.cell);
    case "attack":
      return m.attack(me, msg.to ?? NONE, msg.pct);
    case "boat":
      return m.boat(me, msg.cell, msg.pct);
    case "build":
      return m.build(me, msg.kind, msg.cell);
    case "truce":
      return m.truce(me, msg.to, msg.op);
    default:
      return null;
  }
}

/** The room's results for a finished match in this tab: what the room would send, made here. */
export function demoResults(m: Match, s: GameState): GameState {
  const standings = m.nations.map((n, i) => {
    const seat = s.seats[i];
    return {
      slot: i,
      pid: seat?.pid ?? null,
      name: seat?.name ?? NATION_NAMES[i],
      color: seat?.color ?? PLAYER_COLORS[i],
      cpu: !!seat?.cpu,
      cells: n.cells,
      pop: Math.floor(n.pop),
      peak: m.peaks[i],
      out: n.out,
    };
  });
  standings.sort((a, b) => {
    if (a.slot === m.winner) return -1;
    if (b.slot === m.winner) return 1;
    if (a.out < 0 !== b.out < 0) return a.out < 0 ? -1 : 1;
    if (a.out >= 0) return b.out - a.out;
    return b.cells - a.cells || b.pop - a.pop;
  });
  const winnerId = s.seats[m.winner]?.pid ?? null;
  return {
    ...s,
    phase: "results",
    results: {
      round: s.round,
      land: m.map.landCells,
      ticks: m.n,
      winner: m.winner,
      winnerId,
      reason: m.reason ?? "clock",
      standings,
    },
  };
}
