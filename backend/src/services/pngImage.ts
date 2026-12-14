import { deflateSync, inflateSync } from "node:zlib";
import type { PdfImage } from "./simplePdf.js";

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilter(raw: Buffer, width: number, bpp: number, height: number): Buffer {
  const stride = width * bpp;
  if (raw.length < (stride + 1) * height) throw new Error("truncated PNG");
  const out = Buffer.alloc(stride * height);
  let src = 0;
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const type = raw[src++]!;
    const row = Buffer.alloc(stride);
    raw.copy(row, 0, src, src + stride);
    src += stride;
    for (let i = 0; i < stride; i++) {
      const x = row[i]!;
      const a = i >= bpp ? row[i - bpp]! : 0;
      const b = prev[i]!;
      const c = i >= bpp ? prev[i - bpp]! : 0;
      let recon = x;
      if (type === 1) recon = (x + a) & 255;
      else if (type === 2) recon = (x + b) & 255;
      else if (type === 3) recon = (x + ((a + b) >> 1)) & 255;
      else if (type === 4) recon = (x + paeth(a, b, c)) & 255;
      else if (type !== 0) throw new Error(`Unsupported PNG filter ${type}`);
      row[i] = recon;
    }
    row.copy(out, y * stride);
    prev = row;
  }
  return out;
}

/** Decode an 8-bit PNG into a PDF image (RGB, Flate; alpha as SMask). */
export function readPng(data: Buffer): PdfImage | null {
  if (data.length < 24 || !PNG_SIG.equals(data.subarray(0, 8))) return null;
  let i = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idats: Buffer[] = [];
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;
  while (i + 12 <= data.length) {
    const len = data.readUInt32BE(i);
    const type = data.toString("latin1", i + 4, i + 8);
    const chunk = data.subarray(i + 8, i + 8 + len);
    i += 12 + len;
    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8]!;
      colorType = chunk[9]!;
      interlace = chunk[12]!;
    } else if (type === "PLTE") palette = Buffer.from(chunk);
    else if (type === "tRNS") trns = Buffer.from(chunk);
    else if (type === "IDAT") idats.push(Buffer.from(chunk));
    else if (type === "IEND") break;
  }
  if (!width || !height || bitDepth !== 8 || interlace !== 0 || idats.length === 0) return null;
  const bpp = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!bpp) return null;
  let pixels: Buffer;
  try {
    pixels = unfilter(inflateSync(Buffer.concat(idats)), width, bpp, height);
  } catch {
    return null;
  }
  const rgb = Buffer.alloc(width * height * 3);
  const alpha = Buffer.alloc(width * height);
  alpha.fill(255);
  let hasAlpha = false;
  for (let p = 0; p < width * height; p++) {
    const o = p * bpp;
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 255;
    if (colorType === 0) {
      r = g = b = pixels[o]!;
    } else if (colorType === 2) {
      r = pixels[o]!;
      g = pixels[o + 1]!;
      b = pixels[o + 2]!;
    } else if (colorType === 3) {
      const idx = pixels[o]!;
      if (!palette || idx * 3 + 2 >= palette.length) continue;
      r = palette[idx * 3]!;
      g = palette[idx * 3 + 1]!;
      b = palette[idx * 3 + 2]!;
      if (trns && idx < trns.length) a = trns[idx]!;
    } else if (colorType === 4) {
      r = g = b = pixels[o]!;
      a = pixels[o + 1]!;
    } else {
      r = pixels[o]!;
      g = pixels[o + 1]!;
      b = pixels[o + 2]!;
      a = pixels[o + 3]!;
    }
    rgb[p * 3] = r;
    rgb[p * 3 + 1] = g;
    rgb[p * 3 + 2] = b;
    alpha[p] = a;
    if (a < 255) hasAlpha = true;
  }
  return {
    data: deflateSync(rgb),
    width,
    height,
    components: 3,
    filter: "FlateDecode",
    smask: hasAlpha ? deflateSync(alpha) : undefined,
  };
}
