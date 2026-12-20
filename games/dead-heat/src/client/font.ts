/**
 * A tiny 3 × 5 pixel font, drawn pixel by pixel on the low-resolution canvas (so it stays crisp
 * and small next to 10-px runners). Capitals, digits and a little punctuation; anything else is
 * left out.
 */

/** Each glyph: five rows of three pixels, top to bottom ("#" lit). */
const GLYPHS: Record<string, string> = {
  A: ".#. #.# ### #.# #.#",
  B: "##. #.# ##. #.# ##.",
  C: ".## #.. #.. #.. .##",
  D: "##. #.# #.# #.# ##.",
  E: "### #.. ##. #.. ###",
  F: "### #.. ##. #.. #..",
  G: ".## #.. #.# #.# .##",
  H: "#.# #.# ### #.# #.#",
  I: "### .#. .#. .#. ###",
  J: "..# ..# ..# #.# .#.",
  K: "#.# #.# ##. #.# #.#",
  L: "#.. #.. #.. #.. ###",
  M: "#.# ### ### #.# #.#",
  N: "##. #.# #.# #.# #.#",
  O: ".#. #.# #.# #.# .#.",
  P: "##. #.# ##. #.. #..",
  Q: ".#. #.# #.# ##. .##",
  R: "##. #.# ##. #.# #.#",
  S: ".## #.. .#. ..# ##.",
  T: "### .#. .#. .#. .#.",
  U: "#.# #.# #.# #.# ###",
  V: "#.# #.# #.# #.# .#.",
  W: "#.# #.# ### ### #.#",
  X: "#.# #.# .#. #.# #.#",
  Y: "#.# #.# .#. .#. .#.",
  Z: "### ..# .#. #.. ###",
  "0": "### #.# #.# #.# ###",
  "1": ".#. ##. .#. .#. ###",
  "2": "##. ..# .#. #.. ###",
  "3": "##. ..# .#. ..# ##.",
  "4": "#.# #.# ### ..# ..#",
  "5": "### #.. ##. ..# ##.",
  "6": ".## #.. ### #.# ###",
  "7": "### ..# .#. .#. .#.",
  "8": "### #.# ### #.# ###",
  "9": "### #.# ### ..# ##.",
  "-": "... ... ### ... ...",
  ".": "... ... ... ... .#.",
  "!": ".#. .#. .#. ... .#.",
  "?": "##. ..# .#. ... .#.",
};

const BITMAPS: Record<string, boolean[]> = Object.fromEntries(
  Object.entries(GLYPHS).map(([c, g]) => [c, Array.from(g.replace(/ /g, ""), (ch) => ch === "#")]),
);

/** The characters the font has, for making a tag from a name. */
export function fontHas(ch: string): boolean {
  return ch === " " || ch in BITMAPS;
}

/** Width of a text in px (3 per glyph, 1 between). */
export function textWidth(text: string): number {
  return text.length ? text.length * 4 - 1 : 0;
}

/** Draws text with its top-left at (x, y), 5 px tall, in the current fill style. */
export function drawText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number): void {
  for (let i = 0; i < text.length; i++) {
    const g = BITMAPS[text[i]];
    if (!g) continue;
    const gx = x + i * 4;
    for (let k = 0; k < 15; k++) if (g[k]) ctx.fillRect(gx + (k % 3), y + Math.floor(k / 3), 1, 1);
  }
}
