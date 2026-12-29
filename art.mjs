// Source pixels are integer cells. Generate the same coin for all surfaces.
import fs from "node:fs";
import { Resvg } from "@resvg/resvg-js";
import gifenc from "gifenc";
const svg = (w, h, body) =>
  '<svg xmlns="http://www.w3.org/2000/svg" width="' +
  w +
  '" height="' +
  h +
  '" viewBox="0 0 ' +
  w +
  " " +
  h +
  '" shape-rendering="crispEdges">' +
  body +
  "</svg>";
const rect = (x, y, w, h, c) =>
  '<rect x="' +
  Math.floor(x) +
  '" y="' +
  Math.floor(y) +
  '" width="' +
  Math.floor(w) +
  '" height="' +
  Math.floor(h) +
  '" fill="' +
  c +
  '"/>';
const write = (name, body) => fs.writeFileSync("public/" + name + ".svg", body);
const png = (name, body, width) =>
  fs.writeFileSync(
    "brand/" + name + ".png",
    new Resvg(body, { fitTo: { mode: "width", value: width } })
      .render()
      .asPng(),
  );
const ink = "#201321",
  dark = "#89400e",
  bronze = "#c6660b",
  amber = "#ef8e0a",
  gold = "#ffbd13",
  light = "#ffe04a",
  cream = "#fff58f",
  white = "#ffffed",
  bg = "#0e1621";
