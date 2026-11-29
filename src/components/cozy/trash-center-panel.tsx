"use client";

/**
 * Papelera Global (Trash Center) — OakHaven
 * - Sin caducidad automática.
 * - Sin vaciado autónomo por agentes IA.
 * - La eliminación definitiva exige confirmación explícita y revisión de dependencias.
 */
import React, { useMemo, useState } from "react";
import { Trash2, RotateCcw, Search, AlertTriangle } from "lucide-react";
import {
  ENTITY_LIFECYCLE_POLICIES,
  type LifecycleEntityKind,
  type LifecycleRecord,
} from "@/lib/sync/lifecycle/entity-lifecycle";

export interface TrashCenterPanelProps {
  items: LifecycleRecord[];
  syncStatusLabel: string;
  remoteSearch?: { query: string; sort: "newest" | "oldest"; onQuery: (query: string) => void; onSort: (sort: "newest" | "oldest") => void };
  onRestore: (item: LifecycleRecord) => Promise<void> | void;
  onPurge?: (item: LifecycleRecord, confirmationId: string) => Promise<void> | void;
}

export function TrashCenterPanel({
  items,
  syncStatusLabel,
  remoteSearch,
  onRestore,
  onPurge,
}: TrashCenterPanelProps) {
  const [localQuery, setQuery] = useState("");
  const query = remoteSearch?.query ?? localQuery;
  const [moduleFilter, setModuleFilter] = useState<LifecycleEntityKind | "ALL">("ALL");
  const [confirmTarget, setConfirmTarget] = useState<LifecycleRecord | null>(null);
  const [confirmInput, setConfirmInput] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const deletedItems = useMemo(
    () =>
      items.filter((it) => {
        if (it.state !== "DELETED") return false;
        if (moduleFilter !== "ALL" && it.kind !== moduleFilter) return false;
        if (!remoteSearch && query.trim() && !it.title.toLowerCase().includes(query.trim().toLowerCase())) return false;
        return true;
      }),
    [items, moduleFilter, query, remoteSearch]
  );

  const handleConfirmPurge = async () => {
    if (!confirmTarget || !onPurge) return;
    setErrorMsg(null);
    try {
      await onPurge(confirmTarget, confirmInput.trim());
      setConfirmTarget(null);
      setConfirmInput("");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "No se pudo eliminar definitivamente.");
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-black text-[#3A2E2B]">
            <Trash2 className="h-4 w-4" />
            <span>Papelera</span>
          </div>
          <span className="rounded-full border border-[#3A2E2B]/30 bg-[#F5EFE6] px-2.5 py-0.5 text-[11px] font-black text-[#3A2E2B]">
            Sincronización: {syncStatusLabel}
          </span>
        </div>
        <p className="text-xs text-[#5C4B3B]">
          Los elementos eliminados no caducan automáticamente y ningún agente IA puede vaciarlos.

        </p>

        <div className="flex flex-wrap gap-2 pt-1">
          <label className="relative flex-1 min-w-[180px]">
            <Search className="h-3.5 w-3.5 absolute left-2.5 top-2.5 text-[#6B5A4E]" />
            <input
              type="search"
              value={query}
              onChange={(e) => (remoteSearch?.onQuery ?? setQuery)(e.target.value)}
              placeholder="Buscar en papelera..."
              className="w-full rounded-xl border-2 border-[#3A2E2B]/40 bg-white pl-8 pr-3 py-1.5 text-xs font-bold text-[#3A2E2B]"
            />
          </label>
          {remoteSearch && (
            <select aria-label="Orden de bajas" value={remoteSearch.sort}
              onChange={(e) => remoteSearch.onSort(e.target.value === "oldest" ? "oldest" : "newest")}
              className="rounded-xl border-2 border-[#3A2E2B]/40 bg-white px-3 py-1.5 text-xs">
              <option value="newest">Mas recientes</option>
              <option value="oldest">Mas antiguas</option>
            </select>
          )}
          <select
            aria-label="Filtrar por módulo"
            value={moduleFilter}
            onChange={(e) => setModuleFilter(e.target.value as LifecycleEntityKind | "ALL")}
            className="rounded-xl border-2 border-[#3A2E2B]/40 bg-white px-3 py-1.5 text-xs font-bold text-[#3A2E2B]"
          >
            <option value="ALL">Todos los módulos</option>
            {Object.values(ENTITY_LIFECYCLE_POLICIES)
              .filter((p) => p.allowDelete)
              .map((p) => (
                <option key={p.kind} value={p.kind}>{p.label}</option>
              ))}
          </select>
        </div>
      </div>

      {errorMsg && (
        <p className="rounded-xl border border-rose-400 bg-rose-50 p-3 text-xs font-bold text-rose-900">{errorMsg}</p>
      )}

      {deletedItems.length === 0 ? (
        <div className="rounded-2xl border-2 border-dashed border-[#3A2E2B]/30 bg-[#FAF6EE] p-6 text-center text-xs font-bold text-[#6B5A4E]">
          No hay elementos en la papelera con el filtro actual.
        </div>
      ) : (
        <div className="space-y-2">
          {deletedItems.map((it) => {
            const policy = ENTITY_LIFECYCLE_POLICIES[it.kind];
            const deps = it.dependencies ?? [];
            return (
              <div key={`${it.kind}:${it.clientId}`} className="rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-black text-[#3A2E2B]">{it.title}</span>
                    <span className="rounded-full bg-[#F3E9D8] px-2 py-0.5 text-[10px] font-black text-[#3A2E2B]">
                      {policy.label}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#6B5A4E]">
                    Eliminado: {it.deletedAt ? new Date(it.deletedAt).toLocaleString() : "—"} · v{it.version}
                  </p>
                  {deps.length > 0 && (
                    <p className="text-[11px] font-bold text-amber-900">
                      Dependencias activas: {deps.join(", ")}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {policy.allowRestore && (
                    <button
                      type="button"
                      onClick={async () => {
                        setErrorMsg(null);
                        try {
                          await onRestore(it);
                        } catch (error) {
                          setErrorMsg(error instanceof Error ? error.message : "No se pudo restaurar.");
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-xl border-2 border-[#3A2E2B] bg-emerald-100 px-3 py-1.5 text-xs font-black text-emerald-950 cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Restaurar
                    </button>
                  )}
                  {onPurge && policy.allowPurge && (
                    <button
                      type="button"
                      onClick={() => { setConfirmTarget(it); setConfirmInput(""); setErrorMsg(null); }}
                      className="inline-flex items-center gap-1 rounded-xl border-2 border-rose-700 bg-rose-50 px-3 py-1.5 text-xs font-black text-rose-900 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Eliminar definitivamente
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {confirmTarget && (
        <div className="rounded-2xl border-2 border-rose-700 bg-rose-50 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-black text-rose-950">
            <AlertTriangle className="h-4 w-4" />
            <span>Confirmar eliminación definitiva de &ldquo;{confirmTarget.title}&rdquo;</span>
          </div>
          <p className="text-xs text-rose-900">
            Esta acción es irreversible y dejará un tombstone permanente. Escribe exactamente{" "}
            <code className="font-mono bg-white px-1.5 py-0.5 rounded">{confirmTarget.clientId}</code> para confirmar:
          </p>
          <input
            type="text"
            value={confirmInput}
            onChange={(e) => setConfirmInput(e.target.value)}
            className="w-full rounded-xl border-2 border-rose-700 bg-white px-3 py-1.5 text-xs font-mono"
            placeholder={confirmTarget.clientId}
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={confirmInput.trim() !== confirmTarget.clientId}
              onClick={handleConfirmPurge}
              className="rounded-xl border-2 border-rose-900 bg-rose-700 px-3 py-1.5 text-xs font-black text-white disabled:opacity-40 cursor-pointer"
            >
              Confirmar purga
            </button>
            <button
              type="button"
              onClick={() => setConfirmTarget(null)}
              className="rounded-xl border-2 border-[#3A2E2B] bg-white px-3 py-1.5 text-xs font-black text-[#3A2E2B] cursor-pointer"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
