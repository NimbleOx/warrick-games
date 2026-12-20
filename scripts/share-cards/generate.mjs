// The sharing cards: the 1200 × 630 pictures that chat apps and social sites show for a link
// (og:image). One for the hub, at hub/public/og.png, and one per game, at games/<slug>/public/og.png
// (served at /<slug>/og.png). Each game's name, blurb and icon come from its card on the hub page,
// and its logo colours from its stylesheet, so a new game gets its card by running this again:
//
//   npm run share-cards
//
// Studio cards (<div class="studio-card"> on the hub) get their own layout, led by the card's
// picture (hub/public/studio/<slug>.svg, .png or .jpg) and set in Nunito, Studio's face. Tabletop
// cards (the games in the hub's Tabletop section) get a games table: felt in the game's own colour
// in its rail, the icon on a card dealt onto it, and the kit's Tabletop faces, Fraunces and Cabin.
//
// Text is set in the site's own fonts (in fonts/, with their licences), drawn by resvg. Nunito's,
// Fraunces's and Cabin's files are static instances of their variable fonts (Nunito 400 and 800;
// Fraunces 900 at its largest optical size and softest; Cabin 400 and 700), since resvg draws only
// a variable font's default weight.
//
// Name games (or "hub") to draw only those, and --out=<dir> to write <dir>/<slug>.png instead
// of into the games, to try a card without touching the others:
//
//   npm run share-cards -- bump-start --out=/tmp/cards

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const W = 1200;
const H = 630;
const fontFiles = [
  "PressStart2P-Regular.ttf",
  "IBMPlexMono-Regular.ttf",
  "IBMPlexMono-Medium.ttf",
  "Nunito-Regular.ttf",
  "Nunito-ExtraBold.ttf",
  "Fraunces-Black.ttf",
  "Cabin-Regular.ttf",
  "Cabin-Bold.ttf",
].map((f) => path.join(here, "fonts", f));

const BG = "#0b0d17";
const TEXT = "#e9ecf8";
const MUTED = "#8d94b8";
// The hub's logo colours (hub/public/style.css).
const HUB_LOGO = { logo: "#ffd23f", shade: "#e2401c", deep: "#6b1208" };
// Studio's kicker colour (.studio-kind in hub/public/style.css).
const STUDIO_KIND = "#f09a8a";
// The Tabletop cards' bone, its ink, and the brass of the web address (the kit's Tabletop theme).
const BONE = "#f3e9d2";
const BONE_2 = "#e6d8b9";
const BONE_EDGE = "#b3a17a";
const BONE_LINE = "#d6c7a3";
const FELT_TEXT = "#f5efe2";
const BRASS_TEXT = "#f0c65f";
const PICTURE_TYPES = { ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };

const args = process.argv.slice(2);
const outDir = args.find((a) => a.startsWith("--out="))?.slice(6);
const only = args.filter((a) => !a.startsWith("--"));
const wanted = (slug) => only.length === 0 || only.includes(slug);
const outFile = (slug) =>
  outDir
    ? path.join(outDir, `${slug}.png`)
    : slug === "hub"
      ? path.join(root, "hub/public/og.png")
      : path.join(root, "games", slug, "public/og.png");

