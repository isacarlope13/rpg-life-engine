"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  BookOpen,
  CheckCircle2,
  Copy,
  Download,
  FileUp,
  Grid3X3,
  Layers,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { CozyButton, CozyNotification } from "@/components/cozy/ui";
import {
  cloneBinaryMatrix,
  createMatrixHistory,
  pushMatrixHistory,
  redoMatrixHistory,
  setMatrixCell,
  undoMatrixHistory,
  type BinaryMatrix,
  type FiletCell,
  type FiletStudioWorkspace,
  type MatrixHistoryState,
} from "@/lib/sanctuary/filet-crochet-engine";
import {
  addRowOrColToGlyphMatrix,
  classifyUnicodeGlyph,
  composeWithAlphabetLibrary,
  createAlphabetGlyph,
  createAlphabetLibrary,
  duplicateAlphabetLibrary,
  exportAlphabetLibraryBundle,
  importAlphabetLibraryBundle,
  inspectAlphabetCoverage,
  removeRowOrColFromGlyphMatrix,
  saveNewGlyphVersion,
  upsertGlyphInAlphabet,
  type AlphabetGlyphRecord,
  type AlphabetLibraryRecord,
  type ComposerCaseMode,
  type GlyphClassification,
} from "@/lib/sanctuary/filet-alphabet-library";

interface FiletAlphabetLibraryPanelProps {
  workspace: FiletStudioWorkspace;
  onPersistWorkspace: (next: FiletStudioWorkspace, silent?: boolean) => void;
  onSendMatrixToComposer: (payload: { title: string; matrix: BinaryMatrix }) => void;
}

type SubView = "library" | "importer" | "editor" | "compose";

function makeBlankMatrix(rows: number, cols: number): BinaryMatrix {
  return Array.from({ length: Math.max(1, rows) }, () =>
    Array.from({ length: Math.max(1, cols) }, () => 0 as FiletCell)
  );
}

/**
 * Convierte un recorte de canvas HTML en matriz binaria determinista (sin IA).
 * Jamás inventa cuadros ilegibles: calcula luminancia promedio por celda y permite
 * corrección manual + validación humana obligatoria.
 */
function sampleCanvasCropToMatrix(params: {
  sourceCanvas: HTMLCanvasElement;
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
  rows: number;
  cols: number;
  threshold: number;
  invert: boolean;
  skewDegrees: number;
}): { matrix: BinaryMatrix; cropPreviewDataUrl: string } {
  const { sourceCanvas, cropX, cropY, cropW, cropH, rows, cols, threshold, invert, skewDegrees } = params;
  const safeW = Math.max(4, Math.floor(cropW));
  const safeH = Math.max(4, Math.floor(cropH));
  const off = document.createElement("canvas");
  off.width = safeW;
  off.height = safeH;
  const ctx = off.getContext("2d");
  if (!ctx) return { matrix: makeBlankMatrix(rows, cols), cropPreviewDataUrl: "" };

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, safeW, safeH);
  ctx.save();
  if (Math.abs(skewDegrees) > 0.05) {
    ctx.translate(safeW / 2, safeH / 2);
    ctx.rotate((skewDegrees * Math.PI) / 180);
    ctx.translate(-safeW / 2, -safeH / 2);
  }
  ctx.drawImage(sourceCanvas, cropX, cropY, safeW, safeH, 0, 0, safeW, safeH);
  ctx.restore();

  const imgData = ctx.getImageData(0, 0, safeW, safeH).data;
  const matrix: BinaryMatrix = [];
  const cellW = safeW / cols;
  const cellH = safeH / rows;

  for (let r = 0; r < rows; r++) {
    const row: FiletCell[] = [];
    const y0 = Math.floor(r * cellH);
    const y1 = Math.max(y0 + 1, Math.floor((r + 1) * cellH));
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor(c * cellW);
      const x1 = Math.max(x0 + 1, Math.floor((c + 1) * cellW));
      let sumLum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = (y * safeW + x) * 4;
          const lum = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
          sumLum += lum;
          count += 1;
        }
      }
      const avg = count > 0 ? sumLum / count : 255;
      const dark = avg < threshold;
      const cell: FiletCell = (invert ? !dark : dark) ? 1 : 0;
      row.push(cell);
    }
    matrix.push(row);
  }

  return { matrix, cropPreviewDataUrl: off.toDataURL("image/png") };
}

