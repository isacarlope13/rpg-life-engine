import test from "node:test";
import assert from "node:assert/strict";
import {
  createAlphabetLibrary,
  createAlphabetGlyph,
  saveNewGlyphVersion,
  upsertGlyphInAlphabet,
  addRowOrColToGlyphMatrix,
  removeRowOrColFromGlyphMatrix,
  inspectAlphabetCoverage,
  duplicateAlphabetLibrary,
  exportAlphabetLibraryBundle,
  importAlphabetLibraryBundle,
  composeWithAlphabetLibrary,
  classifyUnicodeGlyph,
  type GlyphSourceImageRef,
} from "../src/lib/sanctuary/filet-alphabet-library.ts";
import {
  compileFiletTechnicalPattern,
  createDefaultColumnFiletConvention,
  createFiletTechnicalConvention,
  toggleMatrixCell,
  type BinaryMatrix,
} from "../src/lib/sanctuary/filet-crochet-engine.ts";
import {
  createDefaultGridCalibration,
  createDefaultImageProcessing,
  digitizeCalibratedGrid,
} from "../src/lib/sanctuary/filet-digitizer-engine.ts";
import {
  buildUniversalExportModel,
  exportPatternToVectorPdf,
} from "../src/lib/sanctuary/filet-export-engine.ts";
import {
  applyUniversalSyncRecords,
  InMemoryUniversalSyncStore,
} from "../src/lib/sync/server/universal-sync-server.ts";

const GLYPH_UPPER_A: BinaryMatrix = [
  [0, 1, 1, 0],
  [1, 0, 0, 1],
  [1, 1, 1, 1],
  [1, 0, 0, 1],
  [1, 0, 0, 1],
];

const GLYPH_LOWER_A: BinaryMatrix = [
  [0, 0, 0, 0],
  [0, 1, 1, 0],
  [0, 0, 0, 1],
  [0, 1, 1, 1],
  [1, 0, 0, 1],
  [0, 1, 1, 1],
];

// Descender glyph 'g' with 2 rows below baseline (baselineRow = 4, height = 7)
const GLYPH_LOWER_G: BinaryMatrix = [
  [0, 0, 0, 0],
  [0, 1, 1, 1],
  [1, 0, 0, 1],
  [1, 0, 0, 1],
  [0, 1, 1, 1], // baselineRow = 4
  [0, 0, 0, 1], // descender row 1
  [1, 1, 1, 0], // descender row 2
];

const GLYPH_UPPER_ENYE: BinaryMatrix = [
  [1, 1, 1, 1],
  [0, 0, 0, 0],
  [1, 0, 0, 1],
  [1, 1, 0, 1],
  [1, 0, 1, 1],
];

const GLYPH_LOWER_ENYE: BinaryMatrix = [
  [0, 1, 1, 0],
  [0, 0, 0, 0],
  [1, 1, 1, 0],
  [1, 0, 0, 1],
  [1, 0, 0, 1],
];

