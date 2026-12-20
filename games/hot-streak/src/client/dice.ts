// Hot Streak's dice: ivory with bold, square-cornered pips, as inline SVG so they stay sharp at
// any size and take their colours from CSS. The canvas version is for the home card.

const PIPS: Record<number, [number, number][]> = {
  1: [[50, 50]],
  2: [
    [29, 29],
    [71, 71],
  ],
  3: [
    [27, 27],
    [50, 50],
    [73, 73],
  ],
  4: [
    [29, 29],
    [71, 29],
    [29, 71],
    [71, 71],
  ],
  5: [
    [27, 27],
    [73, 27],
    [50, 50],
    [27, 73],
    [73, 73],
  ],
  6: [
    [29, 25],
    [71, 25],
    [29, 50],
    [71, 50],
    [29, 75],
    [71, 75],
  ],
};

/** One die face, `face` 0 for a blank die still in hand. */
export function dieSvg(face: number, cls = ""): string {
  const s = face === 1 ? 24 : 17;
  const pips = (PIPS[face] ?? [])
    .map(([x, y]) => `<rect class="pip" x="${x - s / 2}" y="${y - s / 2}" width="${s}" height="${s}" rx="${s * 0.3}"/>`)
    .join("");
  return `<svg class="die f${face} ${cls}" viewBox="0 0 100 100" aria-hidden="true"><rect class="body" x="4" y="4" width="92" height="92" rx="18"/><rect class="shine" x="10" y="9" width="80" height="30" rx="12"/>${pips}</svg>`;
}

/** Draw a die on a canvas, centred on (x, y), `size` pixels across, turned by `angle`. */
export function drawDie(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  angle: number,
  face: number,
  glow = 0,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const h = size / 2;
  const corner = size * 0.18;
  if (glow > 0) {
    ctx.fillStyle = `rgba(255, 122, 26, ${0.35 * glow})`;
    ctx.beginPath();
    ctx.roundRect(-h - 2, -h - 2, size + 4, size + 4, corner + 2);
    ctx.fill();
  }
  ctx.fillStyle = "#3a2418";
  ctx.beginPath();
  ctx.roundRect(-h + 0.6, -h + 1.6, size, size, corner);
  ctx.fill();
  ctx.fillStyle = "#f7efdf";
  ctx.beginPath();
  ctx.roundRect(-h, -h, size, size, corner);
  ctx.fill();
  // Square pips with soft corners, like the dice on the table.
  ctx.fillStyle = "#1d1512";
  const r = size / 6;
  for (const [px, py] of PIPS[face]) {
    ctx.beginPath();
    ctx.roundRect(-h + (px / 100) * size - r / 2, -h + (py / 100) * size - r / 2, r, r, r * 0.3);
    ctx.fill();
  }
  ctx.restore();
}

/** A small flame, for the heat of the points at risk and a seat's live turn. */
export function flameSvg(cls = ""): string {
  return `<svg class="flame ${cls}" viewBox="0 0 24 32" aria-hidden="true"><path class="outer" d="M12 1c2 6 9 9 9 18a9 9 0 0 1-18 0c0-5 3-7 4-11 1 3 2 4 3 4-1-4 0-8 2-11z"/><path class="inner" d="M12 14c1 3 5 5 5 9a5 5 0 0 1-10 0c0-3 2-4 3-6 0 1 1 2 2 2-1-2 0-4 0-5z"/></svg>`;
}
