import { deflateSync } from "node:zlib";

/**
 * Cover art for generated songs: an abstract PNG drawn from the song's
 * title and genre, so every song has its own picture without an image
 * model. The palette follows the genre; the shapes follow the title.
 */

const GENRE_HUES: Record<string, number> = {
  pop: 320, "hip-hop": 35, rock: 0, electronic: 190, "r&b": 275, jazz: 45, country: 25, latin: 15,
  "k-pop": 300, classical: 210, reggae: 120, metal: 250, "lo-fi": 160, folk: 80,
};

/** FNV-1a: a small, stable hash. */
export function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function rng(seed: number): () => number {
  let a = seed || 1;
  return () => {
    a ^= a << 13;
    a ^= a >>> 17;
    a ^= a << 5;
    return ((a >>> 0) % 100000) / 100000;
  };
}

function hsl(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** Encode RGB pixels as a PNG. */
export function encodePng(width: number, height: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0; // no filter
    rgb.subarray(y * width * 3, (y + 1) * width * 3).forEach((v, i) => (raw[y * (width * 3 + 1) + 1 + i] = v));
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Draw a cover: a two-colour gradient with soft circles and rings. */
export function coverArt(title: string, genre: string, size = 512): Buffer {
  const seed = hash(`${genre}|${title}`);
  const r = rng(seed);
  const base = GENRE_HUES[genre.toLowerCase()] ?? hash(genre) % 360;
  const hue = base + (r() - 0.5) * 40;
  const top = hsl(hue, 0.65, 0.22 + r() * 0.1);
  const bottom = hsl(hue + 20 + r() * 35, 0.7, 0.45 + r() * 0.1);
  const shapes = Array.from({ length: 3 + Math.floor(r() * 4) }, () => ({
    x: r() * size,
    y: r() * size,
    rad: size * (0.08 + r() * 0.3),
    ring: r() < 0.45,
    colour: hsl(hue + (r() - 0.5) * 120, 0.8, 0.55 + r() * 0.25),
    alpha: 0.25 + r() * 0.35,
  }));
  const px = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++) {
    const t = y / (size - 1);
    for (let x = 0; x < size; x++) {
      const d = (x / size) * 0.15;
      let c = [0, 1, 2].map((i) => top[i]! + (bottom[i]! - top[i]!) * Math.min(1, t + d));
      for (const s of shapes) {
        const dist = Math.hypot(x - s.x, y - s.y);
        const inside = s.ring ? Math.abs(dist - s.rad) < size * 0.012 : dist < s.rad;
        if (!inside) continue;
        const edge = s.ring ? 1 : Math.min(1, (s.rad - dist) / 3); // anti-alias the disc edge
        const a = s.alpha * edge;
        c = c.map((v, i) => v * (1 - a) + s.colour[i]! * a);
      }
      const o = (y * size + x) * 3;
      px[o] = c[0]!;
      px[o + 1] = c[1]!;
      px[o + 2] = c[2]!;
    }
  }
  return encodePng(size, size, px);
}
