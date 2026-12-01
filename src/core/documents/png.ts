/**
 * Minimal PNG encoding for RGBA pixels (e.g. images taken out of a PDF), with downscaling.
 * Uses only zlib, so it works in any Node host without native modules.
 */
import { deflateSync } from 'zlib';

export interface Rgba {
  width: number;
  height: number;
  /** width * height * 4 bytes */
  data: Uint8Array | Uint8ClampedArray;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** Shrink so that the longer side is at most `maxSide` (area averaging). Returns the input when small enough. */
export function downscale(img: Rgba, maxSide: number): Rgba {
  const { width: w, height: h, data } = img;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  if (scale >= 1) {
    return img;
  }
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));
  const out = new Uint8Array(tw * th * 4);
  for (let ty = 0; ty < th; ty++) {
    const y0 = Math.floor((ty * h) / th);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * h) / th));
    for (let tx = 0; tx < tw; tx++) {
      const x0 = Math.floor((tx * w) / tw);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * w) / tw));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let y = y0; y < y1; y++) {
        let i = (y * w + x0) * 4;
        for (let x = x0; x < x1; x++, i += 4) {
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          a += data[i + 3];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (ty * tw + tx) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = a / n;
    }
  }
  return { width: tw, height: th, data: out };
}

/**
 * Encode as PNG, choosing the smallest fitting colour type: greyscale for opaque grey images
 * (typical of scanned pages), RGB for opaque colour images, RGBA otherwise.
 */
export function encodePng(img: Rgba): Buffer {
  const { width: w, height: h, data } = img;
  let opaque = true;
  let grey = true;
  for (let i = 0; i < w * h * 4 && (opaque || grey); i += 4) {
    if (data[i + 3] !== 255) {
      opaque = false;
    }
    if (data[i] !== data[i + 1] || data[i] !== data[i + 2]) {
      grey = false;
    }
  }
  const [colorType, channels] = opaque ? (grey ? [0, 1] : [2, 3]) : [6, 4];
  const stride = w * channels + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    let o = y * stride + 1; // filter byte 0 (none)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (channels === 1) {
        raw[o++] = data[i];
      } else {
        raw[o++] = data[i];
        raw[o++] = data[i + 1];
        raw[o++] = data[i + 2];
        if (channels === 4) {
          raw[o++] = data[i + 3];
        }
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
