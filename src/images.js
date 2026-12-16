import { createHash } from 'node:crypto';

export const MIME = {
  png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  svg: 'image/svg+xml', mp4: 'video/mp4', webm: 'video/webm',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', weba: 'audio/webm',
};
export const MAX_ASSET_BYTES = 25 * 1024 * 1024;
export const ASSET_NAME = /^[a-f0-9]{20}\.(png|jpg|gif|webp|avif|svg|mp4|webm|mp3|m4a|wav|ogg|flac|weba)$/;
export const SUPPORTED = 'PNG, JPG, GIF, WebP, AVIF, SVG, MP4, WebM, MP3, M4A, WAV, OGG or FLAC';
/** Sound files are shown as a player instead of a picture. */
export const isSound = (name) => /\.(mp3|m4a|wav|ogg|flac|weba)$/.test(name ?? '');

/** Work out the type from the bytes, so a wrong extension can't cause trouble. */
export function sniff(buf) {
  const ascii = (a, b) => buf.toString('latin1', a, b);
  if (ascii(1, 4) === 'PNG') return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (ascii(0, 3) === 'GIF') return 'gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(4, 8) === 'ftyp') {
    if (/avi[fs]/.test(ascii(8, 32))) return 'avif';
    const tracks = handlers(buf);
    return /^M4[AB] /.test(ascii(8, 12)) || (tracks.has('soun') && !tracks.has('vide')) ? 'm4a' : 'mp4';
  }
  if (buf.length > 4 && buf.readUInt32BE(0) === 0x1a45dfa3) { const tracks = webmTracks(buf); return tracks.has(2) && !tracks.has(1) ? 'weba' : 'webm'; }
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'wav';
  if (ascii(0, 4) === 'OggS') return 'ogg';
  if (ascii(0, 4) === 'fLaC') return 'flac';
  if (ascii(0, 3) === 'ID3' || mp3Frame(buf)) return 'mp3';
  if (/<svg[\s>]/i.test(buf.toString('utf8', 0, 4096))) return 'svg';
  return null;
}

/** Pixel size from the file header, or null when it isn't cheap to find. */
export function dimensions(buf, ext) {
  try {
    if (ext === 'png') return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (ext === 'gif') return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    if (ext === 'webp') {
      const kind = buf.toString('latin1', 12, 16);
      if (kind === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (kind === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (kind === 'VP8L') { const b = buf.readUInt32LE(21); return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }; }
    }
    if (ext === 'jpg') return jpegSize(buf);
    if (ext === 'mp4') return mp4Size(buf);
    if (ext === 'webm') return webmSize(buf);
    if (ext === 'svg') {
      const tag = buf.toString('utf8', 0, 4096).match(/<svg[^>]*>/i)?.[0] ?? '';
      const box = tag.match(/viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
      if (box) return { w: +box[1], h: +box[2] };
      const w = tag.match(/\swidth\s*=\s*["']([\d.]+)/i), h = tag.match(/\sheight\s*=\s*["']([\d.]+)/i);
      if (w && h) return { w: +w[1], h: +h[1] };
    }
  } catch { /* truncated header */ }
  return null;
}

function jpegSize(buf) {
  let i = 2, turned = false;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker === 0xff) { i++; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (marker === 0xe1 && buf.toString('latin1', i + 4, i + 8) === 'Exif') turned = exifIsSideways(buf.subarray(i + 10, i + 2 + len));
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const h = buf.readUInt16BE(i + 5), w = buf.readUInt16BE(i + 7);
      return turned ? { w: h, h: w } : { w, h };
    }
    i += 2 + len;
  }
  return null;
}

// Phone photos are often stored sideways with a flag that says to rotate them.
function exifIsSideways(tiff) {
  const le = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const start = le ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  for (let n = 0; n < u16(start); n++) {
    const entry = start + 2 + n * 12;
    if (u16(entry) === 0x0112) return u16(entry + 8) >= 5;
  }
  return false;
}

// An MP4 keeps its picture size in the track header. Sound tracks have size 0.
function mp4Size(buf) {
  for (let at = buf.indexOf('tkhd'); at > 0; at = buf.indexOf('tkhd', at + 4)) {
    const end = at - 4 + buf.readUInt32BE(at - 4);
    const w = Math.round(buf.readUInt32BE(end - 8) / 65536), h = Math.round(buf.readUInt32BE(end - 4) / 65536);
    const turned = buf.readInt32BE(end - 44) === 0; // filmed on a phone held upright
    if (w > 0 && h > 0) return turned ? { w: h, h: w } : { w, h };
  }
  return null;
}

// An MP3 without tags starts with a frame: 11 bits set, then a known layer, rate and sample rate.
// FF FE is left out: it starts most UTF-16 text.
function mp3Frame(buf) {
  return buf.length > 4 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && buf[1] < 0xfe && (buf[1] & 0x18) !== 0x08
    && (buf[1] & 0x06) !== 0 && (buf[2] & 0xf0) !== 0xf0 && (buf[2] & 0x0c) !== 0x0c;
}

// Each MP4 track says what it holds: 'vide' for pictures, 'soun' for sound.
function handlers(buf) {
  const kinds = new Set();
  for (let at = buf.indexOf('hdlr'); at > 0 && at + 16 <= buf.length; at = buf.indexOf('hdlr', at + 4)) kinds.add(buf.toString('latin1', at + 12, at + 16));
  return kinds;
}

// TrackType (0x83) is 1 for video and 2 for audio. Tracks are listed before the first frame.
function webmTracks(buf) {
  const kinds = new Set(), end = Math.min(buf.length - 2, 65536);
  for (let i = buf.indexOf(0x83); i >= 0 && i < end; i = buf.indexOf(0x83, i + 1)) if (buf[i + 1] === 0x81) kinds.add(buf[i + 2]);
  return kinds;
}

// PixelWidth (0xB0) is followed by PixelHeight (0xBA), both two bytes long.
function webmSize(buf) {
  for (let i = buf.indexOf(0xb0); i >= 0 && i < Math.min(buf.length - 8, 1e6); i = buf.indexOf(0xb0, i + 1)) {
    if (buf[i + 1] === 0x82 && buf[i + 4] === 0xba && buf[i + 5] === 0x82) return { w: buf.readUInt16BE(i + 2), h: buf.readUInt16BE(i + 6) };
  }
  return null;
}

/** Named by content: the same image twice is one file, and names never clash. */
export function assetName(buf, ext) {
  return `${createHash('sha256').update(buf).digest('hex').slice(0, 20)}.${ext}`;
}
