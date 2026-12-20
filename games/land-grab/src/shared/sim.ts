// The simulation: everything a match is, stepped one tick at a time. The room's Durable Object
// runs it and is the authority; each tick's `Frame` (what changed) goes to every client, whose
// `MatchView` applies it. A tick does a bounded amount of work: people grow, timers run, boats
// land, then one pass over the grid finds every attack's front and each attack takes some of it.
// The rules' questions (costs, borders, why an order isn't allowed) are in `rules.ts`.

import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { fnv1a, rleDecode, rleEncode } from "./codec";
import {
  CHECKSUM_EVERY,
  MAX_NATIONS,
  MAX_SEND,
  MIN_SEND,
  NONE,
  PICK_SETTLE_TICKS,
  PICK_TICKS,
  TICKS_PER_SEC,
  TUNE,
  WIN_SHARE,
} from "./constants";
import { getMap, SEA, type GameMap } from "./maps";
import {
  BUILDING_KINDS,
  END_REASONS,
  STAGES,
  TRUCE_STATES,
  type Attack,
  type Boat,
  type Building,
  type BuildingKind,
  type EndReason,
  type Ev,
  type Frame,
  type NationView,
  type Snapshot,
  type Stage,
  type Truce,
  type TruceOp,
  type World,
} from "./protocol";
import {
  atPeace,
  attackError,
  boatLanding,
  buildCost,
  buildError,
  cellCost,
  fortCover,
  spawnError,
  truceError,
  truceOf,
} from "./rules";
import { decodeAttacks, decodeBoats, decodeBuildings, decodeTruces } from "./view";

/** An attack's target as an index 0–8: a slot, or MAX_NATIONS for unclaimed land. */
const TARGETS = MAX_NATIONS + 1;
const tIndex = (to: number): number => (to === NONE ? MAX_NATIONS : to);

/** A battle's length when none is given (a match restored from a snapshot taken while picking). */
const DEFAULT_TICKS = 8 * 60 * TICKS_PER_SEC;

export class Match implements World {
  readonly map: GameMap;
  n = 0;
  stage: Stage = "pick";
  pickEnd = PICK_TICKS;
  endTick = 0;
  winner = -1;
  reason: EndReason | null = null;
  readonly owner: Uint8Array;
  nations: NationView[];
  buildings: Building[] = [];
  attacks: Attack[] = [];
  boats: Boat[] = [];
  truces: Truce[] = [];
  /** The most cells each nation has held. */
  readonly peaks: number[];

  private readonly rng: Rng;
  private nextBoat = 1;
  private events: Ev[] = [];
  private dirtyBoats = false;
  private dirtyBuildings = false;
  private dirtyTruces = false;
  private dirtySpawns = false;
  private dirtyStage = false;
  /** Who took each nation's last cell so far (for the knockout's `by`). */
  private readonly lastTaker: number[];
  /** Fort cover, worked out again only when the buildings change. */
  private cover: Uint8Array | null = null;
  /** 1 where a building stands, so taking a cell only looks for one when there is one. */
  private readonly built: Uint8Array;

  // The cells that changed owner this tick.
  private readonly changed: Int32Array;
  private readonly changedMark: Uint8Array;
  private changedN = 0;

  // The attack fronts, rebuilt each tick: (attack, cell) pairs, then the same sorted by attack.
  private readonly frontAtk: Uint8Array;
  private readonly frontCell: Int32Array;
  private readonly sorted: Int32Array;
  private readonly atkIndex = new Int16Array(MAX_NATIONS * TARGETS);
  private readonly atkStart = new Int32Array(MAX_NATIONS * TARGETS + 1);
  private readonly atkCursor = new Int32Array(MAX_NATIONS * TARGETS);