const question = [
  "..XXXXXXXX..",
  ".XXXXXXXXXX.",
  "XXXX....XXXX",
  "XXXX....XXXX",
  "........XXXX",
  ".......XXXX.",
  "......XXXX..",
  ".....XXXX...",
  "....XXXX....",
  "....XXXX....",
  "....XXXX....",
  "............",
  "............",
  "....XXXX....",
  "....XXXX....",
  "....XXXX....",
];
const steel = {
  [ink]: "#09101c",
  [dark]: "#364c67",
  [bronze]: "#617994",
  [amber]: "#8099b4",
  [gold]: "#adbed3",
  [light]: "#cddced",
  [cream]: "#e3effb",
  [white]: "#ffffff",
  "#fffbd1": "#f8fcff",
};
const frames = 24;
// Sample a short cylinder directly on the pixel grid, including its visible edge.
function coin(frame, offset = 0, silver = false, size = 32) {
  const angle = (frame * Math.PI * 2) / frames;
  const depth = Math.round(2.5 * Math.sin(angle) * Math.sign(Math.cos(angle)));
  const squeeze = Math.abs(Math.cos(angle));
  const scale = size / 32;
  // Use one sprite cell per stroke, accounting for the vertical squash of the logo.
  const dx = 1 / scale;
  const dy = size === 40 ? dx / Math.max(squeeze, 0.00001) : dx;
  const shine = -9 + (frame % 12) * 4;
  const grid = Array.from({ length: size }, () => Array(size));
  for (let i = 0; i < size; i++)
    for (let j = 0; j < size; j++) {
      const u = (j + 0.5) / scale - 16,
        v = (i + 0.5) / scale - 16;
      const axial = v,
        across = u;
      const reach = Math.sqrt(Math.max(0, 225 - across * across)) * squeeze;
      if (Math.abs(across) >= 15 || Math.abs(axial) > reach + Math.abs(depth))
        continue;
      const faceAxis = (axial + depth) / Math.max(squeeze, 0.00001);
      const x = u,
        y = faceAxis;
      const r = Math.hypot(x, y);
      let c;
      if (r > 15 || squeeze < 0.01) {
        const tone = u;
        c =
          tone < -10
            ? bronze
            : tone < -7
              ? gold
              : tone < -5
                ? cream
                : tone < -2
                  ? white
                  : tone < 1
                    ? light
                    : tone < 5
                      ? gold
                      : tone < 8
                        ? amber
                        : tone < 11
                          ? bronze
                          : dark;
        if (Math.abs(depth) > 1 && Math.round(tone) % 3 === 0 && tone > 1)
          c = dark;
      } else if (r > 11.8)
        c = x + y < -8 ? white : y < 0 ? cream : x + y < 11 ? gold : amber;
      else if (r > 10.6) c = x + y < 1 ? bronze : cream;
      else {
        c = Math.abs(y) > 6 ? amber : gold;
        if (Math.abs(x + y) > 10) c = light;
        if (Math.abs(x + y - shine) < 2) c = cream;
        if (Math.abs(x + y - shine) < 0.8) c = white;
        const h = (a, b) =>
          silver
            ? question[Math.floor(b + 8)]?.[Math.floor(a + 6)] === "X"
            : Math.abs(b) < 7 &&
              Math.abs(a) < 6 &&
              (Math.abs(a) > 2 || Math.abs(b) < 2);
        if (
          h(x - dx, y) ||
          h(x + dx, y) ||
          h(x, y + dy) ||
          h(x, y - dy) ||
          (size === 32 && h(x - dx, y - dy))
        )
          c = dark;
        if (h(x, y))
          c = y < -5 || Math.abs(x + y - shine) < 1.8 ? white : "#fffbd1";
      }
      grid[i][j] = c;
    }
  // Keep the 40px logo's diagonal one cell wide on both face-on frames.
  // Mirror the same two edge corrections into each octant before outlining.
  if (size === 40 && frame % 12 === 0) {
    for (const [x, y] of [[16, 1], [10, 3], [1, 16], [3, 10]]) {
      for (const row of [y, 39 - y])
        for (const col of [x, 39 - x]) grid[row][col] = ink;
    }
  }
  // Outline only the outermost occupied cell, including diagonals as a staircase.
  let out = "";
  grid.forEach((row, i) => {
    let start = 0,
      last;
    for (let j = 0; j <= size; j++) {
      let c = row[j];
      if (
        c &&
        (!row[j - 1] || !row[j + 1] || !grid[i - 1]?.[j] || !grid[i + 1]?.[j])
      )
        c = ink;
      if (c !== last) {
        if (last)
          out += rect(
            offset + start,
            i,
            j - start,
            1,
            silver ? steel[last] : last,
          );
        start = j;
        last = c;
      }
    }
  });
  return out;
}
// Hand-edited banner sprite, one cell per pixel, with a transparent margin.
const colors = {
  i: ink,
  d: dark,
  b: bronze,
  a: amber,
  g: gold,
  l: light,
  c: cream,
  w: white,
  h: "#fffbd1",
  e: "#ffeba6",
};
const sprite = [
  "..........iiiiiiiii...........",
  ".......iiiwwwwwwwwwiii........",
  "......iwwwwwwwwwwwwwwwii......",
  ".....iwwwwbbbbbbbwwwwccbi.....",
  "....iwwwbbbllllccbbcccccbi....",
  "...iwwwbblllllcwwccbbccccbi...",
  "..iwwwbblddddlwwcaaabbcccbbi..",
  "..iwwbblddwwwdccadddabccccbbi.",
  ".iwwbblldhwwwdaadwwddabcccggi.",
  ".iwwbllldwwwhdggdwwwdabccccgi.",
  "iwwbblccdwwhhdgdhhwwdgaccccggi",
  "iwwblcwdehhhhdgdhhhhdggcccccci",
  "iwwbcwwdhhhhhdddhhhhdggcccccci",
  "iwwbwccdhhhhhhhhhhhedggccccwwi",
  "iwwbcggdhhhhhhhhhhhdgggccccwwi",
  "iwgbggdehhhhhhhhhhhdgggccccwwi",
  "iggbggdhhhhddehhhhhdgggcccclli",
  "iggbggdhhhhdadhhhhedgglcacclli",
  "iggbgdehhhhdgdhhhhdglllcaaclli",
  "iggbbdhhhhedgdhhhhdlllccaaaggi",
  ".iggbaddeedadehhhhdllccaaaagi.",
  ".iggccaadddadehhhedllcaaaagdi.",
  ".igggccaaaaaaddeedllcaaaaggi..",
  "..igggccaaaallldddlcaaaaabdi..",
  "...igggcccallllllccaaaaabdi...",
  "....iggggccccccccaaaaaabdi....",
  ".....igggaaaaaaaaaaaabddi.....",
  "......iiaaaaaaaaaaaabbbi......",
  "........iiiaaaaaabddiii.......",
  "...........iiiiiiiii..........",
];
const tilted = sprite
  .map((row, y) => {
    if (row.length !== 30) throw Error("Sprite row " + y);
    return Array.from(row.matchAll(/(.)\1*/g), (m) =>
      m[1] === "."
        ? ""
        : rect(1 + m.index, 1 + y, m[0].length, 1, colors[m[1]]),
    ).join("");
  })
  .join("");