const hubHtml = fs.readFileSync(path.join(root, "hub/public/index.html"), "utf8");
const games = [...hubHtml.matchAll(/<div class="game live">([\s\S]*?)<\/li>/g)].map(([, card]) => {
  const slug = card.match(/<a class="game-link" href="\/([\w-]+)\/">/)[1];
  return {
    slug,
    name: text(card.match(/<h2>([\s\S]*?)<\/h2>/)[1]),
    blurb: text(card.match(/<p>([\s\S]*?)<\/p>/)[1]),
    icon: fs.readFileSync(path.join(root, "hub/public/icons", `${slug}.svg`)),
  };
});
const studio = [...hubHtml.matchAll(/<div class="studio-card">([\s\S]*?)<\/li>/g)].map(([, card]) => {
  const slug = card.match(/<a class="game-link" href="\/([\w-]+)\/">/)[1];
  const src = card.match(/<img class="studio-pic" src="\/([^"]+)"/)[1];
  const type = PICTURE_TYPES[path.extname(src).toLowerCase()];
  if (!type) throw new Error(`${slug}: a Studio picture must be SVG, PNG or JPEG, not ${src}`);
  return {
    slug,
    name: text(card.match(/<h2>([\s\S]*?)<\/h2>/)[1]),
    kind: text(card.match(/<p class="studio-kind">([\s\S]*?)<\/p>/)?.[1] ?? ""),
    picture: { type, data: fs.readFileSync(path.join(root, "hub/public", src)) },
  };
});
const tabletopSection = hubHtml.match(/<section class="tier tier-tabletop"[\s\S]*?<\/section>/)?.[0] ?? "";
const tabletop = new Set([...tabletopSection.matchAll(/<a class="game-link" href="\/([\w-]+)\/">/g)].map((m) => m[1]));
const tagline = text(hubHtml.match(/<p class="tagline">([\s\S]*?)<\/p>/)[1]);

if (outDir) fs.mkdirSync(outDir, { recursive: true });
let n = 0;
if (wanted("hub")) (render(hubCard(), outFile("hub")), n++);
for (const g of games) {
  if (!wanted(g.slug)) continue;
  render(tabletop.has(g.slug) ? tabletopCard(g) : gameCard(g), outFile(g.slug));
  n++;
}
for (const g of studio) {
  if (!wanted(g.slug)) continue;
  // A Studio card can go on the hub before its game's folder has a public/ to hold the picture.
  if (!fs.existsSync(path.dirname(outFile(g.slug)))) {
    console.log(`Skipped ${g.slug}: no ${path.relative(root, path.dirname(outFile(g.slug)))}/ yet.`);
    continue;
  }
  render(studioCard(g), outFile(g.slug));
  n++;
}
console.log(`Wrote ${n} card${n === 1 ? "" : "s"}${outDir ? ` into ${outDir}` : ""}.`);

// ------------------------------------------------------------------ cards

function gameCard(g) {
  const colors = logoColors(g.slug);
  const x = 500;
  const words = g.name.toUpperCase().split(" ");
  const blurb = wrap(g.blurb, 37).slice(0, 4);
  return frame(`
    ${icon(g.icon, 80, 135, 360)}
    ${logo(words, x, 210, 56, 84, colors)}
    ${lines(blurb, x, 210 + 84 * (words.length - 1) + 92, 28, 42, MUTED, "IBM Plex Mono")}
    <text x="${x}" y="540" font-family="IBM Plex Mono" font-weight="500" font-size="26" fill="${TEXT}">warrick.games/${esc(g.slug)}</text>`);
}

/**
 * A Tabletop game's card: a games table. The felt is the game's `--cloth`, or the shade of its
 * `--accent` the kit's Tabletop theme would mix; the rail and its brass line are the game's too
 * where it sets them. The icon sits on a card dealt onto the felt, and the name is stacked like
 * the home screen's logo.
 */