  /**
   * A match on `map` between `nations` nations (slots 0…nations−1), whose battle lasts `ticks`,
   * with its own generator seeded by `seed`. It opens with picking spots.
   */
  constructor(
    map: GameMap,
    nations: number,
    readonly ticks: number,
    seed: number,
  ) {
    this.map = map;
    this.rng = mulberry32(seed);
    const count = Math.max(0, Math.min(MAX_NATIONS, Math.floor(nations)));
    this.owner = new Uint8Array(map.size).fill(NONE);
    this.nations = Array.from({ length: count }, () => ({ spawn: -1, cells: 0, pop: 0, alive: true, out: -1 }));
    this.peaks = new Array<number>(count).fill(0);
    this.lastTaker = new Array<number>(count).fill(NONE);
    this.built = new Uint8Array(map.size);
    this.changed = new Int32Array(map.size);
    this.changedMark = new Uint8Array(map.size);
    this.frontAtk = new Uint8Array(map.size * 4);
    this.frontCell = new Int32Array(map.size * 4);
    this.sorted = new Int32Array(map.size * 4);
  }

  /** A match picked up from a snapshot (a restart), with a fresh generator. */
  static fromSnapshot(snap: Snapshot, seed: number, ticks = DEFAULT_TICKS): Match {
    const map = getMap(snap.map);
    const m = new Match(map, snap.pops.length, snap.stage === "pick" ? ticks : snap.endTick, seed);
    if (!rleDecode(snap.owner, m.owner)) m.owner.fill(NONE);
    m.n = snap.n;
    m.stage = snap.stage;
    m.pickEnd = snap.pickEnd;
    m.endTick = snap.endTick;
    m.winner = snap.winner;
    m.reason = snap.reason;
    for (let c = 0; c < map.size; c++) {
      const o = m.owner[c];
      if (o !== NONE && o < m.nations.length) m.nations[o].cells++;
    }
    m.nations.forEach((nation, i) => {
      nation.spawn = snap.spawns[i] ?? -1;
      nation.pop = snap.pops[i] ?? 0;
      nation.out = snap.outs[i] ?? -1;
      nation.alive = snap.stage === "pick" || nation.cells > 0;
      m.peaks[i] = Math.max(snap.peaks[i] ?? 0, nation.cells);
    });
    m.attacks = decodeAttacks(snap.a);
    m.boats = decodeBoats(snap.bo);
    m.buildings = decodeBuildings(snap.bu);
    m.truces = decodeTruces(snap.tr);
    for (const b of m.boats) m.nextBoat = Math.max(m.nextBoat, b.id + 1);
    for (const b of m.buildings) m.built[b.cell] = 1;
    return m;
  }

  /** The whole match, for a client that just arrived and for the room to save. */
  snapshot(): Snapshot {
    return {
      map: this.map.id,
      n: this.n,
      stage: this.stage,
      pickEnd: this.pickEnd,
      endTick: this.endTick,
      winner: this.winner,
      reason: this.reason,
      owner: rleEncode(this.owner),
      spawns: this.nations.map((x) => x.spawn),
      pops: this.nations.map((x) => Math.floor(x.pop)),
      outs: this.nations.map((x) => x.out),
      peaks: [...this.peaks],
      a: this.flatAttacks(),
      bo: this.flatBoats(),
      bu: this.flatBuildings(),
      tr: this.flatTruces(),
    };
  }

  // ---------------------------------------------------------------- orders

  /** Pick (or move) `slot`'s starting spot. */
  pickSpawn(slot: number, cell: number): string | null {
    const why = spawnError(this, slot, cell);
    if (why) return why;
    this.nations[slot].spawn = cell;
    this.dirtySpawns = true;
    return null;
  }

  /** Send `pct` of `slot`'s people at `to` (a slot, or NONE for unclaimed land). */
  attack(slot: number, to: number, pct: number): string | null {
    const why = attackError(this, slot, to);
    if (why) return why;
    const amount = this.share(slot, pct);
    if (typeof amount === "string") return amount;
    if (amount < 1) return "Not enough people to send";
    this.nations[slot].pop -= amount;
    this.send(slot, to, amount);
    return null;
  }

