"use client";

/**
 * Menú contextual reutilizable Cozy RPG para acciones de ciclo de vida de entidades.
 * - Accesible por teclado (Enter/Space/Escape), ratón y pantalla táctil (botón siempre visible,
 *   jamás oculto exclusivamente detrás de hover).
 * - Respeta ENTITY_LIFECYCLE_POLICIES (ej. jamás muestra Duplicar en finanzas/libros).
 */
import React, { useEffect, useRef, useState } from "react";
import { MoreVertical, Pencil, Archive, ArchiveRestore, Copy, Trash2, RotateCcw } from "lucide-react";
import {
  ENTITY_LIFECYCLE_POLICIES,
  type EntityLifecycleState,
  type LifecycleEntityKind,
} from "@/lib/sync/lifecycle/entity-lifecycle";

export interface EntityActionMenuProps {
  kind: LifecycleEntityKind;
  state: EntityLifecycleState;
  entityLabel: string;
  syncBadge?: string;
  onEdit?: () => void;
  onArchive?: () => void;
  onUnarchive?: () => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
  onRestore?: () => void;
}

export function EntityActionMenu({
  kind,
  state,
  entityLabel,
  syncBadge,
  onEdit,
  onArchive,
  onUnarchive,
  onDuplicate,
  onDelete,
  onRestore,
}: EntityActionMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const policy = ENTITY_LIFECYCLE_POLICIES[kind];

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onOutside);
    };
  }, [open]);

  const run = (fn?: () => void) => {
    setOpen(false);
    fn?.();
  };

  return (
    <div ref={rootRef} className="relative inline-flex items-center gap-1.5">
      {syncBadge && (
        <span className="rounded-full border border-[#3A2E2B]/30 bg-[#FAF6EE] px-2 py-0.5 text-[10px] font-black text-[#3A2E2B]">
          {syncBadge}
        </span>
      )}
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Acciones para ${entityLabel}`}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-8 w-8 items-center justify-center rounded-xl border-2 border-[#3A2E2B] bg-[#FFFDF8] text-[#3A2E2B] hover:bg-[#F5EFE6] focus:outline-none focus:ring-2 focus:ring-[#314C3C] cursor-pointer"
      >
        <MoreVertical className="h-4 w-4" />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={`Opciones de ${entityLabel}`}
          className="absolute right-0 top-9 z-40 w-48 rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-1.5 shadow-[0_6px_0_#3A2E2B] space-y-1"
        >
          {state !== "DELETED" && policy.allowEdit && onEdit && (
            <button type="button" role="menuitem" onClick={() => run(onEdit)} className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-black text-[#3A2E2B] hover:bg-[#F5EFE6] cursor-pointer">
              <Pencil className="h-3.5 w-3.5" /> Editar
            </button>
          )}
          {state === "ACTIVE" && policy.allowArchive && onArchive && (
            <button type="button" role="menuitem" onClick={() => run(onArchive)} className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-black text-[#3A2E2B] hover:bg-[#F5EFE6] cursor-pointer">
              <Archive className="h-3.5 w-3.5" /> Archivar
            </button>
          )}
          {state === "ARCHIVED" && policy.allowArchive && onUnarchive && (
            <button type="button" role="menuitem" onClick={() => run(onUnarchive)} className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-black text-[#3A2E2B] hover:bg-[#F5EFE6] cursor-pointer">
              <ArchiveRestore className="h-3.5 w-3.5" /> Desarchivar
            </button>
          )}
          {state !== "DELETED" && policy.allowDuplicate && onDuplicate && (
            <button type="button" role="menuitem" onClick={() => run(onDuplicate)} className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-black text-[#3A2E2B] hover:bg-[#F5EFE6] cursor-pointer">
              <Copy className="h-3.5 w-3.5" /> Duplicar
            </button>
          )}
          {state === "DELETED" && policy.allowRestore && onRestore && (
            <button type="button" role="menuitem" onClick={() => run(onRestore)} className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-black text-emerald-900 hover:bg-emerald-50 cursor-pointer">
              <RotateCcw className="h-3.5 w-3.5" /> Restaurar
            </button>
          )}
          {state !== "DELETED" && policy.allowDelete && onDelete && (
            <button type="button" role="menuitem" onClick={() => run(onDelete)} className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-black text-rose-800 hover:bg-rose-50 cursor-pointer">
              <Trash2 className="h-3.5 w-3.5" /> Enviar a papelera
            </button>
          )}
        </div>
      )}
    </div>
  );
}
