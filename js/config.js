// House rules. Edit this file to change what the checker expects.

export const config = {
  // How the three standard top-level layers are recognised (case-insensitive).
  layers: {
    artwork: /^art\s*work$/i,
    comments: /^comments?$/i,
    dieline: /^die\s*-?\s*lines?$/i,
  },

  // Layer names that usually mean something was left behind by accident.
  leftoverLayerNames: /^(layer \d+|isolation mode|<.*>)$/i,

  // The spot swatch used for dielines.
  dielineSwatch: /die\s*-?\s*line/i,
  // Spot swatches that count as foil (must sit in a layer nested inside Artwork).
  foilSwatch: /foil/i,

  dielineWeightPt: 0.5,

  // Image resolution, in pixels per inch at the placed size.
  ppi: { min: 220, target: 300, max: 450 },

  maxFileSizeMB: 250,

  // A CMYK value counts as whole when Illustrator would display it without decimals.
  wholeNumberTolerance: 0.005,

  // How many example locations are kept per finding (the count is always exact).
  maxItemsPerFinding: 60,
};

// Checklist items a person still has to confirm. Wording follows the
// Packaging File Peer Check Sheet.
export const manualChecks = [
  'All model numbers/UPC combinations match what\u2019s in Hive, & are on correct artworks',
  'Scan all UPCs from the print out, and make sure the numbers match up with what\u2019s in Hive',
  'Read all packaging copy & check for typos/grammatical errors, etc.',
  'Correct year, address, disclaimers, warnings (Prop 65 at 6pt, battery warnings, etc), & certifications are used',
  'Any brand-specific guidelines are correctly used (in-house customer brand, etc)',
  'Date and all model numbers in the Production Bar are correct',
  'All file names listed in the Production Bar match the file you received (and inner structure if sent separately)',
  'Paper stock listed is correct weight/type',
  'All spot swatches used in the artwork are correctly listed and named in the Production Bar (CMYK, Pantones, Foil, special coatings)',
  'Comments include complete and detailed instructions as needed (where the glue goes, how different parts of the package are pieced together, packing instructions, hang tag or special hang cord, etc.)',
  'Colors/graphics are properly trapped where necessary/needed',
  'Barcode/UPC is set as 100K',
  'Gradients all go in the correct direction',
];
