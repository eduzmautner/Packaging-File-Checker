// Streaming parser for Illustrator's native art data.
//
// The native data is a PostScript-like text stream (one operator per line,
// "\r" line endings) with raw binary image data embedded in it. This parser
// never holds the whole stream in memory: feed it chunks with push() and call
// end() to get a compact model of the document:
//
//   header     creator version, colour mode, artboard crop box
//   artboards  [{ name, left, top, right, bottom }]
//   layers     [{ name, path[], visible, locked, printing, parent, objectCount }]
//   objects    paths, images, linked files and text frames with their paint state
//   swatches   what the Swatches panel lists
//   gradients  { name: [stop colours] }
//
// Paint state (fill, stroke, overprint, stroke weight, hidden, locked) is
// persistent between objects, exactly as Illustrator writes it.

import { indexOfBytes } from './ai-extract.js';

const enc = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const END_RASTER = enc('%AI5_EndRaster');
const END_PREVIEW = enc('%AI26_EndPlacedObjectPreview');
const MAX_LINE = 4096;

function psString(s) {
  // Undo PostScript string escapes, then try to read the bytes as UTF-8.
  let out = s.replace(/\\([0-7]{1,3}|.)/g, (_, c) =>
    /^[0-7]/.test(c) ? String.fromCharCode(parseInt(c, 8)) :
    c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c);
  try { out = decodeURIComponent(escape(out)); } catch { /* keep latin-1 */ }
  return out;
}

