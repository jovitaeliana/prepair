// Generates the rank emblems and keeps the mocks in sync with them.
// Run: node design/build-ranks.mjs
//
// Every emblem shares one build: a tier frame (its own silhouette and metal) around a navy
// plate holding a cut gem. The tier sets the frame, the metal and the wings. The subtier is
// built into the emblem and grows from simple to complex:
//   1  one-point crown, plain gem
//   2  three-point crown, crest gem on the frame, faceted table in the centre gem
//   3  five-point crown, crest gem, pendant, sparkle on the centre gem
// Wings also lengthen with the subtier. The crown survives in the small cut, so the subtier
// still reads at 20 px.
//
// Writes:
//   assets/ranks/<tier>-<n>.svg        full emblem, for 32 px and up
//   assets/ranks/small/<tier>-<n>.svg  frame, gem and crown without wings, for 16 to 24 px
//   design/mocks/ranks.html            the sheet
// and replaces the sprite between <!--ranks:start--> and <!--ranks:end--> in every mock.
// Mocks draw <svg class="rk"><use href="#rk-gold-2"/></svg> (full) or #rks-gold-2 (small).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "assets/ranks");
const mockDir = join(root, "design/mocks");

const NAVY = "#0A2540";
const UNLIT = "#223F66";
const f = (n) => +n.toFixed(2);

// Frame silhouettes on a 64 unit grid. `plate` is the inner navy plate: the same outline
// scaled about `pc`, or its own path. Bars sit centred on `pc`.
const star = (() => {
  const pts = [];
  for (let i = 0; i < 16; i++) {
    const a = (Math.PI / 8) * i - Math.PI / 2;
    const r = i % 2 === 0 ? 31.5 : 22.5;
    pts.push(`${f(32 + r * Math.cos(a))} ${f(32 + r * Math.sin(a))}`);
  }
  return `M${pts.join("L")}Z`;
})();

const circle = (cx, cy, r) =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;

