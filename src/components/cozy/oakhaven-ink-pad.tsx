"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Download, Eraser, MousePointer, PenTool, Plus, Redo2, Trash2, Undo2 } from "lucide-react";
import {
  OAKHAVEN_INK_MAX_POINTS_PER_STROKE,
  OAKHAVEN_INK_MAX_STROKES,
  addPageToNotebook,
  computeStrokeWidth,
  createInkNotebook,
  exportInkDocumentToSvg,
  findStrokeAtPoint,
  normalizeInkPoint,
  shouldAcceptInkPointer,
  type InkNotebook,
  type InkPaperTemplate,
  type InkStroke,
} from "@/lib/devices/oakhaven-ink-engine";
import { CozyButton } from "@/components/cozy/ui";
import { safeLocalStorage } from "@/lib/storage-safe";
import { useSessionIdentity } from "@/lib/sanctuary/session-identity";
import {
  createBrowserDomainController,
  type UniversalDomainSyncController,
} from "@/lib/sync/adapters/universal-domain-controller";

const INK_COLORS = [
  { id: "bark", hex: "#3A2E2B", label: "Tinta oscura" },
  { id: "forest", hex: "#314C3C", label: "Verde bosque" },
  { id: "clay", hex: "#C88973", label: "Terracota" },
  { id: "navy", hex: "#2C4D56", label: "Azul lago" },
] as const;

const STROKE_WIDTHS = [2, 3, 5, 8] as const;
const TEMPLATES: Array<{ id: InkPaperTemplate; label: string }> = [
  { id: "dots", label: "Puntos" },
  { id: "grid", label: "Cuadrícula" },
  { id: "lined", label: "Rayado" },
  { id: "blank", label: "Blanco" },
];

type InkTool = "pen" | "eraser" | "select";

interface OakHavenInkPadProps {
  storageKey?: string;
  initialTitle?: string;
  linkedProjectId?: string;
  linkedTaskId?: string;
  onSaveNotebook?: (notebook: InkNotebook) => void;
}