function tabletopCard(g) {
  const vars = themeVars(g.slug, "packages/kit/src/client/style-tabletop.css");
  const colors = logoColors(g.slug);
  const felt = hex(vars("--cloth")) ?? mix(hex(vars("--accent")) ?? "#34d399", "#0a0c0b", 0.3);
  const rail = hex(vars("--rail")) ?? "#3b2819";
  const rail2 = hex(vars("--rail-2")) ?? "#24170e";
  const brass = hex(vars("--brass")) ?? "#c9a25a";
  const rim = 18;
  const x = 520;
  const room = W - x - 76;
  const words = g.name.toUpperCase().split(" ");
  // The name as big as fits the widest word, up to 100.
  const widest = Math.max(...words.map((w) => measure(w, "Fraunces", 900, 100)));
  const size = Math.min(100, Math.floor((100 * room) / widest));
  const step = Math.round(size * 0.98);
  const top = 122 + Math.round(size * 0.74);
  const blurbY = top + step * (words.length - 1) + 74;
  const blurb = wrapTo(g.blurb, room, "Cabin", 400, 30).slice(0, 4);
  const k = size / 52;
  const layer = (dy, fill) =>
    words.map((w, i) => `<text x="${x}" y="${(top + i * step + dy).toFixed(1)}" fill="${fill}">${esc(w)}</text>`).join("");
  // The card the icon is on: 336 by 428, turned a little, with a playing card's two corner pips.
  const cx = 268;
  const cy = 318;
  const pip = (px, py) =>
    `<path d="M${px} ${py - 13}l10 13l-10 13l-10 -13z" fill="${mix(felt, "#000000", 0.75)}" fill-opacity="0.8"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="wood" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${rail}"/>
      <stop offset="1" stop-color="${rail2}"/>
    </linearGradient>
    <radialGradient id="lamp" cx="0.5" cy="0" r="1.25">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.16"/>
      <stop offset="0.45" stop-color="#ffffff" stop-opacity="0"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0.4"/>
    </radialGradient>
    <linearGradient id="bone" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${BONE}"/>
      <stop offset="1" stop-color="${BONE_2}"/>
    </linearGradient>
    <filter id="soft" x="-0.3" y="-0.3" width="1.6" height="1.6">
      <feGaussianBlur stdDeviation="14"/>
    </filter>
    <clipPath id="mat"><rect x="${rim}" y="${rim}" width="${W - 2 * rim}" height="${H - 2 * rim}" rx="30"/></clipPath>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#wood)"/>
  <g clip-path="url(#mat)">
    <rect width="${W}" height="${H}" fill="${felt}"/>
    <rect width="${W}" height="${H}" fill="url(#lamp)"/>
  </g>
  <rect x="${rim}" y="${rim}" width="${W - 2 * rim}" height="${H - 2 * rim}" rx="30" fill="none" stroke="#000000" stroke-opacity="0.45" stroke-width="6"/>
  <rect x="${rim - 1}" y="${rim - 1}" width="${W - 2 * rim + 2}" height="${H - 2 * rim + 2}" rx="31" fill="none" stroke="${brass}" stroke-opacity="0.7" stroke-width="2"/>
  <g transform="rotate(-5 ${cx} ${cy})">
    <rect x="${cx - 168}" y="${cy - 200}" width="336" height="428" rx="24" fill="#000000" fill-opacity="0.5" filter="url(#soft)"/>
    <rect x="${cx - 168}" y="${cy - 206}" width="336" height="428" rx="24" fill="${BONE_EDGE}"/>
    <rect x="${cx - 168}" y="${cy - 214}" width="336" height="428" rx="24" fill="url(#bone)"/>
    <rect x="${cx - 154}" y="${cy - 200}" width="308" height="400" rx="14" fill="none" stroke="${BONE_LINE}" stroke-width="2"/>
    ${pip(cx - 126, cy - 166)}
    ${pip(cx + 126, cy + 166)}
    ${icon(g.icon, cx - 120, cy - 120, 240)}
  </g>
  <g font-family="Fraunces" font-weight="900" font-size="${size}" letter-spacing="${(size * 0.01).toFixed(1)}">
    <g filter="url(#soft)" opacity="0.55">${layer(22 * k, "#000000")}</g>
    ${[8, 7, 6, 5].map((d) => layer(d * k * 0.5, colors.deep)).join("")}
    ${[4, 3, 2, 1].map((d) => layer(d * k * 0.5, colors.shade)).join("")}
    ${layer(0, colors.logo)}
  </g>
  ${lines(blurb, x, blurbY, 30, 42, FELT_TEXT, "Cabin", 0.78)}
  <text x="${x}" y="548" font-family="Cabin" font-weight="700" font-size="28" letter-spacing="0.5" fill="${BRASS_TEXT}">warrick.games/${esc(g.slug)}</text>
</svg>`;
}

