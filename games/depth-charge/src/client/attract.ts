// A sonar screen behind the home card: a sweep goes round, and blips light up as it passes them.
// Everything drawn is worked out from the time, so a tab that stops drawing for a while (hidden,
// or asleep) just picks up where the clock says it is.

const W = 480;
const H = 270;
/** The canvas has this many pixels to each unit drawn, so the screen is smooth at any size. */
const SCALE = 3;
/** One turn of the sweep. */
const TURN_MS = 4200;
/** How long a blip glows after the sweep passes it. */
const GLOW_MS = 2600;

interface Blip {
  /** Angle round the centre (radians) and distance out, as a share of the radius. */
  a: number;
  r: number;
  /** The turn it first shows on, and how many it lasts. */
  from: number;
  turns: number;
}

export class Attract {
  private ctx: CanvasRenderingContext2D;
  private blips: Blip[] = [];
  private lastTurn = -1;

  constructor(canvas: HTMLCanvasElement) {
    canvas.width = W * SCALE;
    canvas.height = H * SCALE;
    this.ctx = canvas.getContext("2d")!;
    this.ctx.scale(SCALE, SCALE);
  }

  /** The canvas is a fixed size and scaled by CSS, so there's nothing to do on a resize. */
  resize(): void {}

  frame(now: number): void {
    const turn = Math.floor(now / TURN_MS);
    if (turn !== this.lastTurn) this.newTurn(turn);
    const sweep = ((now % TURN_MS) / TURN_MS) * Math.PI * 2 - Math.PI / 2;
    const ctx = this.ctx;
    const cx = W / 2;
    const cy = H / 2;
    const R = Math.hypot(W, H) / 2;

    ctx.fillStyle = "#041019";
    ctx.fillRect(0, 0, W, H);

    // The grid and the range rings.
    ctx.strokeStyle = "rgb(60 240 160 / 0.07)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = cx % 24; x < W; x += 24) {
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, H);
    }
    for (let y = cy % 24; y < H; y += 24) {
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(W, Math.round(y) + 0.5);
    }
    ctx.stroke();
    ctx.strokeStyle = "rgb(60 240 160 / 0.16)";
    for (let k = 1; k <= 5; k++) {
      ctx.beginPath();
      ctx.arc(cx, cy, k * 52, 0, Math.PI * 2);
      ctx.stroke();
    }

    // The sweep: a bright edge with a fading wedge behind it.
    const TRAIL = 0.9;
    const steps = 24;
    for (let i = 0; i < steps; i++) {
      const a0 = sweep - (TRAIL * (i + 1)) / steps;
      const a1 = sweep - (TRAIL * i) / steps;
      ctx.fillStyle = `rgb(60 240 160 / ${0.16 * (1 - i / steps)})`;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, R, a0, a1);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = "rgb(120 255 190 / 0.7)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(sweep) * R, cy + Math.sin(sweep) * R);
    ctx.stroke();

    // The blips: lit when the sweep passes, then fading.
    for (const b of this.blips) {
      if (turn < b.from || turn >= b.from + b.turns) continue;
      const since = ((((sweep - b.a) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2);
      const age = since * TURN_MS;
      if (turn === b.from && age > ((now % TURN_MS) / TURN_MS) * TURN_MS) continue;
      const glow = Math.max(0, 1 - age / GLOW_MS);
      if (glow <= 0) continue;
      const x = cx + Math.cos(b.a) * b.r * R * 0.8;
      const y = cy + Math.sin(b.a) * b.r * R * 0.8;
      ctx.fillStyle = `rgb(255 190 80 / ${0.25 * glow})`;
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgb(255 210 120 / ${glow})`;
      ctx.beginPath();
      ctx.arc(x, y, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // A dot at the centre: the listener.
    ctx.fillStyle = "rgb(120 255 190 / 0.9)";
    ctx.beginPath();
    ctx.arc(cx, cy, 2.4, 0, Math.PI * 2);
    ctx.fill();
  }

  /** Blips come and go a few at a time, each lasting a few turns of the sweep. */
  private newTurn(turn: number): void {
    this.lastTurn = turn;
    this.blips = this.blips.filter((b) => turn < b.from + b.turns);
    while (this.blips.length < 6) {
      this.blips.push({
        a: Math.random() * Math.PI * 2,
        r: 0.15 + Math.random() * 0.75,
        from: turn,
        turns: 2 + Math.floor(Math.random() * 4),
      });
    }
  }
}