write("tilted", svg(32, 32, tilted));
write(
  "logo",
  svg(
    40 * frames,
    40,
    Array.from({ length: frames }, (_, i) => coin(i, i * 40, false, 40)).join(
      "",
    ),
  ),
);

const face = coin(0);
write("coin", svg(32, 32, face));
write(
  "silver-flip",
  svg(
    32 * 13,
    32,
    Array.from({ length: 13 }, (_, i) => coin(i, i * 32, true)).join(""),
  ),
);
write("placeholder", svg(32, 32, coin(0, 0, true)));
write(
  "flip",
  svg(
    32 * frames,
    32,
    Array.from({ length: frames }, (_, i) => coin(i, i * 32)).join(""),
  ),
);
png(
  "avatar",
  svg(
    40,
    40,
    rect(0, 0, 40, 40, bg) + '<g transform="translate(4 4)">' + tilted + "</g>",
  ),
  1000,
);
const gif = gifenc.GIFEncoder();
for (let i = 0; i < frames; i++) {
  const { pixels, width, height } = new Resvg(
    svg(
      40,
      40,
      rect(0, 0, 40, 40, bg) +
        '<g transform="translate(4 4)">' +
        coin(i) +
        "</g>",
    ),
    { fitTo: { mode: "width", value: 240 } },
  ).render();
  const p = gifenc.quantize(pixels, 32);
  gif.writeFrame(gifenc.applyPalette(pixels, p), width, height, {
    palette: p,
    delay: i === 0 ? 300 : 60,
  });
}
gif.finish();
fs.writeFileSync("brand/flip.gif", gif.bytes());
// Single-pixel stars, horizontal clouds and layered blue ridges.
let seed = 4173;
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
let sky =
  '<defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#111e30"/><stop offset=".35" stop-color="#20486c"/><stop offset=".67" stop-color="#57acf2"/><stop offset=".81" stop-color="#8ae5f2"/><stop offset="1" stop-color="#24699a"/></linearGradient></defs>' +
  rect(0, 0, 680, 148, "url(#sky)");