// Tier ornament, on the 128 unit grid of the full emblem:
//   wings  blades fanning out from behind each side: angle up from horizontal, length, width
//   studs  side rivets (Bronze)
//   halo   a ring with rays behind everything (Challenger)
//   gem    scale of the centre gem when the plate is narrow
const TIERS = [
  {
    id: "bronze",
    name: "Bronze",
    hi: "#F3C49A",
    mid: "#C98450",
    lo: "#8C4C22",
    rim: "#4F270F",
    lit: "#FFCFA3",
    shape: circle(32, 32, 29),
    plate: circle(32, 32, 22),
    pc: [32, 32],
    facets: 16,
    studs: true,
  },
  {
    id: "silver",
    name: "Silver",
    hi: "#FFFFFF",
    mid: "#C3CDD8",
    lo: "#7F8C9C",
    rim: "#3F4A59",
    lit: "#EDF2F7",
    shape:
      "M16 4H48A12 12 0 0 1 60 16V48A12 12 0 0 1 48 60H16A12 12 0 0 1 4 48V16A12 12 0 0 1 16 4Z",
    plate: "M18 11H46A7 7 0 0 1 53 18V46A7 7 0 0 1 46 53H18A7 7 0 0 1 11 46V18A7 7 0 0 1 18 11Z",
    pc: [32, 32],
    facets: 8,
    wings: [{ a: 10, l: 34, w: 7 }],
  },
  {
    id: "gold",
    name: "Gold",
    hi: "#FFEBA6",
    mid: "#F2B828",
    lo: "#B07405",
    rim: "#5E3C00",
    lit: "#FFD54F",
    shape: "M17 5H47L62 32L47 59H17L2 32Z",
    scale: 0.76,
    pc: [32, 32],
    facets: 6,
    wings: [
      { a: 34, l: 40, w: 8 },
      { a: 4, l: 36, w: 7 },
    ],
  },
  {
    id: "platinum",
    name: "Platinum",
    hi: "#C4FFF3",
    mid: "#4ED3BE",
    lo: "#178C80",
    rim: "#08463F",
    lit: "#86F5E2",
    shape: "M6 5H58V30C58 45.5 47 55 32 61C17 55 6 45.5 6 30Z",
    scale: 0.74,
    pc: [32, 30],
    facets: 10,
    wings: [
      { a: 52, l: 42, w: 9 },
      { a: 26, l: 42, w: 8 },
      { a: 0, l: 36, w: 7 },
    ],
  },
  {
    id: "diamond",
    name: "Diamond",
    hi: "#C7F6FF",
    mid: "#3CC4FF",
    lo: "#2557E0",
    rim: "#122C7A",
    lit: "#8AE6FF",
    shape: "M13 4H51L62 21L32 61L2 21Z",
    cuts: "M13 4L22 21L32 4L42 21L51 4M2 21H62",
    scale: 0.8,
    pc: [32, 24],
    gem: 0.8,
    facets: 10,
    wings: [
      { a: 58, l: 46, w: 9 },
      { a: 32, l: 44, w: 9 },
      { a: 6, l: 38, w: 8 },
    ],
  },
  {
    id: "master",
    name: "Master",
    hi: "#FFC2DA",
    mid: "#EE4F8C",
    lo: "#A3134C",
    rim: "#55082A",
    lit: "#FF9CC4",
    shape: "M5 17L17 4L32 13L47 4L59 17V33C59 47.5 47.5 55.5 32 61C16.5 55.5 5 47.5 5 33Z",
    scale: 0.7,
    pc: [32, 34],
    facets: 12,
    wings: [
      { a: 72, l: 50, w: 9 },
      { a: 50, l: 48, w: 9 },
      { a: 28, l: 44, w: 9 },
      { a: 4, l: 38, w: 8 },
    ],
  },
  {
    id: "challenger",
    name: "Challenger",
    prism: true,
    hi: "#7DEBFF",
    mid: "#7B6CFF",
    lo: "#FF5FA2",
    rim: "#06182C",
    lit: "#FFFFFF",
    shape: star,
    plate: circle(32, 32, 19.5),
    pc: [32, 32],
    gem: 0.9,
    facets: 16,
    wings: [
      { a: 76, l: 54, w: 10 },
      { a: 54, l: 52, w: 10 },
      { a: 32, l: 46, w: 9 },
      { a: 8, l: 38, w: 8 },
    ],
    halo: true,
  },
];
const SUBTIERS = [1, 2, 3];

// Full emblem: the 64 grid frame scaled into the middle of a 128 grid.
const K = 1.32;
const CX = 64;
const CY = 70;
const toFull = `translate(${f(CX - 32 * K)} ${f(CY - 32 * K)}) scale(${K})`;
const FRAME_TOP = CY - 28 * K;
const FRAME_BOTTOM = CY + 29 * K;

function plateOf(t) {
  if (t.plate) return `<path d="${t.plate}"`;
  const [cx, cy] = t.pc;
  return `<path transform="translate(${cx} ${cy}) scale(${t.scale}) translate(${-cx} ${-cy})" d="${t.shape}"`;
}

// The cut gem at the centre of the plate. Subtier 2 adds a faceted table, 3 a sparkle.
function centreGem(t, n, full) {
  const k = t.gem ?? 1;
  const [cx, cy] = t.pc;
  const rx = 10 * k;
  const ry = 13 * k;
  const T = `${cx} ${f(cy - ry)}`;
  const R = `${f(cx + rx)} ${cy}`;
  const B = `${cx} ${f(cy + ry)}`;
  const L = `${f(cx - rx)} ${cy}`;
  const C = `${cx} ${cy}`;
  const out = [
    `<path d="M${T}L${R}L${B}L${L}Z" fill="${t.lit}"/>`,
    `<path d="M${T}L${L}L${C}Z" fill="#fff" fill-opacity=".6"/>`,
    `<path d="M${T}L${R}L${C}Z" fill="#fff" fill-opacity=".25"/>`,
    `<path d="M${B}L${R}L${C}Z" fill="${NAVY}" fill-opacity=".32"/>`,
    `<path d="M${B}L${L}L${C}Z" fill="${NAVY}" fill-opacity=".12"/>`,
  ];
  if (n >= 2) {
    const tx = rx * 0.42;
    const ty = ry * 0.42;
    out.push(
      `<path d="M${cx} ${f(cy - ty)}L${f(cx + tx)} ${cy}L${cx} ${f(cy + ty)}L${f(cx - tx)} ${cy}Z" fill="#fff" fill-opacity=".45" stroke="#fff" stroke-opacity=".7" stroke-width=".8"/>`,
    );
  }
  if (n >= 3 && full) out.push(sparkle(cx + rx * 0.75, cy - ry * 0.7, 3.2));
  out.push(
    `<path d="M${T}L${R}L${B}L${L}Z" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width=".9" stroke-linejoin="round"/>`,
  );
  return out.join("");
}

