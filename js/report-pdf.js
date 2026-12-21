// Builds the letter-size "revision" PDF from the on-screen report.
// Uses jsPDF (loaded as a classic script in index.html -> window.jspdf).

const PAGE_W = 612, PAGE_H = 792, M = 42;
const W = PAGE_W - M * 2;
const COLORS = { fail: [198, 43, 28], review: [154, 98, 0], pass: [31, 122, 70], na: [107, 112, 120], ink: [27, 28, 30], muted: [98, 102, 109], line: [215, 218, 222] };
const LABEL = { fail: 'MUST FIX', review: 'REVIEW', pass: 'PASS', na: 'N/A' };

// The built-in PDF fonts only cover Latin-1.
let fontFamily = 'helvetica';

// Inter is embedded in the PDF. The files are fetched once, the first time a
// report is downloaded; if that fails the built-in Helvetica is used instead.
const FONT_FILES = { normal: 'Inter-Regular.ttf', bold: 'Inter-Bold.ttf', italic: 'Inter-Italic.ttf' };
let fontData = null;
async function loadFonts() {
  if (fontData) return fontData;
  const toBase64 = (buf) => {
    const u8 = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const entries = await Promise.all(Object.entries(FONT_FILES).map(async ([style, name]) => {
    const res = await fetch(new URL('../vendor/' + name, import.meta.url));
    if (!res.ok) throw new Error('font ' + name + ' HTTP ' + res.status);
    return [style, { name, data: toBase64(await res.arrayBuffer()) }];
  }));
  fontData = Object.fromEntries(entries);
  return fontData;
}

// Helvetica (the fallback) only covers Latin-1; Inter covers far more.
const clean = (s) => fontFamily === 'Inter'
  ? String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b-\u001f]/g, '')
  : cleanLatin1(s);
const cleanLatin1 = (s) => String(s == null ? '' : s)
  .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')
  .replace(/\u203a/g, '>').replace(/\u00d7/g, 'x').replace(/[\u2022\u00b7]/g, '-')
  .replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...')
  .replace(/[^\x09\x0a\x20-\x7e\xa0-\xff]/g, '?');