test("1. Strict Unicode case separation: A ≠ a, Ñ ≠ ñ, á ≠ a, zero silent normalization", () => {
  let lib = createAlphabetLibrary({
    name: "Cursiva Floral 1920",
    style: "Cursiva",
    provenance: "Revista vintage",
  });

  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "A", matrix: GLYPH_UPPER_A, baselineRow: 4, validationStatus: "human_validated" })
  );
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "a", matrix: GLYPH_LOWER_A, baselineRow: 5, validationStatus: "human_validated" })
  );
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "Ñ", matrix: GLYPH_UPPER_ENYE, baselineRow: 4 })
  );
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "ñ", matrix: GLYPH_LOWER_ENYE, baselineRow: 4 })
  );

  const upperA = lib.glyphs.find((g) => g.character === "A");
  const lowerA = lib.glyphs.find((g) => g.character === "a");
  const accentedLowerA = lib.glyphs.find((g) => g.character === "á");
  const upperN = lib.glyphs.find((g) => g.character === "Ñ");
  const lowerN = lib.glyphs.find((g) => g.character === "ñ");

  assert.ok(upperA);
  assert.ok(lowerA);
  assert.notEqual(upperA.id, lowerA.id);
  assert.notDeepEqual(upperA.matrix, lowerA.matrix);
  assert.equal(accentedLowerA, undefined, "á must NOT silently resolve to a");
  assert.ok(upperN && lowerN && upperN.id !== lowerN.id);
  assert.equal(classifyUnicodeGlyph("A"), "uppercase");
  assert.equal(classifyUnicodeGlyph("a"), "lowercase");
  assert.equal(classifyUnicodeGlyph("Ñ"), "accented_upper");
  assert.equal(classifyUnicodeGlyph("ñ"), "accented_lower");
  assert.equal(classifyUnicodeGlyph("7"), "digit");

  const cov = inspectAlphabetCoverage(lib);
  assert.ok(cov.uppercase.available.includes("A"));
  assert.ok(cov.lowercase.available.includes("a"));
  assert.ok(!cov.lowercase.available.includes("A"));
});

test("2. Visual image digitization & multiple glyphs extracted from same source image/page", () => {
  // Synthetic 40x40 RGBA image representing a 4x4 grid (10px per cell)
  const imgWidth = 40;
  const imgHeight = 40;
  const rgba = new Uint8ClampedArray(imgWidth * imgHeight * 4);
  const pattern4x4: BinaryMatrix = [
    [0, 1, 1, 0],
    [1, 0, 0, 1],
    [1, 1, 1, 1],
    [1, 0, 0, 1],
  ];
  for (let y = 0; y < imgHeight; y++) {
    for (let x = 0; x < imgWidth; x++) {
      const cell = pattern4x4[Math.floor(y / 10)][Math.floor(x / 10)];
      const v = cell === 1 ? 15 : 245;
      const idx = (y * imgWidth + x) * 4;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  const cal = { ...createDefaultGridCalibration(imgWidth, imgHeight, 4, 4), rows: 4, cols: 4 };
  const proc = { ...createDefaultImageProcessing(), threshold: 128 };
  const dig = digitizeCalibratedGrid({ data: rgba, width: imgWidth, height: imgHeight }, cal, proc);
  assert.deepEqual(dig.detectedMatrix, pattern4x4);

  let lib = createAlphabetLibrary({ name: "Hoja Escaneada", style: "Gótico", provenance: "PDF p.1" });
  const ref1: GlyphSourceImageRef = {
    fileName: "alfabeto-hoja-1.png",
    pageNumber: 1,
    cropBox: { x: 10, y: 10, width: 100, height: 120 },
    capturedAt: new Date().toISOString(),
  };
  const ref2: GlyphSourceImageRef = {
    fileName: "alfabeto-hoja-1.png",
    pageNumber: 1,
    cropBox: { x: 130, y: 10, width: 90, height: 110 },
    capturedAt: new Date().toISOString(),
  };
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "A", matrix: dig.detectedMatrix, sourceImageRef: ref1, validationStatus: "human_validated" })
  );
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "a", matrix: GLYPH_LOWER_A, sourceImageRef: ref2, validationStatus: "human_validated" })
  );

  assert.equal(lib.glyphs.length, 2);
  assert.equal(lib.glyphs.find((g) => g.character === "A")?.sourceImageRef?.fileName, "alfabeto-hoja-1.png");
  assert.equal(lib.glyphs.find((g) => g.character === "a")?.sourceImageRef?.cropBox?.x, 130);
});