const xmlUid = (s) => s.replace(/_x([0-9A-Fa-f]{2,4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

export class AIParser {
  constructor() {
    this.carry = new Uint8Array(0);
    this.skipBytes = 0;
    this.skipUntil = null;
    this.dropLine = false;
    this.bytesIn = 0;

    this.inBody = false;
    this.inAlt = false;       // inside the "older version" branch of versioned content
    this.section = null;      // setup: 'palette' | 'gradient' | 'symbol'
    this.sectionDepth = 0;

    this.header = { creator: '', version: '', title: '', colorModel: null, cropmarks: null, spots: [] };
    this.lastHeaderKey = '';
    this.artboards = [];
    this._ab = null;
    this._lastPoint = null;
    this.swatches = [];
    this._pendingSwatch = null;
    this._pendingName = null;
    this.gradients = {};
    this._grad = null;

    this.layers = [];
    this.layerStack = [];
    this._newLayer = null;
    this.objects = [];
    this.groupStack = [];
    this.clipDepth = 0;
    this.compoundDepth = 0;
    this.lastClosed = null;

    this.path = null;
    this.fill = null;
    this.stroke = null;
    this.fillOP = false;
    this.strokeOP = false;
    this.width = 1;
    this.dashed = false;
    this.hidden = false;
    this.locked = false;

    this.raster = null;
    this.place = null;
    this.inText = false;

    this.unknown = new Map();
    this.counts = { lines: 0, symbols: 0, pluginObjects: 0 };
  }

  // ---- byte level -------------------------------------------------------

  push(chunk) {
    this.bytesIn += chunk.length;
    let buf = chunk;
    if (this.carry.length) {
      buf = new Uint8Array(this.carry.length + chunk.length);
      buf.set(this.carry, 0);
      buf.set(chunk, this.carry.length);
    }
    const len = buf.length;
    let pos = 0;
    while (pos < len) {
      if (this.skipBytes > 0) {
        const n = Math.min(this.skipBytes, len - pos);
        pos += n; this.skipBytes -= n;
        continue;
      }
      if (this.skipUntil) {
        const i = indexOfBytes(buf, this.skipUntil, pos);
        if (i < 0) { pos = Math.max(pos, len - this.skipUntil.length + 1); break; }
        pos = i; this.skipUntil = null;
        continue;
      }
      let e = pos;
      while (e < len && buf[e] !== 13 && buf[e] !== 10) e++;
      if (e >= len) {
        if (len - pos > (1 << 20)) { pos = len; this.dropLine = true; } // huge binary run
        break;
      }
      if (this.dropLine) this.dropLine = false;
      else if (e > pos && e - pos <= MAX_LINE) this.line(String.fromCharCode.apply(null, buf.subarray(pos, e)));
      pos = e + 1;
    }
    this.carry = pos < len ? buf.slice(pos) : new Uint8Array(0);
  }

  end() {
    if (this.carry.length && this.carry.length <= MAX_LINE && !this.skipUntil) {
      this.line(String.fromCharCode.apply(null, this.carry));
    }
    for (const l of this.layers) delete l._open;
    return {
      header: this.header,
      artboards: this.artboards,
      layers: this.layers,
      objects: this.objects,
      swatches: this.swatches,
      gradients: this.gradients,
      counts: this.counts,
      diagnostics: {
        bytes: this.bytesIn,
        unknownOps: [...this.unknown.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40),
      },
    };
  }

  // ---- line level -------------------------------------------------------

  line(raw) {
    this.counts.lines++;
    const line = raw.charCodeAt(raw.length - 1) === 32 ? raw.trimEnd() : raw;
    if (!line) return;

    // Binary containers: skip their payload wherever they appear.
    if (line.charCodeAt(0) === 37) {
      // "%%BeginData: N" is followed by N bytes of pixel data, then (for images
      // with transparency) an uncounted alpha block. "%_" marks a private copy.
      const priv = line.startsWith('%_%%BeginData:');
      if (priv || line.startsWith('%%BeginData:')) {
        const n = parseInt(line.slice(priv ? 14 : 12), 10);
        if (n > 0) this.skipBytes = n;
        if (priv || this._rasterOpen) this.skipUntil = END_RASTER;
        return;
      }
      if (line.startsWith('%AI5_BeginRaster')) this._rasterOpen = true;
      else if (line.startsWith('%AI5_EndRaster')) this._rasterOpen = false;
      if (line.startsWith('%AI26_BeginPlacedObjectPreview')) { this.skipUntil = END_PREVIEW; return; }
      if (line.startsWith('%AI17_Alternate_Content')) { this.inAlt = true; return; }
      if (line.startsWith('%AI17_End_Versioned_Content')) { this.inAlt = false; return; }
    }
    if (this.inAlt) return;

    if (this.inBody) this.body(line);
    else this.setup(line);
  }

  // ---- header and setup -------------------------------------------------

  setup(line) {
    if (line.charCodeAt(0) === 37) {
      if (line.startsWith('%%EndSetup')) { this.inBody = true; this.section = null; return; }
      if (line.startsWith('%%')) {
        const m = /^%%(\+|[A-Za-z0-9_]+):?\s*(.*)$/.exec(line);
        if (!m) return;
        const key = m[1] === '+' ? this.lastHeaderKey : m[1];
        this.lastHeaderKey = key;
        const val = m[2];
        if (key === 'Creator') this.header.creator = val;
        else if (key === 'AI8_CreatorVersion') this.header.version = val;
        else if (key === 'Title') this.header.title = psString(val.replace(/^\(|\)$/g, ''));
        else if (key === 'CMYKCustomColor' || key === 'RGBCustomColor') {
          const s = /^([\d.\- ]+)\((.*)\)$/.exec(val);
          if (s) this.header.spots.push({ name: psString(s[2]), alt: s[1].trim().split(/\s+/).map(Number), space: key === 'CMYKCustomColor' ? 'cmyk' : 'rgb' });
        }
        return;
      }
      if (line.startsWith('%AI9_ColorModel:')) { this.header.colorModel = parseInt(line.slice(16), 10); return; }
      if (line.startsWith('%AI3_Cropmarks:')) { this.header.cropmarks = line.slice(15).trim().split(/\s+/).map(Number); return; }
      if (line.startsWith('%AI5_BeginPalette')) { this.section = 'palette'; return; }
      if (line.startsWith('%AI5_EndPalette')) { this.section = null; return; }
      if (line.startsWith('%AI5_BeginGradient:')) {
        const m = /\((.*)\)\s*$/.exec(line);
        this._grad = { name: m ? psString(m[1]) : '', stops: [], legacy: [] };
        this.section = 'gradient';
        return;
      }
      if (line.startsWith('%AI5_EndGradient')) {
        if (this._grad) this.gradients[this._grad.name] = this._grad.stops.length ? this._grad.stops : this._grad.legacy;
        this._grad = null; this.section = null;
        return;
      }
      if (/^%AI\d+_BeginSymbol/.test(line)) { this.counts.symbols++; return; }
      if (line.startsWith('%_')) {
        if (this.section === 'gradient' && line.endsWith(' Bs')) { this.gradStop(line.slice(2), this._grad.stops); return; }
        this.artboardLine(line);
      }
      return;
    }
    if (this.section === 'gradient') {
      if (line.endsWith(' Bs')) this.gradStop(line, this._grad.legacy);
      return;
    }
    if (this.section === 'palette') this.paletteLine(line);
  }

  gradStop(text, into) {
    const named = /\((.*)\)/.exec(text);
    if (named) { into.push({ m: 'spot', name: psString(named[1]) }); return; }
    const n = text.trim().split(/\s+/).slice(0, -1).map(Number);
    if (n.length >= 9) into.push({ m: 'cmyk', v: n.slice(0, 4) });
    else if (n.length >= 8) into.push({ m: 'rgb', v: n.slice(0, 3) });
    else if (n.length >= 4) into.push({ m: 'gray', v: [n[0]] });
  }

  artboardLine(line) {
    let m;
    if ((m = /^%_(-?[\d.eE+\-]+) (-?[\d.eE+\-]+) \/RealPointRelToROrigin/.exec(line))) {
      this._lastPoint = [+m[1], +m[2]];
    } else if (line.includes('(PositionPoint1)') && this._lastPoint) {
      const ab = this._ab || (this._ab = { name: '' });
      ab.left = this._lastPoint[0]; ab.top = this._lastPoint[1];
    } else if (line.includes('(PositionPoint2)') && this._lastPoint) {
      const ab = this._ab || (this._ab = { name: '' });
      ab.right = this._lastPoint[0]; ab.bottom = this._lastPoint[1];
    } else if ((m = /^%_\((.*)\) \/UnicodeString \(Name\)/.exec(line))) {
      (this._ab || (this._ab = { name: '' })).name = psString(m[1]);
    } else if (line === '%_/Dictionary :') {
      this._ab = null;
    } else if (line === '%_; ,' || line.includes('(ArtboardArray)')) {
      // The keys of one artboard's dictionary come in no fixed order.
      const ab = this._ab;
      if (ab && ab.left !== undefined && ab.right !== undefined) {
        this.artboards.push({
          name: ab.name,
          left: Math.min(ab.left, ab.right), right: Math.max(ab.left, ab.right),
          top: Math.max(ab.top, ab.bottom), bottom: Math.min(ab.top, ab.bottom),
        });
      }
      this._ab = null;
    }
  }

  paletteLine(line) {
    if (line === 'Pc') {
      if (this._pendingSwatch) {
        if (this._pendingName !== null) this._pendingSwatch.swatchName = this._pendingName;
        this.swatches.push(this._pendingSwatch);
      }
      this._pendingSwatch = null; this._pendingName = null;
      return;
    }
    const whole = /^\((.*)\)$/.exec(line);
    if (whole && this._pendingSwatch) { this._pendingName = psString(whole[1]); return; }
    const c = this.colorFromLine(line);
    if (c) this._pendingSwatch = c.color;
  }

  // Recognises a colour operator line. Returns { color, stroke } or null.
  colorFromLine(line) {
    const sp = line.lastIndexOf(' ');
    if (sp < 0) return null;
    const op = line.slice(sp + 1);
    switch (op) {
      case 'k': case 'K': {
        const v = line.slice(0, sp).split(' ').map(Number);
        if (v.length !== 4 || v.some(Number.isNaN)) return null;
        return { color: { m: 'cmyk', v }, stroke: op === 'K' };
      }
      case 'g': case 'G': {
        const g = Number(line.slice(0, sp));
        if (Number.isNaN(g)) return null;
        return { color: { m: 'gray', v: [g] }, stroke: op === 'G' };
      }
      case 'Xa': case 'XA': {
        const v = line.slice(0, sp).split(' ').map(Number);
        if (v.length !== 3 || v.some(Number.isNaN)) return null;
        return { color: { m: 'rgb', v }, stroke: op === 'XA' };
      }
      case 'x': case 'X': case 'Xx': case 'XX': case 'Xs': case 'XS': case 'Xk': case 'XK': {
        const m = /^([\d.\-eE ]*)\((.*)\) ([\d.\-eE]+)/.exec(line);
        if (!m) return null;
        const name = psString(m[2]);
        const alt = m[1].trim().split(/\s+/).map(Number);
        // Xk / XK is a *global process* swatch: an ordinary CMYK colour that
        // happens to have a name (e.g. "C=52 M=37 Y=36 K=2"). Only x / X is a
        // real spot colour, i.e. its own plate: dieline, UV, foil, Pantone.
        if ((op === 'Xk' || op === 'XK') && alt.length === 4 && !alt.some(Number.isNaN)) {
          return { color: { m: 'cmyk', v: alt, global: name, tint: 1 - Number(m[3]) }, stroke: op === 'XK' };
        }
        return {
          color: {
            m: name === '[Registration]' ? 'registration' : 'spot',
            name, tint: 1 - Number(m[3]),
            alt,
          },
          stroke: op.charCodeAt(op.length - 1) < 97, // upper-case = stroke
        };
      }
      case 'p': case 'P': {
        const m = /^\((.*?)\) /.exec(line);
        if (!m) return null;
        return { color: { m: 'pattern', name: psString(m[1]) }, stroke: op === 'P' };
      }
      case 'Bg': {
        const m = /^\S+ \((.*)\) /.exec(line);
        if (!m) return null;
        return { color: { m: 'gradient', name: psString(m[1]) }, stroke: false };
      }
      default: return null;
    }
  }

  // ---- body (layers and art) -------------------------------------------

  body(line) {
    const c0 = line.charCodeAt(0);

    if (this.inText) { if (line === ';') this.inText = false; return; }

    if (c0 === 37) { // '%'
      if (line.startsWith('%_')) {
        const m = /^%_\/XMLUID : \((.*)\) ; \(AI10_ArtUID\)/.exec(line);
        if (m && this.lastClosed) { this.applyName(xmlUid(psString(m[1]))); }
        return;
      }
      if (line.startsWith('%AI5_BeginRaster')) { this.raster = { file: '' }; return; }
      if (line.startsWith('%AI5_EndRaster')) { this.emitRaster(); return; }
      if (line.startsWith('%AI5_BeginPlace')) { this.place = { file: '' }; return; }
      if (line.startsWith('%AI5_EndPlace')) { this.emitPlace(); return; }
      if (line.startsWith('%%IncludeFile:') && this.place) { this.place.file = line.slice(14).trim(); return; }
      if (line.startsWith('%AI8_BeginPluginObject')) { this.counts.pluginObjects++; return; }
      return;
    }

    if (this.raster) { this.rasterLine(line); return; }
    if (this.place) { this.placeLine(line); return; }

    const sp = line.lastIndexOf(' ');
    const op = sp < 0 ? line : line.slice(sp + 1);

    switch (op) {
      // geometry
      case 'm': this.path = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, pts: 0, segs: 0, clip: false }; this.points(line, sp, false); return;
      case 'l': case 'L': case 'c': case 'C': case 'v': case 'V': case 'y': case 'Y':
        if (!this.path) this.path = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, pts: 0, segs: 0, clip: false };
        this.points(line, sp, true);
        return;
      case 'h': case 'H': case 'As': case 'AE': case 'Ae': case 'Ap': case 'D': case 'XR': case 'Xy': case 'Xd': case 'XW':
      case 'M': case 'J': case 'j': case 'Bb': case 'BB': case 'Bc': case 'Bm': case 'Xm': case 'Bh': case 'XI': case 'XH': return;
      case 'W': if (this.path) this.path.clip = true; return;

      // painting
      case 'f': case 'F': case 's': case 'S': case 'b': case 'B': case 'n': case 'N':
        if (sp < 0) this.paint(op, false); else this.note(op);
        return;
      case '*': {
        const m = /^\(([fFsSbBnN])\) \*$/.exec(line);
        if (m) this.paint(m[1], true); else this.note(op);
        return;
      }

      // paint state
      case 'O': this.fillOP = line.charCodeAt(0) === 49; return;
      case 'R': this.strokeOP = line.charCodeAt(0) === 49; return;
      case 'w': this.width = Number(line.slice(0, sp)); return;
      case 'd': {
        const w = /(?:^| )([\d.]+) w(?: |$)/.exec(line);
        if (w) this.width = Number(w[1]);
        const d = /\[([^\]]*)\]/.exec(line);
        if (d) this.dashed = d[1].trim().length > 0;
        return;
      }
      case 'A': this.locked = line.charCodeAt(0) === 49; return;
      case 'Xw': this.hidden = line.charCodeAt(0) === 49; return;

      // structure
      case 'Lb': {
        const p = line.split(' ');
        this._newLayer = { visible: p[0] === '1', locked: p[2] === '0', printing: p[3] === '1' };
        return;
      }
      case 'Ln': {
        const m = /^\((.*)\) Ln$/.exec(line);
        const name = m ? psString(m[1]) : '';
        const parent = this.layerStack.length ? this.layerStack[this.layerStack.length - 1] : -1;
        const par = parent >= 0 ? this.layers[parent] : null;
        const flags = this._newLayer || { visible: true, locked: false, printing: true };
        this.layers.push({
          name, parent,
          path: par ? [...par.path, name] : [name],
          visible: flags.visible && (!par || par.visible),
          locked: flags.locked,
          printing: flags.printing && (!par || par.printing),
          objectCount: 0,
        });
        this.layerStack.push(this.layers.length - 1);
        this._newLayer = null; this.lastClosed = null; this.path = null;
        return;
      }
      case 'LB': this.layerStack.pop(); this.lastClosed = null; return;
      case 'u': this.groupStack.push({ kind: 'group', start: this.objects.length }); return;
      case 'q': this.groupStack.push({ kind: 'clip', start: this.objects.length }); this.clipDepth++; return;
      case '*u': this.groupStack.push({ kind: 'compound', start: this.objects.length }); this.compoundDepth++; return;
      case 'U': case 'Q': case '*U': {
        const g = this.groupStack.pop();
        if (g) {
          if (g.kind === 'clip') this.clipDepth--;
          if (g.kind === 'compound') { this.compoundDepth--; this.mergeCompound(g.start); }
          this.lastClosed = { start: g.start, end: this.objects.length, kind: g.kind };
        }
        return;
      }
      case ':':
        if (line === '/AI11Text :') { this.inText = true; this.emit({ t: 'text', bbox: null }); return; }
        return;
      default: {
        const c = this.colorFromLine(line);
        if (c) { if (c.stroke) this.stroke = c.color; else this.fill = c.color; return; }
        this.note(op);
      }
    }
  }

  note(op) {
    if (op.length > 6 || !/^[A-Za-z*]+$/.test(op)) return;
    this.unknown.set(op, (this.unknown.get(op) || 0) + 1);
  }

  points(line, sp, isSeg) {
    const p = this.path;
    const nums = line.slice(0, sp).split(' ');
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const x = +nums[i], y = +nums[i + 1];
      if (x < p.x0) p.x0 = x; if (x > p.x1) p.x1 = x;
      if (y < p.y0) p.y0 = y; if (y > p.y1) p.y1 = y;
    }
    p.pts++;
    if (isSeg) p.segs++;
  }

  emit(obj) {
    const li = this.layerStack.length ? this.layerStack[this.layerStack.length - 1] : -1;
    obj.layer = li;
    if (li >= 0) this.layers[li].objectCount++;
    if (this.hidden) obj.hidden = true;
    if (this.locked) obj.locked = true;
    if (this.clipDepth > 0) obj.inClip = true;
    this.objects.push(obj);
    this.lastClosed = { start: this.objects.length - 1, end: this.objects.length, kind: 'leaf' };
    return obj;
  }

  paint(op, guide) {
    const p = this.path;
    this.path = null;
    if (!p || p.pts === 0) return;
    const fillOn = op === 'f' || op === 'F' || op === 'b' || op === 'B';
    const strokeOn = op === 's' || op === 'S' || op === 'b' || op === 'B';
    const obj = {
      t: 'path',
      bbox: [p.x0, p.y0, p.x1, p.y1],
      pts: p.pts,
      fill: fillOn ? this.fill : null,
      stroke: strokeOn ? this.stroke : null,
    };
    if (fillOn && this.fillOP) obj.fillOP = true;
    if (strokeOn) { obj.width = this.width; if (this.strokeOP) obj.strokeOP = true; if (this.dashed) obj.dashed = true; }
    if (guide) obj.guide = true;
    if (p.clip) obj.clipPath = true;
    if (this.compoundDepth > 0) obj.compound = true;
    this.emit(obj);
  }

  // A compound path (e.g. an outlined letter) is one object to the designer.
  mergeCompound(start) {
    const objs = this.objects;
    if (this.compoundDepth > 0 || objs.length - start < 2) return;
    const first = objs[start];
    for (let i = start; i < objs.length; i++) if (objs[i].t !== 'path' || objs[i].layer !== first.layer) return;
    for (let i = start + 1; i < objs.length; i++) {
      const o = objs[i], a = first.bbox, b = o.bbox;
      first.bbox = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
      first.pts += o.pts;
      if (!first.fill && o.fill) { first.fill = o.fill; if (o.fillOP) first.fillOP = true; }
      if (!first.stroke && o.stroke) { first.stroke = o.stroke; first.width = o.width; if (o.strokeOP) first.strokeOP = true; }
    }
    if (first.layer >= 0) this.layers[first.layer].objectCount -= objs.length - start - 1;
    objs.length = start + 1;
  }

  applyName(name) {
    const c = this.lastClosed;
    this.lastClosed = null;
    if (!name) return;
    if (c.kind === 'leaf') { this.objects[c.start].name = name; return; }
    for (let i = c.start; i < c.end; i++) {
      const o = this.objects[i];
      if (c.kind === 'compound' && !o.name) o.name = name;
      else if (!o.group) o.group = name;
    }
  }

  // ---- images -----------------------------------------------------------

  rasterLine(line) {
    const r = this.raster;
    if (line.endsWith(' XG')) {
      const m = /^\((.*)\) /.exec(line);
      if (m) r.file = psString(m[1]);
    } else if (line.endsWith(' XN')) {
      r.space = line.slice(0, -3).replace('/', '');
    } else if (line.charCodeAt(0) === 91 && !line.endsWith(' Xh')) { // '['
      const m = /^\[([^\]]+)\]\s*(.*)$/.exec(line);
      if (!m) return;
      const mt = m[1].trim().split(/\s+/).map(Number);
      const a = m[2].trim().split(/\s+/).map(Number);
      if (mt.length === 6 && a.length >= 9) {
        r.matrix = mt;
        r.w = a[2] - a[0]; r.h = a[3] - a[1];
        r.bits = a[6]; r.type = a[7]; r.alpha = a[8];
      }
    }
  }

  emitRaster() {
    const r = this.raster;
    this.raster = null;
    if (!r || !r.matrix) return;
    const [a, b, c, d, tx, ty] = r.matrix;
    // Image space runs y-down: pixel (x, y) sits at matrix * (x, -y).
    const xs = [], ys = [];
    for (const [x, y] of [[0, 0], [r.w, 0], [0, -r.h], [r.w, -r.h]]) {
      xs.push(a * x + c * y + tx); ys.push(b * x + d * y + ty);
    }
    const sx = Math.hypot(a, b), sy = Math.hypot(c, d);
    this.emit({
      t: 'image',
      bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
      px: [r.w, r.h],
      ppi: [sx ? 72 / sx : 0, sy ? 72 / sy : 0],
      space: r.space || '', type: r.type, bits: r.bits,
      file: r.file || '',
    });
  }

  placeLine(line) {
    const p = this.place;
    if (line.charCodeAt(0) === 91) {
      const m = /^\[([^\]]+)\]\s*(.*)$/.exec(line);
      if (!m) return;
      const mt = m[1].trim().split(/\s+/).map(Number);
      const a = m[2].trim().split(/\s+/).map(Number);
      if (mt.length === 6 && a.length >= 4) {
        const xs = [], ys = [];
        for (const [x, y] of [[a[0], a[1]], [a[2], a[1]], [a[0], a[3]], [a[2], a[3]]]) {
          xs.push(mt[0] * x + mt[2] * y + mt[4]); ys.push(mt[1] * x + mt[3] * y + mt[5]);
        }
        p.bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      }
    } else if (line.charCodeAt(0) === 40 && !p.file) {
      const m = /^\((.*)\)/.exec(line);
      if (m) p.file = psString(m[1]);
    }
  }

  emitPlace() {
    const p = this.place;
    this.place = null;
    if (!p) return;
    this.emit({ t: 'linked', bbox: p.bbox || null, file: p.file });
  }
}
