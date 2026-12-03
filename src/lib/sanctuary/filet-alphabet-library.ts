/**
 * ============================================================================
 * OAKHAVEN — FILET STUDIO: BIBLIOTECA DE ALFABETOS Y COMPOSITOR TIPOGRÁFICO
 * ============================================================================
 * Nueva fuente de matrices binarias para el compositor y motor Filet existente.
 *
 * Invariantes:
 * 1. NO modifica el motor de lectura, cálculo de puntos, PDF ni sesiones guiadas.
 * 2. Diferenciación estricta Unicode: A ≠ a, Ñ ≠ ñ, á ≠ a, 0-9, especiales.
 *    Jamás normaliza automáticamente mayúsculas a minúsculas.
 * 3. Conserva línea base, ascendentes, descendentes (g, j, p, q, y) y trazos
 *    ornamentales sin recortes automáticos ni escalados/deformaciones.
 * 4. La matriz binaria (0/1) es la única fuente de verdad del glifo.
 * 5. Validación determinista de dimensiones, valores binarios y conteos.
 * 6. Instantáneas inmutables de versiones de glifos en composiciones/proyectos.
 */

import {
  cloneBinaryMatrix,
  validateBinaryMatrix,
  type BinaryMatrix,
  type FiletCell,
} from "./filet-crochet-engine.ts";

export const ALPHABET_LIBRARY_FORMAT = "oakhaven.filet-alphabet-library" as const;
export const ALPHABET_LIBRARY_SCHEMA_VERSION = 1 as const;

export type GlyphClassification =
  | "uppercase"
  | "lowercase"
  | "digit"
  | "special"
  | "accented_upper"
  | "accented_lower";

export type GlyphValidationStatus = "draft" | "human_validated";

export interface GlyphVersionSnapshot {
  version: number;
  matrix: BinaryMatrix;
  width: number;
  height: number;
  baselineRow: number;
  marginLeft: number;
  marginRight: number;
  filledCount: number;
  emptyCount: number;
  validationStatus: GlyphValidationStatus;
  savedAt: string;
  note?: string;
}

export interface GlyphSourceImageRef {
  /** Ruta privada en Supabase Storage o ID de recurso local/privado */
  storagePath?: string;
  resourceId?: string;
  fileName: string;
  pageNumber?: number;
  cropBox?: { x: number; y: number; width: number; height: number };
  skewDegrees?: number;
  capturedAt: string;
}

export interface AlphabetGlyphRecord {
  id: string;
  alphabetId: string;
  /** Carácter Unicode exacto (sin normalización automática de mayúsculas/minúsculas). */
  character: string;
  classification: GlyphClassification;
  matrix: BinaryMatrix;
  width: number;
  height: number;
  /** Índice de fila (0-based desde arriba) donde apoya la línea base tipográfica. */
  baselineRow: number;
  capHeight: number;
  xHeight: number;
  ascenderRows: number;
  descenderRows: number;
  marginLeft: number;
  marginRight: number;
  recommendedSpacing: number;
  filledCount: number;
  emptyCount: number;
  sourceImageRef?: GlyphSourceImageRef;
  version: number;
  previousVersions: GlyphVersionSnapshot[];
  validationStatus: GlyphValidationStatus;
  createdAt: string;
  updatedAt: string;
}

