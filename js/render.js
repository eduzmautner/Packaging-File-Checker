// Screenshots. An .ai file saved with "Create PDF Compatible File" carries a
// PDF rendition of every artboard; pdf.js draws it and we crop around the
// objects each finding points at.

import * as pdfjs from '../vendor/pdf.min.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;

const HILITE = '#e5241b';
const MAX_SIDE = 12000;   // px
const MAX_AREA = 40e6;    // px, keeps the cached artboard image near 160 MB

export class Renderer {
  constructor(doc, url, artboards) {
    this.doc = doc;
    this.url = url;
    this.artboards = artboards;
    this.pages = new Map();
    this.overviews = new Map();
    this.bases = new Map();
    this.sharpBudget = 6;
    this.hiddenLayers = new Set(); // top-level layers the saved preview leaves out
    this.queue = Promise.resolve();
    this.available = true;
    this.reason = '';
  }

  static async open(file, artboards) {
    const url = URL.createObjectURL(file);
    try {
      const doc = await pdfjs.getDocument({ url, verbosity: 0 }).promise;
      const r = new Renderer(doc, url, artboards);
      // Hidden or non-printing layers (typically Comments) are in the preview
      // but switched off. Remember them so their findings can still be shown.
      try {
        const oc = await doc.getOptionalContentConfig();
        for (const g of Object.values(oc.getGroups() || {})) if (!g.visible && g.name) r.hiddenLayers.add(g.name.trim().toLowerCase());
      } catch { /* no layer information in the preview */ }
      const page = await r.page(0);
      const text = await page.getTextContent().catch(() => ({ items: [] }));
      const joined = text.items.map((i) => i.str || '').join(' ');
      if (/saved without PDF Content/i.test(joined)) {
        r.available = false;
        r.reason = 'This file was saved without \u201cCreate PDF Compatible File\u201d, so screenshots are not available. The checks themselves are unaffected.';
      }
      return r;
    } catch (err) {
      URL.revokeObjectURL(url);
      const r = new Renderer(null, null, artboards);
      r.available = false;
      r.reason = 'The preview inside this file could not be opened, so screenshots are not available. The checks themselves are unaffected.';
      return r;
    }
  }

  close() {
    if (this.doc) this.doc.destroy();
    if (this.url) URL.revokeObjectURL(this.url);
  }

  async page(ab) {
    if (!this.pages.has(ab)) this.pages.set(ab, this.doc.getPage(Math.min(ab + 1, this.doc.numPages)));
    return this.pages.get(ab);
  }

  // Run renders one at a time; pdf.js shares one worker per document.
  enqueue(job) {
    const p = this.queue.then(job, job);
    this.queue = p.catch(() => {});
    return p;
  }

  // AI document box -> points measured from the artboard's top-left corner.
  toPage(ab, bbox) {
    const a = this.artboards[ab];
    return { x: bbox[0] - a.left, y: a.top - bbox[3], w: bbox[2] - bbox[0], h: bbox[3] - bbox[1] };
  }

  /** Layer settings with every layer switched on. */
  async allLayers() {
    const oc = await this.doc.getOptionalContentConfig();
    for (const id of Object.keys(oc.getGroups() || {})) oc.setVisibility(id, true);
    return oc;
  }

