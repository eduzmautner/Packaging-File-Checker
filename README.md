# Packaging File Checker

A browser-only pre-flight check for Adobe Illustrator packaging artwork. Drop an `.ai` file on the page and it is checked against the Packaging File Peer Check Sheet (plus the whole-number CMYK rule). The result is a revision list with screenshots that can be downloaded as a letter-size PDF.

- No Illustrator, install, sign-up or login needed.
- The file never leaves the computer: everything runs in the browser tab.

## Run it locally

```
npm install
npm run vendor
npm run dev
```

Then open http://localhost:5173.

## Put it online

The site is plain static files. Upload `index.html`, `css/`, `js/` and `vendor/` to any static host (GitHub Pages, Netlify, an internal web server). No server-side code is involved.

## Change the rules

House rules live in [js/config.js](js/config.js): layer names, the dieline swatch name and weight, image resolution limits, the file-size limit and the list of manual checks. The checks themselves are in [js/checks.js](js/checks.js).

## What is checked automatically

| Check | Result |
|---|---|
| CMYK values are whole numbers (fills, strokes, gradient stops, RGB colours) | must fix |
| Artwork / Comments / Dieline layers exist; leftover or hidden layers and objects | review |
| Dieline layer contains only dieline strokes | must fix |
| Dieline is 0.5 pt and set to overprint | must fix |
| Special coatings have no strokes and are not inside clipping masks | must fix |
| Foil is in a layer nested inside Artwork | must fix |
| Pattern swatches in use | review |
| White fills/strokes set to overprint | must fix |
| 100K fills/strokes not set to overprint | review |
| Spot swatches (coatings, stickers, dieline) set to overprint | must fix |
| Images embedded, CMYK, resolution at placed size | must fix / review |
| File size | review |
| Guides and stray points | must fix |
| Unused swatches | review |
| Coating swatch names match layer names | review |

Copy, UPCs, Hive data, brand rules, trapping, barcode colour and gradient direction stay on the manual list in the report.

## Known limits

- Colours applied to live (non-outlined) text are not read. The report says how many live text objects it found.
- Screenshots need the file to be saved with "Create PDF Compatible File" (the Illustrator default). Without it the checks still run, without pictures.
- The native Illustrator format is not publicly documented. If the checker meets data it does not recognise, the report says so at the top instead of silently passing.

## Command line

`node tools/cli.js path/to/file.ai` prints the same results in a terminal, which is handy for testing rule changes.