export interface AlphabetLibraryRecord {
  id: string;
  name: string;
  style: string;
  provenance: string;
  sourceDocumentRef?: {
    storagePath?: string;
    fileName: string;
    mimeType: string;
    pageCount?: number;
  };
  defaultCapHeight: number;
  defaultXHeight: number;
  defaultBaselineRow: number;
  glyphs: AlphabetGlyphRecord[];
  archivedAt: string | null;
  deletedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export const REFERENCE_CHARSETS = {
  uppercase: Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ"),
  lowercase: Array.from("abcdefghijklmnopqrstuvwxyz"),
  digits: Array.from("0123456789"),
  accentedUpper: Array.from("ÁÉÍÓÚÜÑ"),
  accentedLower: Array.from("áéíóúüñ"),
  special: Array.from(".,;:!?¡¿-_'\"()&+/♡★"),
} as const;

const DESCENDER_CHARS = new Set(["g", "j", "p", "q", "y", "ç", "Q", ",", ";"]);
const ASCENDER_CHARS = new Set(["b", "d", "f", "h", "k", "l", "t", "Á", "É", "Í", "Ó", "Ú", "Ü", "Ñ", "á", "é", "í", "ó", "ú", "ü", "ñ"]);

export function classifyUnicodeGlyph(char: string): GlyphClassification {
  const cp = Array.from(char)[0] ?? "";
  if (/^[A-Z]$/.test(cp)) return "uppercase";
  if (/^[a-z]$/.test(cp)) return "lowercase";
  if (/^[0-9]$/.test(cp)) return "digit";
  if (/^[ÁÉÍÓÚÜÑÀÈÌÒÙÂÊÎÔÛÄËÏÖÇ]$/.test(cp)) return "accented_upper";
  if (/^[áéíóúüñàèìòùâêîôûäëïöç]$/.test(cp)) return "accented_lower";
  return "special";
}

export function countMatrixCells(matrix: BinaryMatrix): { filledCount: number; emptyCount: number; total: number } {
  let filledCount = 0;
  let emptyCount = 0;
  for (const row of matrix) {
    for (const cell of row) {
      if (cell === 1) filledCount += 1;
      else emptyCount += 1;
    }
  }
  return { filledCount, emptyCount, total: filledCount + emptyCount };
}

export function validateAndMeasureGlyphMatrix(
  matrix: BinaryMatrix,
  opts?: {
    character?: string;
    baselineRow?: number;
    capHeight?: number;
    xHeight?: number;
    marginLeft?: number;
    marginRight?: number;
    recommendedSpacing?: number;
  }
): {
  valid: boolean;
  error?: string;
  width: number;
  height: number;
  filledCount: number;
  emptyCount: number;
  baselineRow: number;
  capHeight: number;
  xHeight: number;
  ascenderRows: number;
  descenderRows: number;
  marginLeft: number;
  marginRight: number;
  recommendedSpacing: number;
} {
  const check = validateBinaryMatrix(matrix);
  if (!check.valid) {
    return {
      valid: false,
      error: check.errors[0] || "Matriz binaria inválida.",
      width: 0,
      height: 0,
      filledCount: 0,
      emptyCount: 0,
      baselineRow: 0,
      capHeight: 0,
      xHeight: 0,
      ascenderRows: 0,
      descenderRows: 0,
      marginLeft: 0,
      marginRight: 0,
      recommendedSpacing: 1,
    };
  }
  const height = matrix.length;
  const width = matrix[0]?.length ?? 0;
  const { filledCount, emptyCount } = countMatrixCells(matrix);
  const ch = opts?.character ?? "";
  const hasDefaultDescender = DESCENDER_CHARS.has(ch);
  const defaultBaseline = hasDefaultDescender
    ? Math.max(0, height - 1 - Math.max(1, Math.round(height * 0.25)))
    : Math.max(0, height - 1);
  const baselineRow =
    opts?.baselineRow !== undefined && Number.isFinite(opts.baselineRow)
      ? Math.max(0, Math.min(height - 1, Math.floor(opts.baselineRow)))
      : defaultBaseline;
  const descenderRows = Math.max(0, height - 1 - baselineRow);
  const capHeight =
    opts?.capHeight !== undefined && Number.isFinite(opts.capHeight)
      ? Math.max(1, Math.min(height, Math.floor(opts.capHeight)))
      : Math.max(1, baselineRow + 1);
  const xHeight =
    opts?.xHeight !== undefined && Number.isFinite(opts.xHeight)
      ? Math.max(1, Math.min(capHeight, Math.floor(opts.xHeight)))
      : Math.max(1, Math.round(capHeight * 0.7));
  const ascenderRows = ASCENDER_CHARS.has(ch) ? Math.max(0, capHeight - xHeight) : 0;
  const marginLeft = Math.max(0, Math.min(20, Math.floor(opts?.marginLeft ?? 0)));
  const marginRight = Math.max(0, Math.min(20, Math.floor(opts?.marginRight ?? 0)));
  const recommendedSpacing = Math.max(0, Math.min(20, Math.floor(opts?.recommendedSpacing ?? 1)));

  return {
    valid: true,
    width,
    height,
    filledCount,
    emptyCount,
    baselineRow,
    capHeight,
    xHeight,
    ascenderRows,
    descenderRows,
    marginLeft,
    marginRight,
    recommendedSpacing,
  };
}

export function createAlphabetLibrary(params: {
  id?: string;
  name: string;
  style?: string;
  provenance?: string;
  defaultCapHeight?: number;
  defaultXHeight?: number;
  defaultBaselineRow?: number;
  sourceDocumentRef?: AlphabetLibraryRecord["sourceDocumentRef"];
  nowIso?: string;
}): AlphabetLibraryRecord {
  const now = params.nowIso ?? new Date().toISOString();
  const cap = Math.max(3, Math.floor(params.defaultCapHeight ?? 11));
  return {
    id: params.id ?? `alpha_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: params.name.trim() || "Alfabeto sin título",
    style: (params.style ?? "Clásico").trim() || "Clásico",
    provenance: (params.provenance ?? "Colección personal").trim() || "Colección personal",
    sourceDocumentRef: params.sourceDocumentRef,
    defaultCapHeight: cap,
    defaultXHeight: Math.max(2, Math.min(cap, Math.floor(params.defaultXHeight ?? Math.round(cap * 0.7)))),
    defaultBaselineRow: Math.max(0, Math.floor(params.defaultBaselineRow ?? cap - 1)),
    glyphs: [],
    archivedAt: null,
    deletedAt: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
}

export function createAlphabetGlyph(params: {
  id?: string;
  alphabetId: string;
  character: string;
  matrix: BinaryMatrix;
  classification?: GlyphClassification;
  baselineRow?: number;
  capHeight?: number;
  xHeight?: number;
  marginLeft?: number;
  marginRight?: number;
  recommendedSpacing?: number;
  sourceImageRef?: GlyphSourceImageRef;
  validationStatus?: GlyphValidationStatus;
  nowIso?: string;
}): AlphabetGlyphRecord {
  const exactChar = Array.from(params.character)[0];
  if (!exactChar) {
    throw new Error("El carácter Unicode del glifo es obligatorio.");
  }
  const cloned = cloneBinaryMatrix(params.matrix);
  const measured = validateAndMeasureGlyphMatrix(cloned, {
    character: exactChar,
    baselineRow: params.baselineRow,
    capHeight: params.capHeight,
    xHeight: params.xHeight,
    marginLeft: params.marginLeft,
    marginRight: params.marginRight,
    recommendedSpacing: params.recommendedSpacing,
  });
  if (!measured.valid) {
    throw new Error(measured.error || "Matriz inválida para glifo.");
  }
  const now = params.nowIso ?? new Date().toISOString();
  return {
    id: params.id ?? `glyph_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    alphabetId: params.alphabetId,
    character: exactChar,
    classification: params.classification ?? classifyUnicodeGlyph(exactChar),
    matrix: cloned,
    width: measured.width,
    height: measured.height,
    baselineRow: measured.baselineRow,
    capHeight: measured.capHeight,
    xHeight: measured.xHeight,
    ascenderRows: measured.ascenderRows,
    descenderRows: measured.descenderRows,
    marginLeft: measured.marginLeft,
    marginRight: measured.marginRight,
    recommendedSpacing: measured.recommendedSpacing,
    filledCount: measured.filledCount,
    emptyCount: measured.emptyCount,
    sourceImageRef: params.sourceImageRef,
    version: 1,
    previousVersions: [],
    validationStatus: params.validationStatus ?? "draft",
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Guarda una nueva versión inmutable del glifo, preservando el historial anterior.
 * Editar una letra jamás altera retroactivamente proyectos existentes (que guardan instantáneas).
 */
export function saveNewGlyphVersion(
  glyph: AlphabetGlyphRecord,
  updates: {
    matrix?: BinaryMatrix;
    classification?: GlyphClassification;
    baselineRow?: number;
    capHeight?: number;
    xHeight?: number;
    marginLeft?: number;
    marginRight?: number;
    recommendedSpacing?: number;
    validationStatus?: GlyphValidationStatus;
    note?: string;
  },
  nowIso = new Date().toISOString()
): AlphabetGlyphRecord {
  const nextMatrix = updates.matrix ? cloneBinaryMatrix(updates.matrix) : cloneBinaryMatrix(glyph.matrix);
  const measured = validateAndMeasureGlyphMatrix(nextMatrix, {
    character: glyph.character,
    baselineRow: updates.baselineRow ?? glyph.baselineRow,
    capHeight: updates.capHeight ?? glyph.capHeight,
    xHeight: updates.xHeight ?? glyph.xHeight,
    marginLeft: updates.marginLeft ?? glyph.marginLeft,
    marginRight: updates.marginRight ?? glyph.marginRight,
    recommendedSpacing: updates.recommendedSpacing ?? glyph.recommendedSpacing,
  });
  if (!measured.valid) {
    throw new Error(measured.error || "Matriz inválida al guardar nueva versión.");
  }

  const archivedPrev: GlyphVersionSnapshot = {
    version: glyph.version,
    matrix: cloneBinaryMatrix(glyph.matrix),
    width: glyph.width,
    height: glyph.height,
    baselineRow: glyph.baselineRow,
    marginLeft: glyph.marginLeft,
    marginRight: glyph.marginRight,
    filledCount: glyph.filledCount,
    emptyCount: glyph.emptyCount,
    validationStatus: glyph.validationStatus,
    savedAt: glyph.updatedAt,
    note: updates.note,
  };

  return {
    ...glyph,
    classification: updates.classification ?? glyph.classification,
    matrix: nextMatrix,
    width: measured.width,
    height: measured.height,
    baselineRow: measured.baselineRow,
    capHeight: measured.capHeight,
    xHeight: measured.xHeight,
    ascenderRows: measured.ascenderRows,
    descenderRows: measured.descenderRows,
    marginLeft: measured.marginLeft,
    marginRight: measured.marginRight,
    recommendedSpacing: measured.recommendedSpacing,
    filledCount: measured.filledCount,
    emptyCount: measured.emptyCount,
    version: glyph.version + 1,
    previousVersions: [...glyph.previousVersions, archivedPrev],
    validationStatus: updates.validationStatus ?? glyph.validationStatus,
    updatedAt: nowIso,
  };
}

export function addRowOrColToGlyphMatrix(
  matrix: BinaryMatrix,
  edge: "top" | "bottom" | "left" | "right",
  fill: FiletCell = 0
): BinaryMatrix {
  const cloned = cloneBinaryMatrix(matrix);
  const h = cloned.length;
  const w = cloned[0]?.length ?? 1;
  if (edge === "top") return [Array.from({ length: w }, () => fill), ...cloned];
  if (edge === "bottom") return [...cloned, Array.from({ length: w }, () => fill)];
  if (edge === "left") return cloned.map((r) => [fill, ...r]);
  return cloned.map((r) => [...r, fill]);
}

export function removeRowOrColFromGlyphMatrix(
  matrix: BinaryMatrix,
  edge: "top" | "bottom" | "left" | "right"
): BinaryMatrix {
  const cloned = cloneBinaryMatrix(matrix);
  const h = cloned.length;
  const w = cloned[0]?.length ?? 1;
  if ((edge === "top" || edge === "bottom") && h <= 1) return cloned;
  if ((edge === "left" || edge === "right") && w <= 1) return cloned;
  if (edge === "top") return cloned.slice(1);
  if (edge === "bottom") return cloned.slice(0, -1);
  if (edge === "left") return cloned.map((r) => r.slice(1));
  return cloned.map((r) => r.slice(0, -1));
}

export function upsertGlyphInAlphabet(
  alphabet: AlphabetLibraryRecord,
  glyph: AlphabetGlyphRecord,
  nowIso = new Date().toISOString()
): AlphabetLibraryRecord {
  // Diferenciación estricta Unicode: solo reemplaza si coincide el ID o el carácter EXACTO
  const idx = alphabet.glyphs.findIndex(
    (g) => g.id === glyph.id || g.character === glyph.character
  );
  const nextGlyphs = [...alphabet.glyphs];
  if (idx >= 0) nextGlyphs[idx] = { ...glyph, alphabetId: alphabet.id };
  else nextGlyphs.push({ ...glyph, alphabetId: alphabet.id });
  return {
    ...alphabet,
    glyphs: nextGlyphs,
    version: alphabet.version + 1,
    updatedAt: nowIso,
  };
}

export function inspectAlphabetCoverage(alphabet: AlphabetLibraryRecord) {
  const present = new Set(alphabet.glyphs.map((g) => g.character));
  const checkGroup = (chars: readonly string[]) => ({
    available: chars.filter((c) => present.has(c)),
    missing: chars.filter((c) => !present.has(c)),
  });
  return {
    totalGlyphs: alphabet.glyphs.length,
    validatedGlyphs: alphabet.glyphs.filter((g) => g.validationStatus === "human_validated").length,
    uppercase: checkGroup(REFERENCE_CHARSETS.uppercase),
    lowercase: checkGroup(REFERENCE_CHARSETS.lowercase),
    digits: checkGroup(REFERENCE_CHARSETS.digits),
    accentedUpper: checkGroup(REFERENCE_CHARSETS.accentedUpper),
    accentedLower: checkGroup(REFERENCE_CHARSETS.accentedLower),
    special: checkGroup(REFERENCE_CHARSETS.special),
  };
}

export function duplicateAlphabetLibrary(
  source: AlphabetLibraryRecord,
  newName?: string,
  nowIso = new Date().toISOString()
): AlphabetLibraryRecord {
  const newId = `alpha_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  return {
    ...source,
    id: newId,
    name: (newName ?? `${source.name} (Copia)`).trim(),
    archivedAt: null,
    deletedAt: null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
    glyphs: source.glyphs.map((g, i) => ({
      ...g,
      id: `glyph_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      alphabetId: newId,
      matrix: cloneBinaryMatrix(g.matrix),
      previousVersions: g.previousVersions.map((pv) => ({ ...pv, matrix: cloneBinaryMatrix(pv.matrix) })),
      createdAt: nowIso,
      updatedAt: nowIso,
    })),
  };
}

