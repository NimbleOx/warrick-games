// The sharing cards: the 1200 × 630 pictures that chat apps and social sites show for a link
// (og:image). One for the hub, at hub/public/og.png, and one per game, at games/<slug>/public/og.png
// (served at /<slug>/og.png). Each game's name, blurb and icon come from its card on the hub page,
// and its logo colours from its stylesheet, so a new game gets its card by running this again:
//
//   npm run share-cards
//
// Studio cards (<div class="studio-card"> on the hub) get their own layout, led by the card's
// picture (hub/public/studio/<slug>.svg, .png or .jpg) and set in Nunito, Studio's face.
//
// Text is set in the site's own fonts (in fonts/, with their licences), drawn by resvg. Nunito's
// files are static instances (400 and 800) of its variable font, since resvg draws only a
// variable font's default weight.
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
].map((f) => path.join(here, "fonts", f));

const BG = "#0b0d17";
const TEXT = "#e9ecf8";
const MUTED = "#8d94b8";
// The hub's logo colours (hub/public/style.css).
const HUB_LOGO = { logo: "#ffd23f", shade: "#e2401c", deep: "#6b1208" };
// Studio's kicker colour (.studio-kind in hub/public/style.css).
const STUDIO_KIND = "#f09a8a";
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
const tagline = text(hubHtml.match(/<p class="tagline">([\s\S]*?)<\/p>/)[1]);

if (outDir) fs.mkdirSync(outDir, { recursive: true });
let n = 0;
if (wanted("hub")) (render(hubCard(), outFile("hub")), n++);
for (const g of games) if (wanted(g.slug)) (render(gameCard(g), outFile(g.slug)), n++);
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

function lines(rows, x, y, size, step, fill, family) {
  return `<g font-family="${family}" font-size="${size}" fill="${fill}">${rows
    .map((r, i) => `<text x="${x}" y="${y + i * step}">${esc(r)}</text>`)
    .join("")}</g>`;
}

function icon(svg, x, y, size) {
  return `<image x="${x}" y="${y}" width="${size}" height="${size}" href="data:image/svg+xml;base64,${svg.toString("base64")}"/>`;
}

// ------------------------------------------------------------------ helpers

function render(svg, out) {
  const png = new Resvg(svg, {
    fitTo: { mode: "width", value: W },
    font: { fontFiles, loadSystemFonts: false, defaultFontFamily: "IBM Plex Mono" },
  })
    .render()
    .asPng();
  fs.writeFileSync(out, png);
}

/** A game's logo colours from its stylesheet, resolving var(--…) against the kit's stylesheet. */
function logoColors(slug) {
  const vars = { ...cssVars("packages/kit/src/client/style.css"), ...cssVars(`games/${slug}/src/client/style.css`) };
  const get = (name) => {
    let v = vars[name];
    for (let i = 0; i < 5 && v?.startsWith("var("); i++) v = vars[v.slice(4, -1).trim()];
    return v;
  };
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

/** Break text into lines of at most `width` characters (every font here is monospaced). */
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