function sparkle(x, y, r) {
  return `<path d="M${f(x)} ${f(y - r * 2)}Q${f(x)} ${f(y)} ${f(x + r * 2)} ${f(y)}Q${f(x)} ${f(y)} ${f(x)} ${f(y + r * 2)}Q${f(x)} ${f(y)} ${f(x - r * 2)} ${f(y)}Q${f(x)} ${f(y)} ${f(x)} ${f(y - r * 2)}Z" fill="#fff"/>`;
}

// The subtier crown: 1, 3 or 5 spikes behind the top edge, on the 128 grid.
const CROWNS = {
  1: [{ x: 0, h: 22, w: 10 }],
  2: [
    { x: -17, h: 14, w: 8 },
    { x: 0, h: 24, w: 10 },
    { x: 17, h: 14, w: 8 },
  ],
  3: [
    { x: -28, h: 10, w: 7 },
    { x: -15, h: 18, w: 8 },
    { x: 0, h: 27, w: 10 },
    { x: 15, h: 18, w: 8 },
    { x: 28, h: 10, w: 7 },
  ],
};

function crown(t, n, g, top, k) {
  return CROWNS[n]
    .map((c) => {
      const s = { x: c.x * k, h: c.h * k, w: c.w * k };
      const x = CX + s.x;
      const base = top + 14 * k;
      const tip = top + 8 - s.h;
      return `<path d="M${f(x - s.w)} ${f(base)}L${f(x)} ${f(tip)}L${f(x + s.w)} ${f(base)}Z" fill="url(#${g}-w)" stroke="${t.rim}" stroke-width="2.2" stroke-linejoin="round"/><path d="M${f(x)} ${f(tip)}L${f(x + s.w)} ${f(base)}L${f(x)} ${f(base)}Z" fill="${NAVY}" fill-opacity=".22"/><path d="M${f(x)} ${f(tip)}L${f(x - s.w)} ${f(base)}L${f(x)} ${f(base)}Z" fill="#fff" fill-opacity=".28"/>`;
    })
    .join("");
}

function defs(t, g) {
  const stops = t.prism
    ? `<stop offset="0" stop-color="${t.hi}"/><stop offset=".5" stop-color="${t.mid}"/><stop offset="1" stop-color="${t.lo}"/>`
    : `<stop offset="0" stop-color="${t.hi}"/><stop offset=".45" stop-color="${t.mid}"/><stop offset="1" stop-color="${t.lo}"/>`;
  return `<linearGradient id="${g}-m" x1="0" y1="0" x2="1" y2="1">${stops}</linearGradient><linearGradient id="${g}-w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${t.hi}"/><stop offset="1" stop-color="${t.prism ? t.mid : t.lo}"/></linearGradient><linearGradient id="${g}-s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".45"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient><linearGradient id="${g}-p" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#16395F"/><stop offset="1" stop-color="#061A2E"/></linearGradient><radialGradient id="${g}-l" cx=".5" cy=".5" r=".55"><stop offset="0" stop-color="${t.lit}" stop-opacity=".45"/><stop offset="1" stop-color="${t.lit}" stop-opacity="0"/></radialGradient>`;
}

