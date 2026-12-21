// Pulls Illustrator's native ("private") data out of an .ai file.
//
// A modern .ai file is a PDF. Illustrator stores its own editable data in a
// series of PDF streams referenced as /AIPrivateData1, /AIPrivateData2, ...
// Joined together they form one blob that is either Zstandard-compressed
// (Illustrator 2020+), zlib-compressed (CS–CC 2019) or plain text.
//
// Works in the browser, in a Web Worker and in Node.

import { Decompress as ZstdDecompress } from '../vendor/fzstd.mjs';

const latin1 = (u8, start, end) => {
  let s = '';
  for (let i = start; i < end; i += 8192) {
    s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(end, i + 8192)));
  }
  return s;
};

export function indexOfBytes(u8, pattern, from = 0, to = u8.length) {
  const first = pattern[0];
  const n = pattern.length;
  let i = from;
  while (true) {
    i = u8.indexOf(first, i);
    if (i < 0 || i + n > to) return -1;
    let j = 1;
    while (j < n && u8[i + j] === pattern[j]) j++;
    if (j === n) return i;
    i++;
  }
}

function lastIndexOfBytes(u8, pattern, from) {
  for (let i = from; i >= 0; i--) {
    let j = 0;
    while (j < pattern.length && u8[i + j] === pattern[j]) j++;
    if (j === pattern.length) return i;
  }
  return -1;
}

const bytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

// Reads the classic cross-reference table(s): object number -> byte offset.
function readXref(u8) {
  const offsets = new Map();
  const tailStart = Math.max(0, u8.length - 2048);
  const sx = lastIndexOfBytes(u8, bytes('startxref'), u8.length - 9);
  if (sx < tailStart) return offsets;
  let pos = parseInt(latin1(u8, sx + 9, Math.min(u8.length, sx + 40)).trim(), 10);
  const seen = new Set();
  while (Number.isFinite(pos) && pos > 0 && pos < u8.length && !seen.has(pos)) {
    seen.add(pos);
    if (latin1(u8, pos, pos + 4) !== 'xref') break; // xref stream: not handled here
    let p = pos + 4;
    while (true) {
      // subsection header: "first count"
      const head = /^\s*(\d+)\s+(\d+)\s*?[\r\n]+/.exec(latin1(u8, p, p + 40));
      if (!head) break;
      p += head[0].length;
      const first = +head[1];
      const count = +head[2];
      for (let k = 0; k < count; k++) {
        const entry = latin1(u8, p + k * 20, p + k * 20 + 18);
        if (entry[17] === 'n' && !offsets.has(first + k)) {
          offsets.set(first + k, parseInt(entry.slice(0, 10), 10));
        }
      }
      p += count * 20;
    }
    const trailer = latin1(u8, p, Math.min(u8.length, p + 4096));
    const prev = /\/Prev\s+(\d+)/.exec(trailer);
    pos = prev ? +prev[1] : -1;
  }
  return offsets;
}

function findObject(u8, num, offsets) {
  const off = offsets.get(num);
  const tag = bytes(`${num} 0 obj`);
  if (off !== undefined) {
    const at = indexOfBytes(u8, tag, off, off + tag.length + 8);
    if (at >= 0) return at;
  }
  // Fallback: scan for the object header at the start of a line.
  let i = 0;
  while ((i = indexOfBytes(u8, tag, i)) >= 0) {
    if (i === 0 || u8[i - 1] === 10 || u8[i - 1] === 13) return i;
    i++;
  }
  return -1;
}

function readStream(u8, objPos) {
  const s = indexOfBytes(u8, bytes('stream'), objPos, objPos + 2048);
  if (s < 0) return null;
  const dict = latin1(u8, objPos, s);
  let start = s + 6;
  if (u8[start] === 13) start++;
  if (u8[start] === 10) start++;
  const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
  let end;
  if (len) end = start + +len[1];
  else {
    end = indexOfBytes(u8, bytes('endstream'), start);
    if (end < 0) return null;
  }
  return { data: u8.subarray(start, end), flate: /\/FlateDecode/.test(dict) };
}

