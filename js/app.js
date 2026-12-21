// Page logic: upload -> worker -> report with screenshots -> PDF export.
import { Renderer } from './render.js';
import { downloadPdf } from './report-pdf.js';

const $ = (id) => document.getElementById(id);

/** Tiny DOM builder. Strings become text nodes, so file content is never parsed as HTML. */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v == null) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const BADGE = { fail: '\u2715', review: '!', pass: '\u2713', na: '\u2013' };
const SHOTS_PER_FINDING = 3;
const SHOTS_PER_CHECK = 9;

let state = null;
let worker = null;

function show(view) {
  for (const id of ['viewUpload', 'viewProgress', 'viewReport']) $(id).hidden = id !== view;
  $('summary').hidden = view !== 'viewReport';
  window.scrollTo(0, 0);
}

function reset(message) {
  if (worker) { worker.terminate(); worker = null; }
  if (state && state.renderer) state.renderer.close();
  state = null;
  $('viewReport').replaceChildren();
  $('fileInput').value = '';
  const err = $('uploadError');
  err.hidden = !message;
  err.textContent = message || '';
  show('viewUpload');
}

// ---- upload ---------------------------------------------------------------

const drop = $('drop');
$('fileInput').addEventListener('change', (e) => { if (e.target.files[0]) start(e.target.files[0]); });
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } });
for (const ev of ['dragenter', 'dragover']) {
  document.addEventListener(ev, (e) => { e.preventDefault(); if (!$('viewUpload').hidden) drop.classList.add('over'); });
}
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('over'); });
document.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const f = e.dataTransfer && e.dataTransfer.files[0];
  if (f && !$('viewUpload').hidden) start(f);
});
$('btnAnother').addEventListener('click', () => reset());
$('btnPdf').addEventListener('click', async () => {
  const btn = $('btnPdf');
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Building PDF\u2026';
  try { await state.shotsReady; await downloadPdf(state); }
  catch (err) { alert('The PDF could not be created: ' + err.message); }
  btn.textContent = label;
  btn.disabled = false;
});

function start(file) {
  if (!/\.(ai|ait)$/i.test(file.name)) {
    reset(`\u201c${file.name}\u201d is not an Illustrator file. Choose a file ending in .ai.`);
    return;
  }
  $('uploadError').hidden = true;
  $('progressFile').textContent = file.name;
  $('progressLabel').textContent = 'Opening file';
  $('barFill').style.width = '2%';
  show('viewProgress');

  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  let stage = '';
  worker.onmessage = async (e) => {
    const m = e.data;
    if (m.type === 'stage') { stage = m.label; $('progressLabel').textContent = stage; }
    else if (m.type === 'progress') {
      $('barFill').style.width = `${Math.round(4 + m.value * 86)}%`;
      $('progressLabel').textContent = `${stage} \u2026 ${Math.round(m.value * 100)}%`;
    } else if (m.type === 'error') {
      reset(m.code === 'NOT_AI'
        ? 'No Illustrator data was found in that file. It needs to be a native .ai file saved from Illustrator.'
        : `That file could not be read: ${m.message}`);
    } else if (m.type === 'done') {
      worker.terminate(); worker = null;
      $('barFill').style.width = '94%';
      $('progressLabel').textContent = 'Preparing screenshots';
      const renderer = await Renderer.open(file, m.report.file.artboards);
      buildReport(file, m.report, renderer);
    }
  };
  worker.onerror = (e) => reset(`Something went wrong while reading the file: ${e.message || 'unknown error'}`);
  worker.postMessage({ file });
}

// Testing aid: ?file=name.ai loads a file served next to this page.
const preset = new URLSearchParams(location.search).get('file');
if (preset && /^[\w.\-]+$/.test(preset)) {
  fetch(preset).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((b) => start(new File([b], preset)))
    .catch((err) => reset(`Could not load ${preset}: ${err.message}`));
}

// Condensed header: file name and result chips only. The choice is remembered.
function setCollapsed(on) {
  $('summary').classList.toggle('collapsed', on);
  const b = $('btnCollapse');
  b.setAttribute('aria-expanded', String(!on));
  b.setAttribute('aria-label', on ? 'Expand file summary' : 'Collapse file summary');
  b.title = on ? 'Expand' : 'Collapse';
  try { localStorage.setItem('summaryCollapsed', on ? '1' : ''); } catch {}
}
$('btnCollapse').addEventListener('click', () => setCollapsed(!$('summary').classList.contains('collapsed')));
try { setCollapsed(localStorage.getItem('summaryCollapsed') === '1'); } catch {}