export async function downloadPdf(state) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'letter', compress: true });
  fontFamily = 'helvetica';
  try {
    const fonts = await loadFonts();
    for (const [style, f] of Object.entries(fonts)) { doc.addFileToVFS(f.name, f.data); doc.addFont(f.name, 'Inter', style); }
    fontFamily = 'Inter';
  } catch (err) { console.warn('Inter could not be loaded for the PDF; using Helvetica', err); }
  const { report, fields } = state;
  let y = 0;

  const setFont = (style, size, color = COLORS.ink) => { doc.setFont(fontFamily, style); doc.setFontSize(size); doc.setTextColor(...color); };
  const newPage = () => { doc.addPage(); y = M; };
  const need = (h) => { if (y + h > PAGE_H - M - 14) newPage(); };
  /** Wrapped text; returns the height used. */
  const text = (str, x, width, style, size, color, lead = 1.32) => {
    setFont(style, size, color);
    const lines = doc.splitTextToSize(clean(str), width);
    const lh = size * lead;
    for (const line of lines) { need(lh); doc.text(line, x, y + size * 0.82); y += lh; }
    return lines.length * lh;
  };
  const image = (canvas, x, w, h) => {
    doc.addImage(canvas.toDataURL('image/jpeg', 0.86), 'JPEG', x, y, w, h, undefined, 'FAST');
    doc.setDrawColor(...COLORS.line); doc.setLineWidth(0.5); doc.rect(x, y, w, h);
  };

  // ---- title band ---------------------------------------------------------
  doc.setFillColor(...COLORS.ink); doc.rect(0, 0, PAGE_W, 58, 'F');
  setFont('bold', 17, [255, 255, 255]);
  doc.text('Packaging File Check: Revision Report', M, 36);
  y = 58 + 18;

  // ---- file block ---------------------------------------------------------
  const cell = (label, value, x, w) => {
    setFont('bold', 7.5, COLORS.muted); doc.text(label.toUpperCase(), x, y + 7);
    setFont('normal', 10.5); doc.text(doc.splitTextToSize(clean(value || '-'), w - 8)[0] || '-', x, y + 21);
  };
  cell('File name', report.file.name, M, W * 0.75);
  cell('Date', fields.date, M + W * 0.75, W * 0.25);
  y += 32;
  const f = report.file;
  cell('File', `${(f.size / 1048576).toFixed(1)} MB - Illustrator ${f.illustratorVersion || '?'} - ${f.colorMode}`, M, W * 0.5);
  cell('Artboard', f.artboards.length ? `${f.artboards[0].widthIn} x ${f.artboards[0].heightIn} in${f.artboards.length > 1 ? ` (+${f.artboards.length - 1} more)` : ''}` : '-', M + W * 0.5, W * 0.25);
  cell('Objects', f.objectCount.toLocaleString('en-US'), M + W * 0.75, W * 0.25);
  y += 34;
  doc.setDrawColor(...COLORS.line); doc.setLineWidth(0.75); doc.line(M, y, M + W, y);
  y += 12;

  // ---- tally --------------------------------------------------------------
  const count = (s) => report.checks.filter((c) => c.status === s).length;
  const tallies = [['fail', 'must fix'], ['review', 'to review'], ['pass', 'passed']];
  let tx = M;
  for (const [s, label] of tallies) {
    setFont('bold', 20, COLORS[s]); const n = String(count(s)); doc.text(n, tx, y + 18);
    const nw = doc.getTextWidth(n);
    setFont('normal', 10, COLORS.muted); doc.text(label, tx + nw + 5, y + 18);
    tx += nw + doc.getTextWidth(label) + 30;
  }
  const doneManual = state.manual.filter(Boolean).length;
  setFont('normal', 10, COLORS.muted);
  doc.text(`${doneManual} of ${report.manual.length} by-eye checks ticked`, tx, y + 18);
  y += 34;

  for (const w of report.warnings) { text(`Note: ${w}`, M, W, 'italic', 9, COLORS.review); y += 4; }
  if (!state.renderer.available) { text(`Note: ${state.renderer.reason}`, M, W, 'italic', 9, COLORS.review); y += 4; }

  // ---- checks -------------------------------------------------------------
  const heading = (title) => {
    need(40); y += 8;
    setFont('bold', 9, COLORS.muted); doc.text(title.toUpperCase(), M, y + 8, { charSpace: 0.8 });
    y += 16;
  };

  const checkBlock = (c) => {
    need(c.findings.length ? 70 : 20);
    // status tag + title
    setFont('bold', 7.5, COLORS[c.status]);
    const tag = LABEL[c.status];
    const tagW = doc.getTextWidth(tag) + 10;
    doc.setDrawColor(...COLORS[c.status]); doc.setLineWidth(0.8);
    doc.roundedRect(M, y + 1, tagW, 12, 3, 3);
    doc.text(tag, M + 5, y + 9.6);
    const save = y;
    text(c.title, M + tagW + 8, W - tagW - 8, 'bold', 10.5, COLORS.ink);
    y = Math.max(y, save + 15);
    if (c.summary && !c.findings.length) { y -= 2; text(c.summary, M + tagW + 8, W - tagW - 8, 'normal', 8.5, COLORS.muted); }
    if (c.exempt && c.findings.length) text(`${c.exempt.label} ${c.exempt.rest}.`, M + tagW + 8, W - tagW - 8, 'italic', 8.5, COLORS.muted);
    if (c.note) text(c.note, M + tagW + 8, W - tagW - 8, 'italic', 8.5, COLORS.muted);
    if (!c.findings.length) { y += 4; return; }
    y += 4;

    for (const fd of c.findings) {
      // Keep a finding's text and its screenshots on the same page.
      const fdShots = state.shots.get(fd) || [];
const fit = (cv) => { const sh = Math.min(230, (W * 0.62 * cv.height) / cv.width); return [(sh * cv.width) / cv.height, sh]; };
      const shotH = fdShots.length ? fit(fdShots[0].canvas)[1] + 12 : 0;
      need(48 + shotH);
      if (fd.cmyk) {
        // Colour finding: a swatch (outline for a stroke) and the word Fill or Stroke.
        const rgb = [0, 1, 2].map((i) => Math.round(255 * (1 - Math.min(1, fd.cmyk[i])) * (1 - Math.min(1, fd.cmyk[3]))));
        if (fd.role === 'Stroke') { doc.setDrawColor(...rgb); doc.setLineWidth(1.8); doc.rect(M + 0.9, y + 1.9, 6.2, 6.2); }
        else { doc.setFillColor(...rgb); doc.rect(M, y + 1, 8, 8, 'F'); }
        text(fd.role, M + 13, W - 13, 'bold', 9.5, COLORS.ink);
      } else {
        doc.setFillColor(...COLORS[fd.severity === 'fail' ? 'fail' : 'review']);
        doc.circle(M + 3, y + 5.5, 2.3, 'F');
        text(fd.message, M + 11, W - 11, 'bold', 9.5, COLORS.ink);
      }
      const meta = [fd.items.length || fd.count > 1 ? `${fd.count} object${fd.count === 1 ? '' : 's'}` : '', fd.where].filter(Boolean).join('  -  ');
      if (meta) text(meta, M + 11, W - 11, 'normal', 8.5, COLORS.muted);
      if (fd.detail && !fd.cmyk) text(fd.detail, M + 11, W - 11, 'normal', 8.5, COLORS.ink);
      if (fdShots.length) {
        const [sw, sh] = fit(fdShots[0].canvas);
        need(sh + 10); y += 5;
        image(fdShots[0].canvas, M + 11, sw, sh);
        y += sh + 6;
      }
      y += 6;
    }
    doc.setDrawColor(...COLORS.line); doc.setLineWidth(0.5); doc.line(M, y, M + W, y);
    y += 10;
  };

  const group = (title, statuses) => {
    const list = report.checks.filter((c) => statuses.includes(c.status));
    if (!list.length) return;
    heading(title);
    list.forEach(checkBlock);
  };
  group('Must fix', ['fail']);
  group('Review', ['review']);
  group('Passed', ['pass', 'na']);

  // ---- manual checklist ---------------------------------------------------
  heading('Check by eye');
  report.manual.forEach((item, i) => {
    setFont('normal', 9.5);
    const lines = doc.splitTextToSize(clean(item), W - 20);
    need(lines.length * 12.5 + 6);
    doc.setDrawColor(...COLORS.ink); doc.setLineWidth(0.8); doc.rect(M, y + 0.5, 9, 9);
    if (state.manual[i]) { doc.setLineWidth(1.4); doc.line(M + 2, y + 5.2, M + 4, y + 7.6); doc.line(M + 4, y + 7.6, M + 7.4, y + 2.4); }
    setFont('normal', 9.5);
    lines.forEach((ln, k) => doc.text(ln, M + 18, y + 8 + k * 12.5));
    y += lines.length * 12.5 + 6;
  });

  // ---- sign-off -----------------------------------------------------------
  need(60); y += 14;
  doc.setFillColor(...COLORS.ink); doc.rect(M, y, W, 20, 'F');
  setFont('bold', 10, [255, 255, 255]);
  doc.text('File checked by:', M + 8, y + 13.5);
  doc.text(clean(`Date: ${fields.date || ''}`), M + W * 0.68, y + 13.5);

  // ---- footers ------------------------------------------------------------
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    setFont('normal', 7.5, COLORS.muted);
    doc.text(clean(report.file.name), M, PAGE_H - 22);
    doc.text(`Page ${p} of ${pages}`, PAGE_W - M, PAGE_H - 22, { align: 'right' });
  }

  const base = report.file.name.replace(/\.[^.]+$/, '');
  doc.save(`${base}_revision.pdf`);
}