export function exportAlphabetLibraryBundle(alphabets: AlphabetLibraryRecord[], nowIso = new Date().toISOString()) {
  return {
    format: ALPHABET_LIBRARY_FORMAT,
    schemaVersion: ALPHABET_LIBRARY_SCHEMA_VERSION,
    exportedAt: nowIso,
    alphabets: alphabets.map((a) => ({
      ...a,
      glyphs: a.glyphs.map((g) => ({
        ...g,
        matrix: cloneBinaryMatrix(g.matrix),
      })),
    })),
  };
}

export function importAlphabetLibraryBundle(rawJson: string): {
  valid: boolean;
  alphabets: AlphabetLibraryRecord[];
  errors: string[];
} {
  try {
    const parsed = JSON.parse(rawJson) as {
      format?: string;
      schemaVersion?: number;
      alphabets?: AlphabetLibraryRecord[];
    };
    if (parsed.format !== ALPHABET_LIBRARY_FORMAT || !Array.isArray(parsed.alphabets)) {
      return { valid: false, alphabets: [], errors: ["Formato de biblioteca de alfabetos inválido."] };
    }
    const validAlphabets: AlphabetLibraryRecord[] = [];
    const errors: string[] = [];
    for (const alpha of parsed.alphabets) {
      if (!alpha?.id || !alpha?.name || !Array.isArray(alpha.glyphs)) {
        errors.push("Alfabeto incompleto omitido.");
        continue;
      }
      const checkedGlyphs: AlphabetGlyphRecord[] = [];
      for (const g of alpha.glyphs) {
        const res = validateAndMeasureGlyphMatrix(g.matrix, {
          character: g.character,
          baselineRow: g.baselineRow,
          marginLeft: g.marginLeft,
          marginRight: g.marginRight,
        });
        if (!res.valid) {
          errors.push(`Glifo "${g.character}" inválido: ${res.error}`);
          continue;
        }
        checkedGlyphs.push({
          ...g,
          matrix: cloneBinaryMatrix(g.matrix),
          width: res.width,
          height: res.height,
          filledCount: res.filledCount,
          emptyCount: res.emptyCount,
        });
      }
      validAlphabets.push({ ...alpha, glyphs: checkedGlyphs });
    }
    return { valid: errors.length === 0 && validAlphabets.length > 0, alphabets: validAlphabets, errors };
  } catch {
    return { valid: false, alphabets: [], errors: ["JSON inválido al importar biblioteca."] };
  }
}