// Settings panel (gear, bottom-right): light / dark theme, remembered.
{
  const gear = $('btnSettings'), panel = $('settingsPanel'), sw = $('themeSwitch');
  const open = (on) => { panel.hidden = !on; gear.setAttribute('aria-expanded', String(on)); };
  const setTheme = (dark) => {
    if (dark) document.documentElement.dataset.theme = 'dark'; else delete document.documentElement.dataset.theme;
    sw.setAttribute('aria-checked', String(dark));
    try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch {}
  };
  sw.setAttribute('aria-checked', String(document.documentElement.dataset.theme === 'dark'));
  gear.addEventListener('click', () => open(panel.hidden));
  sw.addEventListener('click', () => setTheme(sw.getAttribute('aria-checked') !== 'true'));
  document.addEventListener('click', (e) => { if (!panel.hidden && !e.target.closest('.settings')) open(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { open(false); gear.focus(); } });
}

// ---- report ---------------------------------------------------------------

/** Picks a few items spread across the list that can actually be shown. */
function pickItems(items, n) {
  const ok = items.filter((it) => it.bbox && it.ab >= 0);
  if (ok.length <= n) return ok;
  const out = [];
  for (let i = 0; i < n; i++) out.push(ok[Math.round((i * (ok.length - 1)) / (n - 1))]);
  return out;
}

const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

// Keep anchor jumps clear of the sticky summary, whatever its height.
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--sticky-h', `${$('summary').offsetHeight}px`);
}).observe($('summary'));

