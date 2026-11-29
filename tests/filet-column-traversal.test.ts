import test from "node:test";
import assert from "node:assert/strict";
import {
  appendPatternVersion,
  auditFiletTechnicalPlan,
  createVersionedPattern,
  resolveTraversalConfig,
  cloneBinaryMatrix,
  compileFiletTechnicalPattern,
  createDefaultColumnFiletConvention,
  createFiletTechnicalConvention,
  DEFAULT_NEW_PATTERN_TRAVERSAL,
  estimateFiletMaterialsAndDimensions,
  generateFiletRowInstructions,
  matricesEqual,
  matrixFromPatternStrings,
  reconstructMatrixFromTechnicalPlan,
  traverseFiletMatrix,
  type BinaryMatrix,
} from "../src/lib/sanctuary/filet-crochet-engine.ts";
import {
  buildGuidedActiveRowView,
  buildLinkedFiletPatternSnapshot,
  completeActiveSegment,
  confirmActiveRow,
  createInitialGuidedProgressState,
  formatGuidedSegmentSpeech,
  mergeGuidedProgressWithoutDuplicates,
  validateLinkedFiletPatternSnapshot,
} from "../src/lib/sanctuary/filet-guided-engine.ts";
import {
  buildPrintableInstructionsDocument,
  buildUniversalExportModel,
  exportPatternToSvg,
  exportPatternToVectorPdf,
} from "../src/lib/sanctuary/filet-export-engine.ts";
import {
  buildFiletProjectArchive,
  serializeFiletProjectArchive,
  validateAndParseProjectArchive,
} from "../src/lib/sanctuary/filet-project-archive.ts";
import { isValidFiletWorkspace } from "../src/lib/sanctuary/filet-crochet-store.ts";
import type { KnittingProject } from "../src/types/rpg.ts";

// Matriz asimétrica con letra "F" y letra "L" legibles de izquierda a derecha (7 filas × 9 columnas)
const ASYMMETRIC_TEXT_FL: BinaryMatrix = matrixFromPatternStrings([
  "1111.1...",
  "1....1...",
  "111..1...",
  "1....1...",
  "1....1...",
  "1....1...",
  "1....1111",
]);

test("FASE 6 — 1. Orientación definitiva: COLUMN + BOTTOM_LEFT, primera celda en esquina inferior izquierda y alternancia exacta", () => {
  assert.equal(DEFAULT_NEW_PATTERN_TRAVERSAL.traversalAxis, "COLUMN");
  assert.equal(DEFAULT_NEW_PATTERN_TRAVERSAL.traversalDirection, "SERPENTINE");
  assert.equal(DEFAULT_NEW_PATTERN_TRAVERSAL.startCorner, "BOTTOM_LEFT");
  assert.equal(DEFAULT_NEW_PATTERN_TRAVERSAL.patternVersion, 2);

  const matrix = matrixFromPatternStrings([
    "1010",
    "0101",
    "1100",
  ]); // H = 3, W = 4
  const snapshotBefore = cloneBinaryMatrix(matrix);
  const passes = traverseFiletMatrix(matrix, DEFAULT_NEW_PATTERN_TRAVERSAL);

  assert.equal(passes.length, 4, "Total de vueltas debe ser W = 4");
  for (const p of passes) {
    assert.equal(p.cells.length, 3, "Celdas por vuelta debe ser H = 3");
    assert.equal(p.axis, "COLUMN");
  }

  // Primera celda absoluta: esquina inferior izquierda (row = H - 1 = 2, col = 0)
  assert.deepEqual(passes[0].coordinates[0], { row: 2, col: 0 });
  assert.equal(passes[0].matrixIndex, 0);
  assert.equal(passes[0].readingDirection, "btt");
  assert.deepEqual(passes[0].cells, [1, 0, 1]); // (2,0)=1, (1,0)=0, (0,0)=1

  // Segunda vuelta (col 1, índice impar): arriba → abajo (row = 0..H-1)
  assert.equal(passes[1].matrixIndex, 1);
  assert.equal(passes[1].readingDirection, "ttb");
  assert.deepEqual(passes[1].coordinates, [
    { row: 0, col: 1 },
    { row: 1, col: 1 },
    { row: 2, col: 1 },
  ]);
  assert.deepEqual(passes[1].cells, [0, 1, 1]);

  // Tercera vuelta (col 2, índice par): abajo → arriba
  assert.equal(passes[2].matrixIndex, 2);
  assert.equal(passes[2].readingDirection, "btt");
  assert.deepEqual(passes[2].cells, [0, 0, 1]);

  // Cuarta vuelta (col 3, índice impar): arriba → abajo
  assert.equal(passes[3].matrixIndex, 3);
  assert.equal(passes[3].readingDirection, "ttb");
  assert.deepEqual(passes[3].cells, [0, 1, 0]);

  // Matriz original intacta
  assert.equal(matricesEqual(matrix, snapshotBefore), true);
});