  /** Send `pct` of `slot`'s people by boat, to land at (or near) `cell`. */
  boat(slot: number, cell: number, pct: number): string | null {
    const landing = boatLanding(this, slot, cell);
    if (typeof landing === "string") return landing;
    const amount = this.share(slot, pct);
    if (typeof amount === "string") return amount;
    if (amount < TUNE.minBoat) return `A boat needs ${TUNE.minBoat} people`;
    this.nations[slot].pop -= amount;
    this.boats.push({
      id: this.nextBoat++,
      from: slot,
      src: landing.src,
      dest: landing.dest,
      troops: amount,
      left: this.n,
      arrive: this.n + landing.ticks,
    });
    this.dirtyBoats = true;
    this.events.push({ k: "sail", from: slot, to: this.owner[landing.dest], dest: landing.dest });
    return null;
  }

  build(slot: number, kind: BuildingKind, cell: number): string | null {
    const why = buildError(this, slot, kind, cell);
    if (why) return why;
    this.nations[slot].pop -= buildCost(this, slot, kind);
    this.buildings.push({ kind, cell, owner: slot });
    this.built[cell] = 1;
    this.dirtyBuildings = true;
    if (kind === "fort") this.cover = null;
    this.events.push({ k: "built", slot, kind, cell });
    return null;
  }

  /** Offer a truce, accept or turn down an offer (or take your own back), or break one. */
  truce(slot: number, to: number, op: TruceOp): string | null {
    const why = truceError(this, slot, to, op);
    if (why) return why;
    const a = Math.min(slot, to);
    const b = Math.max(slot, to);
    let t = truceOf(this, slot, to);
    if (op === "offer" && t?.state === "offer") op = "accept";
    switch (op) {
      case "offer":
        if (!t) this.truces.push((t = { a, b, state: "offer", by: slot, until: 0 }));
        t.state = "offer";
        t.by = slot;
        t.until = this.n + TUNE.offerTicks;
        break;
      case "accept":
        t!.state = "on";
        t!.until = 0;
        this.endWar(slot, to);
        break;
      case "decline":
        // The asker can't ask again for a while, whichever side said no.
        t!.state = "cool";
        t!.until = this.n + TUNE.reofferTicks;
        break;
      case "break":
        t!.state = "ending";
        t!.by = slot;
        t!.until = this.n + TUNE.breakTicks;
        break;
    }
    const ev = { offer: "offer", accept: "on", decline: "declined", break: "breaking" } as const;
    this.events.push({ k: "truce", op: ev[op], a, b, by: slot });
    this.dirtyTruces = true;
    return null;
  }

  /** End the match now, with nobody winning (no players are left in it). */
  abandon(): void {
    if (this.stage !== "over") this.finish(-1, "abandoned");
  }

  // ---------------------------------------------------------------- the tick

  step(): Frame {
    this.n++;
    if (this.stage === "pick") {
      if (this.nations.every((x) => x.spawn >= 0) && this.n + PICK_SETTLE_TICKS < this.pickEnd) {
        this.pickEnd = this.n + PICK_SETTLE_TICKS;
        this.dirtyStage = true;
      }
      if (this.n >= this.pickEnd) this.startBattle();
    } else if (this.stage === "battle") {
      this.grow();
      this.runTruces();
      this.landBoats();
      this.runAttacks();
      this.knockOuts();
      this.checkEnd();
      for (let i = 0; i < this.nations.length; i++)
        if (this.nations[i].cells > this.peaks[i]) this.peaks[i] = this.nations[i].cells;
    }
    return this.frame();
  }