function buildReport(file, report, renderer) {
  state = {
    file, report, renderer,
    fields: { date: new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) },
    manual: report.manual.map(() => false),
    shots: new Map(),     // finding -> [{ canvas, caption }]
    locators: new Map(),  // check -> [{ canvas, caption }]
    shotsReady: Promise.resolve(),
  };
  const jobs = [];
  const f = report.file;
  const by = (...s) => report.checks.filter((c) => s.includes(c.status));
  const fails = by('fail'), reviews = by('review'), passed = by('pass', 'na');

  // ---- sticky summary ----
  $('sumTitle').textContent = f.name;
  $('sumTitle').title = f.name;
  const board = f.artboards[0];
  $('sumFacts').replaceChildren(
    h('div', null, [`${(f.size / 1048576).toFixed(1)} MB`, f.illustratorVersion && `Illustrator ${f.illustratorVersion}`, f.colorMode].filter(Boolean).join(' \u00b7 ')),
    h('div', null, [board && `${board.widthIn} \u00d7 ${board.heightIn} in`, f.artboards.length > 1 && `${f.artboards.length} artboards`, plural(f.objectCount, 'object')].filter(Boolean).join(' \u00b7 ')));
  const chip = (cls, n, label, target) => h('a', { class: `chip ${cls}`, href: `#${target}` }, h('b', null, n), label);
  $('sumTally').replaceChildren(
    chip('fail', fails.length, 'Must fix', 'sec-fail'),
    chip('review', reviews.length, 'Review', 'sec-review'),
    chip('pass', passed.length, 'Passed', 'sec-pass'),
    chip('eye', report.manual.length, 'Check by eye', 'sec-eye'));
  const thumb = $('sumThumb');
  thumb.hidden = !renderer.available || !board;
  if (!thumb.hidden) {
    thumb.replaceChildren(h('div', { class: 'ph' }));
    jobs.push(async () => {
      const { canvas } = await renderer.overview(0);
      const small = document.createElement('canvas');
      const k = Math.min(1, 440 / canvas.width, 128 / canvas.height);
      small.width = Math.round(canvas.width * k); small.height = Math.round(canvas.height * k);
      const ctx = small.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(canvas, 0, 0, small.width, small.height);
      small.setAttribute('role', 'img');
      small.setAttribute('aria-label', 'Artboard preview');
      thumb.replaceChildren(small);
    });
  }

  // ---- body ----
  const root = $('viewReport');
  root.replaceChildren(
    ...report.warnings.map((w) => h('div', { class: 'notice' }, w)),
    ...(renderer.available ? [] : [h('div', { class: 'notice' }, renderer.reason)]));

  const section = (id, title, count, ...kids) => h('section', { class: 'sec', id },
    h('div', { class: 'sec-head' }, h('h2', null, title), h('span', { class: 'count' }, count)), ...kids);

  if (fails.length) root.append(section('sec-fail', 'Must fix', fails.length, fails.map((c) => checkCard(c, renderer, jobs, true))));
  if (reviews.length) root.append(section('sec-review', 'Review', reviews.length, reviews.map((c) => checkCard(c, renderer, jobs, !fails.length))));
  if (!fails.length) root.append(h('div', { id: 'sec-fail' }));
  if (!reviews.length) root.append(h('div', { id: 'sec-review' }));

  root.append(section('sec-pass', 'Passed', passed.length,
    passed.length ? h('div', { class: 'rows' }, passed.map((c) => {
      const badge = h('span', { class: `badge ${c.status}`, title: c.status === 'na' ? 'Does not apply' : 'Passed' }, BADGE[c.status]);
      const title = h('span', { class: 'grow' }, c.title);
      if (!c.exempt) return h('div', null, badge, title, h('span', { class: 'aside' }, c.status === 'na' ? 'Not in this file' : c.summary));
      // Expandable row: shows the objects the rule let through.
      const ex = exemptBlock(c, renderer);
      const line = h('div', { class: 'row-line', onclick: ex.toggle }, badge, title, h('span', { class: 'aside' }, ex.link, ` ${c.exempt.rest}`));
      return h('div', { class: 'expandable' }, line, ex.panel);
    })) : null));

  const eyeCount = h('span', { class: 'count' }, `0 of ${report.manual.length}`);
  root.append(h('section', { class: 'sec', id: 'sec-eye' },
    h('div', { class: 'sec-head' }, h('h2', null, 'Check by eye'), eyeCount),
    h('p', { class: 'sec-sub' }, 'Software can\u2019t judge these. Tick each one once you have looked.'),
    h('div', { class: 'rows' }, report.manual.map((text, i) =>
      h('label', null, h('input', { type: 'checkbox', onchange: (e) => {
        state.manual[i] = e.target.checked;
        eyeCount.textContent = `${state.manual.filter(Boolean).length} of ${report.manual.length}`;
      } }), h('span', null, text))))));

  root.append(h('details', { class: 'more' },
    h('summary', null, 'Layers and swatches in this file'),
    h('div', { class: 'cols' },
      h('div', { class: 'panel' }, h('h3', null, 'Layers'),
        h('ul', { class: 'tree' }, f.layers.map((l) => h('li', null,
          h('span', { style: `padding-left:${l.depth * 18}px` }, l.name),
          h('span', { class: 'tag' }, [`${l.objectCount} obj`, !l.visible && 'hidden', l.locked && 'locked', !l.printing && 'non-printing'].filter(Boolean).join(' \u00b7 ')))))),
      h('div', { class: 'panel' }, h('h3', null, 'Spot swatches'),
        h('ul', { class: 'tree' }, f.spots.length ? f.spots.map((s) => h('li', null, h('span', null, s))) : h('li', null, h('span', { class: 'tag' }, 'None')))))));

  show('viewReport');

  // Screenshots are drawn one after another so the page stays responsive.
  const btn = $('btnPdf');
  const ready = 'Download revision as PDF';
  if (jobs.length) {
    let done = 0;
    btn.disabled = true;
    btn.textContent = `Preparing screenshots 0/${jobs.length}`;
    const mine = state;
    state.shotsReady = (async () => {
      for (const job of jobs) {
        if (state !== mine) return;
        try { await job(); } catch (err) { console.warn('screenshot failed', err); }
        done++;
        if (state === mine) btn.textContent = `Preparing screenshots ${done}/${jobs.length}`;
      }
      if (state === mine) { btn.textContent = ready; btn.disabled = false; }
    })();
  } else {
    btn.textContent = ready;
    btn.disabled = false;
  }
}

// Rough on-screen colour for a CMYK value (for the swatch chip only).
function cmykCss(v) {
  const ch = (x) => Math.round(255 * (1 - Math.min(1, x)) * (1 - Math.min(1, v[3])));
  return `rgb(${ch(v[0])}, ${ch(v[1])}, ${ch(v[2])})`;
}