// The frame and its plate on the 64 grid. `full` adds the faceted bevel and plate glow.
function core(t, n, g, full) {
  const parts = [
    `<path d="${t.shape}" fill="url(#${g}-m)" stroke="${t.rim}" stroke-width="2" stroke-linejoin="round"/>`,
  ];
  if (full) {
    // Alternate light and dark wedges from the plate centre read as a cut metal bevel.
    const [cx, cy] = t.pc;
    const wedges = [];
    const n2 = t.facets;
    for (let i = 0; i < n2; i++) {
      const a0 = (2 * Math.PI * i) / n2 - Math.PI / 2 + Math.PI / n2;
      const a1 = a0 + (2 * Math.PI) / n2;
      const p = (a) => `${f(cx + 60 * Math.cos(a))} ${f(cy + 60 * Math.sin(a))}`;
      const light = Math.sin((a0 + a1) / 2 + Math.PI / 4) < 0;
      wedges.push(
        `<path d="M${cx} ${cy}L${p(a0)}L${p(a1)}Z" fill="${light ? "#fff" : NAVY}" fill-opacity="${i % 2 ? (light ? ".34" : ".24") : light ? ".16" : ".1"}"/>`,
      );
    }
    parts.push(
      `<clipPath id="${g}-c"><path d="${t.shape}"/></clipPath><g clip-path="url(#${g}-c)">${wedges.join("")}<path d="${t.shape}" fill="none" stroke="#fff" stroke-opacity=".45" stroke-width="3"/></g>`,
    );
  }
  parts.push(`<path d="${t.shape}" fill="url(#${g}-s)"/>`);
  if (t.cuts)
    parts.push(
      `<path d="${t.cuts}" fill="none" stroke="#fff" stroke-opacity=".4" stroke-width="1.1" stroke-linejoin="round"/>`,
    );
  if (full)
    parts.push(
      `${plateOf(t)} fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="3.2" stroke-linejoin="round"/>`,
    );
  parts.push(
    `${plateOf(t)} fill="url(#${g}-p)" stroke="${t.rim}" stroke-width="1.5" stroke-linejoin="round"/>`,
  );
  if (full) parts.push(`${plateOf(t)} fill="url(#${g}-l)"/>`);
  parts.push(centreGem(t, n, full));
  return parts.join("");
}

// A faceted kite blade from (bx, by) out to its tip: a light upper half and a shaded lower
// half, so wings read as cut metal like the frame.
function blade(bx, by, a, l, w, side) {
  const r = (a * Math.PI) / 180;
  const dx = -side * Math.cos(r);
  const dy = -Math.sin(r);
  const nx = -dy * side;
  const ny = dx * side;
  const at = (k, o) => `${f(bx + dx * l * k + nx * o)} ${f(by + dy * l * k + ny * o)}`;
  const tip = at(1, 0);
  const base = at(0, 0);
  const up = at(0.38, w);
  const down = at(0.38, -w);
  return {
    outline: `M${base}L${up}L${tip}L${down}Z`,
    light: `M${base}L${up}L${tip}Z`,
    dark: `M${base}L${down}L${tip}Z`,
  };
}

function gem(x, y, rx, ry, t, g) {
  return `<path d="M${f(x)} ${f(y - ry)}L${f(x + rx)} ${f(y)}L${f(x)} ${f(y + ry)}L${f(x - rx)} ${f(y)}Z" fill="${t.lit}" stroke="${t.rim}" stroke-width="2" stroke-linejoin="round"/><path d="M${f(x)} ${f(y - ry)}L${f(x + rx)} ${f(y)}L${f(x)} ${f(y)}Z" fill="#fff" fill-opacity=".6"/><path d="M${f(x)} ${f(y + ry)}L${f(x - rx)} ${f(y)}L${f(x)} ${f(y)}Z" fill="${NAVY}" fill-opacity=".25"/>`;
}

// Wing length grows with the subtier.
const WING_REACH = { 1: 0.78, 2: 0.89, 3: 1 };

