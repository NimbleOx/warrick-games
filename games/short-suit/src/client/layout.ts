// Where each card of your hand sits, worked out from the width the hand has. Cards overlap left
// to right, each later card on top, so the part of a card you can tap is its visible slice: `step`
// pixels wide (the last card's whole width). When one row would make that slice too thin for a
// finger, the hand splits into two rows (three on very narrow screens), the lower row overlapping
// the bottom of the upper one, and the upper row's cards can be tapped on the strip that shows.

/** The narrowest slice of a card a finger gets (px). */
export const MIN_STEP = 42;
/** Room above the cards for a lifted card (px). */
export const LIFT = 14;

export interface Slot {
  x: number;
  y: number;
  row: number;
}

export interface HandLayout {
  cardW: number;
  cardH: number;
  /** The tappable width of every card but the last in its row (px). */
  step: number;
  /** The tappable height of an upper row's cards, where the next row covers them (px). */
  rowStep: number;
  rows: number;
  /** The whole hand's height, lift room included (px). */
  height: number;
  slots: Slot[];
}

/** Card width for a hand this wide: big enough to read, never so big a row can't fit. */
export function cardWidth(width: number, max = 92): number {
  return Math.max(54, Math.min(max, Math.round(width * 0.19)));
}

/** `maxCard` caps the card width (a short screen wants smaller cards). */
export function handLayout(width: number, n: number, maxCard = 92): HandLayout {
  width = Math.max(240, width);
  let cardW = cardWidth(width, maxCard);
  let rows = 1;
  let per = n;
  let step = 0;
  for (rows = 1; rows <= 3; rows++) {
    // Split hands keep their cards a little smaller, so two rows don't fill the screen.
    if (rows > 1) cardW = Math.min(cardW, 76);
    per = Math.ceil(n / rows);
    step = per > 1 ? Math.min(cardW + 6, (width - cardW) / (per - 1)) : cardW;
    if (step >= MIN_STEP || rows === 3) break;
  }
  const cardH = Math.round(cardW * 1.4);
  rows = Math.max(1, Math.min(rows, Math.ceil(n / Math.max(1, per))));
  step = Math.floor(step * 10) / 10;
  const rowStep = Math.max(MIN_STEP + 4, Math.round(cardH * 0.5));
  const slots: Slot[] = [];
  for (let row = 0, i = 0; row < rows; row++) {
    // Earlier rows take the extra card, so a split hand reads top-left to bottom-right.
    const count = Math.min(per, n - i, Math.ceil((n - i) / (rows - row)));
    const rowWidth = cardW + step * Math.max(0, count - 1);
    const x0 = Math.max(0, (width - rowWidth) / 2);
    for (let k = 0; k < count; k++, i++) slots.push({ x: Math.round(x0 + k * step), y: LIFT + row * rowStep, row });
  }
  const height = n ? LIFT + cardH + (rows - 1) * rowStep + 4 : 0;
  return { cardW, cardH, step, rowStep, rows, height, slots };
}