export function OakHavenInkPad({
  storageKey = "oakhaven_ink_notebook_v1",
  initialTitle = "Cuaderno OakHaven Ink",
  linkedProjectId,
  linkedTaskId,
  onSaveNotebook,
}: OakHavenInkPadProps) {
  const [notebook, setNotebook] = useState<InkNotebook>(() => {
    try {
      const raw = safeLocalStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as InkNotebook;
        if (parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.pages) && parsed.pages.length > 0) {
          return parsed;
        }
      }
    } catch {
      // fallback limpio
    }
    return createInkNotebook(initialTitle, "dots", { linkedProjectId, linkedTaskId });
  });

  const [tool, setTool] = useState<InkTool>("pen");
  const [activeColor, setActiveColor] = useState<string>("#3A2E2B");
  const [strokeWidth, setStrokeWidth] = useState<number>(3);
  const [penOnlyMode, setPenOnlyMode] = useState<boolean>(false);
  const [selectedStrokeId, setSelectedStrokeId] = useState<string | null>(null);
  const [redoByPage, setRedoByPage] = useState<Record<string, InkStroke[]>>({});
  const [inkSyncState, setInkSyncState] = useState<string>("LOCAL");
  const [inkNotice, setInkNotice] = useState<string | null>(null);
  const [pageNoteText, setPageNoteText] = useState<string>("");
  const [attachments, setAttachments] = useState<Array<{ path: string; fileName: string; sha256: string; mimeType: string }>>([]);
  const activeStrokeIdRef = useRef<string | null>(null);
  const ownerId = useSessionIdentity();
  const nbCtrlRef = useRef<UniversalDomainSyncController | null>(null);
  const pgCtrlRef = useRef<UniversalDomainSyncController | null>(null);

  const hydratePageMetaFromCloud = (pgCtrl: UniversalDomainSyncController | null, pageId: string) => {
    if (!pgCtrl) return;
    const match = pgCtrl.listActive().find((p) => p.clientId === pageId);
    if (!match) return;
    const payload = match.payload as Record<string, unknown>;
    const blocks = Array.isArray(payload.textBlocks) ? (payload.textBlocks as Array<Record<string, unknown>>) : [];
    setPageNoteText(typeof blocks[0]?.text === "string" ? String(blocks[0].text) : "");
    const rawAtts = Array.isArray(payload.attachments) ? (payload.attachments as Array<Record<string, unknown>>) : [];
    const atts = rawAtts
      .filter((a) => Boolean(a && typeof a === "object" && typeof a.path === "string" && a.path.length > 0))
      .map((a) => ({
        path: String(a.path),
        fileName: String(a.fileName ?? a.name ?? "adjunto"),
        sha256: typeof a.sha256 === "string" ? a.sha256 : "",
        mimeType: typeof a.mimeType === "string" ? a.mimeType : "application/octet-stream",
      }));
    setAttachments(atts);
  };

  useEffect(() => {
    if (!ownerId) return;
    let cancelled = false;
    (async () => {
      try {
        const [nbCtrl, pgCtrl] = await Promise.all([
          createBrowserDomainController(ownerId, "ink_notebooks", safeLocalStorage),
          createBrowserDomainController(ownerId, "ink_pages", safeLocalStorage),
        ]);
        if (cancelled) return;
        nbCtrlRef.current = nbCtrl;
        pgCtrlRef.current = pgCtrl;
        await Promise.all([nbCtrl.pullFromCloud(), pgCtrl.pullFromCloud()]);
        if (cancelled) return;
        const remoteNotebooks = nbCtrl.listActive();
        const remotePages = pgCtrl.listActive();
        // Hidratación en navegador limpio: si el cuaderno local no tiene trazos aún y existen páginas remotas
        if (remoteNotebooks.length > 0 && remotePages.length > 0) {
          const latestNb = [...remoteNotebooks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
          const nbPages = remotePages
            .filter((p) => String((p.payload as Record<string, unknown>).notebookId ?? "") === latestNb.clientId)
            .sort(
              (a, b) =>
                Number((a.payload as Record<string, unknown>).pageNumber ?? 1) -
                Number((b.payload as Record<string, unknown>).pageNumber ?? 1)
            );
          if (nbPages.length > 0) {
            setNotebook((prev) => {
              const localHasStrokes = prev.pages.some((p) => p.strokes.length > 0);
              if (localHasStrokes && prev.id !== latestNb.clientId) return prev;
              const hydratedPages = nbPages.map((env, idx) => {
                const p = env.payload as Record<string, unknown>;
                return {
                  id: env.clientId,
                  title: String(p.title ?? `Página ${idx + 1}`),
                  width: 900,
                  height: 520,
                  template: "dots" as InkPaperTemplate,
                  strokes: Array.isArray(p.strokes)
                  ? (p.strokes as InkStroke[]).filter((s) => Boolean(s && typeof s === "object" && Array.isArray(s.points)))
                  : [],
                  updatedAt: env.updatedAt,
                };
              });
              return {
                ...prev,
                id: latestNb.clientId,
                title: String((latestNb.payload as Record<string, unknown>).title ?? prev.title),
                pages: hydratedPages,
                activePageId: hydratedPages[0].id,
                updatedAt: latestNb.updatedAt,
              };
            });
            hydratePageMetaFromCloud(pgCtrl, nbPages[0].clientId);
          }
        }
        setInkSyncState("SAVED_CLOUD");
      } catch (err) {
        console.error("[OakHavenInkPad] sync init failed:", err);
        if (!cancelled) setInkSyncState("ERROR");
      }
    })();
    const onOnline = () => {
      void nbCtrlRef.current?.flush();
      void pgCtrlRef.current?.flush().then(() => setInkSyncState("SAVED_CLOUD"));
    };
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      window.removeEventListener("online", onOnline);
    };
  }, [ownerId]);

  const handleSyncInkToCloud = async () => {
    if (!nbCtrlRef.current || !pgCtrlRef.current) return;
    setInkNotice(null);
    const nbId = notebook.id;
    const pgId = activePage.id;
    const hasNb = nbCtrlRef.current.listActive().some((n) => n.clientId === nbId);
    if (!hasNb) {
      await nbCtrlRef.current.create(nbId, { title: notebook.title, coverColor: "#3A2E2B", category: "ink" });
    }
    const pagePayload = {
      notebookId: nbId,
      pageNumber: Math.max(1, notebook.pages.findIndex((p) => p.id === pgId) + 1),
      title: activePage.title,
      strokes: activePage.strokes,
      textBlocks: pageNoteText.trim() ? [{ id: "main-text", text: pageNoteText.trim() }] : [],
      attachments,
    };
    const existingPg = pgCtrlRef.current.listActive().find((p) => p.clientId === pgId);
    const res = existingPg
      ? await pgCtrlRef.current.edit(pgId, pagePayload)
      : await pgCtrlRef.current.create(pgId, pagePayload);
    setInkSyncState(res.syncState);
    if (res.syncState === "CONFLICT") {
      setInkNotice("Conflicto de versión detectado: tus trazos locales se conservan sin sobrescribir la nube.");
    }
  };

  const handleUploadAttachment = async (file: File) => {
    setInkNotice(null);
    const form = new FormData();
    form.set("file", file);
    form.set("notebookId", notebook.id);
    form.set("pageId", activePage.id);
    const res = await fetch("/api/ink/attachments", { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok || !data.success) {
      setInkNotice(data.error || "No se pudo subir el adjunto.");
      return;
    }
    setAttachments((prev) => [...prev, { path: data.path, fileName: data.fileName, sha256: data.sha256, mimeType: data.mimeType }]);
    setInkNotice(`Adjunto privado guardado (${data.fileName}, SHA-256 verificado).`);
  };

  const handleDeleteAttachment = async (path: string) => {
    // Seguridad de adjuntos referenciados: si otra página activa referencia el mismo archivo,
    // solo se desvincula de esta página sin borrar el objeto de Storage para proteger páginas históricas.
    const referencedElsewhere = Boolean(
      pgCtrlRef.current?.listActive().some((env) => {
        if (env.clientId === activePage.id) return false;
        const atts = (env.payload as Record<string, unknown>).attachments;
        return Array.isArray(atts) && atts.some((a) => (a as { path?: string })?.path === path);
      })
    );
    setAttachments((prev) => prev.filter((a) => a.path !== path));
    if (referencedElsewhere) {
      setInkNotice("Adjunto desvinculado de esta página; el archivo se conserva en Storage porque otra página histórica lo referencia.");
      return;
    }
    const res = await fetch(`/api/ink/attachments?path=${encodeURIComponent(path)}`, { method: "DELETE" });
    if (res.ok) {
      setInkNotice("Adjunto huérfano eliminado de Storage privado.");
    }
  };

  const activePage = useMemo(
    () => notebook.pages.find((p) => p.id === notebook.activePageId) || notebook.pages[0],
    [notebook]
  );

  // Guardado automático offline en almacenamiento local seguro
  useEffect(() => {
    try {
      safeLocalStorage.setItem(storageKey, JSON.stringify(notebook));
    } catch {
      // ignorar si storage está lleno
    }
  }, [notebook, storageKey]);

  const updateActivePage = (updater: (page: typeof activePage) => typeof activePage) => {
    setNotebook((prev) => ({
      ...prev,
      pages: prev.pages.map((p) => (p.id === activePage.id ? updater(p) : p)),
      updatedAt: new Date().toISOString(),
    }));
  };

  const getSvgCoords = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * activePage.width;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * activePage.height;
    return { x, y };
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!shouldAcceptInkPointer(e.pointerType, penOnlyMode)) return;
    const { x, y } = getSvgCoords(e);

    if (tool === "select") {
      const hit = findStrokeAtPoint(activePage.strokes, x, y, 14);
      setSelectedStrokeId(hit?.id || null);
      return;
    }

    if (tool === "eraser") {
      const hit = findStrokeAtPoint(activePage.strokes, x, y, 14);
      if (hit) {
        updateActivePage((p) => ({
          ...p,
          strokes: p.strokes.filter((s) => s.id !== hit.id),
          updatedAt: new Date().toISOString(),
        }));
        if (selectedStrokeId === hit.id) setSelectedStrokeId(null);
      }
      return;
    }

    if (activePage.strokes.length >= OAKHAVEN_INK_MAX_STROKES) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const strokeId = `s_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    activeStrokeIdRef.current = strokeId;
    setSelectedStrokeId(null);
    setRedoByPage((prev) => ({ ...prev, [activePage.id]: [] }));

    const newStroke: InkStroke = {
      id: strokeId,
      color: activeColor,
      baseWidth: strokeWidth,
      pointerType: e.pointerType === "pen" ? "pen" : e.pointerType === "touch" ? "touch" : "mouse",
      points: [normalizeInkPoint(x, y, e.pressure)],
    };
    updateActivePage((p) => ({
      ...p,
      strokes: [...p.strokes, newStroke],
      updatedAt: new Date().toISOString(),
    }));
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (tool === "eraser" && e.buttons > 0) {
      const { x, y } = getSvgCoords(e);
      const hit = findStrokeAtPoint(activePage.strokes, x, y, 14);
      if (hit) {
        updateActivePage((p) => ({
          ...p,
          strokes: p.strokes.filter((s) => s.id !== hit.id),
          updatedAt: new Date().toISOString(),
        }));
      }
      return;
    }
    const strokeId = activeStrokeIdRef.current;
    if (!strokeId) return;
    const { x, y } = getSvgCoords(e);
    const pt = normalizeInkPoint(x, y, e.pressure);
    updateActivePage((p) => ({
      ...p,
      strokes: p.strokes.map((s) =>
        s.id === strokeId && s.points.length < OAKHAVEN_INK_MAX_POINTS_PER_STROKE
          ? { ...s, points: [...s.points, pt] }
          : s
      ),
    }));
  };

  const handlePointerUp = () => {
    activeStrokeIdRef.current = null;
  };

  const handleUndo = () => {
    if (activePage.strokes.length === 0) return;
    const removed = activePage.strokes[activePage.strokes.length - 1];
    setRedoByPage((prev) => ({
      ...prev,
      [activePage.id]: [...(prev[activePage.id] || []), removed],
    }));
    updateActivePage((p) => ({
      ...p,
      strokes: p.strokes.slice(0, -1),
      updatedAt: new Date().toISOString(),
    }));
  };

  const handleRedo = () => {
    const stack = redoByPage[activePage.id] || [];
    if (stack.length === 0) return;
    const restored = stack[stack.length - 1];
    setRedoByPage((prev) => ({
      ...prev,
      [activePage.id]: stack.slice(0, -1),
    }));
    updateActivePage((p) => ({
      ...p,
      strokes: [...p.strokes, restored],
      updatedAt: new Date().toISOString(),
    }));
  };

  const handleExportSvg = () => {
    const svg = exportInkDocumentToSvg(activePage);
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${notebook.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${activePage.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const redoCount = (redoByPage[activePage.id] || []).length;

  return (
    <div className="rounded-3xl border-4 border-[#3A2E2B] bg-[#FFFDF8] p-4 shadow-[0_6px_0_#3A2E2B] space-y-3">
      {/* Cabecera y selector de páginas del cuaderno */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[#3A2E2B]/10 pb-2">
        <div className="flex items-center gap-2">
          <PenTool className="h-4 w-4 text-[#314C3C]" />
          <span className="text-xs font-black uppercase text-[#3A2E2B]">
            OakHaven Ink · {notebook.title}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {notebook.pages.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setNotebook((prev) => ({ ...prev, activePageId: p.id }));
                setSelectedStrokeId(null);
                hydratePageMetaFromCloud(pgCtrlRef.current, p.id);
              }}
              className={`rounded-xl border-2 px-2 py-0.5 text-[10px] font-black cursor-pointer ${
                p.id === activePage.id
                  ? "border-[#3A2E2B] bg-[#314C3C] text-[#FFFDF8]"
                  : "border-[#3A2E2B]/30 bg-[#F4EEDC] text-[#3A2E2B]"
              }`}
            >
              {p.title}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setNotebook((prev) => addPageToNotebook(prev))}
            className="inline-flex items-center gap-0.5 rounded-xl border-2 border-[#3A2E2B] bg-[#E7D69C] px-2 py-0.5 text-[10px] font-black text-[#3A2E2B] cursor-pointer"
          >
            <Plus className="h-3 w-3" /> Página
          </button>
        </div>
      </div>

      {/* Herramientas: lápiz, borrador, selección, colores, grosor, plantilla y rechazo de palma */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              { id: "pen", label: "Lápiz", icon: <PenTool className="h-3 w-3" /> },
              { id: "eraser", label: "Borrador", icon: <Eraser className="h-3 w-3" /> },
              { id: "select", label: "Seleccionar", icon: <MousePointer className="h-3 w-3" /> },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTool(t.id)}
              className={`inline-flex items-center gap-1 rounded-xl border-2 px-2 py-1 font-black cursor-pointer ${
                tool === t.id
                  ? "border-[#3A2E2B] bg-[#314C3C] text-[#FFFDF8]"
                  : "border-[#3A2E2B]/30 bg-[#F4EEDC] text-[#3A2E2B]"
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}

          {INK_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-label={c.label}
              onClick={() => {
                setActiveColor(c.hex);
                setTool("pen");
              }}
              style={{ backgroundColor: c.hex }}
              className={`h-6 w-6 rounded-full border-2 cursor-pointer ${
                activeColor === c.hex ? "border-[#E7D69C] ring-2 ring-[#3A2E2B]" : "border-[#3A2E2B]/40"
              }`}
            />
          ))}

          <select
            aria-label="Grosor de trazo"
            value={strokeWidth}
            onChange={(e) => setStrokeWidth(Number(e.target.value))}
            className="rounded-xl border-2 border-[#3A2E2B]/40 bg-[#F4EEDC] px-1.5 py-1 text-[10px] font-black text-[#3A2E2B]"
          >
            {STROKE_WIDTHS.map((w) => (
              <option key={w} value={w}>
                {w}px
              </option>
            ))}
          </select>

          <select
            aria-label="Plantilla de papel"
            value={activePage.template}
            onChange={(e) =>
              updateActivePage((p) => ({ ...p, template: e.target.value as InkPaperTemplate }))
            }
            className="rounded-xl border-2 border-[#3A2E2B]/40 bg-[#F4EEDC] px-1.5 py-1 text-[10px] font-black text-[#3A2E2B]"
          >
            {TEMPLATES.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                Papel: {tpl.label}
              </option>
            ))}
          </select>
        </div>

        <label className="inline-flex items-center gap-1 text-[11px] font-bold text-[#5C381E] cursor-pointer">
          <input
            type="checkbox"
            checked={penOnlyMode}
            onChange={(e) => setPenOnlyMode(e.target.checked)}
          />
          Solo S Pen (rechazo de palma)
        </label>
      </div>

      {/* Lienzo SVG interactivo */}
      <svg
        viewBox={`0 0 ${activePage.width} ${activePage.height}`}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="w-full h-64 rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] touch-none cursor-crosshair"
      >
        {activePage.template === "grid" && (
          <defs>
            <pattern id="ink-grid" width="24" height="24" patternUnits="userSpaceOnUse">
              <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#3A2E2B" strokeOpacity="0.12" strokeWidth="1" />
            </pattern>
          </defs>
        )}
        {activePage.template === "lined" && (
          <defs>
            <pattern id="ink-lined" width="28" height="28" patternUnits="userSpaceOnUse">
              <line x1="0" y1="28" x2="28" y2="28" stroke="#3A2E2B" strokeOpacity="0.16" strokeWidth="1" />
            </pattern>
          </defs>
        )}
        {activePage.template === "dots" && (
          <defs>
            <pattern id="ink-dots" width="24" height="24" patternUnits="userSpaceOnUse">
              <circle cx="12" cy="12" r="1.2" fill="#3A2E2B" fillOpacity="0.22" />
            </pattern>
          </defs>
        )}
        {activePage.template !== "blank" && (
          <rect width="100%" height="100%" fill={`url(#ink-${activePage.template})`} />
        )}

        {activePage.strokes.map((s) => {
          const avgP =
            s.points.reduce((acc, p) => acc + (Number.isFinite(p?.pressure) ? p.pressure : 0.5), 0) / Math.max(1, s.points.length);
          const sw = computeStrokeWidth(Number.isFinite(s.baseWidth) ? s.baseWidth : 3, avgP);
          const d = s.points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x} ${p.y}`).join(" ");
          const isSelected = s.id === selectedStrokeId;
          return (
            <path
              key={s.id}
              d={d}
              fill="none"
              stroke={isSelected ? "#E11D48" : s.color}
              strokeWidth={isSelected ? sw + 2 : sw}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        })}
      </svg>

      {/* Pie de acciones */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-bold text-[#795548]">
          {activePage.strokes.length} trazo(s) · Guardado automático offline
          {notebook.linkedProjectId ? ` · Proyecto vinculado` : ""}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {selectedStrokeId && (
            <CozyButton
              size="sm"
              variant="clay"
              onClick={() => {
                updateActivePage((p) => ({
                  ...p,
                  strokes: p.strokes.filter((s) => s.id !== selectedStrokeId),
                }));
                setSelectedStrokeId(null);
              }}
              icon={<Trash2 className="h-3.5 w-3.5" />}
            >
              Borrar selección
            </CozyButton>
          )}
          <CozyButton
            size="sm"
            variant="cream"
            disabled={activePage.strokes.length === 0}
            onClick={handleUndo}
            icon={<Undo2 className="h-3.5 w-3.5" />}
          >
            Deshacer
          </CozyButton>
          <CozyButton
            size="sm"
            variant="cream"
            disabled={redoCount === 0}
            onClick={handleRedo}
            icon={<Redo2 className="h-3.5 w-3.5" />}
          >
            Rehacer
          </CozyButton>
          <CozyButton
            size="sm"
            variant="wood"
            disabled={activePage.strokes.length === 0}
            onClick={handleExportSvg}
            icon={<Download className="h-3.5 w-3.5" />}
          >
            Exportar SVG
          </CozyButton>
          <CozyButton
            size="sm"
            variant="forest"
            disabled={!ownerId}
            onClick={() => void handleSyncInkToCloud()}
          >
            Guardar página en nube
          </CozyButton>
          {onSaveNotebook && (
            <CozyButton size="sm" variant="forest" onClick={() => onSaveNotebook(notebook)}>
              Guardar cuaderno
            </CozyButton>
          )}
        </div>
      </div>

      {/* Nota de texto, estado de sincronización y adjuntos privados en Storage */}
      <div
        className="rounded-2xl border-2 border-[#3A2E2B]/25 bg-[#F4EEDC] p-3 text-xs space-y-2"
        data-ink-sync-state={inkSyncState}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-black text-[#3A2E2B]">
            Estado Ink: {inkSyncState === "SAVED_CLOUD" ? "Guardado en la nube" : inkSyncState} · sin conversión automática por IA
          </span>
          <label className="cursor-pointer underline font-bold text-[#314C3C]">
            Adjuntar archivo privado
            <input
              type="file"
              aria-label="Adjuntar archivo privado Ink"
              className="sr-only"
              accept="image/png,image/jpeg,image/webp,application/pdf,text/plain"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (file) void handleUploadAttachment(file);
              }}
            />
          </label>
        </div>
        <input
          type="text"
          aria-label="Nota de texto de la página Ink"
          placeholder="Anotación de texto de esta página (se guarda junto a tus trazos)..."
          value={pageNoteText}
          onChange={(e) => setPageNoteText(e.target.value)}
          className="w-full rounded-xl border border-[#3A2E2B]/30 bg-white px-3 py-1.5"
        />
        {inkNotice && <p role="status" className="font-bold text-[#314C3C]">{inkNotice}</p>}
        {attachments.length > 0 && (
          <ul className="space-y-1">
            {attachments.map((att) => (
              <li key={att.path} className="flex items-center justify-between gap-2 rounded bg-white px-2 py-1">
                <a
                  href={`/api/ink/attachments?path=${encodeURIComponent(att.path)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="underline font-bold"
                >
                  {att.fileName}{att.sha256 ? ` (${att.sha256.slice(0, 8)})` : ""}
                </a>
                <button
                  type="button"
                  className="underline text-rose-700 font-bold"
                  onClick={() => void handleDeleteAttachment(att.path)}
                >
                  Quitar adjunto
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