test("3. Individual glyph editor: manual cell toggle, add/remove rows & cols, immutable version history", () => {
  let lib = createAlphabetLibrary({ name: "Editorial", style: "Serif", provenance: "Propio" });
  const v1Glyph = createAlphabetGlyph({
    alphabetId: lib.id,
    character: "A",
    matrix: GLYPH_UPPER_A,
    baselineRow: 4,
  });
  lib = upsertGlyphInAlphabet(lib, v1Glyph);

  let edited = toggleMatrixCell(GLYPH_UPPER_A, 0, 0);
  assert.equal(edited[0][0], 1);
  edited = addRowOrColToGlyphMatrix(edited, "bottom");
  assert.equal(edited.length, 6);
  edited = addRowOrColToGlyphMatrix(edited, "right");
  assert.equal(edited[0].length, 5);
  edited = removeRowOrColFromGlyphMatrix(edited, "bottom");
  assert.equal(edited.length, 5);
  edited = removeRowOrColFromGlyphMatrix(edited, "right");
  assert.equal(edited[0].length, 4);

  const v2Glyph = saveNewGlyphVersion(v1Glyph, {
    matrix: edited,
    baselineRow: 4,
    note: "v2 ajuste manual",
    validationStatus: "human_validated",
  });
  lib = upsertGlyphInAlphabet(lib, v2Glyph);

  const stored = lib.glyphs.find((g) => g.character === "A")!;
  assert.equal(stored.version, 2);
  assert.equal(stored.previousVersions.length, 1);
  assert.equal(stored.previousVersions[0].version, 1);
  assert.deepEqual(stored.previousVersions[0].matrix, GLYPH_UPPER_A);
  assert.equal(stored.matrix[0][0], 1);
});

test("4. Composition: mixed-case, missing char detection without substitution, baseline & descenders (g) preserved, immutable snapshots", () => {
  let lib = createAlphabetLibrary({ name: "Mixta", style: "Script", provenance: "QA" });
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "A", matrix: GLYPH_UPPER_A, baselineRow: 4, validationStatus: "human_validated" })
  );
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "g", matrix: GLYPH_LOWER_G, baselineRow: 4, validationStatus: "human_validated" })
  );
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "a", matrix: GLYPH_LOWER_A, baselineRow: 5, validationStatus: "human_validated" })
  );

  // Compose "Aga" — verify baseline alignment & descenders of 'g' are NOT cropped
  const okRes = composeWithAlphabetLibrary({
    alphabets: [lib],
    primaryAlphabetId: lib.id,
    text: "Aga",
    caseMode: "preserve",
    letterSpacing: 1,
    marginTop: 1,
    marginBottom: 1,
    marginLeft: 1,
    marginRight: 1,
  });
  assert.equal(okRes.missingCharacters.length, 0);
  assert.equal(okRes.glyphSnapshots.length, 3);
  assert.deepEqual(
    okRes.glyphSnapshots.map((s) => s.character),
    ["A", "g", "a"]
  );
  // Total height must accommodate maxAbove (baseline 5 -> 5 rows above) + 1 + maxBelow (g has 2 descender rows) + margins (2) = 10
  assert.ok(okRes.height >= 9, "Height must preserve full descenders of 'g' without cropping");
  // Verify the bottom descender pattern [1,1,1,0] of 'g' exists intact in the output matrix
  const hasDescenderRun = okRes.matrix.some((row) => row.join("").includes("1110"));
  assert.equal(hasDescenderRun, true, "Descender stroke of 'g' must be present in composed matrix");

  // Detect missing characters ('Z' and 'á') without silent substitution
  const missingRes = composeWithAlphabetLibrary({
    alphabets: [lib],
    primaryAlphabetId: lib.id,
    text: "AgZá",
    caseMode: "preserve",
  });
  assert.deepEqual(
    missingRes.missingCharacters.map((m) => m.character),
    ["Z", "á"]
  );

  // Snapshot immutability: mutating glyph 'A' in library afterward does NOT alter okRes.glyphSnapshots
  const snapshotBefore = JSON.stringify(okRes.glyphSnapshots);
  const glyphA = lib.glyphs.find((g) => g.character === "A")!;
  lib = upsertGlyphInAlphabet(
    lib,
    saveNewGlyphVersion(glyphA, { matrix: toggleMatrixCell(GLYPH_UPPER_A, 0, 0), baselineRow: 4 })
  );
  assert.equal(JSON.stringify(okRes.glyphSnapshots), snapshotBefore);
});