function ornamentBack(t, n, g) {
  const out = [];
  if (t.halo) {
    const rays = [];
    for (let i = 0; i < 12; i++) {
      const a = (Math.PI * 2 * i) / 12 + Math.PI / 12;
      const p = (r, da) => `${f(CX + r * Math.cos(a + da))} ${f(CY + r * Math.sin(a + da))}`;
      rays.push(`M${p(40, -0.09)}L${p(63, 0)}L${p(40, 0.09)}Z`);
    }
    out.push(`<path d="${rays.join("")}" fill="${t.hi}" fill-opacity=".35"/>`);
    out.push(
      `<circle cx="${CX}" cy="${CY}" r="52" fill="none" stroke="url(#${g}-m)" stroke-width="4"/><circle cx="${CX}" cy="${CY}" r="52" fill="none" stroke="${t.rim}" stroke-width="1" stroke-opacity=".6"/>`,
    );
  }
  out.push(crown(t, n, g, FRAME_TOP, 1));
  for (const side of [1, -1]) {
    // The longest, highest blade comes first so lower blades overlap it.
    for (const b of t.wings ?? []) {
      const k = blade(CX - side * 22, CY + 4, b.a, b.l * WING_REACH[n], b.w, side);
      out.push(
        `<path d="${k.outline}" fill="url(#${g}-w)" stroke="${t.rim}" stroke-width="2.2" stroke-linejoin="round"/><path d="${k.light}" fill="#fff" fill-opacity=".3"/><path d="${k.dark}" fill="${NAVY}" fill-opacity=".22"/>`,
      );
    }
  }
  if (n >= 3) {
    out.push(
      `<path d="M${CX - 10} ${f(FRAME_BOTTOM - 8)}L${CX} ${f(FRAME_BOTTOM + 15)}L${CX + 10} ${f(FRAME_BOTTOM - 8)}Z" fill="url(#${g}-w)" stroke="${t.rim}" stroke-width="2.2" stroke-linejoin="round"/>`,
    );
  }
  if (t.studs) {
    for (const x of [CX - 40, CX + 40])
      out.push(
        `<circle cx="${x}" cy="${CY}" r="5.5" fill="url(#${g}-w)" stroke="${t.rim}" stroke-width="2"/>`,
      );
  }
  return out.join("");
}

function ornamentFront(t, n, g) {
  const out = [];
  if (n >= 2) out.push(gem(CX, FRAME_TOP + 1, n >= 3 ? 8 : 6.5, n >= 3 ? 10 : 8.5, t, g));
  if (n >= 3) out.push(gem(CX, FRAME_BOTTOM + 5, 5, 7, t, g));
  if (t.halo) {
    for (const [x, y, r] of [
      [CX + 44, CY - 42, 4],
      [CX - 40, CY + 44, 3],
    ]) {
      out.push(sparkle(x, y, r));
    }
  }
  return out.join("");
}

function fullBody(t, n, g) {
  return `<defs>${defs(t, g)}</defs>${ornamentBack(t, n, g)}<g transform="${toFull}">${core(t, n, g, true)}</g>${ornamentFront(t, n, g)}`;
}

// The small cut: a bigger frame, the gem and a bolder crown, no wings or halo.
const KS = 1.55;
const CYS = 77;
const SMALL_TOP = CYS - 28 * KS;
function smallBody(t, n, g) {
  return `<defs>${defs(t, g)}</defs>${crown(t, n, g, SMALL_TOP, 1.5)}<g transform="translate(${f(CX - 32 * KS)} ${f(CYS - 32 * KS)}) scale(${KS})">${core(t, n, g, false)}</g>`;
}

