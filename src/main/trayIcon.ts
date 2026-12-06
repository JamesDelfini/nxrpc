import { deflateSync } from 'node:zlib';
import type { TemplateImageRepresentation } from './electronHost';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, payload: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(payload.length, 0);
  const crcInput = Buffer.concat([typeBuf, payload]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, payload, crcBuf]);
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // Filter type: None
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), rowStart + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // Bit depth
  ihdr[9] = 6; // Color type: RGBA
  ihdr[10] = 0; // Compression: deflate
  ihdr[11] = 0; // Filter
  ihdr[12] = 0; // Interlace: none

  const idat = deflateSync(raw);
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function sdRoundedBox(px: number, py: number, cx: number, cy: number, halfW: number, halfH: number, r: number): number {
  const qx = Math.abs(px - cx) - (halfW - r);
  const qy = Math.abs(py - cy) - (halfH - r);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return outside + inside - r;
}

function sdSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom === 0 ? 0 : Math.max(0, Math.min(1, (pax * bax + pay * bay) / denom));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

/** Computes [0, 1] alpha coverage for Variant B's framed Switch silhouette in an 18x18 coordinate space. */
function sampleSwitchIconAlpha(x: number, y: number, pixelWidth: number): number {
  const aa = Math.max(0.35, pixelWidth * 0.75);
  const strokeHalf = 0.75;

  // Rounded Switch console frame: x=2..16, y=4..14, rx=3 -> center (9, 9), half=(7, 5)
  const frameDist = Math.abs(sdRoundedBox(x, y, 9, 9, 7, 5, 3)) - strokeHalf;
  // Joy-Con seam dividers at x=6 and x=12
  const leftDividerDist = sdSegment(x, y, 6, 4.5, 6, 13.5) - strokeHalf;
  const rightDividerDist = sdSegment(x, y, 12, 4.5, 12, 13.5) - strokeHalf;
  // Asymmetric analog stick dots: (4, 7.5) and (14, 10.5), r=0.95
  const leftStickDist = Math.hypot(x - 4, y - 7.5) - 0.95;
  const rightStickDist = Math.hypot(x - 14, y - 10.5) - 0.95;

  const sdf = Math.min(frameDist, leftDividerDist, rightDividerDist, leftStickDist, rightStickDist);
  return Math.max(0, Math.min(1, 0.5 - sdf / aa));
}

type RgbColor = readonly [number, number, number];

const MACOS_TEMPLATE_RGB: RgbColor = [0, 0, 0];
const WINDOWS_DARK_TASKBAR_RGB: RgbColor = [255, 255, 255];
const WINDOWS_LIGHT_TASKBAR_RGB: RgbColor = [24, 26, 31];

function renderSwitchIconPng(size: number, rgb: RgbColor): Buffer {
  const rgba = new Uint8Array(size * size * 4);
  const scale = 18 / size;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const alpha = sampleSwitchIconAlpha((px + 0.5) * scale, (py + 0.5) * scale, scale);
      const idx = (py * size + px) * 4;
      rgba[idx] = rgb[0];
      rgba[idx + 1] = rgb[1];
      rgba[idx + 2] = rgb[2];
      rgba[idx + 3] = Math.round(alpha * 255);
    }
  }
  return encodeRgbaPng(size, size, rgba);
}

/** Generates 1x (18x18) and 2x (36x36) pure-black PNG buffers for the macOS template tray icon. */
export function createSwitchTemplateRepresentations(): TemplateImageRepresentation[] {
  return [
    { width: 18, height: 18, pngBuffer: renderSwitchIconPng(18, MACOS_TEMPLATE_RGB), scaleFactor: 1 },
    { width: 36, height: 36, pngBuffer: renderSwitchIconPng(36, MACOS_TEMPLATE_RGB), scaleFactor: 2 },
  ];
}

/** Generates 1x/1.5x/2x monochrome Switch PNG buffers tuned for Windows dark or light taskbars. */
export function createSwitchWindowsTrayRepresentations(
  theme: 'dark' | 'light',
): TemplateImageRepresentation[] {
  const rgb = theme === 'dark' ? WINDOWS_DARK_TASKBAR_RGB : WINDOWS_LIGHT_TASKBAR_RGB;
  return [
    { width: 16, height: 16, pngBuffer: renderSwitchIconPng(16, rgb), scaleFactor: 1 },
    { width: 24, height: 24, pngBuffer: renderSwitchIconPng(24, rgb), scaleFactor: 1.5 },
    { width: 32, height: 32, pngBuffer: renderSwitchIconPng(32, rgb), scaleFactor: 2 },
  ];
}
