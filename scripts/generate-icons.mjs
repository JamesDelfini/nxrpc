#!/usr/bin/env node
/**
 * Reproducible pure-Node icon generator for nxrpc.
 *
 * Generates matching Switch-silhouette application icons (dark rounded badge framing
 * Variant B's Switch console silhouette from src/main/trayIcon.ts) for:
 *   - Windows multi-size icon: assets/icons/nxrpc.ico (16, 24, 32, 48, 64, 128 DIB + 256 PNG)
 *   - macOS iconset container: assets/icons/nxrpc.icns (16..1024 PNG chunks)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_DIR = path.join(ROOT_DIR, 'assets', 'icons');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const ICNS_ENTRIES = [
  { type: 'icp4', size: 16 },
  { type: 'ic11', size: 32 },
  { type: 'icp5', size: 32 },
  { type: 'ic12', size: 64 },
  { type: 'icp6', size: 64 },
  { type: 'ic07', size: 128 },
  { type: 'ic13', size: 256 },
  { type: 'ic08', size: 256 },
  { type: 'ic14', size: 512 },
  { type: 'ic09', size: 512 },
  { type: 'ic10', size: 1024 },
];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let bit = 0; bit < 8; bit += 1) {
      c = (c & 1) !== 0 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, payload) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(payload.length, 0);
  const crcInput = Buffer.concat([typeBuf, payload]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, payload, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // Filter: None
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), rowStart + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // Bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIcoDib(size, rgba) {
  const headerSize = 40;
  const xorSize = size * size * 4;
  const andRowStride = Math.ceil(size / 32) * 4;
  const andSize = andRowStride * size;
  const buf = Buffer.alloc(headerSize + xorSize + andSize);

  buf.writeUInt32LE(headerSize, 0);
  buf.writeInt32LE(size, 4);
  buf.writeInt32LE(size * 2, 8);
  buf.writeUInt16LE(1, 12); // biPlanes
  buf.writeUInt16LE(32, 14); // biBitCount
  buf.writeUInt32LE(0, 16); // BI_RGB
  buf.writeUInt32LE(xorSize + andSize, 20);

  let xorOffset = headerSize;
  for (let y = size - 1; y >= 0; y -= 1) {
    for (let x = 0; x < size; x += 1) {
      const srcIdx = (y * size + x) * 4;
      buf[xorOffset] = rgba[srcIdx + 2]; // B
      buf[xorOffset + 1] = rgba[srcIdx + 1]; // G
      buf[xorOffset + 2] = rgba[srcIdx]; // R
      buf[xorOffset + 3] = rgba[srcIdx + 3]; // A
      xorOffset += 4;
    }
  }

  const andBase = headerSize + xorSize;
  for (let y = size - 1; y >= 0; y -= 1) {
    const rowOffset = andBase + (size - 1 - y) * andRowStride;
    for (let x = 0; x < size; x += 1) {
      const alpha = rgba[(y * size + x) * 4 + 3];
      if (alpha < 128) {
        buf[rowOffset + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }

  return buf;
}

function clamp01(value) {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function sdRoundedBox(px, py, cx, cy, halfW, halfH, r) {
  const qx = Math.abs(px - cx) - (halfW - r);
  const qy = Math.abs(py - cy) - (halfH - r);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return outside + inside - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom === 0 ? 0 : clamp01((pax * bax + pay * bay) / denom);
  return Math.hypot(pax - bax * h, pay - bay * h);
}

/**
 * Renders the nxrpc app icon as an RGBA Uint8Array:
 * a sleek dark rounded badge framing Variant B's Switch console silhouette.
 */