test("FASE 6 — 2. Biyección perfecta y reconstrucción exacta en rectangulares, cuadradas, asimétricas, texto F/L, pares/impares, llenas/vacías y 1 columna", () => {
  const cases: Array<{ name: string; matrix: BinaryMatrix }> = [
    { name: "Texto asimétrico FL (7x9, W impar)", matrix: ASYMMETRIC_TEXT_FL },
    { name: "Rectangular W > H par (3x6)", matrix: matrixFromPatternStrings(["101100", "011010", "110001"]) },
    { name: "Rectangular H > W impar (6x3)", matrix: matrixFromPatternStrings(["101", "010", "111", "000", "100", "001"]) },
    { name: "Cuadrada (5x5)", matrix: matrixFromPatternStrings(["11111", "10000", "11100", "10000", "10000"]) },
    { name: "Columna llena + columna vacía", matrix: matrixFromPatternStrings(["101", "100", "101", "100"]) },
    { name: "Una sola columna (W = 1)", matrix: matrixFromPatternStrings(["1", "0", "1", "1", "0"]) },
  ];

  for (const tc of cases) {
    const originalCopy = cloneBinaryMatrix(tc.matrix);
    for (const meshSize of [3, 4] as const) {
      const convention = createDefaultColumnFiletConvention(meshSize, "BOTTOM_LEFT");
      const plan = compileFiletTechnicalPattern(tc.matrix, convention);
      const audit = auditFiletTechnicalPlan(tc.matrix, plan);

      assert.equal(audit.valid, true, `${tc.name} (malla ${meshSize}): ${audit.errors.join("; ")}`);
      assert.equal(audit.totalPasses, tc.matrix[0].length, `${tc.name}: vueltas == W`);
      assert.equal(audit.cellsPerPass, tc.matrix.length, `${tc.name}: celdas/vuelta == H`);
      assert.equal(audit.duplicateCells, 0);
      assert.equal(audit.omittedCells, 0);
      assert.equal(audit.visitedCells, tc.matrix.length * tc.matrix[0].length);
      assert.deepEqual(audit.firstCellCoordinate, { row: tc.matrix.length - 1, col: 0 });
      assert.equal(audit.foundationValid, true);
      assert.equal(audit.reconstructionMatchesOriginal, true);

      const rebuilt = reconstructMatrixFromTechnicalPlan(plan);
      assert.equal(matricesEqual(rebuilt, originalCopy), true, `${tc.name}: reconstrucción exacta sin inversión`);
      assert.equal(matricesEqual(tc.matrix, originalCopy), true, `${tc.name}: matriz original sin mutación`);
    }
  }
});

