import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function renderPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const rCorner = size * 0.24;
  const cx = size / 2;
  const cy = size / 2;
  const dotR = size * 0.08;
  const pad = size * 0.27;
  const arm = size * 0.14;
  const stroke = Math.max(1.5, size * 0.042);

  for (let y = 0; y < size; y++) {
    const rowOff = y * (1 + size * 4);
    raw[rowOff] = 0;
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const qx = Math.abs(px - cx) - (size / 2 - rCorner);
      const qy = Math.abs(py - cy) - (size / 2 - rCorner);
      const sdf =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
        Math.min(Math.max(qx, qy), 0) -
        rCorner;
      if (sdf > 0.7) continue;
      const alpha =
        sdf > -0.7 ? Math.round(((0.7 - sdf) / 1.4) * 255) : 255;

      let R = 8;
      let G = 8;
      let B = 10;
      if (sdf > -Math.max(1.5, size * 0.03)) {
        R = 224;
        G = 145;
        B = 50;
      }
      const dDot = Math.hypot(px - cx, py - cy);
      if (dDot <= dotR) {
        R = 224;
        G = 145;
        B = 50;
      }
      const ax = Math.abs(px - cx);
      const ay = Math.abs(py - cy);
      const outer = size / 2 - pad;
      const inner = outer - arm;
      const inH =
        Math.abs(ay - outer) <= stroke / 2 &&
        ax >= inner &&
        ax <= outer + stroke / 2;
      const inV =
        Math.abs(ax - outer) <= stroke / 2 &&
        ay >= inner &&
        ay <= outer + stroke / 2;
      if (inH || inV) {
        R = 244;
        G = 243;
        B = 239;
      }

      const o = rowOff + 1 + x * 4;
      raw[o] = R;
      raw[o + 1] = G;
      raw[o + 2] = B;
      raw[o + 3] = alpha;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const sizes = [256, 48, 32, 16];
const pngs = sizes.map(renderPng);
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);

let offset = 6 + sizes.length * 16;
const entries = [];
for (let i = 0; i < sizes.length; i++) {
  const s = sizes[i];
  const p = pngs[i];
  const e = Buffer.alloc(16);
  e[0] = s === 256 ? 0 : s;
  e[1] = s === 256 ? 0 : s;
  e.writeUInt16LE(1, 4);
  e.writeUInt16LE(32, 6);
  e.writeUInt32LE(p.length, 8);
  e.writeUInt32LE(offset, 12);
  entries.push(e);
  offset += p.length;
}

const outDir = path.join(process.cwd(), "public");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, "blank.ico"),
  Buffer.concat([header, ...entries, ...pngs])
);
console.log("Generated public/blank.ico");