mkdirSync(join(outDir, "small"), { recursive: true });
const all = [];
for (const t of TIERS) {
  for (const n of SUBTIERS) {
    const id = `${t.id}-${n}`;
    const label = `${t.name} ${n}`;
    all.push({ t, n, id, label });
    writeFileSync(
      join(outDir, `${id}.svg`),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128" role="img" aria-label="${label}"><title>${label}</title>${fullBody(t, n, id)}</svg>\n`,
    );
    writeFileSync(
      join(outDir, "small", `${id}.svg`),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="64" height="64" role="img" aria-label="${label}"><title>${label}</title>${smallBody(t, n, `${id}-s`)}</svg>\n`,
    );
  }
}

// One sprite per mock. Kept at 0x0 rather than display:none, which drops its gradients.
const sprite = `<svg aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">${all
  .map(
    ({ t, n, id, label }) =>
      `<symbol id="rk-${id}" viewBox="0 0 128 128"><title>${label}</title>${fullBody(t, n, `rk-${id}`)}</symbol><symbol id="rks-${id}" viewBox="0 0 128 128"><title>${label}</title>${smallBody(t, n, `rks-${id}`)}</symbol>`,
  )
  .join("")}</svg>`;

for (const file of readdirSync(mockDir)) {
  if (!file.endsWith(".html") || file === "ranks.html") continue;
  const path = join(mockDir, file);
  const src = readFileSync(path, "utf8");
  if (!src.includes("<!--ranks:start-->")) continue;
  writeFileSync(
    path,
    src.replace(
      /<!--ranks:start-->[\s\S]*?<!--ranks:end-->/,
      `<!--ranks:start-->${sprite}<!--ranks:end-->`,
    ),
  );
}

// The sheet: every emblem at 20, 40 and 128 on the light and the navy ground.
const cell = (size) =>
  TIERS.map(
    (t) =>
      `<div class="tier"><span>${t.name}</span><div class="set">${SUBTIERS.map((n) => `<svg class="rk" width="${size}" height="${size}" role="img" aria-label="${t.name} ${n}"><use href="#${size <= 24 ? "rks" : "rk"}-${t.id}-${n}"/></svg>`).join("")}</div></div>`,
  ).join("");
const ground = (cls, name) =>
  `<section class="${cls}"><h2>${name}</h2>${[20, 40]
    .map((s) => `<h3>${s} px${s <= 24 ? ", small cut" : ""}</h3><div class="grid">${cell(s)}</div>`)
    .join("")}<h3>128 px</h3><div class="grid big">${cell(128)}</div></section>`;
const sheet = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rank emblems</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Host+Grotesk:wght@400..600&family=JetBrains+Mono:wght@400..500&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box}html,body{margin:0}
body{font:14px/1.5 "Host Grotesk",system-ui,sans-serif;color:#0A2540;background:#F6F9FC}
header{padding:20px 32px;border-bottom:1px solid rgba(10,37,64,.12);background:#fff;display:flex;justify-content:space-between;align-items:baseline;gap:24px}
h1{font-size:20px;font-weight:500;margin:0;letter-spacing:-.01em}
header p{margin:0;font:12px/1.5 "JetBrains Mono",monospace;color:#425466}
section{padding:24px 32px 32px}
section.navy{background:#0A2540;color:#fff}
h2{font-size:16px;font-weight:500;margin:0}
h3{font:500 12px/1 "JetBrains Mono",monospace;margin:20px 0 12px;color:#425466}
.navy h3{color:#A9B9CC}
.grid{display:grid;grid-template-columns:repeat(7,1fr);gap:12px 16px}
.tier{display:flex;flex-direction:column;gap:6px}
.tier span{font-size:13px}
.set{display:flex;gap:6px;align-items:center}
.grid.big{grid-template-columns:repeat(2,1fr);gap:16px 32px}
.big .set{gap:4px}
</style>
</head>
<body>
<!--ranks:start-->${sprite}<!--ranks:end-->
<header><h1>Rank emblems</h1><p>Subtier 1 to 3 grows the crown, gem and wings. Full: assets/ranks/&lt;tier&gt;-&lt;n&gt;.svg. Small cut for 16 to 24 px: assets/ranks/small/</p></header>
${ground("light", "On ice gray")}
${ground("navy", "On deep navy")}
</body>
</html>
`;
writeFileSync(join(mockDir, "ranks.html"), sheet);
console.log(`wrote ${all.length} emblems, ${all.length} small cuts, sheet and sprite`);