test("FASE 6 — 3. Cálculos dependientes: cadena inicial por H, subidas, dimensiones físicas y materiales", () => {
  // Matriz 7 filas (H=7) × 9 columnas (W=9)
  // Col 0 desde abajo hacia arriba: todas llenas (1) => startingCell = 1 => turningChains = 3
  const conv3 = createDefaultColumnFiletConvention(3, "BOTTOM_LEFT");
  const plan3 = compileFiletTechnicalPattern(ASYMMETRIC_TEXT_FL, conv3);

  assert.equal(plan3.totalPasses, 9);
  assert.equal(plan3.cellsPerPass, 7);
  // Base malla 3: (H=7 * 2) + 1 = 15; inicio lleno => +3 = 18 cad iniciales
  assert.equal(plan3.foundation.baseStitches, 15);
  assert.equal(plan3.foundation.turningChains, 3);
  assert.equal(plan3.foundation.totalFoundationChains, 18);

  // Malla 4: (H=7 * 3) + 1 = 22; inicio lleno => +3 = 25 cad iniciales
  const conv4 = createDefaultColumnFiletConvention(4, "BOTTOM_LEFT");
  const plan4 = compileFiletTechnicalPattern(ASYMMETRIC_TEXT_FL, conv4);
  assert.equal(plan4.foundation.baseStitches, 22);
  assert.equal(plan4.foundation.totalFoundationChains, 25);

  // Dimensiones físicas conservan visualmente ancho = W = 9, alto = H = 7
  const est = estimateFiletMaterialsAndDimensions(plan3, {
    meshesPer10CmHorizontal: 10,
    meshesPer10CmVertical: 10,
  });
  assert.equal(est.physicalWidthCm, 9);
  assert.equal(est.physicalHeightCm, 7);
  assert.ok(est.totalStitches > 0);
  assert.ok(est.estimatedYarnMeters > 0);
  assert.ok(est.estimatedYarnGrams > 0);
  assert.ok(est.estimatedMinutes >= 1);
});

test("FASE 6 — 4. Consistencia total entre Editor, Modo Guiado, Instrucciones Imprimibles, SVG y PDF comercial", () => {
  const conv = createDefaultColumnFiletConvention(3, "BOTTOM_LEFT");
  const editorInst = generateFiletRowInstructions(ASYMMETRIC_TEXT_FL, "ltr", DEFAULT_NEW_PATTERN_TRAVERSAL);
  const techPlan = compileFiletTechnicalPattern(ASYMMETRIC_TEXT_FL, conv);

  const snapshot = buildLinkedFiletPatternSnapshot({
    patternId: "pat-fl",
    patternName: "Letras FL",
    version: {
      version: 1,
      width: 9,
      height: 7,
      matrix: ASYMMETRIC_TEXT_FL,
      note: "v1",
      createdAt: "2026-11-28T00:00:00.000Z",
    },
    convention: conv,
    traversal: DEFAULT_NEW_PATTERN_TRAVERSAL,
  });
  assert.equal(snapshot.total_rows, 9);
  assert.equal(snapshot.traversal_axis, "COLUMN");
  assert.equal(snapshot.start_corner, "BOTTOM_LEFT");

  const project: KnittingProject = {
    id: "proj-fl-1",
    name: "Letras FL (v1)",
    technique: "Crochet",
    total_rows_target: snapshot.total_rows,
    completed_rows: 0,
    yarn_details: "Algodón #10",
    status: "in_progress",
    linked_filet_pattern: snapshot,
  };
  const guidedState = createInitialGuidedProgressState({
    ownerId: "owner-1",
    project,
    deviceId: "dev-tablet",
  });
  const activeView = buildGuidedActiveRowView(guidedState)!;
  assert.equal(activeView.traversalAxis, "COLUMN");
  assert.equal(activeView.matrixColIndex, 0);
  assert.equal(activeView.readingDirection, "btt");
  assert.equal(activeView.totalRows, 9);
  assert.match(formatGuidedSegmentSpeech(activeView), /de abajo hacia arriba/);

  const exportModel = buildUniversalExportModel({
    patternName: "Letras FL",
    versionNumber: 1,
    matrix: ASYMMETRIC_TEXT_FL,
    meshSize: 3,
    orientation: "bottom_to_top",
    firstRowDirection: "ltr",
    traversal: DEFAULT_NEW_PATTERN_TRAVERSAL,
    marginMm: 12,
    showPerimeterNumbers: true,
    showGridLines: true,
    filledColorHex: "#3A2E2B",
    emptyColorHex: "#FFFDF8",
    gridColorHex: "#8C7A6B",
    showLegend: true,
  });
  const printable = buildPrintableInstructionsDocument(exportModel);
  assert.equal(printable.widthInvariantVerified, true);
  assert.equal(printable.totalPasses, 9);
  assert.equal(printable.cellsPerPass, 7);
  assert.equal(printable.rows[0].directionLabel, "Abajo -> Arriba");
  assert.equal(printable.rows[1].directionLabel, "Arriba -> Abajo");

  // Cada vuelta coincide exactamente entre Editor, Plan Técnico y PDF/Imprimible
  assert.equal(editorInst.length, techPlan.rows.length);
  assert.equal(printable.rows.length, techPlan.rows.length);
  for (let i = 0; i < techPlan.rows.length; i++) {
    assert.equal(editorInst[i].runs.length, techPlan.rows[i].runs.length);
    assert.equal(printable.rows[i].filledCount, techPlan.rows[i].filledSquares);
    assert.equal(printable.rows[i].emptyCount, techPlan.rows[i].emptySquares);
    assert.equal(printable.rows[i].readingDirection, techPlan.rows[i].readingDirection);
  }

  const svg = exportPatternToSvg(exportModel);
  assert.match(svg, /Eje: Columnas \(BOTTOM_LEFT\)/);
  assert.match(svg, /1↑/);
  assert.match(svg, /2↓/);

  const pdf = exportPatternToVectorPdf(exportModel, {
    paperSize: "A4",
    paperOrientation: "landscape",
    paginationMode: "fit_one_page",
    includeInstructionsPages: true,
  });
  assert.ok(pdf.bytes.byteLength > 500);
  const pdfText = new TextDecoder("latin1").decode(pdf.bytes);
  assert.match(pdfText, /Columnas \\\(BOTTOM_LEFT\\\)/);
  assert.match(pdfText, /Abajo -> Arriba/);
  assert.match(pdfText, /\(1\^\)/);
  assert.match(pdfText, /\(2v\)/);
});

