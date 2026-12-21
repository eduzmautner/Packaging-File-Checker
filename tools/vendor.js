// Copies the browser builds of our three libraries into /vendor so the site
// can be hosted as plain static files (no bundler needed).
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = [
  ['node_modules/fzstd/esm/index.mjs', 'vendor/fzstd.mjs'],
  ['node_modules/pdfjs-dist/build/pdf.min.mjs', 'vendor/pdf.min.mjs'],
  ['node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'vendor/pdf.worker.min.mjs'],
  ['node_modules/jspdf/dist/jspdf.umd.min.js', 'vendor/jspdf.umd.min.js'],
  ['node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', 'vendor/inter-latin.woff2'],
  ['node_modules/@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2', 'vendor/inter-latin-ext.woff2'],
  // Static TTFs, embedded in the PDF report
  ['node_modules/@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf', 'vendor/Inter-Regular.ttf'],
  ['node_modules/@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf', 'vendor/Inter-Bold.ttf'],
  ['node_modules/@expo-google-fonts/inter/400Regular_Italic/Inter_400Regular_Italic.ttf', 'vendor/Inter-Italic.ttf'],
];
mkdirSync(join(root, 'vendor'), { recursive: true });
for (const [from, to] of files) {
  copyFileSync(join(root, from), join(root, to));
  console.log('copied', to);
}