test("5. Fixed target canvases (60x40 and 203x147) feed untouched Filet engine (COLUMN, SERPENTINE, BOTTOM_LEFT, ROW) & valid PDF", () => {
  let lib = createAlphabetLibrary({ name: "Tapete", style: "Clásico", provenance: "QA" });
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "A", matrix: GLYPH_UPPER_A, baselineRow: 4, validationStatus: "human_validated" })
  );
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "g", matrix: GLYPH_LOWER_G, baselineRow: 4, validationStatus: "human_validated" })
  );
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "a", matrix: GLYPH_LOWER_A, baselineRow: 5, validationStatus: "human_validated" })
  );

  for (const [targetWidth, targetHeight] of [
    [60, 40],
    [203, 147],
  ] as const) {
    const composed = composeWithAlphabetLibrary({
      alphabets: [lib],
      primaryAlphabetId: lib.id,
      text: "Aga",
      caseMode: "preserve",
      targetWidth,
      targetHeight,
    });
    assert.equal(composed.width, targetWidth);
    assert.equal(composed.height, targetHeight);
    assert.equal(composed.overflow.exceedsWidth, false);
    assert.equal(composed.overflow.exceedsHeight, false);

    // Feed into untouched Filet engine in COLUMN + SERPENTINE + BOTTOM_LEFT mode
    const colConv = createDefaultColumnFiletConvention();
    const compiledCol = compileFiletTechnicalPattern(composed.matrix, colConv);
    assert.equal(compiledCol.gridWidth, targetWidth);
    assert.equal(compiledCol.gridHeight, targetHeight);
    assert.equal(compiledCol.rows.length, targetWidth, "COLUMN mode has one pass per column");
    for (const pass of compiledCol.rows) {
      const sum = pass.runs.reduce((acc, r) => acc + r.count, 0);
      assert.equal(sum, targetHeight, "Exact stitch sum per column");
    }

    // Legacy ROW mode compatibility preserved
    const rowConv = createFiletTechnicalConvention(4);
    const compiledRow = compileFiletTechnicalPattern(composed.matrix, rowConv);
    assert.equal(compiledRow.rows.length, targetHeight);

    // Export vector PDF for 60x40 and verify valid %PDF- header
    if (targetWidth === 60) {
      const model = buildUniversalExportModel({
        patternName: "Prueba Alfabeto 60x40",
        versionNumber: 1,
        matrix: composed.matrix,
        meshSize: 4,
        orientation: "bottom_to_top",
        firstRowDirection: "rtl",
        traversal: colConv.traversal,
        marginMm: 10,
        showPerimeterNumbers: true,
        showGridLines: true,
        filledColorHex: "#1E1A18",
        emptyColorHex: "#FFFFFF",
        gridColorHex: "#B0A89E",
        showLegend: true,
      });
      const pdfRes = exportPatternToVectorPdf(model, {
        paperSize: "A4",
        paperOrientation: "landscape",
        paginationMode: "fit_one_page",
        includeInstructionsPages: true,
      });
      const header = Buffer.from(pdfRes.bytes.slice(0, 5)).toString("ascii");
      assert.equal(header, "%PDF-");
      assert.ok(pdfRes.bytes.length > 1000);
    }
  }
});