function sparkle(x, y, n) {
  sky +=
    rect(x - n, y, n * 2 + 1, 1, "#b1e6ff") +
    rect(x, y - n, 1, n * 2 + 1, "#b1e6ff") +
    rect(x, y, 1, 1, "#ffffff");
}
for (let i = 0; i < 210; i++) {
  const x = rand() * 680,
    y = rand() * 88;
  if (i % 27 === 0) sparkle(x, y, 2);
  else sky += rect(x, y, 1, 1, ["#79a8d1", "#cdf3ff", "#548dc6"][i % 3]);
}
const backdrop = sky;
let trails = "";
for (const [x, y] of [
  [307, 30],
  [413, 44],
  [578, 25],
  [625, 62],
  [390, 87],
]) {
  const start = sky.length;
  for (let i = 0; i < 17; i++)
    sky += rect(
      x + i * 2,
      y - i,
      2,
      1,
      i < 3 ? "#d1ffff" : i < 10 ? "#69bfff" : "#4383b2",
    );
  const streak = sky.slice(start);
  trails += `<g class="fall" style="animation-delay:-${(x % 17) / 2}s;animation-duration:${6 + (x % 5)}s">${streak}</g>`;
}
let clouds = "";
for (let i = 0; i < 42; i++) {
  const start = sky.length;
  const x = rand() * 680,
    y = 59 + rand() * 42;
  for (let j = 0; j < 4; j++)
    sky += rect(
      x + rand() * 24,
      y - j,
      8 + rand() * 28,
      1,
      j === 0 ? "#99e3ff" : j === 1 ? "#6dcaff" : "#438bc6",
    );
  clouds += `<g class="cloud${i % 2}" style="animation-delay:-${i % 9}s">${sky.slice(start)}</g>`;
}
const horizon = sky.length;
for (let j = 0; j < 3; j++) {
  for (let x = 0; x < 680; x++) {
    const y = Math.floor(
      103 +
        j * 13 +
        Math.sin(x * 0.061 + j * 2) * 8 +
        Math.sin(x * 0.13) * 1.3 +
        Math.sin(x * 0.028 + j) * 8 +
        Math.sin(x * 0.31) * 0.4,
    );
    sky += rect(x, y, 1, 148 - y, ["#366794", "#21405e", "#162b40"][j]);
    if (j < 2) sky += rect(x, y, 1, 2, j ? "#29527b" : "#4989b7");
  }
}
// Smooth silhouette with separate pine clusters, no column noise.
for (let x = 0; x < 680; x++) {
  const ground = Math.round(
    140 +
      4 * Math.sin(x * 0.048) +
      2 * Math.cos(x * 0.093) -
      Math.max(0, x - 600) * 0.26,
  );
  sky += rect(x, ground, 1, 148 - ground, bg);
  if (x % 7 === 0 && (Math.sin(x * 0.063) > 0.25 || x > 600)) {
    const h = 7 + Math.round(6 * rand() + Math.max(0, x - 600) * 0.13);
    for (let t = 0; t < h + 2; t++) {
      const w = Math.min(5, Math.floor(t * 0.24 * (1 + (t % 5) * 0.11)));
      sky += rect(x - w, ground - h + t, 2 * w + 1, 1, bg);
    }
  }
}
for (const [x, y] of [
  [446, 32],
  [532, 26],
  [552, 73],
  [455, 94],
  [427, 64],
  [598, 88],
])
  sparkle(x, y, 3);
write("sky", svg(680, 148, sky));
// Animate only complete grid cells. Foreground terrain masks the sky layers.
const motion = `<style>
.cloud0 { animation: drift 7s steps(14,end) alternate infinite }
.cloud1 { animation: drift 10s steps(14,end) alternate-reverse infinite }
.fall { animation: meteor 8s linear infinite }
@keyframes drift { from { transform:translateX(-7px) } to { transform:translateX(7px) } }
@keyframes meteor {
  0% { transform:translate(24px,-12px);opacity:0;animation-timing-function:steps(4,end) }
  3% { transform:translate(16px,-8px);opacity:1;animation-timing-function:steps(24,end) }
  19% { transform:translate(-32px,16px);opacity:1;animation-timing-function:steps(6,end) }
  23%,100% { transform:translate(-44px,22px);opacity:0 }
}
@media (prefers-reduced-motion: reduce) { .cloud0,.cloud1,.fall { animation:none } }
</style>`;
write(
  "sky-live",
  svg(680, 148, motion + backdrop + trails + clouds + sky.slice(horizon)),
);
const banner =
  '<g transform="translate(-305 -12)">' +
  sky +
  '</g><defs><linearGradient id="fade"><stop stop-color="#0e1621"/><stop offset=".4" stop-color="#0e1621" stop-opacity=".85"/><stop offset=".73" stop-color="#0e1621" stop-opacity="0"/></linearGradient></defs>' +
  rect(0, 0, 375, 125, "url(#fade)") +
  '<g transform="translate(239 26) scale(2.25)">' +
  tilted +
  '</g><text x="56" y="63" font-family="Arial" font-weight="900" font-size="35" fill="white">HALVE</text><text x="58" y="77" font-family="Consolas" font-weight="bold" font-size="6.5" fill="#6bc3ff">CREATOR FEE HALVINGS ON SOLANA</text>';
png("banner", svg(375, 125, banner), 1500);