export type ComposerCaseMode = "preserve" | "uppercase" | "lowercase";

export interface ComposedGlyphSnapshot {
  glyphId: string;
  alphabetId: string;
  alphabetName: string;
  character: string;
  version: number;
  width: number;
  height: number;
  baselineRow: number;
  matrix: BinaryMatrix;
}

export interface ComposeAlphabetParams {
  alphabets: AlphabetLibraryRecord[];
  primaryAlphabetId: string;
  /** Texto plano (usa primaryAlphabetId) o segmentos multi-estilo */
  text?: string;
  segments?: Array<{ text: string; alphabetId: string }>;
  caseMode?: ComposerCaseMode;
  letterSpacing?: number;
  wordSpacing?: number;
  lineSpacing?: number;
  marginTop?: number;
  marginBottom?: number;
  marginLeft?: number;
  marginRight?: number;
  alignment?: "left" | "center" | "right";
  /** Ajustes individuales de separación adicional por índice de carácter en cada línea ("lineIdx:charIdx" -> cols) */
  kerningOverrides?: Record<string, number>;
  /** Dimensiones fijas opcionales del patrón destino (ej. 60×40 o 203×147). Jamás escala ni deforma glifos. */
  targetWidth?: number;
  targetHeight?: number;
}

export interface ComposeAlphabetResult {
  ok: boolean;
  matrix: BinaryMatrix;
  width: number;
  height: number;
  missingCharacters: Array<{ character: string; alphabetId: string; alphabetName: string; lineIndex: number; charIndex: number }>;
  glyphSnapshots: ComposedGlyphSnapshot[];
  overflow: { exceedsWidth: boolean; exceedsHeight: boolean; contentWidth: number; contentHeight: number };
}