test("FASE 6 — 5. Persistencia multidispositivo y retrocompatibilidad estricta con patrones ROW existentes", () => {
  // A) Nuevo proyecto COLUMN sobrevive serialización JSONB remota + sincronización entre 2 dispositivos
  const conv = createDefaultColumnFiletConvention(3, "BOTTOM_LEFT");
  const snap = buildLinkedFiletPatternSnapshot({
    patternId: "pat-sync",
    patternName: "Sincronizado",
    version: {
      version: 1,
      width: 4,
      height: 3,
      matrix: matrixFromPatternStrings(["1010", "0101", "1100"]),
      note: "v1",
      createdAt: "2026-11-28T00:00:00.000Z",
    },
    convention: conv,
    traversal: DEFAULT_NEW_PATTERN_TRAVERSAL,
  });
  const roundTripped = validateLinkedFiletPatternSnapshot(JSON.parse(JSON.stringify(snap)));
  if (!roundTripped.valid) {
    assert.fail(roundTripped.error);
  }
  assert.equal(roundTripped.snapshot.traversal_axis, "COLUMN");
  assert.equal(roundTripped.snapshot.start_corner, "BOTTOM_LEFT");
  assert.equal(roundTripped.snapshot.total_rows, 4);

  const proj: KnittingProject = {
    id: "proj-sync-1",
    name: "Sincronizado",
    technique: "Crochet",
    total_rows_target: 4,
    completed_rows: 0,
    yarn_details: "Hilo",
    status: "in_progress",
    linked_filet_pattern: roundTripped.snapshot,
  };
  let devA = createInitialGuidedProgressState({ ownerId: "owner-1", project: proj, deviceId: "dev-tablet" });
  const devB = createInitialGuidedProgressState({ ownerId: "owner-1", project: proj, deviceId: "dev-phone" });

  // Completar todos los segmentos de vuelta 1 (col 0: [1,0,1] => 3 segmentos) y confirmar en devA
  for (let s = 0; s < 3; s++) {
    devA = completeActiveSegment(devA).state;
  }
  const confirmed = confirmActiveRow(devA, { operationId: "op-col-1", deviceId: "dev-tablet" });
  assert.equal(confirmed.ok, true);
  assert.deepEqual(confirmed.state.confirmedRows, [1]);
  assert.equal(confirmed.state.activeRowNumber, 2);

  // Merge multidispositivo hacia devB conserva orientación COLUMN y progreso exacto sin duplicados
  const merged = mergeGuidedProgressWithoutDuplicates(devB, confirmed.state);
  assert.deepEqual(merged.confirmedRows, [1]);
  assert.equal(merged.activeRowNumber, 2);
  assert.equal(merged.snapshot.traversal_axis, "COLUMN");

  // Archivo portable preserva traversalAxis + startCorner
  const archive = buildFiletProjectArchive({
    pattern: {
      id: "pat-sync",
      title: "Sincronizado",
      currentVersion: 1,
      versions: [
        {
          version: 1,
          width: 4,
          height: 3,
          matrix: matrixFromPatternStrings(["1010", "0101", "1100"]),
          note: "v1",
          createdAt: "2026-11-28T00:00:00.000Z",
        },
      ],
      createdAt: "2026-11-28T00:00:00.000Z",
      updatedAt: "2026-11-28T00:00:00.000Z",
    },
    meshSize: 3,
    firstRowDirection: "ltr",
    traversal: DEFAULT_NEW_PATTERN_TRAVERSAL,
    includeProgress: true,
    guidedProgress: merged,
  });
  const parsedArchive = validateAndParseProjectArchive(serializeFiletProjectArchive(archive));
  assert.equal(parsedArchive.valid, true);
  assert.equal(parsedArchive.archive?.technicalConfig.traversalAxis, "COLUMN");
  assert.equal(parsedArchive.archive?.technicalConfig.startCorner, "BOTTOM_LEFT");

  // B) Proyecto legacy sin `traversal_axis` conserva intacta su orientación ROW (total_rows = H = 3)
  const legacyRaw = {
    pattern_id: "pat-legacy",
    pattern_name: "Proyecto En Curso",
    version_id: "pat-legacy-v1",
    version_number: 1,
    matrix: matrixFromPatternStrings(["1010", "0101", "1100"]),
    grid_width: 4,
    grid_height: 3,
    technique: "Filet Crochet",
    mesh_size: 3,
    orientation: "bottom_to_top",
    first_row_direction: "rtl",
    total_rows: 3,
    created_at: "2026-11-20T00:00:00.000Z",
  };
  const legacyValidated = validateLinkedFiletPatternSnapshot(legacyRaw);
  if (!legacyValidated.valid) {
    assert.fail(legacyValidated.error);
  }
  assert.equal(legacyValidated.snapshot.traversal_axis, undefined);
  assert.equal(legacyValidated.snapshot.total_rows, 3, "Legacy ROW debe conservar total_rows = H = 3");
  const legacyConv = createFiletTechnicalConvention(3, "rtl");
  const legacyPlan = compileFiletTechnicalPattern(legacyRaw.matrix, legacyConv);
  assert.equal(legacyPlan.traversal.traversalAxis, "ROW");
  assert.equal(legacyPlan.totalPasses, 3);
  assert.equal(legacyPlan.cellsPerPass, 4);
});

test("workspace round trip preserves immutable traversal and legacy ROW", () => {
  const matrix = matrixFromPatternStrings(["101", "010"]);
  const legacy = createVersionedPattern({ title: "Legacy", matrix });
  const column = appendPatternVersion(legacy, matrix, "Column", undefined, DEFAULT_NEW_PATTERN_TRAVERSAL);
  const workspace: unknown = JSON.parse(JSON.stringify({
    schemaVersion: 1, updatedAt: column.updatedAt, collections: [], patterns: [column],
  }));
  assert.ok(isValidFiletWorkspace(workspace));
  const [previous, latest] = workspace.patterns[0].versions;
  assert.deepEqual(latest.matrix, matrix);
  assert.equal(latest.version, 2);
  assert.deepEqual(latest.traversal, DEFAULT_NEW_PATTERN_TRAVERSAL);
  assert.equal(resolveTraversalConfig(previous.traversal).traversalAxis, "ROW");
});
