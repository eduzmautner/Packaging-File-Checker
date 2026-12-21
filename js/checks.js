// Turns the parsed document model into a report: one entry per checklist item
// with a status and a list of findings that point at the offending objects.
//
// status: 'fail'   something must be changed
//         'review' a person should look at it (may be intentional)
//         'pass'   checked, nothing found
//         'na'     does not apply to this file

import { config as defaults, manualChecks } from './config.js';

const pct = (v) => {
  const n = Math.round(v * 10000) / 100;
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, '');
};
const cmykText = (v) => `C ${pct(v[0])}  M ${pct(v[1])}  Y ${pct(v[2])}  K ${pct(v[3])}`;
const roundedText = (v) => `C ${Math.round(v[0] * 100)}  M ${Math.round(v[1] * 100)}  Y ${Math.round(v[2] * 100)}  K ${Math.round(v[3] * 100)}`;
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const ptToIn = (pt) => (pt / 72).toFixed(2);

export function runChecks(model, fileInfo, cfg = defaults) {
  const { layers, objects, artboards: parsedBoards, header } = model;
  const tol = cfg.wholeNumberTolerance;
  const isFrac = (v) => Math.abs(v * 100 - Math.round(v * 100)) >= tol;

  // ---- artboards --------------------------------------------------------
  let artboards = parsedBoards;
  if (!artboards.length && header.cropmarks && header.cropmarks.length === 4) {
    const [l, b, r, t] = header.cropmarks;
    artboards = [{ name: 'Artboard 1', left: l, right: r, top: t, bottom: b }];
  }
  const boardOf = (bb) => {
    if (!bb) return -1;
    const cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
    for (let i = 0; i < artboards.length; i++) {
      const a = artboards[i];
      if (cx >= a.left && cx <= a.right && cy >= a.bottom && cy <= a.top) return i;
    }
    for (let i = 0; i < artboards.length; i++) {
      const a = artboards[i];
      if (bb[2] >= a.left && bb[0] <= a.right && bb[3] >= a.bottom && bb[1] <= a.top) return i;
    }
    return -1;
  };

  // ---- layer roles ------------------------------------------------------
  const topOf = (li) => { let i = li; while (i >= 0 && layers[i].parent >= 0) i = layers[i].parent; return i; };
  const roleOfTop = (i) => {
    if (i < 0) return '';
    const n = layers[i].name.trim();
    if (cfg.layers.artwork.test(n)) return 'artwork';
    if (cfg.layers.comments.test(n)) return 'comments';
    if (cfg.layers.dieline.test(n)) return 'dieline';
    return 'other';
  };
  const layerRole = layers.map((_, i) => roleOfTop(topOf(i)));
  const layerPath = (li) => (li >= 0 ? layers[li].path.join(' \u203a ') : '(no layer)');

  const describe = (o) => {
    const kind = o.t === 'image' ? 'Image' : o.t === 'linked' ? 'Linked file' : o.t === 'text' ? 'Text' : o.guide ? 'Guide' : o.compound ? 'Compound path' : 'Path';
    // Illustrator appends long numeric IDs to duplicated names; drop them.
    const tidy = (s) => s.replace(/_?\d{16,}_?/g, '').replace(/_+$/, '').replace(/_/g, ' ').trim();
    const name = o.name ? tidy(o.name) : '', group = o.group ? tidy(o.group) : '';
    const nm = name ? ` \u201c${name}\u201d` : group ? ` in group \u201c${group}\u201d` : '';
    return `${kind}${nm}`;
  };

  // ---- finding helpers --------------------------------------------------
  const checks = [];
  const addCheck = (id, title, build) => {
    const c = { id, title, status: 'pass', summary: '', note: '', findings: [] };
    const groups = new Map();
    const exGroups = new Map();
    const exList = [];
    const api = {
      // Group objects that share the same problem into one finding.
      flag(severity, key, message, o, detail = '') {
        let f = groups.get(key);
        if (!f) {
          f = { severity, message, detail, where: '', count: 0, items: [], _layers: new Set() };
          groups.set(key, f); c.findings.push(f);
        }
        f.count++;
        if (o) {
          f._layers.add(layerPath(o.layer));
          if (f.items.length < cfg.maxItemsPerFinding) {
            f.items.push({ bbox: o.bbox, ab: boardOf(o.bbox), top: o.layer >= 0 ? layers[topOf(o.layer)].name : '', label: describe(o) + (o.hidden ? ' (hidden)' : '') });
          }
        }
        return f;
      },
      // Objects a rule deliberately lets through, grouped like findings so the
      // report can still show the designer what was bypassed.
      exempt(key, message, o) {
        let f = exGroups.get(key);
        if (!f) { f = { severity: 'exempt', message, detail: '', where: '', count: 0, items: [], _layers: new Set() }; exGroups.set(key, f); exList.push(f); }
        f.count++;
        f._layers.add(layerPath(o.layer));
        if (f.items.length < cfg.maxItemsPerFinding) f.items.push({ bbox: o.bbox, ab: boardOf(o.bbox), top: o.layer >= 0 ? layers[topOf(o.layer)].name : '', label: describe(o) });
        return f;
      },
      setExempt(info) { c.exempt = { ...info, findings: exList }; },
      note(text) { c.note = c.note ? `${c.note} ${text}` : text; },
      na(text) { c.status = 'na'; c.summary = text; },
      summary(text) { c.summary = text; },
    };
    build(api, c);
    exList.sort((a, b) => b.count - a.count);
    for (const f of [...c.findings, ...exList]) {
      f.where = [...f._layers].slice(0, 3).join(', ') + (f._layers.size > 3 ? ` +${f._layers.size - 3} more` : '');
      delete f._layers;
    }
    if (c.status !== 'na') {
      if (c.findings.some((f) => f.severity === 'fail')) c.status = 'fail';
      else if (c.findings.length) c.status = 'review';
    }
    c.findings.sort((a, b) => (a.severity === b.severity ? b.count - a.count : a.severity === 'fail' ? -1 : 1));
    checks.push(c);
    return c;
  };

  const isDielineSpot = (c) => c && c.m === 'spot' && cfg.dielineSwatch.test(c.name);
  // A special finish (UV, wafer seals, foil...): a spot swatch that is named like
  // one, or any spot swatch on the Comments layer. Never the dieline swatch.
  const isSpecialSpot = (c, o) => !!c && c.m === 'spot' && !cfg.dielineSwatch.test(c.name)
    && (cfg.specialSwatch.test(c.name) || (!!o && layerRole[o.layer] === 'comments'));
  const isWhite = (c) => c && ((c.m === 'cmyk' && c.v.every((x) => x < 0.0005)) || (c.m === 'gray' && c.v[0] > 0.9995));
  const isBlack = (c) => c && ((c.m === 'cmyk' && c.v[0] < 0.0005 && c.v[1] < 0.0005 && c.v[2] < 0.0005 && c.v[3] > 0.9995) || (c.m === 'gray' && c.v[0] < 0.0005));

  const art = objects.filter((o) => !o.guide);
  const paths = art.filter((o) => o.t === 'path');
  const textCount = objects.filter((o) => o.t === 'text').length;

  // ---- 1. whole-number CMYK ---------------------------------------------
  addCheck('whole-cmyk', 'CMYK values are whole numbers', (r) => {
    const gradientFlagged = new Set();
    const minPt = cfg.wholeNumberMinSizeMM / 25.4 * 72;
    let skipped = 0;
    for (const o of paths) {
      // Small icons and secondary graphics are exempt from the decimal rule.
      const small = !!o.bbox && Math.max(o.bbox[2] - o.bbox[0], o.bbox[3] - o.bbox[1]) < minPt;
      let counted = false;
      const skip = () => { if (!counted) { counted = true; skipped++; } };
      for (const role of ['fill', 'stroke']) {
        const c = o[role];
        if (!c) continue;
        const Role = role === 'fill' ? 'Fill' : 'Stroke';
        // A global (named) swatch is judged by its name: Illustrator shows the
        // designer only the name, e.g. "C=66 M=56 Y=53 K=29", not the stored values.
        if (c.m === 'cmyk' && c.global) continue;
        if (c.m === 'cmyk' && c.v.some(isFrac)) {
          if (small) { skip(); Object.assign(r.exempt(`${role}:${c.v.map((x) => x.toFixed(4)).join(',')}`, `${Role} colour ${cmykText(c.v)}`, o), { cmyk: c.v, role: Role }); continue; }
          Object.assign(r.flag('fail', `${role}:${c.v.map((x) => x.toFixed(4)).join(',')}`,
            `${Role} colour ${cmykText(c.v)}`, o, `Round to ${roundedText(c.v)}`), { cmyk: c.v, role: Role });
        } else if (c.m === 'gray' && isFrac(1 - c.v[0])) {
          if (small) { skip(); Object.assign(r.exempt(`${role}:g${c.v[0].toFixed(4)}`, `${Role} colour K ${pct(1 - c.v[0])} (grayscale)`, o), { cmyk: [0, 0, 0, 1 - c.v[0]], role: Role }); continue; }
          Object.assign(r.flag('fail', `${role}:g${c.v[0].toFixed(4)}`, `${Role} colour K ${pct(1 - c.v[0])} (grayscale)`, o, `Round to K ${Math.round((1 - c.v[0]) * 100)}`), { cmyk: [0, 0, 0, 1 - c.v[0]], role: Role });
        } else if (c.m === 'rgb') {
          r.flag('fail', `${role}:rgb`, `${Role} uses an RGB colour (R ${Math.round(c.v[0] * 255)} G ${Math.round(c.v[1] * 255)} B ${Math.round(c.v[2] * 255)})`, o, 'Convert to CMYK with whole-number values');
        } else if (c.m === 'gradient') {
          const stops = model.gradients[c.name] || [];
          const bad = stops.filter((s) => (s.m === 'cmyk' && s.v.some(isFrac)) || s.m === 'rgb');
          if (bad.length && small && !bad.some((s) => s.m === 'rgb')) { skip(); r.exempt(`grad:${c.name}`, `Gradient \u201c${c.name}\u201d`, o); }
          else if (bad.length) {
            const f = r.flag('fail', `grad:${c.name}`, `Gradient \u201c${c.name}\u201d has ${plural(bad.length, 'stop')} with fractional or non-CMYK values`, o,
              bad.filter((s) => s.m === 'cmyk').slice(0, 3).map((s) => cmykText(s.v)).join('   \u2022   '));
            gradientFlagged.add(f);
          }
        }
      }
    }
    if (skipped) {
      const label = plural(skipped, 'small object');
      const rest = `with decimal values ignored (under ${cfg.wholeNumberMinSizeMM} mm)`;
      r.setExempt({ label, rest }); r.summary(`${label} ${rest}`);
    }
    if (textCount) r.note(`${plural(textCount, 'live text object')} found. Colours applied to live (non-outlined) text are not read by this check.`);
  });

  // ---- 2. layer structure ------------------------------------------------
  addCheck('layers', 'All elements are on correct layers', (r) => {
    const tops = layers.filter((l) => l.parent < 0);
    for (const [role, label] of [['artwork', 'Artwork'], ['comments', 'Comments'], ['dieline', 'Dieline']]) {
      const n = tops.filter((l) => cfg.layers[role].test(l.name.trim())).length;
      if (n === 0) r.flag('fail', `missing:${role}`, `No top-level \u201c${label}\u201d layer was found`, null, `Top-level layers in this file: ${tops.map((l) => l.name).join(', ') || 'none'}`);
      if (n > 1) r.flag('review', `dup:${role}`, `There are ${n} top-level \u201c${label}\u201d layers`, null);
    }
    layers.forEach((l, i) => {
      if (l.parent < 0 && layerRole[i] === 'other') {
        r.flag('review', `extra:${i}`, `Unexpected top-level layer \u201c${l.name}\u201d (${plural(l.objectCount, 'object')})`, null, 'Expected only Artwork, Comments and Dieline at the top level');
      }
      if (cfg.leftoverLayerNames.test(l.name.trim()) && l.parent >= 0) {
        const f = r.flag('review', `leftover:${i}`, `Layer \u201c${l.path.join(' \u203a ')}\u201d looks like a leftover (${plural(l.objectCount, 'object')})`, null, 'Rename it or move its contents to the right layer');
        for (const o of art) if (o.layer === i && f.items.length < 12) f.items.push({ bbox: o.bbox, ab: boardOf(o.bbox), top: layers[topOf(i)].name, label: describe(o) });
        f.count = l.objectCount;
      }
      const par = l.parent >= 0 ? layers[l.parent] : null;
      if (!l.visible && (!par || par.visible)) r.flag('review', `hidden:${i}`, `Layer \u201c${l.path.join(' \u203a ')}\u201d is hidden`, null);
    });
    const hidden = art.filter((o) => o.hidden);
    for (const o of hidden) r.flag('review', 'hidden-objects', 'Hidden objects are present', o, 'Delete them or make them visible before release');
    const orphan = art.filter((o) => o.layer < 0);
    for (const o of orphan) r.flag('review', 'orphans', 'Objects found outside any layer', o);
    r.summary(`${plural(layers.length, 'layer')}, ${plural(art.length, 'object')}`);
  });

  // ---- 3. dieline layer contents ----------------------------------------
  const dieObjs = art.filter((o) => layerRole[o.layer] === 'dieline');
  addCheck('dieline-only', 'Dieline layer contains only dielines', (r) => {
    if (!layers.some((_, i) => layerRole[i] === 'dieline')) return r.na('No Dieline layer in this file');
    for (const o of dieObjs) {
      if (o.t !== 'path') { r.flag('fail', `kind:${o.t}`, `${o.t === 'text' ? 'Text' : 'An image'} is on the Dieline layer`, o); continue; }
      if (o.fill) r.flag('fail', 'filled', 'Filled shape on the Dieline layer', o, 'Dielines should be strokes only');
      else if (!o.stroke) { if (!o.clipPath) r.flag('review', 'unpainted', 'Object with no stroke on the Dieline layer', o); }
      else if (!isDielineSpot(o.stroke)) {
        const what = o.stroke.m === 'spot' ? `spot \u201c${o.stroke.name}\u201d` : o.stroke.m === 'cmyk' ? cmykText(o.stroke.v) : o.stroke.m;
        r.flag('fail', `wrongcolour:${what}`, `Stroke on the Dieline layer does not use the Dieline swatch (${what})`, o);
      }
    }
    for (const o of paths) {
      const role = layerRole[o.layer];
      if (role !== 'dieline' && role !== 'comments' && (isDielineSpot(o.stroke) || isDielineSpot(o.fill))) {
        r.flag('review', 'dieline-elsewhere', 'Dieline swatch is used outside the Dieline layer', o);
      }
    }
    r.summary(plural(dieObjs.length, 'object') + ' on the Dieline layer');
  });

  // ---- 4. dieline stroke -------------------------------------------------
  addCheck('dieline-stroke', `Dieline is ${cfg.dielineWeightPt} pt and stroke set to overprint`, (r) => {
    const strokes = dieObjs.filter((o) => o.t === 'path' && o.stroke);
    if (!strokes.length) return r.na('No dieline strokes found');
    for (const o of strokes) {
      if (Math.abs(o.width - cfg.dielineWeightPt) > 0.001) r.flag('fail', `w:${o.width}`, `Dieline stroke is ${+o.width.toFixed(3)} pt instead of ${cfg.dielineWeightPt} pt`, o);
      if (!o.strokeOP) r.flag('fail', 'noop', 'Dieline stroke is not set to overprint', o);
    }
  });

  // ---- 5. special coatings are simple vectors ---------------------------
  const coatingObjs = paths.filter((o) => isSpecialSpot(o.fill, o) || isSpecialSpot(o.stroke, o));
  addCheck('coatings', 'Special coatings are simple vectors (not clipping masks) with no strokes applied', (r) => {
    if (!coatingObjs.length) return r.na('No special-coating spot swatches are used');
    for (const o of coatingObjs) {
      const name = (isSpecialSpot(o.fill, o) ? o.fill : o.stroke).name;
      if (o.stroke) r.flag('fail', `stroke:${name}`, `\u201c${name}\u201d object has a stroke applied`, o);
      if (o.inClip) r.flag('fail', `clip:${name}`, `\u201c${name}\u201d object is inside a clipping mask`, o);
      const c = isSpecialSpot(o.fill, o) ? o.fill : null;
      if (c && c.tint < 0.999) r.flag('review', `tint:${name}:${c.tint.toFixed(2)}`, `\u201c${name}\u201d is used at ${pct(c.tint)}% tint`, o);
    }
  });

  // ---- 6. foil placement -------------------------------------------------
  addCheck('foil', 'Foil is in the Artwork layer as a nested layer on top of any printed graphics', (r) => {
    const foil = paths.filter((o) => (o.fill && o.fill.m === 'spot' && cfg.foilSwatch.test(o.fill.name)) || (o.stroke && o.stroke.m === 'spot' && cfg.foilSwatch.test(o.stroke.name)));
    if (!foil.length) return r.na('No foil swatch is used in this file');
    for (const o of foil) {
      const l = layers[o.layer];
      if (layerRole[o.layer] !== 'artwork') r.flag('fail', `out:${o.layer}`, `Foil object is on \u201c${layerPath(o.layer)}\u201d, not inside the Artwork layer`, o);
      else if (!l || l.parent < 0) r.flag('fail', 'not-nested', 'Foil object sits directly on the Artwork layer, not in a nested layer', o);
      else {
        // Layers are stored bottom-up, so the top sublayer is the last child.
        let sub = o.layer;
        while (layers[sub].parent >= 0 && layers[layers[sub].parent].parent >= 0) sub = layers[sub].parent;
        const siblings = layers.map((x, i) => i).filter((i) => layers[i].parent === layers[sub].parent);
        const top = siblings[siblings.length - 1];
        if (sub !== top) r.flag('fail', `not-top:${sub}`, `Foil layer “${layers[sub].name}” is not the top sublayer of Artwork (“${layers[top].name}” is above it)`, o);
      }
    }
  });

  // ---- 7. patterns -------------------------------------------------------
  addCheck('patterns', 'Objects with patterns are broken down to simple vectors (if possible)', (r) => {
    for (const o of paths) {
      for (const c of [o.fill, o.stroke]) if (c && c.m === 'pattern') r.flag('review', `p:${c.name}`, `Pattern swatch \u201c${c.name}\u201d is applied`, o, 'Expand it (Object \u203a Expand) if possible');
    }
  });

  // ---- 8. white overprint ------------------------------------------------
  addCheck('white-overprint', 'All white fills and strokes are not set to Overprint', (r) => {
    for (const o of paths) {
      if (o.fillOP && isWhite(o.fill)) r.flag('fail', 'fill', 'White fill is set to overprint (it will disappear in print)', o);
      if (o.strokeOP && isWhite(o.stroke)) r.flag('fail', 'stroke', 'White stroke is set to overprint (it will disappear in print)', o);
    }
  });

  // ---- 9. black overprint ------------------------------------------------
  addCheck('black-overprint', 'Black fills and strokes are set to Overprint (as needed)', (r) => {
    for (const o of paths) {
      if (o.layer >= 0 && !layers[o.layer].printing) continue;
      if (o.fill && isBlack(o.fill) && !o.fillOP) r.flag('review', 'fill', '100K fill is not set to overprint', o, 'Fine if intentional (e.g. black sitting on white)');
      if (o.stroke && isBlack(o.stroke) && !o.strokeOP) r.flag('review', 'stroke', '100K stroke is not set to overprint', o, 'Fine if intentional');
    }
  });

  // ---- 10. spot overprint ------------------------------------------------
  addCheck('spot-overprint', 'Dieline, Foil, UV, Stickers, Emboss are all set to Overprint', (r) => {
    let seen = 0;
    for (const o of paths) {
      if (layerRole[o.layer] === 'dieline') continue; // covered by the dieline stroke check
      if (isSpecialSpot(o.fill, o)) { seen++; if (!o.fillOP) r.flag('fail', `f:${o.fill.name}`, `\u201c${o.fill.name}\u201d fill is not set to overprint`, o); }
      if (isSpecialSpot(o.stroke, o)) { seen++; if (!o.strokeOP) r.flag('fail', `s:${o.stroke.name}`, `\u201c${o.stroke.name}\u201d stroke is not set to overprint`, o); }
    }
    if (!seen && !dieObjs.length) r.na('No special-finish swatches are used');
  });

  // ---- 11. images --------------------------------------------------------
  addCheck('images', `All images are embedded, CMYK, and at least ${cfg.ppi.target} dpi`, (r) => {
    const imgs = art.filter((o) => o.t === 'image' || o.t === 'linked');
    if (header.colorModel === 1) r.flag('fail', 'docmode', 'Document colour mode is RGB', null, 'File \u203a Document Color Mode \u203a CMYK Color');
    if (!imgs.length) { if (header.colorModel !== 1) r.na('No images in this file'); return; }
    for (const o of imgs) {
      if (o.t === 'linked') { r.flag('fail', `linked:${o.file}`, `Linked (not embedded) file: ${o.file.split(/[\\/]/).pop() || 'unknown'}`, o, 'Embed it from the Links panel'); continue; }
      if (o.type === 3 || /RGB/i.test(o.space)) r.flag('fail', 'rgb', 'Image is RGB', o, 'Convert to CMYK');
      const ppi = Math.min(o.ppi[0], o.ppi[1]);
      const size = `${o.px[0]} \u00d7 ${o.px[1]} px`;
      if (ppi < cfg.ppi.min - 0.5) r.flag('fail', `low:${Math.round(ppi)}`, `Image is ${Math.round(ppi)} ppi at its placed size (minimum ${cfg.ppi.min})`, o, size);
      else if (ppi < cfg.ppi.target - 0.5) r.flag('review', `mid:${Math.round(ppi)}`, `Image is ${Math.round(ppi)} ppi (below ${cfg.ppi.target}, acceptable in some circumstances)`, o, size);
      else if (ppi > cfg.ppi.max + 0.5) r.flag('review', `high:${Math.round(ppi)}`, `Image is ${Math.round(ppi)} ppi (above ${cfg.ppi.max}; larger than needed)`, o, size);
    }
    r.summary(plural(imgs.length, 'image'));
  });

  // ---- 12. file size -----------------------------------------------------
  addCheck('file-size', `File size is no larger than ${cfg.maxFileSizeMB}MB`, (r) => {
    const mb = fileInfo.fileSize / 1048576;
    r.summary(`${mb.toFixed(1)} MB`);
    if (mb > cfg.maxFileSizeMB) r.flag('review', 'big', `File is ${mb.toFixed(0)} MB`, null, 'Extra-large packages may be exempt');
  });

  // ---- 13. guides and stray points --------------------------------------
  addCheck('guides', 'Guides and stray points are not present in the file', (r) => {
    for (const o of objects) {
      if (o.guide) r.flag('fail', 'guide', 'Guide', o, 'View \u203a Guides \u203a Clear Guides');
      else if (o.t === 'path' && o.pts <= 1 && !o.clipPath) r.flag('fail', 'stray', 'Stray anchor point', o, 'Object \u203a Path \u203a Clean Up');
    }
  });

  // ---- 14. unused swatches ----------------------------------------------
  const usedSpots = new Set(), usedPatterns = new Set(), usedGradients = new Set(), usedProcess = new Set();
  const key4 = (v) => v.map((x) => Math.round(x * 1000)).join(',');
  let registrationUsed = false;
  for (const o of paths) {
    for (const c of [o.fill, o.stroke]) {
      if (!c) continue;
      if (c.m === 'spot') usedSpots.add(c.name);
      else if (c.m === 'pattern') usedPatterns.add(c.name);
      else if (c.m === 'cmyk') usedProcess.add(key4(c.v));
      else if (c.m === 'registration') registrationUsed = true;
      else if (c.m === 'gradient') {
        usedGradients.add(c.name);
        for (const s of model.gradients[c.name] || []) if (s.m === 'spot') usedSpots.add(s.name);
      }
    }
  }
  addCheck('swatches', 'All swatches listed in the Swatches panel are used in the artwork', (r) => {
    const unused = [];
    for (const s of model.swatches) {
      const name = s.swatchName || s.name || '';
      if (s.m === 'registration' || name === '[None]') continue;
      const used = s.m === 'spot' ? usedSpots.has(s.name) : s.m === 'pattern' ? usedPatterns.has(s.name)
        : s.m === 'gradient' ? usedGradients.has(s.name) : s.m === 'cmyk' ? usedProcess.has(key4(s.v)) : true;
      if (!used) unused.push({ name, kind: s.m === 'cmyk' ? 'process' : s.m });
    }
    for (const u of unused) r.flag('review', `u:${u.kind}:${u.name}`, `Swatch \u201c${u.name}\u201d (${u.kind}) is not used by any vector object`, null);
    r.summary(`${plural(model.swatches.length, 'swatch', 'swatches')} in the panel`);
    if (textCount && unused.length) r.note('Swatches applied only to live text would also appear here.');
  });

  // ---- file facts --------------------------------------------------------
  const report = {
    file: {
      name: fileInfo.fileName,
      size: fileInfo.fileSize,
      title: header.title,
      illustratorVersion: header.version,
      colorMode: header.colorModel === 1 ? 'RGB' : header.colorModel === 2 ? 'CMYK' : 'Unknown',
      artboards: artboards.map((a) => ({ ...a, widthIn: ptToIn(a.right - a.left), heightIn: ptToIn(a.top - a.bottom) })),
      layers: layers.map((l) => ({ name: l.name, depth: l.path.length - 1, visible: l.visible, locked: l.locked, printing: l.printing, objectCount: l.objectCount })),
      spots: [...new Set([...model.swatches.filter((s) => s.m === 'spot').map((s) => s.name), ...usedSpots])],
      registrationUsed,
      objectCount: art.length,
      liveText: textCount,
    },
    checks,
    manual: manualChecks,
    warnings: [],
  };
  if (!layers.length) report.warnings.push('No layers could be read from this file. It may have been saved in a format this tool does not understand.');
  if (model.diagnostics.unknownOps.length) {
    report.warnings.push(`Some Illustrator data was not recognised and was skipped (${model.diagnostics.unknownOps.slice(0, 8).map((u) => u[0]).join(', ')}). Results may be incomplete.`);
  }
  return report;
}
