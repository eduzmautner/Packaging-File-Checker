// Runs off the main thread: reads the .ai file, parses it and runs the checks.
import { streamPrivateData } from './ai-extract.js';
import { AIParser } from './ai-parser.js';
import { runChecks } from './checks.js';

self.onmessage = async (e) => {
  const { file } = e.data;
  try {
    self.postMessage({ type: 'stage', label: 'Opening file' });
    const u8 = new Uint8Array(await file.arrayBuffer());
    const parser = new AIParser();
    let last = 0;
    self.postMessage({ type: 'stage', label: 'Reading Illustrator data' });
    await streamPrivateData(u8, (chunk) => parser.push(chunk), (p) => {
      if (p - last >= 0.02 || p === 1) { last = p; self.postMessage({ type: 'progress', value: p }); }
    });
    self.postMessage({ type: 'stage', label: 'Running checks' });
    const model = parser.end();
    const report = runChecks(model, { fileName: file.name, fileSize: file.size });
    self.postMessage({ type: 'done', report });
  } catch (err) {
    self.postMessage({ type: 'error', message: (err && err.message) || String(err), code: err && err.code });
  }
};
