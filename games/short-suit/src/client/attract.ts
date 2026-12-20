// Behind the home card: tricks played out on a cutting mat. Four cards slide in from the four
// sides, sit a moment, and are swept off to whoever took them. Drawn small and scaled up.

const W = 384;
const H = 216;
/** The canvas has this many pixels to each unit drawn, so the cards are smooth at any screen size. */
const SCALE = 4;
const CW = 26;
const CH = 36;
const SUIT_COLORS = ["#2f8a5c", "#d27a1e", "#26304f", "#cf2a4a"];
const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];

const HEART = new Path2D(
  "M50 92 C20 70 5 52 5 33 C5 18 16 8 30 8 C40 8 46 14 50 22 C54 14 60 8 70 8 C84 8 95 18 95 33 C95 52 80 70 50 92 Z",
);
const DIAMOND = new Path2D("M50 4 Q64 30 86 50 Q64 70 50 96 Q36 70 14 50 Q36 30 50 4 Z");
const SPADE = new Path2D(
  "M50 5 C63 25 92 39 92 61 C92 75 82 83 70 83 C62 83 56 79 53 73 C54 83 58 90 67 95 L33 95 C42 90 46 83 47 73 C44 79 38 83 30 83 C18 83 8 75 8 61 C8 39 37 25 50 5 Z",
);
const CLUB = (() => {
  const p = new Path2D();
  for (const [x, y, r] of [
    [50, 29, 19],
    [28, 58, 19],
    [72, 58, 19],
    [50, 52, 12],
  ]) {
    p.moveTo(x + r, y);
    p.arc(x, y, r, 0, Math.PI * 2);
  }
  p.addPath(new Path2D("M46 56 C46 76 40 87 30 94 L70 94 C60 87 54 76 54 56 Z"));
  return p;
})();
const SUITS = [CLUB, DIAMOND, SPADE, HEART];

interface Flying {
  card: number;
  /** Where it comes from, where it rests, and where it's swept to. */
  from: [number, number];
  at: [number, number];
  angle: number;
  /** When it was played (ms). */
  t0: number;
}

const SIDES: [number, number][] = [
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 0],
];

export class Attract {
  private ctx: CanvasRenderingContext2D;
  private trick: Flying[] = [];
  private nextAt = 0;
  private seat = 0;
  private sweepAt = 0;
  private sweepTo: [number, number] = [0, 0];

  constructor(canvas: HTMLCanvasElement) {
    canvas.width = W * SCALE;
    canvas.height = H * SCALE;
    this.ctx = canvas.getContext("2d")!;
    this.ctx.scale(SCALE, SCALE);
  }

  frame(now: number): void {
    if (!this.sweepAt && now > this.nextAt && this.trick.length < 4) {
      const [dx, dy] = SIDES[this.seat];
      const cx = W / 2 + (Math.random() - 0.5) * 140;
      const cy = H / 2 - 6;
      this.trick.push({
        card: Math.floor(Math.random() * 52),
        from: [cx + dx * 240, cy + dy * 160],
        at: [cx + dx * 24 + (Math.random() - 0.5) * 6, cy + dy * 18 + (Math.random() - 0.5) * 6],
        angle: (Math.random() - 0.5) * 0.5,
        t0: now,
      });
      this.seat = (this.seat + 1) % 4;
      this.nextAt = now + 700 + Math.random() * 500;
      if (this.trick.length === 4) {
        this.sweepAt = now + 1800;
        const [sx, sy] = SIDES[Math.floor(Math.random() * 4)];
        this.sweepTo = [sx * 260, sy * 180];
      }
    }
    if (this.sweepAt && now > this.sweepAt + 900) {
      this.trick = [];
      this.sweepAt = 0;
      this.nextAt = now + 600;
    }
    this.draw(now);
  }

  private draw(now: number): void {
    const c = this.ctx;
    // The cutting mat: green, with a chalk grid.
    c.fillStyle = "#173a30";
    c.fillRect(0, 0, W, H);
    c.fillStyle = "rgba(230, 240, 220, 0.07)";
    for (let x = 0; x < W; x += 12) c.fillRect(x, 0, 1, H);
    for (let y = 0; y < H; y += 12) c.fillRect(0, y, W, 1);
    c.fillStyle = "rgba(230, 240, 220, 0.13)";
    for (let x = 0; x < W; x += 60) c.fillRect(x, 0, 1, H);
    for (let y = 0; y < H; y += 60) c.fillRect(0, y, W, 1);
    // A tape measure along the top (the home page's footer sits at the bottom).
    c.fillStyle = "#e8b64a";
    c.fillRect(0, 0, W, 12);
    c.fillStyle = "#3a2a08";
    for (let x = 0; x < W; x += 4) c.fillRect(x, 12 - (x % 20 === 0 ? 6 : 3), 1, x % 20 === 0 ? 6 : 3);

    const sweep = this.sweepAt ? Math.min(1, Math.max(0, (now - this.sweepAt) / 700)) : 0;
    const e = sweep * sweep;
    for (const f of this.trick) {
      const t = Math.min(1, (now - f.t0) / 320);
      const k = 1 - (1 - t) * (1 - t);
      const x = f.from[0] + (f.at[0] - f.from[0]) * k + this.sweepTo[0] * e;
      const y = f.from[1] + (f.at[1] - f.from[1]) * k + this.sweepTo[1] * e;
      this.drawCard(x, y, f.angle * k, f.card, 0.85);
    }
  }

  private drawCard(x: number, y: number, angle: number, card: number, alpha: number): void {
    const c = this.ctx;
    const suit = Math.floor(card / 13);
    c.save();
    c.globalAlpha = alpha;
    c.translate(x, y);
    c.rotate(angle);
    c.fillStyle = "rgba(0,0,0,0.35)";
    c.beginPath();
    c.roundRect(-CW / 2 + 1.5, -CH / 2 + 2, CW, CH, 2.5);
    c.fill();
    c.fillStyle = "#f7f0e0";
    c.beginPath();
    c.roundRect(-CW / 2, -CH / 2, CW, CH, 2.5);
    c.fill();
    c.fillStyle = SUIT_COLORS[suit];
    // A stitched edge.
    for (let i = -CW / 2 + 3; i < CW / 2 - 3; i += 3) {
      c.fillRect(i, -CH / 2 + 2, 2, 1);
      c.fillRect(i, CH / 2 - 3, 2, 1);
    }
    c.font = '700 9px "Cabin", "Gill Sans", system-ui, sans-serif';
    c.textBaseline = "top";
    c.fillText(RANKS[card % 13], -CW / 2 + 3, -CH / 2 + 4);
    c.translate(-6, -3);
    c.scale(0.15, 0.15);
    c.fill(SUITS[suit]);
    c.restore();
  }
}