test("6. Alphabet library JSON bundle export/import & duplicate preserve exact glyphs and case", () => {
  let lib = createAlphabetLibrary({ name: "Exportable", style: "Vintage", provenance: "Manual" });
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "A", matrix: GLYPH_UPPER_A, baselineRow: 4 })
  );
  lib = upsertGlyphInAlphabet(
    lib,
    createAlphabetGlyph({ alphabetId: lib.id, character: "a", matrix: GLYPH_LOWER_A, baselineRow: 5 })
  );

  const bundleJson = JSON.stringify(exportAlphabetLibraryBundle([lib]));
  const parsed = importAlphabetLibraryBundle(bundleJson);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.alphabets.length, 1);
  assert.equal(parsed.alphabets[0].glyphs.length, 2);
  assert.deepEqual(parsed.alphabets[0].glyphs.find((g) => g.character === "A")?.matrix, GLYPH_UPPER_A);
  assert.deepEqual(parsed.alphabets[0].glyphs.find((g) => g.character === "a")?.matrix, GLYPH_LOWER_A);

  const dup = duplicateAlphabetLibrary(lib, "Exportable Copia");
  assert.notEqual(dup.id, lib.id);
  assert.equal(dup.glyphs.length, 2);
});

test("7. Project lifecycle (knitting_projects): create, edit, soft-delete, anti-resurrection, restore, hard-purge & owner isolation", async () => {
  const store = new InMemoryUniversalSyncStore();
  const ownerA = "11111111-1111-4111-8111-111111111111";
  const ownerB = "22222222-2222-4222-8222-222222222222";
  const projId = "proj-filet-qa-1";

  const snapshot = {
    pattern_id: "pat-1",
    version_id: "ver-1",
    version_number: 1,
    grid_width: 60,
    grid_height: 40,
  };

  // Create
  const cRes = await applyUniversalSyncRecords(store, ownerA, "knitting_projects", [
    {
      clientId: projId,
      ownerId: ownerA,
      domain: "knitting_projects",
      version: 1,
      updatedAt: "2026-12-02T00:00:00Z",
      payload: {
        name: "Tapete OakHaven",
        technique: "Crochet",
        totalRowsTarget: 60,
        completedRows: 12,
        yarnDetails: "Algodón #10",
        status: "in_progress",
        linkedPatternSnapshot: snapshot,
      },
    },
  ]);
  assert.deepEqual(cRes.applied, [projId]);
  assert.equal(cRes.serverVersions[projId], 1);

  // Owner isolation: ownerB cannot spoof ownerA
  const spoofRes = await applyUniversalSyncRecords(store, ownerB, "knitting_projects", [
    {
      clientId: projId,
      ownerId: ownerA,
      domain: "knitting_projects",
      version: 2,
      expectedVersion: 1,
      updatedAt: "2026-12-02T00:01:00Z",
      payload: { name: "Hackeado" },
    },
  ]);
  assert.equal(spoofRes.applied.length, 0);
  assert.equal(spoofRes.conflicts.length, 1);

  // Edit
  const eRes = await applyUniversalSyncRecords(store, ownerA, "knitting_projects", [
    {
      clientId: projId,
      ownerId: ownerA,
      domain: "knitting_projects",
      version: 2,
      expectedVersion: 1,
      updatedAt: "2026-12-02T00:02:00Z",
      payload: {
        name: "Tapete OakHaven Editado",
        technique: "Crochet",
        totalRowsTarget: 60,
        completedRows: 12,
        yarnDetails: "Algodón #10 blanco",
        status: "archived",
        linkedPatternSnapshot: snapshot,
      },
    },
  ]);
  assert.deepEqual(eRes.applied, [projId]);
  assert.equal(eRes.serverVersions[projId], 2);

  // Direct purge on active project MUST fail (must be soft-deleted first)
  const badPurge = await applyUniversalSyncRecords(store, ownerA, "knitting_projects", [
    {
      clientId: projId,
      ownerId: ownerA,
      domain: "knitting_projects",
      version: 3,
      expectedVersion: 2,
      updatedAt: "2026-12-02T00:03:00Z",
      purge: true,
      payload: {},
    },
  ]);
  assert.equal(badPurge.applied.length, 0);
  assert.equal(badPurge.conflicts.length, 1);

  // Soft-delete
  const dRes = await applyUniversalSyncRecords(store, ownerA, "knitting_projects", [
    {
      clientId: projId,
      ownerId: ownerA,
      domain: "knitting_projects",
      version: 3,
      expectedVersion: 2,
      updatedAt: "2026-12-02T00:04:00Z",
      deletedAt: "2026-12-02T00:04:00Z",
      payload: {},
    },
  ]);
  assert.deepEqual(dRes.applied, [projId]);
  assert.equal(dRes.serverVersions[projId], 3);

  const activeAfterDel = await store.listPage({ ownerId: ownerA, domain: "knitting_projects", view: "active" });
  const trashAfterDel = await store.listPage({ ownerId: ownerA, domain: "knitting_projects", view: "trash" });
  assert.equal(activeAfterDel.records.length, 0);
  assert.equal(trashAfterDel.records.length, 1);

  // Anti-resurrection: editing soft-deleted project without restore: true MUST fail
  const badEdit = await applyUniversalSyncRecords(store, ownerA, "knitting_projects", [
    {
      clientId: projId,
      ownerId: ownerA,
      domain: "knitting_projects",
      version: 4,
      expectedVersion: 3,
      updatedAt: "2026-12-02T00:05:00Z",
      payload: { name: "Resurrección ilegal" },
    },
  ]);
  assert.equal(badEdit.applied.length, 0);
  assert.equal(badEdit.conflicts.length, 1);

  // Restore preserves completedRows & linkedPatternSnapshot
  const rRes = await applyUniversalSyncRecords(store, ownerA, "knitting_projects", [
    {
      clientId: projId,
      ownerId: ownerA,
      domain: "knitting_projects",
      version: 4,
      expectedVersion: 3,
      updatedAt: "2026-12-02T00:06:00Z",
      restore: true,
      payload: {},
    },
  ]);
  assert.deepEqual(rRes.applied, [projId]);
  assert.equal(rRes.serverVersions[projId], 4);
  const restored = await store.getByClientId(ownerA, "knitting_projects", projId);
  assert.equal(restored?.deletedAt, null);
  assert.equal(restored?.payload.completedRows, 12);
  assert.deepEqual(restored?.payload.linkedPatternSnapshot, snapshot);

  // Soft-delete again -> Hard-Purge -> irreversible & disappears from active and trash
  await applyUniversalSyncRecords(store, ownerA, "knitting_projects", [
    {
      clientId: projId,
      ownerId: ownerA,
      domain: "knitting_projects",
      version: 5,
      expectedVersion: 4,
      updatedAt: "2026-12-02T00:07:00Z",
      deletedAt: "2026-12-02T00:07:00Z",
      payload: {},
    },
  ]);
  const pRes = await applyUniversalSyncRecords(store, ownerA, "knitting_projects", [
    {
      clientId: projId,
      ownerId: ownerA,
      domain: "knitting_projects",
      version: 6,
      expectedVersion: 5,
      updatedAt: "2026-12-02T00:08:00Z",
      purge: true,
      payload: {},
    },
  ]);
  assert.deepEqual(pRes.applied, [projId]);
  assert.equal(pRes.serverVersions[projId], 6);

  const activeAfterPurge = await store.listPage({ ownerId: ownerA, domain: "knitting_projects", view: "active" });
  const trashAfterPurge = await store.listPage({ ownerId: ownerA, domain: "knitting_projects", view: "trash" });
  assert.equal(activeAfterPurge.records.length, 0);
  assert.equal(trashAfterPurge.records.length, 0);

  // Cannot restore a purged project
  const resurrectPurged = await applyUniversalSyncRecords(store, ownerA, "knitting_projects", [
    {
      clientId: projId,
      ownerId: ownerA,
      domain: "knitting_projects",
      version: 7,
      expectedVersion: 6,
      updatedAt: "2026-12-02T00:09:00Z",
      restore: true,
      payload: {},
    },
  ]);
  assert.equal(resurrectPurged.applied.length, 0);
  assert.equal(resurrectPurged.conflicts.length, 1);
});
