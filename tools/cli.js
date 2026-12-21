// Command-line runner, mainly for testing the parser and the checks:
//   node tools/cli.js path/to/file.ai [--model] [--json]
import { readFileSync, statSync } from 'node:fs';
import { streamPrivateData } from '../js/ai-extract.js';
import { AIParser } from '../js/ai-parser.js';
import { runChecks } from '../js/checks.js';

const file = process.argv[2];
if (!file) { console.error('usage: node tools/cli.js file.ai [--model] [--json]'); process.exit(1); }
const flags = new Set(process.argv.slice(3));

const t0 = performance.now();
const u8 = new Uint8Array(readFileSync(file));
const parser = new AIParser();
const info = await streamPrivateData(u8, (c) => parser.push(c));
const model = parser.end();
const t1 = performance.now();

if (flags.has('--model')) {
  const { objects, ...rest } = model;
  console.log(JSON.stringify(rest, null, 1));
  const kinds = {};
  for (const o of objects) kinds[o.t] = (kinds[o.t] || 0) + 1;
  console.log('objects', objects.length, kinds);
  if (flags.has('--objects')) for (const o of objects) console.log(JSON.stringify(o));
}

const report = runChecks(model, { fileName: file.split(/[\\/]/).pop(), fileSize: statSync(file).size });
if (flags.has('--json')) console.log(JSON.stringify(report, null, 1));
else {
  console.log(`${report.file.name} — ${info.compression}, parsed in ${((t1 - t0) / 1000).toFixed(1)}s, ${model.objects.length} objects`);
  for (const c of report.checks) {
    console.log(`[${c.status.toUpperCase().padEnd(6)}] ${c.title}${c.findings.length ? ` (${c.findings.length})` : ''}`);
    if (c.exempt) console.log(`           note: ${c.exempt.label} ${c.exempt.rest}`);
    if (c.note) console.log(`           note: ${c.note}`);
    for (const f of c.findings.slice(0, flags.has('--all') ? 1e9 : 6)) {
      console.log(`           - ${f.message}${f.where ? `  @ ${f.where}` : ''}${f.count > 1 ? `  x${f.count}` : ''}`);
    }
  }
}