/** Returns the private-data streams in order, or [] if this isn't an .ai file. */
export function findPrivateStreams(u8) {
  const key = bytes('/AIPrivateData');
  const refs = new Map();
  let i = 0;
  while ((i = indexOfBytes(u8, key, i)) >= 0) {
    const m = /^\/AIPrivateData(\d+)\s+(\d+)\s+0\s+R/.exec(latin1(u8, i, Math.min(u8.length, i + 48)));
    if (m && !refs.has(+m[1])) refs.set(+m[1], +m[2]);
    i += key.length;
  }
  if (!refs.size) return [];
  const offsets = readXref(u8);
  const out = [];
  for (const n of [...refs.keys()].sort((a, b) => a - b)) {
    const pos = findObject(u8, refs.get(n), offsets);
    const st = pos >= 0 ? readStream(u8, pos) : null;
    if (!st) throw new Error(`Could not read Illustrator data block ${n}. The file may be damaged.`);
    out.push(st);
  }
  return out;
}

async function inflateAll(u8) {
  const ds = new DecompressionStream('deflate');
  const w = ds.writable.getWriter();
  w.write(u8); w.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

/**
 * Streams the decompressed native Illustrator data to `onChunk(Uint8Array)`.
 * `onProgress(fraction)` reports how much of the compressed input was consumed.
 * Returns { compression } or throws if the file has no Illustrator data.
 */
export async function streamPrivateData(u8, onChunk, onProgress = () => {}) {
  const streams = findPrivateStreams(u8);
  if (!streams.length) {
    const err = new Error('No Illustrator data was found in this file. Is it an .ai file saved from Illustrator?');
    err.code = 'NOT_AI';
    throw err;
  }
  let parts = [];
  for (const s of streams) parts.push(s.flate ? await inflateAll(s.data) : s.data);
  const total = parts.reduce((n, p) => n + p.length, 0);
  let done = 0;

  // Older versions put a plain-text header block (thumbnail) before the
  // compressed data. Pass those blocks through untouched.
  const headOf = (p) => latin1(p, 0, Math.min(p.length, 64));
  const firstPacked = parts.findIndex((p) => /^%AI(24_ZStandard_Data|12_CompressedData)/.test(headOf(p)));
  if (firstPacked > 0) {
    for (const p of parts.slice(0, firstPacked)) { onChunk(p); done += p.length; }
    onChunk(Uint8Array.of(13));
    parts = parts.slice(firstPacked);
  }
  const head = headOf(parts[0]);

  if (head.startsWith('%AI24_ZStandard_Data')) {
    const z = new ZstdDecompress((chunk) => { if (chunk.length) onChunk(chunk); });
    const magic = indexOfBytes(parts[0], Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd), 0, 64);
    if (magic < 0) throw new Error('Unrecognised Illustrator data header.');
    for (let p = 0; p < parts.length; p++) {
      const data = p === 0 ? parts[0].subarray(magic) : parts[p];
      // Feed in slices so progress updates stay smooth on huge files.
      for (let o = 0; o < data.length; o += 1 << 20) {
        const slice = data.subarray(o, Math.min(data.length, o + (1 << 20)));
        z.push(slice, p === parts.length - 1 && o + slice.length >= data.length);
        done += slice.length;
        onProgress(done / total);
        // Yield so a Worker can post progress messages.
        if ((done >> 20) % 8 === 0) await null;
      }
    }
    return { compression: 'zstd' };
  }

  if (head.startsWith('%AI12_CompressedData')) {
    const skip = '%AI12_CompressedData'.length;
    const ds = new DecompressionStream('deflate');
    const writer = ds.writable.getWriter();
    const pump = (async () => {
      for (let p = 0; p < parts.length; p++) {
        await writer.write(p === 0 ? parts[0].subarray(skip) : parts[p]);
        done += parts[p].length;
        onProgress(done / total);
      }
      await writer.close();
    })();
    pump.catch(() => {}); // surfaced through the reader below
    const reader = ds.readable.getReader();
    try {
      while (true) {
        const { value, done: fin } = await reader.read();
        if (fin) break;
        onChunk(value);
      }
    } catch (e) {
      // Illustrator pads the last block; trailing bytes after the zlib stream are harmless.
      if (!/trailing|junk|unexpected end/i.test(String(e && e.message))) throw e;
    }
    return { compression: 'zlib' };
  }

  for (const p of parts) { onChunk(p); done += p.length; onProgress(done / total); }
  return { compression: 'none' };
}
