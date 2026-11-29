"use client";

/**
 * Sync Center — OakHaven
 * Muestra únicamente estados reales derivados de `SyncStatusSummary` del Sync Core.
 * Jamás inventa métricas ni muestra "Sincronizado" sin confirmación real del servidor.
 */
import React from "react";
import { Cloud, CloudOff, RefreshCw, AlertTriangle, CheckCircle2, ShieldCheck, Trash2 } from "lucide-react";
import type { SyncStatusSummary } from "@/lib/sync/core/types";

export interface SyncCenterPanelProps {
  isOnline: boolean;
  lastConfirmedSyncAt: string | null;
  summary: SyncStatusSummary;
  lastError?: string | null;
  onSyncNow: () => void;
  onRetryFailed: () => void;
  onOpenRecoveryCenter?: () => void;
  onOpenTrashCenter?: () => void;
}

export function SyncCenterPanel({
  isOnline,
  lastConfirmedSyncAt,
  summary,
  lastError,
  onSyncNow,
  onRetryFailed,
  onOpenRecoveryCenter,
  onOpenTrashCenter,
}: SyncCenterPanelProps) {
  const totalPending = summary.pending + summary.retrying + summary.inFlight;
  const domainEntries = Object.entries(summary.byDomain);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-black text-[#3A2E2B]">
            {isOnline ? <Cloud className="h-4 w-4 text-emerald-700" /> : <CloudOff className="h-4 w-4 text-stone-600" />}
            <span>Sync Center</span>
          </div>
          <span className="rounded-full border border-[#3A2E2B]/30 bg-[#F5EFE6] px-2.5 py-0.5 text-[11px] font-black text-[#3A2E2B]">
            {isOnline ? "En línea" : "Sin conexión"} · {summary.label}
          </span>
        </div>

        <p className="text-xs text-[#5C4B3B]">
          Última sincronización confirmada por el servidor:{" "}
          <strong>{lastConfirmedSyncAt ? new Date(lastConfirmedSyncAt).toLocaleString() : "Sin confirmación aún"}</strong>
        </p>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
          <div className="rounded-xl border border-[#3A2E2B]/25 bg-[#FAF6EE] p-2">
            <div className="text-base font-black text-[#3A2E2B]">{totalPending}</div>
            <div className="text-[10px] font-bold text-[#6B5A4E]">Pendientes</div>
          </div>
          <div className="rounded-xl border border-[#3A2E2B]/25 bg-[#FAF6EE] p-2">
            <div className="text-base font-black text-sky-900">{summary.inFlight}</div>
            <div className="text-[10px] font-bold text-[#6B5A4E]">En vuelo</div>
          </div>
          <div className="rounded-xl border border-[#3A2E2B]/25 bg-[#FAF6EE] p-2">
            <div className="text-base font-black text-purple-900">{summary.conflicts}</div>
            <div className="text-[10px] font-bold text-[#6B5A4E]">Conflictos</div>
          </div>
          <div className="rounded-xl border border-[#3A2E2B]/25 bg-[#FAF6EE] p-2">
            <div className="text-base font-black text-rose-900">{summary.failed}</div>
            <div className="text-[10px] font-bold text-[#6B5A4E]">Errores</div>
          </div>
        </div>

        {lastError && (
          <div className="flex items-start gap-2 rounded-xl border border-rose-400 bg-rose-50 p-2.5 text-xs font-bold text-rose-900">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{lastError}</span>
          </div>
        )}

        <div className="space-y-1.5">
          <h4 className="text-xs font-black text-[#3A2E2B]">Estado por módulo</h4>
          {domainEntries.length === 0 ? (
            <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-900">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Sin operaciones pendientes en cola.</span>
            </div>
          ) : (
            <div className="space-y-1">
              {domainEntries.map(([dom, stats]) => (
                <div key={dom} className="flex items-center justify-between rounded-xl border border-[#3A2E2B]/20 bg-[#FAF6EE] px-3 py-1.5 text-xs">
                  <span className="font-black text-[#3A2E2B]">{dom}</span>
                  <span className="font-mono text-[11px] text-[#5C4B3B]">
                    pend: {stats.pending} · conf: {stats.conflicts} · err: {stats.failed}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            disabled={!isOnline}
            onClick={onSyncNow}
            className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#3A2E2B] bg-[#314C3C] px-3 py-1.5 text-xs font-black text-white disabled:opacity-40 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Sincronizar ahora
          </button>
          {summary.failed > 0 && (
            <button
              type="button"
              onClick={onRetryFailed}
              className="inline-flex items-center gap-1.5 rounded-xl border-2 border-rose-700 bg-rose-50 px-3 py-1.5 text-xs font-black text-rose-900 cursor-pointer"
            >
              Reintentar errores ({summary.failed})
            </button>
          )}
          {onOpenRecoveryCenter && (
            <button
              type="button"
              onClick={onOpenRecoveryCenter}
              className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#3A2E2B] bg-[#F5EFE6] px-3 py-1.5 text-xs font-black text-[#3A2E2B] cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5" /> Recovery Center
            </button>
          )}
          {onOpenTrashCenter && (
            <button
              type="button"
              onClick={onOpenTrashCenter}
              className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#3A2E2B] bg-white px-3 py-1.5 text-xs font-black text-[#3A2E2B] cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" /> Trash Center
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