function applyCaseMode(text: string, mode: ComposerCaseMode): string {
  if (mode === "uppercase") return text.toLocaleUpperCase("es-ES");
  if (mode === "lowercase") return text.toLocaleLowerCase("es-ES");
  return text;
}

/**
 * Compone una matriz binaria compatible con el motor Filet existente respetando:
 * - Diferenciación estricta mayúsculas/minúsculas/acentuadas/Ñ/ñ (sin sustitución silenciosa).
 * - Línea base compartida por renglón para que descendentes (g, j, p, q, y) bajen sin recortar ni deformar.
 * - Múltiples estilos/alfabetos en la misma frase.
 * - Márgenes, interlineado, alineación y ajustes individuales de separación.
 * - Instantáneas inmutables de las versiones exactas de glifos utilizados.
 */
export function composeWithAlphabetLibrary(params: ComposeAlphabetParams): ComposeAlphabetResult {
  const caseMode = params.caseMode ?? "preserve";
  const letterSpacing = Math.max(0, Math.min(20, Math.floor(params.letterSpacing ?? 1)));
  const wordSpacing = Math.max(1, Math.min(40, Math.floor(params.wordSpacing ?? 4)));
  const lineSpacing = Math.max(0, Math.min(30, Math.floor(params.lineSpacing ?? 2)));
  const marginTop = Math.max(0, Math.min(40, Math.floor(params.marginTop ?? 2)));
  const marginBottom = Math.max(0, Math.min(40, Math.floor(params.marginBottom ?? 2)));
  const marginLeft = Math.max(0, Math.min(40, Math.floor(params.marginLeft ?? 2)));
  const marginRight = Math.max(0, Math.min(40, Math.floor(params.marginRight ?? 2)));
  const alignment = params.alignment ?? "center";
  const kerning = params.kerningOverrides ?? {};

  const alphaById = new Map<string, AlphabetLibraryRecord>();
  const glyphLookup = new Map<string, Map<string, AlphabetGlyphRecord>>();
  for (const a of params.alphabets) {
    alphaById.set(a.id, a);
    const map = new Map<string, AlphabetGlyphRecord>();
    for (const g of a.glyphs) {
      map.set(g.character, g); // Coincidencia estricta Unicode: A ≠ a, Ñ ≠ ñ
    }
    glyphLookup.set(a.id, map);
  }

  const rawSegments =
    params.segments && params.segments.length > 0
      ? params.segments
      : [{ text: params.text ?? "", alphabetId: params.primaryAlphabetId }];

  // Dividir segmentos en líneas preservando el alfabeto de cada carácter
  interface StyledChar {
    ch: string;
    alphabetId: string;
  }
  const lines: StyledChar[][] = [[]];
  for (const seg of rawSegments) {
    const transformed = applyCaseMode(seg.text, caseMode);
    for (const ch of Array.from(transformed)) {
      if (ch === "\n") {
        lines.push([]);
      } else if (ch !== "\r") {
        lines[lines.length - 1].push({ ch, alphabetId: seg.alphabetId });
      }
    }
  }

  const missingCharacters: ComposeAlphabetResult["missingCharacters"] = [];
  const snapshotMap = new Map<string, ComposedGlyphSnapshot>();

  interface PlacedLineItem {
    type: "glyph";
    glyph: AlphabetGlyphRecord;
    extraSpacingAfter: number;
  }
  interface SpaceLineItem {
    type: "space";
    width: number;
  }
  interface ResolvedLine {
    items: Array<PlacedLineItem | SpaceLineItem>;
    width: number;
    maxAboveBaseline: number;
    maxBelowBaseline: number;
    height: number;
  }

  const resolvedLines: ResolvedLine[] = [];

  lines.forEach((lineChars, lineIndex) => {
    const items: Array<PlacedLineItem | SpaceLineItem> = [];
    let maxAbove = 1;
    let maxBelow = 0;

    lineChars.forEach((sc, charIndex) => {
      if (sc.ch === " ") {
        items.push({ type: "space", width: wordSpacing });
        return;
      }
      const alpha = alphaById.get(sc.alphabetId);
      const map = glyphLookup.get(sc.alphabetId);
      const glyph = map?.get(sc.ch);
      if (!glyph) {
        missingCharacters.push({
          character: sc.ch,
          alphabetId: sc.alphabetId,
          alphabetName: alpha?.name ?? sc.alphabetId,
          lineIndex,
          charIndex,
        });
        return;
      }
      const snapKey = `${glyph.id}@v${glyph.version}`;
      if (!snapshotMap.has(snapKey)) {
        snapshotMap.set(snapKey, {
          glyphId: glyph.id,
          alphabetId: glyph.alphabetId,
          alphabetName: alpha?.name ?? glyph.alphabetId,
          character: glyph.character,
          version: glyph.version,
          width: glyph.width,
          height: glyph.height,
          baselineRow: glyph.baselineRow,
          matrix: cloneBinaryMatrix(glyph.matrix),
        });
      }
      const above = glyph.baselineRow + 1;
      const below = Math.max(0, glyph.height - 1 - glyph.baselineRow);
      if (above > maxAbove) maxAbove = above;
      if (below > maxBelow) maxBelow = below;
      const customKern = kerning[`${lineIndex}:${charIndex}`];
      const extraSpacingAfter = Number.isFinite(customKern) ? Math.max(-2, Math.min(20, Math.floor(customKern))) : 0;
      items.push({ type: "glyph", glyph, extraSpacingAfter });
    });

    // Calcular ancho total exacto del renglón
    let lineW = 0;
    items.forEach((item, idx) => {
      if (item.type === "space") {
        lineW += item.width;
      } else {
        lineW += item.glyph.marginLeft + item.glyph.width + item.glyph.marginRight;
        const next = items[idx + 1];
        if (next && next.type === "glyph") {
          lineW += Math.max(0, letterSpacing + item.extraSpacingAfter);
        }
      }
    });

    resolvedLines.push({
      items,
      width: lineW,
      maxAboveBaseline: maxAbove,
      maxBelowBaseline: maxBelow,
      height: maxAbove + maxBelow,
    });
  });

  if (missingCharacters.length > 0) {
    return {
      ok: false,
      matrix: [[0]],
      width: 1,
      height: 1,
      missingCharacters,
      glyphSnapshots: Array.from(snapshotMap.values()),
      overflow: { exceedsWidth: false, exceedsHeight: false, contentWidth: 0, contentHeight: 0 },
    };
  }

  const maxLineWidth = Math.max(1, ...resolvedLines.map((l) => l.width));
  const totalLinesHeight =
    resolvedLines.reduce((acc, l) => acc + l.height, 0) +
    Math.max(0, resolvedLines.length - 1) * lineSpacing;

  const contentWidth = maxLineWidth + marginLeft + marginRight;
  const contentHeight = totalLinesHeight + marginTop + marginBottom;

  const finalWidth = params.targetWidth ? Math.max(1, Math.floor(params.targetWidth)) : contentWidth;
  const finalHeight = params.targetHeight ? Math.max(1, Math.floor(params.targetHeight)) : contentHeight;

  const matrix: BinaryMatrix = Array.from({ length: finalHeight }, () =>
    Array.from({ length: finalWidth }, () => 0 as FiletCell)
  );

  // Centrado vertical si hay targetHeight mayor que contentHeight
  const extraY = finalHeight > contentHeight ? Math.floor((finalHeight - contentHeight) / 2) : 0;
  let cursorY = marginTop + extraY;

  for (const line of resolvedLines) {
    const innerAvailW = Math.max(line.width, finalWidth - marginLeft - marginRight);
    let cursorX = marginLeft;
    if (alignment === "center") {
      cursorX = marginLeft + Math.floor((innerAvailW - line.width) / 2);
    } else if (alignment === "right") {
      cursorX = marginLeft + (innerAvailW - line.width);
    }

    const lineBaselineY = cursorY + (line.maxAboveBaseline - 1);

    line.items.forEach((item, idx) => {
      if (item.type === "space") {
        cursorX += item.width;
        return;
      }
      const g = item.glyph;
      const drawX = cursorX + g.marginLeft;
      const drawY = lineBaselineY - g.baselineRow;

      for (let r = 0; r < g.height; r++) {
        const ty = drawY + r;
        if (ty < 0 || ty >= finalHeight) continue;
        for (let c = 0; c < g.width; c++) {
          const tx = drawX + c;
          if (tx < 0 || tx >= finalWidth) continue;
          if (g.matrix[r][c] === 1) {
            matrix[ty][tx] = 1;
          }
        }
      }

      cursorX += g.marginLeft + g.width + g.marginRight;
      const next = line.items[idx + 1];
      if (next && next.type === "glyph") {
        cursorX += Math.max(0, letterSpacing + item.extraSpacingAfter);
      }
    });

    cursorY += line.height + lineSpacing;
  }

  return {
    ok: true,
    matrix,
    width: finalWidth,
    height: finalHeight,
    missingCharacters: [],
    glyphSnapshots: Array.from(snapshotMap.values()),
    overflow: {
      exceedsWidth: Boolean(params.targetWidth && contentWidth > finalWidth),
      exceedsHeight: Boolean(params.targetHeight && contentHeight > finalHeight),
      contentWidth,
      contentHeight,
    },
  };
}
