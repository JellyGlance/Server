// Placeholder artwork for the demo server: a PNG with a two-colour gradient and a stripe, coloured
// from a hash of the item id, so every poster looks different and the same item always looks the
// same. No real artwork is ever served.
const crypto = require("node:crypto");
const zlib = require("node:zlib");

const SIZES = { poster: [240, 360], backdrop: [480, 270], square: [200, 200] };
const cache = new Map();
const CACHE_LIMIT = 500;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function hslToRgb(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

function placeholderPng(key, kind = "poster") {
  const cacheKey = `${kind}:${key}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const [width, height] = SIZES[kind] || SIZES.poster;
  const hash = crypto.createHash("md5").update(String(key)).digest();
  const hue = (hash[0] / 255) * 360;
  const top = hslToRgb(hue, 0.55, 0.42);
  const bottom = hslToRgb((hue + 40 + (hash[1] % 80)) % 360, 0.6, 0.16);
  const stripe = hslToRgb((hue + 180) % 360, 0.5, 0.6);
  const stripeAt = 0.55 + (hash[2] / 255) * 0.2;

  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0; // no filter
    const t = y / (height - 1);
    for (let x = 0; x < width; x += 1) {
      const diagonal = (x / width + t) / 2;
      const onStripe = Math.abs(diagonal - stripeAt) < 0.015;
      const offset = row + 1 + x * 3;
      for (let c = 0; c < 3; c += 1) raw[offset + c] = onStripe ? stripe[c] : Math.round(top[c] * (1 - t) + bottom[c] * t);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(cacheKey, png);
  return png;
}

module.exports = { placeholderPng };