function checkCard(c, renderer, jobs, open) {
  const total = c.findings.reduce((n, f) => n + Math.max(1, f.count), 0);
  const body = h('div', { class: 'check-body' });
  // Heading on the left stays in view while its screenshots scroll past.
  const card = h('article', { class: 'check' },
    h('div', { class: 'check-side' },
      h('div', { class: 'check-head' },
        h('span', { class: `badge ${c.status}`, role: 'img', 'aria-label': c.status === 'fail' ? 'Must fix' : 'Review' }, BADGE[c.status]),
        h('div', null,
          h('h3', { class: 'check-title' }, c.title),
          h('div', { class: 'check-n' }, plural(total, 'item'))))),
    body);
  if (c.note) body.append(h('p', { class: 'check-note' }, c.note));
  let exemptEls = null;
  if (c.exempt) {
    const ex = exemptBlock(c, renderer);
    exemptEls = [h('p', { class: 'check-note exempt-line' }, ex.link, ` ${c.exempt.rest}`), ex.panel];
  }

  for (const f of c.findings) {
    const count = f.items.length || f.count > 1 ? plural(f.count, 'object') : '';
    const head = f.cmyk
      ? h('div', { class: 'finding-head colour' },
          h('span', { class: `swatch ${f.role === 'Stroke' ? 'stroke' : 'fill'}`, style: `color:${cmykCss(f.cmyk)}` }),
          h('span', { class: 'role' }, f.role),
          h('span', { class: 'finding-count' }, [count, f.where].filter(Boolean).join(' \u00b7 ')))
      : h('div', { class: 'finding-head' },
          h('span', { class: `dot ${f.severity}` }),
          h('span', { class: 'finding-msg' }, f.message),
          h('span', { class: 'finding-count' }, [count, f.where].filter(Boolean).join(' \u00b7 ')));
    const el = h('div', { class: 'finding' }, head, !f.cmyk && f.detail && h('div', { class: 'finding-fix' }, f.detail));
    body.append(el);

    if (f.items.some((it) => it.bbox) && f.items.every((it) => !it.bbox || it.ab < 0)) {
      el.append(h('div', { class: 'finding-fix' }, 'Outside the artboard, so there is no screenshot.'));
    }
    // One close-up per comment, framing as many of its objects as fit.
    if (!renderer.available || !f.items.some((it) => it.bbox && it.ab >= 0)) continue;
    const slot = h('figure', { class: 'shot' }, h('div', { class: 'ph' }));
    el.append(slot);
    jobs.push(async () => {
      const shot = await renderer.closeup(f.items);
      if (!shot) { slot.remove(); return; }
      shot.canvas.setAttribute('role', 'img');
      shot.canvas.setAttribute('aria-label', `Screenshot: ${f.message}`);
      slot.replaceChildren(shot.canvas);
      state.shots.set(f, [{ canvas: shot.canvas }]);
    });
  }
  if (exemptEls) body.append(...exemptEls);
  return card;
}

function findingHead(f) {
  const count = f.items.length || f.count > 1 ? plural(f.count, 'object') : '';
  const aside = h('span', { class: 'finding-count' }, [count, f.where].filter(Boolean).join(' \u00b7 '));
  return f.cmyk
    ? h('div', { class: 'finding-head colour' },
        h('span', { class: `swatch ${f.role === 'Stroke' ? 'stroke' : 'fill'}`, style: `color:${cmykCss(f.cmyk)}` }),
        h('span', { class: 'role' }, f.role), aside)
    : h('div', { class: 'finding-head' }, h('span', { class: `dot ${f.severity}` }), h('span', { class: 'finding-msg' }, f.message), aside);
}

// The objects a check deliberately let through: a link that opens a panel of
// close-ups. Collapsed by default; screenshots are drawn on first open.
let exemptSeq = 0;
function exemptBlock(c, renderer) {
  const id = `exempt-${++exemptSeq}`;
  const panel = h('div', { class: 'exempt-panel', id, hidden: '' });
  const link = h('button', { type: 'button', class: 'link', 'aria-expanded': 'false', 'aria-controls': id }, c.exempt.label);
  let built = false;
  const mine = state;
  const build = async () => {
    const slots = [];
    for (const f of c.exempt.findings) {
      const el = h('div', { class: 'finding' }, findingHead(f));
      panel.append(el);
      if (!renderer.available || !f.items.some((it) => it.bbox && it.ab >= 0)) continue;
      const slot = h('figure', { class: 'shot' }, h('div', { class: 'ph' }));
      el.append(slot);
      slots.push([f, slot]);
    }
    for (const [f, slot] of slots) {
      if (state !== mine) return;
      try {
        const shot = await renderer.closeup(f.items);
        if (!shot) { slot.remove(); continue; }
        shot.canvas.setAttribute('role', 'img');
        shot.canvas.setAttribute('aria-label', `Screenshot: ${f.message}`);
        slot.replaceChildren(shot.canvas);
      } catch (err) { console.warn('screenshot failed', err); slot.remove(); }
    }
  };
  const toggle = (e) => {
    if (e) e.stopPropagation();
    const open = panel.hidden;
    panel.hidden = !open;
    link.setAttribute('aria-expanded', String(open));
    if (open && !built) { built = true; build(); }
  };
  link.addEventListener('click', toggle);
  return { link, panel, toggle };
}
