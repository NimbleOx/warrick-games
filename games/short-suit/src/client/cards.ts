// Short Suit's cards, drawn as markup: an ivory linen face with a stitched edge, the rank and suit
// big in the top corner (the part that shows when cards overlap), and in the middle a cloth patch
// cut in the suit's shape. Court cards are dressmaker's forms on a swatch of patterned cloth (the
// jack wears a tape measure, the queen a skirt, the king a jacket); the queen of spades is the
// pincushion, stuck full of pins, on black cloth. Backs are navy pinstripe with a sewn-on button.
// Each suit has its own colour: clubs green, diamonds amber, spades ink, hearts red.
import { QUEEN_OF_SPADES, RANK_LABELS, cardName, cardPoints, rankOf, suitOf } from "../shared/rules";

/** The shapes every card uses, once per page: the four suits and the dress form. */
export const SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">
  <symbol id="suit-0" viewBox="0 0 100 100">
    <circle cx="50" cy="29" r="19"/><circle cx="28" cy="58" r="19"/><circle cx="72" cy="58" r="19"/>
    <circle cx="50" cy="52" r="12"/><path d="M46 56 C46 76 40 87 30 94 L70 94 C60 87 54 76 54 56 Z"/>
  </symbol>
  <symbol id="suit-1" viewBox="0 0 100 100">
    <path d="M50 4 Q64 30 86 50 Q64 70 50 96 Q36 70 14 50 Q36 30 50 4 Z"/>
  </symbol>
  <symbol id="suit-2" viewBox="0 0 100 100">
    <path d="M50 5 C63 25 92 39 92 61 C92 75 82 83 70 83 C62 83 56 79 53 73 C54 83 58 90 67 95 L33 95 C42 90 46 83 47 73 C44 79 38 83 30 83 C18 83 8 75 8 61 C8 39 37 25 50 5 Z"/>
  </symbol>
  <symbol id="suit-3" viewBox="0 0 100 100">
    <path d="M50 92 C20 70 5 52 5 33 C5 18 16 8 30 8 C40 8 46 14 50 22 C54 14 60 8 70 8 C84 8 95 18 95 33 C95 52 80 70 50 92 Z"/>
  </symbol>
  <symbol id="form" viewBox="0 0 40 60">
    <circle cx="20" cy="4.5" r="2.6"/>
    <rect x="18.2" y="6.5" width="3.6" height="4.5"/>
    <path d="M12 10.5 C8.5 12 8 16.5 9.5 20.5 C11 24.5 8.5 28 8.5 32.5 C8.5 38 11.5 41.5 14 42.5 L26 42.5 C28.5 41.5 31.5 38 31.5 32.5 C31.5 28 29 24.5 30.5 20.5 C32 16.5 31.5 12 28 10.5 Z"/>
    <rect x="19" y="42.5" width="2" height="12"/>
    <path d="M10 59 L20 54 L30 59 Z"/>
  </symbol>
</svg>`;

const sym = (suit: number, cls = "sym") =>
  `<svg class="${cls}" viewBox="0 0 100 100" aria-hidden="true"><use href="#suit-${suit}"/></svg>`;

/** The court card's dress form and what it wears. */
function courtArt(c: number): string {
  const rank = rankOf(c);
  let extra = "";
  if (c === QUEEN_OF_SPADES) {
    // A pincushion: a skirt and a bodice stuck full of pins.
    const pins = [
      [12, 16, 4, 10],
      [28, 15, 36, 9],
      [15, 26, 5, 25],
      [25, 25, 35, 23],
      [20, 19, 20, 11],
      [13, 37, 3, 40],
      [27, 37, 37, 40],
    ]
      .map(([x1, y1, x2, y2]) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><circle cx="${x2}" cy="${y2}" r="2"/>`)
      .join("");
    extra = `<path class="skirt" d="M9.5 31 C6 39 4 44 3 48 L37 48 C36 44 34 39 30.5 31 Z"/><g class="pins">${pins}</g>`;
  } else if (rank === 9) {
    // The jack: a tape measure round the neck.
    extra = `<path class="tm" d="M13 11 C16 18 15 26 13.5 35 M27 11 C24 18 25 26 26.5 35"/>`;
  } else if (rank === 10) {
    extra = `<path class="skirt" d="M9.5 31 C6 39 4 44 3 48 L37 48 C36 44 34 39 30.5 31 Z"/>`;
  } else if (rank === 11) {
    // The king: a jacket's lapels and a row of buttons.
    extra = `<path class="lapel" d="M12 11 L20 26 L28 11"/><circle class="bt" cx="20" cy="30" r="1.6"/><circle class="bt" cx="20" cy="35.5" r="1.6"/>`;
  }
  return `<span class="court"><svg viewBox="0 0 40 60" aria-hidden="true"><use href="#form"/>${extra}</svg></span>`;
}

function art(c: number): string {
  const rank = rankOf(c);
  const suit = suitOf(c);
  if (rank >= 9 && rank <= 11) return courtArt(c);
  const patch = `<svg class="patch" viewBox="0 0 100 100" aria-hidden="true"><use class="cloth" href="#suit-${suit}"/><use class="stitch" href="#suit-${suit}"/></svg>`;
  if (rank === 12) return `<span class="ace">${patch}<span class="sew-btn"></span></span>`;
  return patch;
}

export interface CardOpts {
  /** Extra classes. */
  cls?: string;
  /** Extra attributes (already escaped). */
  attrs?: string;
  /** The element: a button for cards in your hand. */
  tag?: "div" | "button";
}

/** A card face up. */
export function cardHtml(c: number, o: CardOpts = {}): string {
  const suit = suitOf(c);
  const rank = rankOf(c);
  const kind = c === QUEEN_OF_SPADES ? "qs" : rank >= 9 && rank <= 11 ? "courtc" : rank === 12 ? "acec" : "num";
  const tag = o.tag ?? "div";
  const label = cardName(c) + (cardPoints(c) ? `, ${cardPoints(c)} point${cardPoints(c) > 1 ? "s" : ""}` : "");
  const btn = tag === "button" ? ` type="button" tabindex="-1"` : ` role="img"`;
  const badge = c === QUEEN_OF_SPADES ? `<span class="pts">13</span>` : "";
  return `<${tag} class="card s${suit} r${rank} ${kind} ${o.cls ?? ""}" data-card="${c}" aria-label="${label}"${btn} ${o.attrs ?? ""}>
    <span class="ix"><b>${RANK_LABELS[rank]}</b>${sym(suit)}</span>
    <span class="art">${art(c)}</span>${badge}
    <span class="ix ix-b"><b>${RANK_LABELS[rank]}</b>${sym(suit)}</span>
  </${tag}>`;
}

/** A card face down. */
export function backHtml(cls = ""): string {
  return `<div class="card back ${cls}" aria-hidden="true"><span class="sew-btn"></span></div>`;
}

/** A card small and inline in text: "Q" and the suit, in the suit's colour. */
export function miniCard(c: number): string {
  return `<span class="mini s${suitOf(c)}" title="${cardName(c)}"><b>${RANK_LABELS[rankOf(c)]}</b>${sym(suitOf(c))}</span>`;
}