/** A Studio game's card: its picture, full bleed, with its name over a shade on the left. */
function studioCard(g) {
  const x = 72;
  const words = g.name.split(" ");
  // One line if the name fits, else a word a line.
  const rows = g.name.length <= 14 ? [g.name] : words;
  const size = 96;
  const step = 98;
  const nameY = 470 - (rows.length - 1) * step;
  const pic = `<image x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice" href="data:${g.picture.type};base64,${g.picture.data.toString("base64")}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="side" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${BG}" stop-opacity="0.92"/>
      <stop offset="0.38" stop-color="${BG}" stop-opacity="0.6"/>
      <stop offset="0.7" stop-color="${BG}" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="foot" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0.45" stop-color="${BG}" stop-opacity="0"/>
      <stop offset="1" stop-color="${BG}" stop-opacity="0.85"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="${BG}"/>
  ${pic}
  <rect width="${W}" height="${H}" fill="url(#side)"/>
  <rect width="${W}" height="${H}" fill="url(#foot)"/>
  ${g.kind ? `<text x="${x}" y="${nameY - size - 6}" font-family="Nunito" font-weight="800" font-size="26" letter-spacing="3" fill="${STUDIO_KIND}">${esc(g.kind.toUpperCase())}</text>` : ""}
  <g font-family="Nunito" font-weight="800" font-size="${size}" letter-spacing="-1">
    ${rows.map((r, i) => `<text x="${x}" y="${nameY + i * step + 4}" fill="${BG}" fill-opacity="0.5">${esc(r)}</text>`).join("")}
    ${rows.map((r, i) => `<text x="${x}" y="${nameY + i * step}" fill="${TEXT}">${esc(r)}</text>`).join("")}
  </g>
  <text x="${x}" y="${nameY + (rows.length - 1) * step + 66}" font-family="Nunito" font-weight="400" font-size="28" fill="${TEXT}" fill-opacity="0.85">warrick.games/${esc(g.slug)}</text>
</svg>`;
}

function hubCard() {
  // The icons fill a block 532 wide and at most 440 tall, to the right of the logo: five to a row
  // while they fit, then more, smaller ones to a row, so a new game never runs off the card.
  const gridW = 532;
  const gridH = 440;
  const gy = 135;
  let cols = 5;
  let size = 92;
  let gap = 18;
  for (; ; cols++) {
    gap = Math.round((18 * 5) / cols);
    size = Math.floor((gridW - (cols - 1) * gap) / cols);
    const rows = Math.ceil(games.length / cols);
    if (rows * size + (rows - 1) * gap <= gridH) break;
  }
  const gx = W - 80 - cols * size - (cols - 1) * gap;
  const icons = games.map((g, i) => icon(g.icon, gx + (i % cols) * (size + gap), gy + Math.floor(i / cols) * (size + gap), size));
  return frame(`
    ${logo(["WARRICK", "GAMES"], 80, 210, 56, 84, HUB_LOGO)}
    ${lines(wrap(tagline, 30), 80, 390, 26, 40, MUTED, "IBM Plex Mono")}
    ${icons.join("")}
    <text x="80" y="540" font-family="IBM Plex Mono" font-weight="500" font-size="26" fill="${TEXT}">warrick.games</text>`);
}

