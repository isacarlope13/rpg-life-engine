"use client";

/**
 * Conector real de Sync Center para DeviceHubModal.
 * Lee el estado efectivo de la cola durable (`DurableSyncQueue` sobre IndexedDB/localStorage)
 * y clasifica honestamente módulos remotos, pendientes de QA y estrictamente locales.
 * Jamás inventa métricas ni muestra verde sin confirmación remota.
 */
import React, { useCallback, useEffect, useState } from "react";
import { SyncCenterPanel } from "@/components/cozy/sync-center-panel";
import { safeLocalStorage } from "@/lib/storage-safe";
import { createBestSyncStore } from "@/lib/sync/core/storage";
import { createBestLockProvider } from "@/lib/sync/core/locks";
import { DurableSyncQueue } from "@/lib/sync/core/sync-queue";
import { GYM_SETS_ADAPTER, createHttpGymTransport } from "@/lib/sync/adapters/gym-pilot";
import { WORK_PROJECTS_ADAPTER, WORK_TASKS_ADAPTER } from "@/lib/sync/adapters/projects-library-adapters";
import { buildSyncCenterModuleRows, type SyncCenterModuleRow } from "@/lib/sync/center/real-center-selectors";
import type { SyncStatusSummary } from "@/lib/sync/core/types";

const EMPTY_SUMMARY: SyncStatusSummary = {
  label: "PENDIENTE_DE_SINCRONIZAR",
  inFlight: 0,
  pending: 0,
  retrying: 0,
  conflicts: 0,
  failed: 0,
  byDomain: {},
};

const STAGE_STYLE: Record<SyncCenterModuleRow["stage"], { label: string; cls: string }> = {
  REMOTE_CONFIRMED: { label: "Nube confirmada", cls: "bg-emerald-100 text-emerald-900 border-emerald-400" },
  PILOT_PENDING_QA: { label: "Piloto (pend. QA)", cls: "bg-amber-100 text-amber-900 border-amber-400" },
  LOCAL_ONLY: { label: "Solo local", cls: "bg-stone-200 text-stone-800 border-stone-400" },
  PENDING_INTEGRATION: { label: "Pend. integración", cls: "bg-sky-100 text-sky-900 border-sky-400" },
};

export interface DeviceHubSyncPanelProps {
  ownerId?: string;
  onOpenRecoveryCenter: () => void;
  onOpenTrashCenter: () => void;
}

export function DeviceHubSyncPanel({
  ownerId,
  onOpenRecoveryCenter,
  onOpenTrashCenter,
}: DeviceHubSyncPanelProps) {
  const [isOnline, setIsOnline] = useState<boolean>(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const [summary, setSummary] = useState<SyncStatusSummary>(EMPTY_SUMMARY);
  const [lastConfirmedSyncAt, setLastConfirmedSyncAt] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [queueRef, setQueueRef] = useState<DurableSyncQueue | null>(null);

  const refresh = useCallback(async (q: DurableSyncQueue | null, online: boolean) => {
    if (!q) return;
    try {
      const s = await q.getStatus(online);
      setSummary(s);
    } catch (e) {
      setLastError(e instanceof Error ? e.message : "No se pudo leer el estado real de la cola.");
    }
  }, []);

  useEffect(() => {
    if (!ownerId) return;
    let cancelled = false;
    (async () => {
      try {
        const nav = typeof navigator !== "undefined" ? navigator : undefined;
        const locks = createBestLockProvider(nav as Parameters<typeof createBestLockProvider>[0]);
        const idb = typeof indexedDB !== "undefined" ? indexedDB : undefined;
        const store = await createBestSyncStore({ indexedDB: idb, kv: safeLocalStorage, locks });
        if (cancelled) return;
        const q = new DurableSyncQueue({
          store,
          ownerId,
          adapters: [GYM_SETS_ADAPTER, WORK_PROJECTS_ADAPTER, WORK_TASKS_ADAPTER],
          locks,
        });
        setQueueRef(q);
        await refresh(q, typeof navigator === "undefined" ? true : navigator.onLine);
      } catch (e) {
        if (!cancelled) setLastError(e instanceof Error ? e.message : "Error al inicializar Sync Center.");
      }
    })();

    const onOn = () => setIsOnline(true);
    const onOff = () => setIsOnline(false);
    window.addEventListener("online", onOn);
    window.addEventListener("offline", onOff);
    return () => {
      cancelled = true;
      window.removeEventListener("online", onOn);
      window.removeEventListener("offline", onOff);
    };
  }, [ownerId, refresh]);

  const handleSyncNow = async () => {
    if (!queueRef || !ownerId) return;
    setLastError(null);
    try {
      const transport = createHttpGymTransport(ownerId, (u, i) => fetch(u, i));
      const rep = await queueRef.flush(transport, { isOnline });
      if (rep.applied > 0) setLastConfirmedSyncAt(new Date().toISOString());
      await refresh(queueRef, isOnline);
    } catch (e) {
      setLastError(e instanceof Error ? e.message : "Error al sincronizar.");
    }
  };

  const handleRetryFailed = async () => {
    if (!queueRef) return;
    await queueRef.retryFailed();
    await handleSyncNow();
  };

  const moduleRows = buildSyncCenterModuleRows({
    summary,
    remoteConfirmedDomains: new Set(),
    pilotQaCertified: false,
  });

  if (!ownerId) {
    return (
      <div className="rounded-2xl border-2 border-[#3A2E2B]/30 bg-[#FAF6EE] p-4 text-xs font-bold text-[#5C4B3B]">
        Inicia sesión con tu cuenta propietaria para inspeccionar la cola real de sincronización.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <SyncCenterPanel
        isOnline={isOnline}
        lastConfirmedSyncAt={lastConfirmedSyncAt}
        summary={summary}
        lastError={lastError}
        onSyncNow={() => { void handleSyncNow(); }}
        onRetryFailed={() => { void handleRetryFailed(); }}
        onOpenRecoveryCenter={onOpenRecoveryCenter}
        onOpenTrashCenter={onOpenTrashCenter}
      />

      <div className="rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-4 space-y-2">
        <h4 className="text-xs font-black text-[#3A2E2B]">Cobertura real por módulo (sin indicadores falsos)</h4>
        <div className="space-y-1.5">
          {moduleRows.map((m) => {
            const st = STAGE_STYLE[m.stage];
            return (
              <div key={m.kind} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#3A2E2B]/20 bg-[#FAF6EE] px-3 py-2 text-xs">
                <div>
                  <div className="font-black text-[#3A2E2B]">{m.label}</div>
                  <div className="text-[11px] text-[#6B5A4E]">{m.note}</div>
                </div>
                <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-black ${st.cls}`}>
                  {st.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