  async render(ab, region, outW, all = false) {
    const page = await this.page(ab);
    const scale = outW / region.w;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(outW);
    canvas.height = Math.max(1, Math.round(region.h * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const viewport = page.getViewport({ scale, offsetX: -region.x * scale, offsetY: -region.y * scale });
    const opts = { canvasContext: ctx, viewport };
    if (all) opts.optionalContentConfigPromise = this.allLayers();
    await page.render(opts).promise;
    return { canvas, scale };
  }

  /**
   * One high-resolution render of the whole artboard, cached. Drawing a page
   * costs several seconds no matter how small the output is, so every
   * screenshot is cut from this image instead of being drawn separately.
   */
  base(ab, all = false) {
    const key = all ? ab + ':all' : ab;
    if (!this.bases.has(key)) {
      this.bases.set(key, this.enqueue(async () => {
        const a = this.artboards[ab];
        const region = { x: 0, y: 0, w: a.right - a.left, h: a.top - a.bottom };
        let scale = Math.min(8, MAX_SIDE / region.w, MAX_SIDE / region.h, Math.sqrt(MAX_AREA / (region.w * region.h)));
        for (let attempt = 0; ; attempt++) {
          try {
            const out = await this.render(ab, region, Math.floor(region.w * scale), all);
            // Some browsers hand back a blank canvas when it is too large.
            const probe = out.canvas.getContext('2d').getImageData(0, 0, 1, 1).data;
            if (probe[3] === 0) throw new Error('canvas too large');
            return out;
          } catch (err) {
            if (attempt >= 3) throw err;
            scale /= 2;
          }
        }
      }));
    }
    return this.bases.get(key);
  }

  /** Whole-artboard image at screen size, cached. */
  overview(ab, maxW = 1500) {
    if (!this.overviews.has(ab)) {
      this.overviews.set(ab, this.base(ab).then(({ canvas: big, scale: s }) => {
        const w = Math.min(maxW, big.width);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = Math.round((big.height * w) / big.width);
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(big, 0, 0, canvas.width, canvas.height);
        return { canvas, scale: (s * w) / big.width };
      }));
    }
    return this.overviews.get(ab);
  }

  /**
   * The tightest group of a finding's objects that fits in one close-up:
   * e.g. all the letters of one word rather than one letter at a time.
   */
  cluster(items) {
    const ok = items.filter((it) => it.bbox && it.ab >= 0);
    if (ok.length < 2) return ok;
    const size = ok.map((it) => Math.max(it.bbox[2] - it.bbox[0], it.bbox[3] - it.bbox[1])).sort((a, b) => a - b);
    const a0 = this.artboards[ok[0].ab];
    const limW = Math.min(Math.max(size[size.length >> 1] * 8, 200), (a0.right - a0.left) * 0.35);
    const limH = limW * 0.75;
    const mid = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    let best = [ok[0]];
    for (const seed of ok.slice(0, 80)) {
      const [sx, sy] = mid(seed.bbox);
      const near = ok.filter((it) => it.ab === seed.ab)
        .map((it) => { const [x, y] = mid(it.bbox); return { it, d: Math.hypot(x - sx, y - sy) }; })
        .sort((p, q) => p.d - q.d);
      const u = seed.bbox.slice();
      const group = [];
      for (const { it } of near) {
        const b = it.bbox;
        const n = [Math.min(u[0], b[0]), Math.min(u[1], b[1]), Math.max(u[2], b[2]), Math.max(u[3], b[3])];
        if (group.length && (n[2] - n[0] > limW || n[3] - n[1] > limH)) continue;
        u.splice(0, 4, ...n);
        group.push(it);
      }
      if (group.length > best.length) best = group;
    }
    return best;
  }

  /** One close-up framing a group of objects, each with a red call-out box. */
  async closeup(items, outW = 1100) {
    const group = this.cluster(items);
    if (!group.length) return null;
    const ab = group[0].ab;
    const a = this.artboards[ab];
    const pageW = a.right - a.left, pageH = a.top - a.bottom;
    const boxes = group.map((it) => this.toPage(ab, it.bbox));
    const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y));
    const x1 = Math.max(...boxes.map((b) => b.x + b.w)), y1 = Math.max(...boxes.map((b) => b.y + b.h));
    // Frame: the group plus breathing room, never tighter than ~1.8 in wide.
    let w = Math.max((x1 - x0) * 1.35, 130), h = Math.max((y1 - y0) * 1.35, 60);
    if (h / w < 0.42) h = w * 0.42;
    if (h / w > 0.8) w = h / 0.8;
    w = Math.min(w, pageW); h = Math.min(h, pageH);
    const x = Math.max(0, Math.min((x0 + x1) / 2 - w / 2, pageW - w));
    const y = Math.max(0, Math.min((y0 + y1) / 2 - h / 2, pageH - h));
    // Objects on a layer the preview hides need the all-layers render.
    const all = group.some((it) => it.top && this.hiddenLayers.has(it.top.trim().toLowerCase()));
    const big = await this.base(ab, all);
    let canvas, scale;
    if (w * big.scale < 400 && this.sharpBudget > 0) {
      // Very small detail on a very large artboard: worth a dedicated render.
      this.sharpBudget--;
      ({ canvas, scale } = await this.render(ab, { x, y, w, h }, outW, all));
    } else {
      const cw = Math.round(Math.min(outW, Math.max(600, w * big.scale)));
      scale = cw / w;
      canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = Math.round(h * scale);
      const c2 = canvas.getContext('2d');
      c2.imageSmoothingQuality = 'high';
      c2.drawImage(big.canvas, x * big.scale, y * big.scale, w * big.scale, h * big.scale, 0, 0, canvas.width, canvas.height);
    }
    const ctx = canvas.getContext('2d');
    ctx.strokeStyle = HILITE;
    ctx.lineWidth = Math.max(2, canvas.width / 420);
    const pad = canvas.width / 180;
    for (const q of boxes) {
      ctx.strokeRect((q.x - x) * scale - pad, (q.y - y) * scale - pad, q.w * scale + pad * 2, q.h * scale + pad * 2);
    }
    return { canvas, marked: group.length };
  }
}