  private startBattle(): void {
    for (let i = 0; i < this.nations.length; i++) if (this.nations[i].spawn < 0) this.autoSpawn(i);
    const { map } = this;
    const r = TUNE.startRadius;
    const reach = Math.floor(r);
    this.nations.forEach((nation, i) => {
      const s = nation.spawn;
      const sx = s % map.w;
      const sy = Math.floor(s / map.w);
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          const x = sx + dx;
          const y = sy + dy;
          if (x < 0 || y < 0 || x >= map.w || y >= map.h || dx * dx + dy * dy > r * r) continue;
          const c = y * map.w + x;
          if (map.terrain[c] !== SEA && map.region[c] === map.region[s] && this.owner[c] === NONE) this.setOwner(c, i);
        }
      }
      nation.pop = TUNE.startPop;
      this.peaks[i] = nation.cells;
    });
    this.stage = "battle";
    this.endTick = this.n + this.ticks;
    this.dirtyStage = true;
  }

  /** A spot for a nation that didn't pick one: far from the others, with room around it. */
  private autoSpawn(slot: number): void {
    const { map } = this;
    const spots = this.nations.filter((x, i) => i !== slot && x.spawn >= 0).map((x) => x.spawn);
    const cap = TUNE.spawnGap * 2;
    let best = -1;
    let bestScore = -Infinity;
    for (let c = 0; c < map.size; c++) {
      if (map.terrain[c] === SEA || map.regionSize[map.region[c]] < TUNE.minSpawnRegion) continue;
      const x = c % map.w;
      const y = Math.floor(c / map.w);
      let near = cap * cap;
      for (const s of spots) {
        const dx = (s % map.w) - x;
        const dy = Math.floor(s / map.w) - y;
        if (dx * dx + dy * dy < near) near = dx * dx + dy * dy;
      }
      const dist = Math.sqrt(near);
      // Room: land cells within three cells, so the spot isn't wedged on a thin cape.
      let room = 0;
      for (let dy = -3; dy <= 3; dy++)
        for (let dx = -3; dx <= 3; dx++) if (dx * dx + dy * dy <= 9 && map.terrain[c + dy * map.w + dx] !== SEA) room++;
      const score = (dist >= TUNE.spawnGap ? 100 : 0) + dist + room / 4 + this.rng() * 2;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    this.nations[slot].spawn = best;
    this.dirtySpawns = true;
  }

  private grow(): void {
    const cities = new Array<number>(this.nations.length).fill(0);
    for (const b of this.buildings) if (b.kind === "city" && b.owner < cities.length) cities[b.owner]++;
    this.nations.forEach((nation, i) => {
      if (!nation.alive) return;
      const cap = TUNE.capBase + TUNE.capPerCell * nation.cells + TUNE.city.cap * cities[i];
      if (nation.pop > cap) {
        nation.pop -= (nation.pop - cap) * TUNE.overCapDecay;
        return;
      }
      const cells = nation.cells + TUNE.city.growCells * cities[i];
      nation.pop += ((TUNE.growBase + TUNE.growPerCell * cells) * (1 - nation.pop / cap)) / TICKS_PER_SEC;
      if (nation.pop > cap) nation.pop = cap;
    });
  }

  private runTruces(): void {
    const keep: Truce[] = [];
    for (const t of this.truces) {
      if (t.state === "offer" && this.n >= t.until) {
        t.state = "cool";
        t.until = this.n + TUNE.reofferTicks;
        this.events.push({ k: "truce", op: "expired", a: t.a, b: t.b, by: t.by });
        this.dirtyTruces = true;
      } else if (t.state === "ending" && this.n >= t.until) {
        this.events.push({ k: "truce", op: "over", a: t.a, b: t.b, by: t.by });
        this.dirtyTruces = true;
        continue;
      } else if (t.state === "cool" && this.n >= t.until) {
        this.dirtyTruces = true;
        continue;
      }
      keep.push(t);
    }
    this.truces = keep;
  }

  private landBoats(): void {
    if (!this.boats.some((b) => b.arrive <= this.n)) return;
    const arrived = this.boats.filter((b) => b.arrive <= this.n);
    this.boats = this.boats.filter((b) => b.arrive > this.n);
    this.dirtyBoats = true;
    for (const b of arrived) {
      const holder = this.owner[b.dest];
      if (holder === b.from || atPeace(this, b.from, holder)) {
        // Its own land, or a truce partner's: the people go home.
        this.nations[b.from].pop += b.troops;
        this.events.push({ k: "landed", from: b.from, to: holder, dest: b.dest, ok: holder === b.from });
        continue;
      }
      const cost = cellCost(this, b.dest, this.fortCover());
      if (b.troops < cost) {
        this.events.push({ k: "landed", from: b.from, to: holder, dest: b.dest, ok: false });
        continue;
      }
      this.take(b.dest, b.from);
      this.events.push({ k: "landed", from: b.from, to: holder, dest: b.dest, ok: true });
      if (b.troops - cost > 0) this.send(b.from, holder, b.troops - cost);
    }
  }

  private runAttacks(): void {
    const { attacks, owner, map, frontAtk, frontCell, sorted, atkIndex, atkStart } = this;
    if (!attacks.length) return;
    atkIndex.fill(-1);
    let targets = 0;
    attacks.forEach((a, i) => {
      atkIndex[a.from * TARGETS + tIndex(a.to)] = i;
      targets |= 1 << tIndex(a.to);
    });

    // One pass over the grid: every (attack, cell) where the cell is the attack's target's and
    // the attacker holds a cell on one of its sides.
    const { terrain, size } = map;
    const w = map.w;
    let count = 0;
    for (let c = 0; c < size; c++) {
      if (terrain[c] === SEA) continue;
      const o = owner[c];
      const t = o === NONE ? MAX_NATIONS : o;
      if (!((targets >> t) & 1)) continue;
      let seen = 0;
      for (let k = 0; k < 4; k++) {
        const nb = k === 0 ? c - w : k === 1 ? c - 1 : k === 2 ? c + 1 : c + w;
        const a = owner[nb];
        if (a === NONE || a === o || (seen >> a) & 1) continue;
        const i = atkIndex[a * TARGETS + t];
        if (i < 0) continue;
        seen |= 1 << a;
        frontAtk[count] = i;
        frontCell[count] = c;
        count++;
      }
    }

    // Group the pairs by attack (a counting sort).
    const n = attacks.length;
    atkStart.fill(0, 0, n + 1);
    for (let q = 0; q < count; q++) atkStart[frontAtk[q] + 1]++;
    for (let i = 0; i < n; i++) atkStart[i + 1] += atkStart[i];
    const cursor = this.atkCursor;
    for (let i = 0; i < n; i++) cursor[i] = atkStart[i];
    for (let q = 0; q < count; q++) sorted[cursor[frontAtk[q]]++] = frontCell[q];

    // Each attack takes what it can of its front, starting from a different attack each tick.
    const cover = this.fortCover();
    const ended = new Array<boolean>(n).fill(false);
    const first = this.n % n;
    for (let j = 0; j < n; j++) {
      const i = (first + j) % n;
      const atk = attacks[i];
      const from = atk.from;
      const target = atk.to;
      const start = atkStart[i];
      const len = atkStart[i + 1] - start;
      if (!len) {
        ended[i] = true;
        continue;
      }
      const speed = target === NONE ? TUNE.neutralSpeed : TUNE.enemySpeed;
      const offset = Math.floor(this.rng() * len);
      let cheapest = Infinity;
      let live = false;
      for (let q = 0; q < len; q++) {
        const c = sorted[start + ((offset + q) % len)];
        if (owner[c] !== target) continue;
        const sides =
          (owner[c - w] === from ? 1 : 0) +
          (owner[c - 1] === from ? 1 : 0) +
          (owner[c + 1] === from ? 1 : 0) +
          (owner[c + w] === from ? 1 : 0);
        if (!sides) continue;
        live = true;
        const cost = cellCost(this, c, cover);
        if (atk.troops >= cost && this.rng() < speed * (0.4 + 0.3 * sides)) {
          atk.troops -= cost;
          this.take(c, from);
        } else if (cost < cheapest) cheapest = cost;
      }
      if (!live || atk.troops < cheapest) ended[i] = true;
    }
    if (ended.some(Boolean)) {
      this.attacks = attacks.filter((atk, i) => {
        if (ended[i]) this.nations[atk.from].pop += atk.troops;
        return !ended[i];
      });
    }
  }

  private knockOuts(): void {
    for (let i = 0; i < this.nations.length; i++) {
      const nation = this.nations[i];
      if (!nation.alive || nation.cells > 0) continue;
      nation.alive = false;
      nation.out = this.n;
      nation.pop = 0;
      this.events.push({ k: "out", slot: i, by: this.lastTaker[i] });
      // Its own attacks are gone; attacks on it go home.
      this.attacks = this.attacks.filter((a) => {
        if (a.to === i) this.nations[a.from].pop += a.troops;
        return a.from !== i && a.to !== i;
      });
      if (this.boats.some((b) => b.from === i)) {
        this.boats = this.boats.filter((b) => b.from !== i);
        this.dirtyBoats = true;
      }
      if (this.truces.some((t) => t.a === i || t.b === i)) {
        this.truces = this.truces.filter((t) => t.a !== i && t.b !== i);
        this.dirtyTruces = true;
      }
    }
  }

  private checkEnd(): void {
    const land = this.map.landCells;
    let alive = 0;
    let last = -1;
    let best = -1;
    for (let i = 0; i < this.nations.length; i++) {
      const x = this.nations[i];
      if (x.cells >= WIN_SHARE * land) return this.finish(i, "domination");
      if (!x.alive) continue;
      alive++;
      last = i;
      if (
        best < 0 ||
        x.cells > this.nations[best].cells ||
        (x.cells === this.nations[best].cells && x.pop > this.nations[best].pop)
      )
        best = i;
    }
    if (alive <= 1) return this.finish(last, "last");
    if (this.n >= this.endTick) this.finish(best, "clock");
  }

  private finish(winner: number, reason: EndReason): void {
    this.stage = "over";
    this.winner = winner;
    this.reason = reason;
    this.dirtyStage = true;
    // Whatever was under way goes home, so the final count of people is everyone's.
    for (const a of this.attacks) this.nations[a.from].pop += a.troops;
    for (const b of this.boats) this.nations[b.from].pop += b.troops;
    this.attacks = [];
    if (this.boats.length) this.dirtyBoats = true;
    this.boats = [];
  }

  // ---------------------------------------------------------------- helpers

  /** `pct` of `slot`'s people, or why that isn't a share. */
  private share(slot: number, pct: number): number | string {
    if (typeof pct !== "number" || !Number.isFinite(pct)) return "Pick how many to send";
    const p = Math.min(MAX_SEND, Math.max(MIN_SEND, pct));
    return this.nations[slot].pop * p;
  }

  /** Add people to `from`'s attack on `to`, after they cancel against `to`'s attack on `from`, one for one. */
  private send(from: number, to: number, amount: number): void {
    if (to !== NONE) {
      const theirs = this.attacks.findIndex((a) => a.from === to && a.to === from);
      if (theirs >= 0) {
        const t = this.attacks[theirs];
        if (t.troops > amount) {
          t.troops -= amount;
          return;
        }
        amount -= t.troops;
        this.attacks.splice(theirs, 1);
        if (amount <= 0) return;
      }
    }
    const mine = this.attacks.find((a) => a.from === from && a.to === to);
    if (mine) {
      mine.troops += amount;
      return;
    }
    this.attacks.push({ from, to, troops: amount });
    if (to !== NONE) this.events.push({ k: "war", from, to });
  }

  /** The people of each side's attacks on the other go home (a truce started). */
  private endWar(a: number, b: number): void {
    this.attacks = this.attacks.filter((x) => {
      const between = (x.from === a && x.to === b) || (x.from === b && x.to === a);
      if (between) this.nations[x.from].pop += x.troops;
      return !between;
    });
  }

  /** `by` takes `cell`: its holder loses its people per cell, and any building on it changes hands. */
  private take(cell: number, by: number): void {
    const was = this.owner[cell];
    if (was !== NONE) {
      const nation = this.nations[was];
      nation.pop = Math.max(0, nation.pop - (nation.pop / nation.cells) * TUNE.defLoss);
      this.lastTaker[was] = by;
    }
    this.setOwner(cell, by);
    if (!this.built[cell]) return;
    for (const b of this.buildings) {
      if (b.cell !== cell || b.owner === by) continue;
      this.events.push({ k: "took", slot: by, from: b.owner, kind: b.kind, cell });
      b.owner = by;
      this.dirtyBuildings = true;
      if (b.kind === "fort") this.cover = null;
    }
  }

  private setOwner(cell: number, to: number): void {
    const was = this.owner[cell];
    if (was === to) return;
    this.owner[cell] = to;
    if (was !== NONE) this.nations[was].cells--;
    if (to !== NONE) this.nations[to].cells++;
    if (!this.changedMark[cell]) {
      this.changedMark[cell] = 1;
      this.changed[this.changedN++] = cell;
    }
  }

  private fortCover(): Uint8Array {
    return (this.cover ??= fortCover(this));
  }

  // ---------------------------------------------------------------- the frame

  private frame(): Frame {
    const f: Frame = { t: "f", n: this.n, p: this.nations.map((x) => Math.floor(x.pop)), a: this.flatAttacks() };
    if (this.changedN) {
      const byOwner = new Map<number, number[]>();
      for (let q = 0; q < this.changedN; q++) {
        const cell = this.changed[q];
        this.changedMark[cell] = 0;
        const o = this.owner[cell];
        let list = byOwner.get(o);
        if (!list) byOwner.set(o, (list = []));
        list.push(cell);
      }
      this.changedN = 0;
      const c: number[] = [];
      for (const [o, cells] of [...byOwner].sort((x, y) => x[0] - y[0])) c.push(o, cells.length, ...cells);
      f.c = c;
    }
    if (this.dirtyBoats) f.bo = this.flatBoats();
    if (this.dirtyBuildings) f.bu = this.flatBuildings();
    if (this.dirtyTruces) f.tr = this.flatTruces();
    if (this.dirtySpawns) f.sp = this.nations.map((x) => x.spawn);
    if (this.dirtyStage) {
      f.st = [
        STAGES.indexOf(this.stage),
        this.pickEnd,
        this.endTick,
        this.winner,
        this.reason ? END_REASONS.indexOf(this.reason) : -1,
      ];
    }
    this.dirtyBoats = this.dirtyBuildings = this.dirtyTruces = this.dirtySpawns = this.dirtyStage = false;
    if (this.events.length) {
      f.e = this.events;
      this.events = [];
    }
    if (this.n % CHECKSUM_EVERY === 0) f.h = fnv1a(this.owner);
    return f;
  }

  private flatAttacks(): number[] {
    const out: number[] = [];
    for (const a of this.attacks) out.push(a.from, a.to, Math.floor(a.troops));
    return out;
  }

  private flatBoats(): number[] {
    const out: number[] = [];
    for (const b of this.boats) out.push(b.id, b.from, b.src, b.dest, Math.floor(b.troops), b.left, b.arrive);
    return out;
  }

  private flatBuildings(): number[] {
    const out: number[] = [];
    for (const b of this.buildings) out.push(BUILDING_KINDS.indexOf(b.kind), b.cell, b.owner);
    return out;
  }

  private flatTruces(): number[] {
    const out: number[] = [];
    for (const t of this.truces) out.push(t.a, t.b, TRUCE_STATES.indexOf(t.state), t.by, t.until);
    return out;
  }
}