function renderAppIconRgba(size) {
  const rgba = new Uint8Array(size * size * 4);
  const pxStep = 1 / size;
  const aa = Math.max(pxStep * 1.15, 0.0012);

  // Switch silhouette mapped from 18x18 trayIcon coordinate space onto the badge
  const switchSpan = 0.72;
  const switchScale = 18 / switchSpan;
  const switchAa = Math.max(0.28, (switchScale / size) * 0.9);
  const strokeHalf = size <= 24 ? 0.92 : 0.78;

  for (let py = 0; py < size; py += 1) {
    const ny = (py + 0.5) * pxStep;
    for (let px = 0; px < size; px += 1) {
      const nx = (px + 0.5) * pxStep;

      // Outer rounded square badge (macOS HIG / Windows 11 proportions)
      const badgeDist = sdRoundedBox(nx, ny, 0.5, 0.5, 0.435, 0.435, 0.195);
      const badgeAlpha = clamp01(0.5 - badgeDist / aa);
      if (badgeAlpha <= 0) {
        continue;
      }

      // Dark slate gradient background (#242938 top -> #131620 bottom)
      const gradT = clamp01((ny - 0.065) / 0.87);
      let r = lerp(36, 19, gradT);
      let g = lerp(41, 22, gradT);
      let b = lerp(56, 32, gradT);

      // Subtle radial glow behind the Switch silhouette for depth
      const glowDist = Math.hypot((nx - 0.5) * 1.1, (ny - 0.46) * 1.25);
      const glow = clamp01(1 - glowDist / 0.55) * 0.14;
      r = lerp(r, 98, glow);
      g = lerp(g, 118, glow);
      b = lerp(b, 214, glow);

      // Subtle inner rim stroke along the rounded badge edge
      const rimThickness = Math.max(0.016, pxStep * 1.2);
      const rimDist = Math.abs(badgeDist + rimThickness * 0.65) - rimThickness * 0.5;
      const rimMask = clamp01(0.5 - rimDist / aa) * badgeAlpha;
      const rimStrength = lerp(0.16, 0.05, gradT) * rimMask;
      r = lerp(r, 255, rimStrength);
      g = lerp(g, 255, rimStrength);
      b = lerp(b, 255, rimStrength);

      // Variant B Switch silhouette geometry in 18x18 space
      const sx = (nx - 0.5) * switchScale + 9;
      const sy = (ny - 0.5) * switchScale + 9;

      const consoleBoxDist = sdRoundedBox(sx, sy, 9, 9, 7, 5, 3);

      // Subtle Joy-Con tinted interior fills inside the console silhouette
      const interiorMask = clamp01(0.5 - consoleBoxDist / switchAa);
      if (interiorMask > 0) {
        if (sx < 6) {
          // Left Joy-Con subtle crimson-coral tint
          const t = 0.24 * interiorMask;
          r = lerp(r, 238, t);
          g = lerp(g, 78, t);
          b = lerp(b, 92, t);
        } else if (sx > 12) {
          // Right Joy-Con subtle cyan-blue tint
          const t = 0.24 * interiorMask;
          r = lerp(r, 56, t);
          g = lerp(g, 189, t);
          b = lerp(b, 248, t);
        } else {
          // Center screen recessed dark glass tint
          const t = 0.42 * interiorMask;
          r = lerp(r, 12, t);
          g = lerp(g, 14, t);
          b = lerp(b, 20, t);
        }
      }

      const frameDist = Math.abs(consoleBoxDist) - strokeHalf;
      const leftDividerDist = sdSegment(sx, sy, 6, 4.5, 6, 13.5) - strokeHalf;
      const rightDividerDist = sdSegment(sx, sy, 12, 4.5, 12, 13.5) - strokeHalf;
      const leftStickDist = Math.hypot(sx - 4, sy - 7.5) - 0.98;
      const rightStickDist = Math.hypot(sx - 14, sy - 10.5) - 0.98;

      const silhouetteDist = Math.min(
        frameDist,
        leftDividerDist,
        rightDividerDist,
        leftStickDist,
        rightStickDist,
      );
      const silhouetteAlpha = clamp01(0.5 - silhouetteDist / switchAa);

      // Crisp off-white Switch silhouette (#f4f6fb)
      r = lerp(r, 244, silhouetteAlpha);
      g = lerp(g, 246, silhouetteAlpha);
      b = lerp(b, 251, silhouetteAlpha);

      const idx = (py * size + px) * 4;
      rgba[idx] = Math.round(r);
      rgba[idx + 1] = Math.round(g);
      rgba[idx + 2] = Math.round(b);
      rgba[idx + 3] = Math.round(badgeAlpha * 255);
    }
  }

  return rgba;
}

function buildIco(rgbaBySize, pngBySize) {
  const entries = ICO_SIZES.map((size) => ({
    size,
    data: size >= 256 ? pngBySize.get(size) : encodeIcoDib(size, rgbaBySize.get(size)),
  }));

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // Type: ICO
  header.writeUInt16LE(entries.length, 4);

  const dirEntries = [];
  let dataOffset = 6 + entries.length * 16;

  for (const entry of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = entry.size >= 256 ? 0 : entry.size;
    dir[1] = entry.size >= 256 ? 0 : entry.size;
    dir[2] = 0; // Color count
    dir[3] = 0; // Reserved
    dir.writeUInt16LE(1, 4); // Color planes
    dir.writeUInt16LE(32, 6); // Bits per pixel
    dir.writeUInt32LE(entry.data.length, 8);
    dir.writeUInt32LE(dataOffset, 12);
    dirEntries.push(dir);
    dataOffset += entry.data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((entry) => entry.data)]);
}

function buildIcns(pngBySize) {
  const chunks = ICNS_ENTRIES.map(({ type, size }) => {
    const png = pngBySize.get(size);
    const chunkHeader = Buffer.alloc(8);
    chunkHeader.write(type, 0, 4, 'ascii');
    chunkHeader.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([chunkHeader, png]);
  });

  const body = Buffer.concat(chunks);
  const fileHeader = Buffer.alloc(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(8 + body.length, 4);
  return Buffer.concat([fileHeader, body]);
}

function main() {
  const allSizes = [...new Set([...ICO_SIZES, ...ICNS_ENTRIES.map((entry) => entry.size)])].sort(
    (a, b) => a - b,
  );
  const rgbaBySize = new Map();
  const pngBySize = new Map();

  for (const size of allSizes) {
    const rgba = renderAppIconRgba(size);
    rgbaBySize.set(size, rgba);
    if (size >= 256 || ICNS_ENTRIES.some((entry) => entry.size === size)) {
      pngBySize.set(size, encodeRgbaPng(size, size, rgba));
    }
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const icoPath = path.join(OUTPUT_DIR, 'nxrpc.ico');
  const icnsPath = path.join(OUTPUT_DIR, 'nxrpc.icns');
  const icoBuffer = buildIco(rgbaBySize, pngBySize);
  const icnsBuffer = buildIcns(pngBySize);

  fs.writeFileSync(icoPath, icoBuffer);
  fs.writeFileSync(icnsPath, icnsBuffer);

  console.log(`Generated ${path.relative(ROOT_DIR, icoPath)} (${icoBuffer.length} bytes)`);
  console.log(`Generated ${path.relative(ROOT_DIR, icnsPath)} (${icnsBuffer.length} bytes)`);
}

main();