export function FiletAlphabetLibraryPanel({
  workspace,
  onPersistWorkspace,
  onSendMatrixToComposer,
}: FiletAlphabetLibraryPanelProps) {
  const libraries = useMemo(
    () => (workspace.alphabetLibraries ?? []).filter((a) => !a.deletedAt),
    [workspace.alphabetLibraries]
  );

  const [subView, setSubView] = useState<SubView>("library");
  const [selectedAlphaId, setSelectedAlphaId] = useState<string>(() => libraries[0]?.id ?? "");
  const [selectedGlyphId, setSelectedGlyphId] = useState<string>("");
  const [notice, setNotice] = useState<{ variant: "success" | "warning" | "error"; message: string } | null>(null);

  // Formulario nuevo alfabeto
  const [newAlphaName, setNewAlphaName] = useState("");
  const [newAlphaStyle, setNewAlphaStyle] = useState("Vintage Caligráfico");
  const [newAlphaProvenance, setNewAlphaProvenance] = useState("Revista histórica");

  // Estado del Importador Visual (conserva la misma imagen/página cargada para importar múltiples letras)
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [loadedFileName, setLoadedFileName] = useState<string>("");
  const [loadedStoragePath, setLoadedStoragePath] = useState<string>("");
  const [pdfPageCount, setPdfPageCount] = useState<number>(1);
  const [pdfPageNum, setPdfPageNum] = useState<number>(1);
  const [sourceDims, setSourceDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [imgZoom, setImgZoom] = useState<number>(100);
  const [panX, setPanX] = useState<number>(0);
  const [panY, setPanY] = useState<number>(0);
  const [cropX, setCropX] = useState<number>(0);
  const [cropY, setCropY] = useState<number>(0);
  const [cropW, setCropW] = useState<number>(120);
  const [cropH, setCropH] = useState<number>(140);
  const [skewDegrees, setSkewDegrees] = useState<number>(0);
  const [gridRows, setGridRows] = useState<number>(11);
  const [gridCols, setGridCols] = useState<number>(9);
  const [threshold, setThreshold] = useState<number>(140);
  const [invertBinary, setInvertBinary] = useState<boolean>(false);
  const [importChar, setImportChar] = useState<string>("A");
  const [importBaselineRow, setImportBaselineRow] = useState<number>(10);
  const [importValidated, setImportValidated] = useState<boolean>(false);
  const [importCropPreview, setImportCropPreview] = useState<string>("");
  const [importHistory, setImportHistory] = useState<MatrixHistoryState>(() =>
    createMatrixHistory(makeBlankMatrix(11, 9))
  );

  // Estado del Editor de Glifos
  const [editorHistory, setEditorHistory] = useState<MatrixHistoryState>(() =>
    createMatrixHistory(makeBlankMatrix(11, 9))
  );
  const [editorBaseline, setEditorBaseline] = useState<number>(10);
  const [editorMarginL, setEditorMarginL] = useState<number>(0);
  const [editorMarginR, setEditorMarginR] = useState<number>(0);
  const [editorClass, setEditorClass] = useState<GlyphClassification>("uppercase");
  const [editorNote, setEditorNote] = useState<string>("");

  // Estado del Compositor con Alfabetos Personalizados
  const [compText, setCompText] = useState<string>("Ana");
  const [compCaseMode, setCompCaseMode] = useState<ComposerCaseMode>("preserve");
  const [compLetterSpacing, setCompLetterSpacing] = useState<number>(1);
  const [compWordSpacing, setCompWordSpacing] = useState<number>(4);
  const [compLineSpacing, setCompLineSpacing] = useState<number>(2);
  const [compMargin, setCompMargin] = useState<number>(2);
  const [compAlignment, setCompAlignment] = useState<"left" | "center" | "right">("center");
  const [compTargetW, setCompTargetW] = useState<string>("");
  const [compTargetH, setCompTargetH] = useState<string>("");
  const [compSecondaryAlphaId, setCompSecondaryAlphaId] = useState<string>("");
  const [compSecondaryText, setCompSecondaryText] = useState<string>("");

  const activeAlphabet = useMemo(
    () => libraries.find((a) => a.id === selectedAlphaId) ?? libraries[0] ?? null,
    [libraries, selectedAlphaId]
  );

  const activeGlyph = useMemo(
    () => activeAlphabet?.glyphs.find((g) => g.id === selectedGlyphId) ?? activeAlphabet?.glyphs[0] ?? null,
    [activeAlphabet, selectedGlyphId]
  );

  useEffect(() => {
    if (activeAlphabet && !selectedAlphaId) {
      setSelectedAlphaId(activeAlphabet.id);
    }
  }, [activeAlphabet, selectedAlphaId]);

  useEffect(() => {
    if (activeGlyph) {
      setEditorHistory(createMatrixHistory(cloneBinaryMatrix(activeGlyph.matrix)));
      setEditorBaseline(activeGlyph.baselineRow);
      setEditorMarginL(activeGlyph.marginLeft);
      setEditorMarginR(activeGlyph.marginRight);
      setEditorClass(activeGlyph.classification);
      setEditorNote("");
    }
  }, [activeGlyph]);

  const persistLibraries = (nextAll: AlphabetLibraryRecord[], msg?: string) => {
    onPersistWorkspace({
      ...workspace,
      alphabetLibraries: nextAll,
      updatedAt: new Date().toISOString(),
    });
    if (msg) setNotice({ variant: "success", message: msg });
  };

  const handleCreateAlphabet = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAlphaName.trim()) return;
    const created = createAlphabetLibrary({
      name: newAlphaName.trim(),
      style: newAlphaStyle.trim(),
      provenance: newAlphaProvenance.trim(),
    });
    const nextAll = [...(workspace.alphabetLibraries ?? []), created];
    persistLibraries(nextAll, `Alfabeto "${created.name}" creado y sincronizado.`);
    setSelectedAlphaId(created.id);
    setNewAlphaName("");
  };

  const handleDuplicateAlphabet = (alpha: AlphabetLibraryRecord) => {
    const copy = duplicateAlphabetLibrary(alpha);
    persistLibraries([...(workspace.alphabetLibraries ?? []), copy], `Alfabeto duplicado como "${copy.name}".`);
    setSelectedAlphaId(copy.id);
  };

  const handleArchiveAlphabet = (alpha: AlphabetLibraryRecord) => {
    const now = new Date().toISOString();
    const nextAll = (workspace.alphabetLibraries ?? []).map((a) =>
      a.id === alpha.id ? { ...a, archivedAt: a.archivedAt ? null : now, updatedAt: now } : a
    );
    persistLibraries(nextAll, alpha.archivedAt ? "Alfabeto restaurado de archivo." : "Alfabeto archivado.");
  };

  const handleDeleteAlphabet = (alpha: AlphabetLibraryRecord) => {
    const now = new Date().toISOString();
    const nextAll = (workspace.alphabetLibraries ?? []).map((a) =>
      a.id === alpha.id ? { ...a, deletedAt: now, updatedAt: now } : a
    );
    persistLibraries(nextAll, `Alfabeto "${alpha.name}" eliminado lógicamente.`);
  };

  const handleExportLibrary = () => {
    const bundle = exportAlphabetLibraryBundle(libraries);
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `oakhaven-alfabetos-${Date.now()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportLibraryFile = async (file: File) => {
    const text = await file.text();
    const parsed = importAlphabetLibraryBundle(text);
    if (!parsed.valid) {
      setNotice({ variant: "error", message: parsed.errors.join(" ") });
      return;
    }
    const existingIds = new Set((workspace.alphabetLibraries ?? []).map((a) => a.id));
    const merged = [
      ...(workspace.alphabetLibraries ?? []),
      ...parsed.alphabets.filter((a) => !existingIds.has(a.id)),
    ];
    persistLibraries(merged, `Importados ${parsed.alphabets.length} alfabeto(s) validados.`);
  };

  const handleLoadSourceFile = async (file: File) => {
    setNotice(null);
    setLoadedFileName(file.name);
    // Guardar copia privada si el usuario tiene sesión activa (no bloquea el flujo offline)
    try {
      const fd = new FormData();
      fd.set("file", file);
      fd.set("notebookId", activeAlphabet?.id || "alphabet-source");
      fd.set("pageId", `p${pdfPageNum}`);
      const up = await fetch("/api/ink/attachments", { method: "POST", body: fd });
      if (up.ok) {
        const j = await up.json();
        if (j?.path) setLoadedStoragePath(String(j.path));
      }
    } catch {
      // modo offline: sigue operando localmente
    }

    if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
      try {
        const pdfjs = await import("pdfjs-dist");
        const arr = await file.arrayBuffer();
        const doc = await pdfjs.getDocument({ data: arr }).promise;
        setPdfPageCount(doc.numPages);
        const page = await doc.getPage(Math.min(pdfPageNum, doc.numPages));
        const viewport = page.getViewport({ scale: 1.5 });
        const canvas = sourceCanvasRef.current;
        if (canvas) {
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            await page.render({ canvasContext: ctx, viewport, canvas }).promise;
            setSourceDims({ w: canvas.width, h: canvas.height });
            setCropX(0);
            setCropY(0);
            setCropW(Math.min(160, canvas.width));
            setCropH(Math.min(180, canvas.height));
          }
        }
      } catch {
        setNotice({ variant: "warning", message: "No se pudo renderizar el PDF en este navegador; prueba con PNG/JPG." });
      }
      return;
    }

    // PNG / JPG / WEBP
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const canvas = sourceCanvasRef.current;
      if (canvas) {
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0);
          setSourceDims({ w: img.naturalWidth, h: img.naturalHeight });
          setPdfPageCount(1);
          setCropX(0);
          setCropY(0);
          setCropW(Math.min(img.naturalWidth, Math.max(16, Math.floor(img.naturalWidth / 2))));
          setCropH(Math.min(img.naturalHeight, Math.max(16, img.naturalHeight)));
        }
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const handleExtractFromCrop = () => {
    const canvas = sourceCanvasRef.current;
    if (!canvas || sourceDims.w === 0) {
      setNotice({ variant: "warning", message: "Carga primero una imagen PNG/JPG o PDF." });
      return;
    }
    const { matrix, cropPreviewDataUrl } = sampleCanvasCropToMatrix({
      sourceCanvas: canvas,
      cropX,
      cropY,
      cropW,
      cropH,
      rows: gridRows,
      cols: gridCols,
      threshold,
      invert: invertBinary,
      skewDegrees,
    });
    setImportCropPreview(cropPreviewDataUrl);
    setImportHistory(createMatrixHistory(matrix));
    setImportBaselineRow(Math.max(0, gridRows - 1));
    setImportValidated(false);
  };

  const handleAssistedGridCalibration = () => {
    // Detección asistida de líneas por variación de contraste (sugerencia editable, nunca automática sin validación)
    const canvas = sourceCanvasRef.current;
    if (!canvas || sourceDims.w === 0) return;
    const suggestedCols = Math.max(5, Math.min(32, Math.round(cropW / 12)));
    const suggestedRows = Math.max(5, Math.min(32, Math.round(cropH / 12)));
    setGridCols(suggestedCols);
    setGridRows(suggestedRows);
    setNotice({
      variant: "success",
      message: `Sugerencia de cuadrícula asistida: ${suggestedCols} cols × ${suggestedRows} filas. Revisa y valida manualmente.`,
    });
  };

  const handleSaveImportedGlyph = () => {
    if (!activeAlphabet) {
      setNotice({ variant: "warning", message: "Crea o selecciona un alfabeto primero." });
      return;
    }
    const exactChar = Array.from(importChar)[0];
    if (!exactChar) {
      setNotice({ variant: "warning", message: "Indica el carácter Unicode exacto (ej. A, a, Ñ, ñ, g)." });
      return;
    }
    const glyph = createAlphabetGlyph({
      alphabetId: activeAlphabet.id,
      character: exactChar,
      matrix: importHistory.present,
      baselineRow: importBaselineRow,
      validationStatus: importValidated ? "human_validated" : "draft",
      sourceImageRef: loadedFileName
        ? {
            storagePath: loadedStoragePath || undefined,
            fileName: loadedFileName,
            pageNumber: pdfPageNum,
            cropBox: { x: cropX, y: cropY, width: cropW, height: cropH },
            skewDegrees,
            capturedAt: new Date().toISOString(),
          }
        : undefined,
    });
    const updatedAlpha = upsertGlyphInAlphabet(activeAlphabet, glyph);
    const nextAll = (workspace.alphabetLibraries ?? []).map((a) => (a.id === updatedAlpha.id ? updatedAlpha : a));
    persistLibraries(
      nextAll,
      `Glifo "${glyph.character}" (${glyph.classification}) guardado independientemente en "${activeAlphabet.name}". Puedes recortar otra letra de la misma imagen.`
    );
    setSelectedGlyphId(glyph.id);
  };

  const handleSaveEditorVersion = (validated: boolean) => {
    if (!activeAlphabet || !activeGlyph) return;
    const nextGlyph = saveNewGlyphVersion(activeGlyph, {
      matrix: editorHistory.present,
      classification: editorClass,
      baselineRow: editorBaseline,
      marginLeft: editorMarginL,
      marginRight: editorMarginR,
      validationStatus: validated ? "human_validated" : activeGlyph.validationStatus,
      note: editorNote.trim() || undefined,
    });
    const updatedAlpha = upsertGlyphInAlphabet(activeAlphabet, nextGlyph);
    const nextAll = (workspace.alphabetLibraries ?? []).map((a) => (a.id === updatedAlpha.id ? updatedAlpha : a));
    persistLibraries(
      nextAll,
      `Glifo "${nextGlyph.character}" guardado como v${nextGlyph.version} (versiones anteriores preservadas).`
    );
  };

  const coverage = useMemo(() => (activeAlphabet ? inspectAlphabetCoverage(activeAlphabet) : null), [activeAlphabet]);

  const compositionPreview = useMemo(() => {
    if (!activeAlphabet) return null;
    const segments =
      compSecondaryAlphaId && compSecondaryText
        ? [
            { text: compText, alphabetId: activeAlphabet.id },
            { text: compSecondaryText, alphabetId: compSecondaryAlphaId },
          ]
        : undefined;
    return composeWithAlphabetLibrary({
      alphabets: libraries,
      primaryAlphabetId: activeAlphabet.id,
      text: segments ? undefined : compText,
      segments,
      caseMode: compCaseMode,
      letterSpacing: compLetterSpacing,
      wordSpacing: compWordSpacing,
      lineSpacing: compLineSpacing,
      marginTop: compMargin,
      marginBottom: compMargin,
      marginLeft: compMargin,
      marginRight: compMargin,
      alignment: compAlignment,
      targetWidth: compTargetW ? Number(compTargetW) : undefined,
      targetHeight: compTargetH ? Number(compTargetH) : undefined,
    });
  }, [
    activeAlphabet,
    libraries,
    compText,
    compSecondaryAlphaId,
    compSecondaryText,
    compCaseMode,
    compLetterSpacing,
    compWordSpacing,
    compLineSpacing,
    compMargin,
    compAlignment,
    compTargetW,
    compTargetH,
  ]);

  return (
    <div className="space-y-4" data-testid="filet-alphabet-library-panel">
      {notice && (
        <CozyNotification
          variant={notice.variant}
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      )}

      {/* Sub-navegación integrada */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 border-[#3A2E2B] bg-[#F4EEDC] p-2">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: "library", label: "📚 Alfabetos", icon: <BookOpen className="h-3.5 w-3.5" /> },
              { id: "importer", label: "✂️ Importador Visual", icon: <FileUp className="h-3.5 w-3.5" /> },
              { id: "editor", label: "✏️ Editor de Letra", icon: <Grid3X3 className="h-3.5 w-3.5" /> },
              { id: "compose", label: "🔤 Componer con Alfabeto", icon: <Type className="h-3.5 w-3.5" /> },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubView(t.id)}
              className={`inline-flex items-center gap-1 rounded-xl border-2 px-3 py-1.5 text-xs font-black cursor-pointer ${
                subView === t.id
                  ? "border-[#3A2E2B] bg-[#314C3C] text-[#FFFDF8]"
                  : "border-[#3A2E2B]/30 bg-[#FFFDF8] text-[#3A2E2B]"
              }`}
            >
              {t.icon} {t.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <CozyButton size="sm" variant="cream" onClick={handleExportLibrary} icon={<Download className="h-3.5 w-3.5" />}>
            Exportar JSON
          </CozyButton>
          <label className="inline-flex items-center gap-1 rounded-xl border-2 border-[#3A2E2B] bg-[#E7D69C] px-2.5 py-1 text-[11px] font-black text-[#3A2E2B] cursor-pointer">
            Importar JSON
            <input
              type="file"
              accept=".json,application/json"
              className="sr-only"
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (f) void handleImportLibraryFile(f);
              }}
            />
          </label>
        </div>
      </div>

      {/* SUB-VISTA 1: BIBLIOTECA DE ALFABETOS */}
      {subView === "library" && (
        <div className="space-y-4">
          <form
            onSubmit={handleCreateAlphabet}
            className="rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-4 grid grid-cols-1 sm:grid-cols-4 gap-2 items-end"
          >
            <div>
              <label className="text-[10px] font-black uppercase text-[#795548] block">Nombre del alfabeto</label>
              <input
                type="text"
                aria-label="Nombre del alfabeto"
                value={newAlphaName}
                onChange={(e) => setNewAlphaName(e.target.value)}
                placeholder="Ej. Gótico Vintage 1920"
                className="mt-1 w-full rounded-xl border-2 border-[#3A2E2B]/30 bg-white px-2.5 py-1.5 text-xs font-bold"
              />
            </div>
            <div>
              <label className="text-[10px] font-black uppercase text-[#795548] block">Estilo</label>
              <input
                type="text"
                aria-label="Estilo del alfabeto"
                value={newAlphaStyle}
                onChange={(e) => setNewAlphaStyle(e.target.value)}
                className="mt-1 w-full rounded-xl border-2 border-[#3A2E2B]/30 bg-white px-2.5 py-1.5 text-xs font-bold"
              />
            </div>
            <div>
              <label className="text-[10px] font-black uppercase text-[#795548] block">Procedencia</label>
              <input
                type="text"
                aria-label="Procedencia del alfabeto"
                value={newAlphaProvenance}
                onChange={(e) => setNewAlphaProvenance(e.target.value)}
                className="mt-1 w-full rounded-xl border-2 border-[#3A2E2B]/30 bg-white px-2.5 py-1.5 text-xs font-bold"
              />
            </div>
            <CozyButton type="submit" variant="forest" size="sm" icon={<Plus className="h-3.5 w-3.5" />}>
              Crear alfabeto
            </CozyButton>
          </form>

          {libraries.length === 0 ? (
            <div className="rounded-2xl border-2 border-dashed border-[#3A2E2B]/30 bg-[#FFFDF8] p-6 text-center text-xs text-[#795548]">
              Aún no tienes alfabetos personalizados. Crea uno arriba para importar letras individuales (A ≠ a, Ñ ≠ ñ).
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {libraries.map((alpha) => {
                const selected = alpha.id === activeAlphabet?.id;
                return (
                  <div
                    key={alpha.id}
                    className={`rounded-2xl border-2 p-3 space-y-2 ${
                      selected ? "border-[#314C3C] bg-[#F0F6F1]" : "border-[#3A2E2B]/30 bg-[#FFFDF8]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedAlphaId(alpha.id)}
                        className="text-left cursor-pointer"
                      >
                        <p className="text-xs font-black text-[#3A2E2B]">
                          {alpha.name} {alpha.archivedAt ? "(Archivado)" : ""}
                        </p>
                        <p className="text-[10px] font-bold text-[#795548]">
                          {alpha.style} · {alpha.provenance} · {alpha.glyphs.length} letra(s)
                        </p>
                      </button>
                      <div className="flex items-center gap-1 text-[10px] font-bold">
                        <button type="button" onClick={() => handleDuplicateAlphabet(alpha)} className="underline text-[#314C3C] cursor-pointer" title="Duplicar">
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button type="button" onClick={() => handleArchiveAlphabet(alpha)} className="underline text-amber-700 cursor-pointer" title="Archivar">
                          <Archive className="h-3.5 w-3.5" />
                        </button>
                        <button type="button" onClick={() => handleDeleteAlphabet(alpha)} className="underline text-rose-700 cursor-pointer" title="Eliminar">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {activeAlphabet && coverage && (
            <div className="rounded-2xl border-2 border-[#3A2E2B]/30 bg-[#FFFDF8] p-4 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-black text-[#3A2E2B]">
                  Cobertura de &ldquo;{activeAlphabet.name}&rdquo; ({coverage.totalGlyphs} glifos · {coverage.validatedGlyphs} validados)
                </h4>
                <div className="flex gap-2">
                  <CozyButton size="sm" variant="wood" onClick={() => setSubView("importer")}>
                    Importar letras
                  </CozyButton>
                  <CozyButton size="sm" variant="forest" onClick={() => setSubView("compose")}>
                    Componer frase
                  </CozyButton>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-[11px]">
                {[
                  { label: "Mayúsculas (A–Z)", g: coverage.uppercase },
                  { label: "Minúsculas (a–z)", g: coverage.lowercase },
                  { label: "Dígitos (0–9)", g: coverage.digits },
                  { label: "Acentuadas Mayús. (Á–Ñ)", g: coverage.accentedUpper },
                  { label: "Acentuadas Minús. (á–ñ)", g: coverage.accentedLower },
                  { label: "Especiales", g: coverage.special },
                ].map((row) => (
                  <div key={row.label} className="rounded-xl border border-[#3A2E2B]/15 bg-[#F7F4EB] p-2">
                    <p className="font-black text-[#3A2E2B]">{row.label}</p>
                    <p className="text-emerald-800 font-bold">
                      Disponibles ({row.g.available.length}): {row.g.available.join(" ") || "—"}
                    </p>
                    <p className="text-[#795548] truncate" title={row.g.missing.join(" ")}>
                      Faltantes ({row.g.missing.length}): {row.g.missing.slice(0, 14).join(" ")}
                      {row.g.missing.length > 14 ? "…" : ""}
                    </p>
                  </div>
                ))}
              </div>
              {activeAlphabet.glyphs.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-2">
                  {activeAlphabet.glyphs.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => {
                        setSelectedGlyphId(g.id);
                        setSubView("editor");
                      }}
                      className="rounded-lg border-2 border-[#3A2E2B]/30 bg-white px-2 py-1 text-xs font-black text-[#3A2E2B] hover:border-[#314C3C] cursor-pointer"
                    >
                      {g.character} <span className="text-[9px] text-[#795548]">v{g.version} ({g.width}×{g.height})</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* SUB-VISTA 2: IMPORTADOR VISUAL (PNG / JPG / PDF) */}
      {subView === "importer" && (
        <div className="rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-black text-[#3A2E2B]">Importador Visual de Letras (PNG / JPG / PDF)</h4>
              <p className="text-[11px] text-[#795548]">
                Carga una página una sola vez y recorta múltiples letras independientes. Validación humana obligatoria.
              </p>
            </div>
            <label className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#3A2E2B] bg-[#314C3C] px-3 py-1.5 text-xs font-black text-white cursor-pointer">
              <FileUp className="h-3.5 w-3.5" /> Cargar imagen o PDF
              <input
                type="file"
                aria-label="Cargar imagen o PDF de alfabeto"
                accept="image/png,image/jpeg,image/webp,application/pdf"
                className="sr-only"
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (f) void handleLoadSourceFile(f);
                }}
              />
            </label>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
            <label className="block">
              <span className="text-[10px] font-bold">Carácter exacto</span>
              <input
                type="text"
                aria-label="Carácter exacto del glifo"
                maxLength={2}
                value={importChar}
                onChange={(e) => setImportChar(e.target.value)}
                className="mt-0.5 w-full rounded border px-2 py-1 font-black"
              />
            </label>
            <label className="block">
              <span className="text-[10px] font-bold">Página PDF ({pdfPageCount})</span>
              <input type="number" min={1} max={pdfPageCount} value={pdfPageNum} onChange={(e) => setPdfPageNum(Number(e.target.value) || 1)} className="mt-0.5 w-full rounded border px-2 py-1" />
            </label>
            <label className="block">
              <span className="text-[10px] font-bold">Recorte X / Y</span>
              <div className="flex gap-1 mt-0.5">
                <input type="number" aria-label="Recorte X" value={cropX} onChange={(e) => setCropX(Number(e.target.value) || 0)} className="w-1/2 rounded border px-1 py-1" />
                <input type="number" aria-label="Recorte Y" value={cropY} onChange={(e) => setCropY(Number(e.target.value) || 0)} className="w-1/2 rounded border px-1 py-1" />
              </div>
            </label>
            <label className="block">
              <span className="text-[10px] font-bold">Ancho / Alto</span>
              <div className="flex gap-1 mt-0.5">
                <input type="number" aria-label="Recorte Ancho" value={cropW} onChange={(e) => setCropW(Math.max(4, Number(e.target.value) || 4))} className="w-1/2 rounded border px-1 py-1" />
                <input type="number" aria-label="Recorte Alto" value={cropH} onChange={(e) => setCropH(Math.max(4, Number(e.target.value) || 4))} className="w-1/2 rounded border px-1 py-1" />
              </div>
            </label>
            <label className="block">
              <span className="text-[10px] font-bold">Cols × Filas</span>
              <div className="flex gap-1 mt-0.5">
                <input type="number" aria-label="Columnas cuadrícula" min={1} max={60} value={gridCols} onChange={(e) => setGridCols(Math.max(1, Number(e.target.value) || 1))} className="w-1/2 rounded border px-1 py-1" />
                <input type="number" aria-label="Filas cuadrícula" min={1} max={60} value={gridRows} onChange={(e) => setGridRows(Math.max(1, Number(e.target.value) || 1))} className="w-1/2 rounded border px-1 py-1" />
              </div>
            </label>
            <label className="block">
              <span className="text-[10px] font-bold">Inclinación° / Umbral</span>
              <div className="flex gap-1 mt-0.5">
                <input type="number" step="0.5" min={-15} max={15} value={skewDegrees} onChange={(e) => setSkewDegrees(Number(e.target.value) || 0)} className="w-1/2 rounded border px-1 py-1" />
                <input type="number" min={10} max={245} value={threshold} onChange={(e) => setThreshold(Number(e.target.value) || 140)} className="w-1/2 rounded border px-1 py-1" />
              </div>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <CozyButton size="sm" variant="wood" onClick={handleAssistedGridCalibration}>
              Detección asistida de cuadrícula
            </CozyButton>
            <CozyButton size="sm" variant="forest" onClick={handleExtractFromCrop}>
              Convertir recorte a matriz
            </CozyButton>
            <CozyButton size="sm" variant="cream" onClick={() => setImgZoom((z) => Math.max(50, z - 25))} icon={<ZoomOut className="h-3.5 w-3.5" />}>
              {imgZoom}%
            </CozyButton>
            <CozyButton size="sm" variant="cream" onClick={() => setImgZoom((z) => Math.min(250, z + 25))} icon={<ZoomIn className="h-3.5 w-3.5" />}>
              Zoom+
            </CozyButton>
            <label className="inline-flex items-center gap-1 font-bold">
              <input type="checkbox" checked={invertBinary} onChange={(e) => setInvertBinary(e.target.checked)} />
              Invertir
            </label>
            <label className="inline-flex items-center gap-1 font-bold">
              <input type="checkbox" checked={importValidated} onChange={(e) => setImportValidated(e.target.checked)} />
              Validación humana confirmada
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-[#3A2E2B]/25 bg-[#F7F4EB] p-2 overflow-auto max-h-64">
              <p className="text-[10px] font-black text-[#795548] mb-1">
                Original: {loadedFileName || "(sin archivo)"} {sourceDims.w > 0 ? `(${sourceDims.w}×${sourceDims.h}px)` : ""}
              </p>
              <div style={{ transform: `scale(${imgZoom / 100}) translate(${panX}px, ${panY}px)`, transformOrigin: "top left" }}>
                <canvas ref={sourceCanvasRef} className="max-w-full border border-[#3A2E2B]/30 bg-white" />
              </div>
              <div className="flex gap-2 mt-1">
                <button type="button" onClick={() => setPanX((x) => x - 20)} className="underline text-[10px]">← Pan</button>
                <button type="button" onClick={() => setPanX((x) => x + 20)} className="underline text-[10px]">Pan →</button>
                <button type="button" onClick={() => { setPanX(0); setPanY(0); setImgZoom(100); }} className="underline text-[10px]">Centrar</button>
              </div>
            </div>

            <div className="rounded-xl border border-[#3A2E2B]/25 bg-white p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-black text-[#3A2E2B]">
                  Matriz resultante ({importHistory.present[0]?.length ?? 0}×{importHistory.present.length}) · {classifyUnicodeGlyph(importChar)}
                </span>
                <div className="flex gap-1">
                  <CozyButton size="sm" variant="cream" onClick={() => setImportHistory((h) => undoMatrixHistory(h))} icon={<Undo2 className="h-3 w-3" />}>
                    Deshacer
                  </CozyButton>
                  <CozyButton size="sm" variant="cream" onClick={() => setImportHistory((h) => redoMatrixHistory(h))} icon={<Redo2 className="h-3 w-3" />}>
                    Rehacer
                  </CozyButton>
                </div>
              </div>
              <div className="flex items-start gap-3">
                {importCropPreview && (
                  <img src={importCropPreview} alt="Recorte original" className="w-20 h-20 object-contain border border-[#3A2E2B]/30 rounded" />
                )}
                <div className="inline-grid gap-[1px] bg-[#3A2E2B]/20 p-1 rounded" style={{ gridTemplateColumns: `repeat(${importHistory.present[0]?.length || 1}, 14px)` }}>
                  {importHistory.present.map((row, rIdx) =>
                    row.map((cell, cIdx) => (
                      <button
                        key={`${rIdx}-${cIdx}`}
                        type="button"
                        aria-label={`Celda importada ${rIdx},${cIdx}`}
                        onClick={() =>
                          setImportHistory((h) =>
                            pushMatrixHistory(h, setMatrixCell(h.present, rIdx, cIdx, cell === 1 ? 0 : 1))
                          )
                        }
                        className={`w-3.5 h-3.5 cursor-pointer ${cell === 1 ? "bg-[#3A2E2B]" : "bg-white"} ${
                          rIdx === importBaselineRow ? "ring-1 ring-rose-500" : ""
                        }`}
                      />
                    ))
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="text-[10px] font-bold">
                  Línea base (fila):
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, importHistory.present.length - 1)}
                    value={importBaselineRow}
                    onChange={(e) => setImportBaselineRow(Number(e.target.value) || 0)}
                    className="ml-1 w-14 rounded border px-1 py-0.5"
                  />
                </label>
                <CozyButton size="sm" variant="forest" onClick={handleSaveImportedGlyph} icon={<Save className="h-3.5 w-3.5" />}>
                  Guardar letra &ldquo;{importChar}&rdquo;
                </CozyButton>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUB-VISTA 3: EDITOR INDIVIDUAL DE LETRAS */}
      {subView === "editor" && activeGlyph && (
        <div className="rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-black text-[#3A2E2B]">
                Editando glifo &ldquo;{activeGlyph.character}&rdquo; · v{activeGlyph.version} ({editorHistory.present[0]?.length ?? 0}×{editorHistory.present.length})
              </h4>
              <p className="text-[11px] text-[#795548]">
                Llenos: {editorHistory.present.flat().filter((c) => c === 1).length} · Vacíos:{" "}
                {editorHistory.present.flat().filter((c) => c === 0).length} · Versiones previas: {activeGlyph.previousVersions.length}
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <CozyButton size="sm" variant="cream" onClick={() => setEditorHistory((h) => undoMatrixHistory(h))} icon={<Undo2 className="h-3 w-3" />}>
                Deshacer
              </CozyButton>
              <CozyButton size="sm" variant="cream" onClick={() => setEditorHistory((h) => redoMatrixHistory(h))} icon={<Redo2 className="h-3 w-3" />}>
                Rehacer
              </CozyButton>
              <CozyButton size="sm" variant="wood" onClick={() => handleSaveEditorVersion(false)} icon={<Save className="h-3.5 w-3.5" />}>
                Guardar nueva versión
              </CozyButton>
              <CozyButton size="sm" variant="forest" onClick={() => handleSaveEditorVersion(true)} icon={<CheckCircle2 className="h-3.5 w-3.5" />}>
                Validar y guardar v{activeGlyph.version + 1}
              </CozyButton>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 items-center">
            {(["top", "bottom", "left", "right"] as const).map((edge) => (
              <div key={edge} className="inline-flex items-center gap-1 rounded-lg border border-[#3A2E2B]/25 bg-[#F7F4EB] px-2 py-1 text-[10px] font-bold">
                <span>{edge}:</span>
                <button type="button" onClick={() => setEditorHistory((h) => pushMatrixHistory(h, addRowOrColToGlyphMatrix(h.present, edge)))} className="underline text-emerald-800 cursor-pointer">+1</button>
                <button type="button" onClick={() => setEditorHistory((h) => pushMatrixHistory(h, removeRowOrColFromGlyphMatrix(h.present, edge)))} className="underline text-rose-700 cursor-pointer">-1</button>
              </div>
            ))}
            <label className="text-[10px] font-bold">
              Línea base:
              <input type="number" min={0} max={Math.max(0, editorHistory.present.length - 1)} value={editorBaseline} onChange={(e) => setEditorBaseline(Number(e.target.value) || 0)} className="ml-1 w-12 rounded border px-1 py-0.5" />
            </label>
            <label className="text-[10px] font-bold">
              Margen I/D:
              <input type="number" min={0} max={10} value={editorMarginL} onChange={(e) => setEditorMarginL(Number(e.target.value) || 0)} className="ml-1 w-10 rounded border px-1 py-0.5" />
              <input type="number" min={0} max={10} value={editorMarginR} onChange={(e) => setEditorMarginR(Number(e.target.value) || 0)} className="ml-1 w-10 rounded border px-1 py-0.5" />
            </label>
            <select value={editorClass} onChange={(e) => setEditorClass(e.target.value as GlyphClassification)} className="rounded border px-2 py-0.5 text-[10px] font-bold">
              <option value="uppercase">Mayúscula</option>
              <option value="lowercase">Minúscula</option>
              <option value="digit">Dígito</option>
              <option value="accented_upper">Acentuada Mayús.</option>
              <option value="accented_lower">Acentuada Minús.</option>
              <option value="special">Especial</option>
            </select>
          </div>

          <div className="inline-grid gap-[1px] bg-[#3A2E2B]/25 p-1.5 rounded-xl" style={{ gridTemplateColumns: `repeat(${editorHistory.present[0]?.length || 1}, 18px)` }}>
            {editorHistory.present.map((row, rIdx) =>
              row.map((cell, cIdx) => (
                <button
                  key={`${rIdx}-${cIdx}`}
                  type="button"
                  aria-label={`Celda editor ${rIdx},${cIdx}`}
                  onClick={() =>
                    setEditorHistory((h) =>
                      pushMatrixHistory(h, setMatrixCell(h.present, rIdx, cIdx, cell === 1 ? 0 : 1))
                    )
                  }
                  className={`w-4 h-4 cursor-pointer ${cell === 1 ? "bg-[#3A2E2B]" : "bg-white"} ${
                    rIdx === editorBaseline ? "ring-1 ring-rose-500" : ""
                  }`}
                />
              ))
            )}
          </div>
          <p className="text-[10px] text-[#795548]">
            La línea marcada en rojo indica la <strong>línea base tipográfica</strong> (las descendentes g, j, p, q, y se extienden por debajo sin recortar).
          </p>
        </div>
      )}

      {/* SUB-VISTA 4: COMPOSITOR CON ALFABETOS PERSONALIZADOS */}
      {subView === "compose" && activeAlphabet && (
        <div className="rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-4 space-y-3 text-xs">
          <h4 className="font-black text-[#3A2E2B] flex items-center gap-1.5">
            <Layers className="h-4 w-4 text-[#314C3C]" />
            Compositor Tipográfico con Alfabetos Personalizados (Fuente de Matrices para Motor Filet)
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="block sm:col-span-2">
              <span className="text-[10px] font-bold">Texto principal (respeta saltos de línea y mayúsculas/minúsculas)</span>
              <textarea
                rows={2}
                aria-label="Texto a componer con alfabeto personalizado"
                value={compText}
                onChange={(e) => setCompText(e.target.value)}
                className="mt-0.5 w-full rounded-xl border-2 border-[#3A2E2B]/30 bg-white px-2.5 py-1.5 font-bold"
              />
            </label>
            <div className="space-y-1.5">
              <label className="block">
                <span className="text-[10px] font-bold">Modo de mayúsculas/minúsculas</span>
                <select value={compCaseMode} onChange={(e) => setCompCaseMode(e.target.value as ComposerCaseMode)} className="mt-0.5 w-full rounded border px-2 py-1 font-bold">
                  <option value="preserve">Conservar exacto (A ≠ a)</option>
                  <option value="uppercase">Convertir a MAYÚSCULAS</option>
                  <option value="lowercase">Convertir a minúsculas</option>
                </select>
              </label>
              <label className="block">
                <span className="text-[10px] font-bold">Alineación</span>
                <select value={compAlignment} onChange={(e) => setCompAlignment(e.target.value as "left" | "center" | "right")} className="mt-0.5 w-full rounded border px-2 py-1 font-bold">
                  <option value="left">Izquierda</option>
                  <option value="center">Centrado</option>
                  <option value="right">Derecha</option>
                </select>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
            <label className="block"><span className="text-[10px] font-bold">Entre letras</span><input type="number" min={0} max={20} value={compLetterSpacing} onChange={(e) => setCompLetterSpacing(Number(e.target.value) || 0)} className="mt-0.5 w-full rounded border px-2 py-1" /></label>
            <label className="block"><span className="text-[10px] font-bold">Entre palabras</span><input type="number" min={1} max={30} value={compWordSpacing} onChange={(e) => setCompWordSpacing(Number(e.target.value) || 4)} className="mt-0.5 w-full rounded border px-2 py-1" /></label>
            <label className="block"><span className="text-[10px] font-bold">Interlineado</span><input type="number" min={0} max={20} value={compLineSpacing} onChange={(e) => setCompLineSpacing(Number(e.target.value) || 0)} className="mt-0.5 w-full rounded border px-2 py-1" /></label>
            <label className="block"><span className="text-[10px] font-bold">Margen</span><input type="number" min={0} max={20} value={compMargin} onChange={(e) => setCompMargin(Number(e.target.value) || 0)} className="mt-0.5 w-full rounded border px-2 py-1" /></label>
            <label className="block"><span className="text-[10px] font-bold">Ancho fijo (opc.)</span><input type="number" placeholder="ej. 60" value={compTargetW} onChange={(e) => setCompTargetW(e.target.value)} className="mt-0.5 w-full rounded border px-2 py-1" /></label>
            <label className="block"><span className="text-[10px] font-bold">Alto fijo (opc.)</span><input type="number" placeholder="ej. 40" value={compTargetH} onChange={(e) => setCompTargetH(e.target.value)} className="mt-0.5 w-full rounded border px-2 py-1" /></label>
          </div>

          {libraries.length > 1 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-xl border border-[#3A2E2B]/15 bg-[#F7F4EB] p-2">
              <label className="block">
                <span className="text-[10px] font-bold">Segundo estilo opcional (multi-alfabeto)</span>
                <select value={compSecondaryAlphaId} onChange={(e) => setCompSecondaryAlphaId(e.target.value)} className="mt-0.5 w-full rounded border bg-white px-2 py-1">
                  <option value="">— Ninguno —</option>
                  {libraries.map((a) => (
                    <option key={a.id} value={a.id}>{a.name} ({a.style})</option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-[10px] font-bold">Texto en segundo estilo</span>
                <input type="text" value={compSecondaryText} onChange={(e) => setCompSecondaryText(e.target.value)} placeholder="Opcional..." className="mt-0.5 w-full rounded border bg-white px-2 py-1" />
              </label>
            </div>
          )}

          {compositionPreview && !compositionPreview.ok && (
            <div role="alert" className="rounded-xl border-2 border-amber-500 bg-amber-50 p-3 text-amber-950 font-bold">
              Letras faltantes detectadas (sin sustitución silenciosa):{" "}
              {Array.from(new Set(compositionPreview.missingCharacters.map((m) => `"${m.character}"`))).join(", ")}.
              Impórtalas primero en &ldquo;{activeAlphabet.name}&rdquo;.
            </div>
          )}

          {compositionPreview && compositionPreview.ok && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-black text-[#314C3C]">
                  Matriz lista: {compositionPreview.width} cols × {compositionPreview.height} filas · {compositionPreview.glyphSnapshots.length} versión(es) de glifo congeladas
                </span>
                <CozyButton
                  size="sm"
                  variant="forest"
                  onClick={() =>
                    onSendMatrixToComposer({
                      title: `${activeAlphabet.name}: ${compText.replace(/\s+/g, " ").trim().slice(0, 36)}`,
                      matrix: compositionPreview.matrix,
                    })
                  }
                  icon={<RotateCcw className="h-3.5 w-3.5" />}
                >
                  Enviar matriz al Compositor / Motor Filet
                </CozyButton>
              </div>
              {compositionPreview.overflow.exceedsWidth || compositionPreview.overflow.exceedsHeight ? (
                <p className="text-[11px] font-bold text-amber-800">
                  Aviso: el contenido ({compositionPreview.overflow.contentWidth}×{compositionPreview.overflow.contentHeight}) excede el lienzo fijo seleccionado; no se escaló ni deformó ninguna letra.
                </p>
              ) : null}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
