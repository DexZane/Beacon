// Generate PWA / home-screen PNG icons from the favicon mark.
// Single source of truth: web/public/favicon.svg (Spencerian B, polygon path).
// Icons are white background + ink mark: iOS Safari fills transparency with
// black for apple-touch-icon and applies its own rounded mask, so the PNGs
// are opaque, square-cornered, and padded for maskable safe zones.
// No blur, no gradient. Zero dependencies (Node stdlib only).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const svg = readFileSync(join(publicDir, "favicon.svg"), "utf8");
const d = svg.match(/<path[^>]*\bd="([^"]+)"/)[1];

// Parse polygon subpaths (M/L/Z only — the mark is a filled outline).
const subpaths = [];
let current = null;
let pendingX = null;
for (const token of d.matchAll(/([MLZ])|(-?\d*\.?\d+)/g)) {
  if (token[1] === "M") {
    current = [];
    subpaths.push(current);
  } else if (token[1] === "Z") {
    current = null;
  } else if (token[1] === "L") {
    // next two numbers form a point
  } else if (current) {
    if (pendingX === null) pendingX = Number(token[2]);
    else {
      current.push([pendingX, Number(token[2])]);
      pendingX = null;
    }
  }
}

const INK = [0x11, 0x18, 0x27];
const BG = [0xff, 0xff, 0xff];
const PAD = 0.2; // maskable safe-zone padding (fraction per side)
const SS = 4; // supersampling for anti-aliasing

function inside(x, y) {
  // Even-odd rule across all subpaths.
  let crossings = 0;
  for (const poly of subpaths) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        crossings++;
      }
    }
  }
  return crossings % 2 === 1;
}

function render(size) {
  const scale = (size * (1 - 2 * PAD)) / 64;
  const offset = size * PAD;
  const raw = Buffer.alloc(size * (1 + size * 3));
  for (let py = 0; py < size; py++) {
    const row = py * (1 + size * 3);
    raw[row] = 0; // filter: none
    for (let px = 0; px < size; px++) {
      let hits = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS - offset) / scale;
          const y = (py + (sy + 0.5) / SS - offset) / scale;
          if (x >= 0 && x <= 64 && y >= 0 && y <= 64 && inside(x, y)) hits++;
        }
      }
      const t = hits / (SS * SS);
      for (let c = 0; c < 3; c++) {
        raw[row + 1 + px * 3 + c] = Math.round(BG[c] + (INK[c] - BG[c]) * t);
      }
    }
  }
  return png(size, size, raw);
}

// Minimal PNG encoder (RGB, 8-bit).
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(width, height, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const [file, size] of [
  ["apple-touch-icon.png", 180],
  ["icon-192.png", 192],
  ["icon-512.png", 512],
]) {
  writeFileSync(join(publicDir, file), render(size));
  console.log(`generated ${file} ${size}x${size}`);
}