/** The background every card shares: the hub's faint grid, fading out toward the bottom. */
function frame(body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
      <path d="M40 0H0V40" fill="none" stroke="#3a4370" stroke-opacity="0.3" stroke-width="2"/>
    </pattern>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0.1" stop-color="${BG}" stop-opacity="0"/>
      <stop offset="0.95" stop-color="${BG}" stop-opacity="1"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="${BG}"/>
  <rect width="${W}" height="${H}" fill="url(#grid)"/>
  <rect width="${W}" height="${H}" fill="url(#fade)"/>
  ${body}
</svg>`;
}

/** Words stacked in the pixel font with the logo's two drop shadows, like the home screens. */
function logo(words, x, y, size, step, { logo, shade, deep }) {
  const k = Math.round(size / 14);
  const layer = (dx, fill) =>
    `<g font-family="Press Start 2P" font-size="${size}" fill="${fill}">${words
      .map((w, i) => `<text x="${x + dx}" y="${y + i * step + dx}">${esc(w)}</text>`)
      .join("")}</g>`;
  return layer(2 * k, deep) + layer(k, shade) + layer(0, logo);
}

function lines(rows, x, y, size, step, fill, family, opacity = 1) {
  return `<g font-family="${family}" font-size="${size}" fill="${fill}" fill-opacity="${opacity}">${rows
    .map((r, i) => `<text x="${x}" y="${y + i * step}">${esc(r)}</text>`)
    .join("")}</g>`;
}

function icon(svg, x, y, size) {
  return `<image x="${x}" y="${y}" width="${size}" height="${size}" href="data:image/svg+xml;base64,${svg.toString("base64")}"/>`;
}

// ------------------------------------------------------------------ helpers

function resvg(svg) {
  return new Resvg(svg, {
    fitTo: { mode: "width", value: W },
    font: { fontFiles, loadSystemFonts: false, defaultFontFamily: "IBM Plex Mono" },
  });
}

function render(svg, out) {
  fs.writeFileSync(out, resvg(svg).render().asPng());
}

/** How wide resvg draws a line of text, for the faces that aren't monospaced. */
function measure(s, family, weight, size) {
  const box = resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><text x="0" y="${H / 2}" font-family="${family}" font-weight="${weight}" font-size="${size}">${esc(s)}</text></svg>`,
  ).getBBox();
  return box ? box.x + box.width : 0;
}

/** A game's custom properties by name, over the kit's (and a theme's), with var(--…) resolved. */
function themeVars(slug, theme) {
  const vars = {
    ...cssVars("packages/kit/src/client/style.css"),
    ...(theme ? cssVars(theme) : {}),
    ...cssVars(`games/${slug}/src/client/style.css`),
  };
  return (name) => {
    let v = vars[name];
    for (let i = 0; i < 5 && v?.startsWith("var("); i++) v = vars[v.slice(4, -1).trim()];
    return v;
  };
}

/** A game's logo colours from its stylesheet, resolving var(--…) against the kit's stylesheet. */
function logoColors(slug) {
  const get = themeVars(slug);
  return {
    logo: get("--logo") ?? HUB_LOGO.logo,
    shade: get("--logo-shade") ?? HUB_LOGO.shade,
    deep: get("--logo-deep") ?? HUB_LOGO.deep,
  };
}

/** The custom properties a stylesheet's :root sets. */
function cssVars(file) {
  const css = fs.readFileSync(path.join(root, file), "utf8");
  const block = css.match(/:root\s*{([\s\S]*?)}/)?.[1] ?? "";
  return Object.fromEntries([...block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]));
}

/** A custom property's value if it's a plain hex colour (not one the stylesheet mixes). */
function hex(v) {
  return /^#[0-9a-f]{6}$/i.test(v ?? "") ? v : undefined;
}

/** `color-mix(in oklab, a p, b)` for two hex colours, as the Tabletop theme mixes its felt. */
function mix(a, b, p) {
  const lab = (c) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const u = parseInt(c.slice(i, i + 2), 16) / 255;
      return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4;
    });
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const [L, A, B] = lab(a).map((v, i) => v * p + lab(b)[i] * (1 - p));
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return `#${rgb
    .map((u) => {
      const v = u <= 0.0031308 ? 12.92 * u : 1.055 * u ** (1 / 2.4) - 0.055;
      return Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
}

/** Break text into lines no wider than `room`, measured in the face it will be set in. */
function wrapTo(s, room, family, weight, size) {
  const out = [];
  let line = "";
  for (const word of s.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && measure(next, family, weight, size) > room) {
      out.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) out.push(line);
  return out;
}

/** Break text into lines of at most `width` characters, for the monospaced faces. */
function wrap(s, width) {
  const out = [];
  let line = "";
  for (const word of s.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      out.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) out.push(line);
  return out;
}

/** Markup to plain text. */
function text(html) {
  return html
    .replace(/<br\s*\/?>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&mdash;/g, "—")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
