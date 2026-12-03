"use client";

/**
 * Conector real de Sync Center para DeviceHubModal (Release A + 13 dominios de Release B).
 * Lee el estado efectivo de `DurableSyncQueue` (IndexedDB/localStorage) y reporta estados reales:
 * Guardado en la nube, Pendiente, Sin conexión, Conflicto, Error y Reintento.
 */
import React, { useCallback, useEffect, useState } from "react";
import { SyncCenterPanel } from "@/components/cozy/sync-center-panel";
import { safeLocalStorage } from "@/lib/storage-safe";
import { createBestSyncStore } from "@/lib/sync/core/storage";
import { createBestLockProvider } from "@/lib/sync/core/locks";
import { DurableSyncQueue } from "@/lib/sync/core/sync-queue";
import { GYM_SETS_ADAPTER, createHttpGymTransport } from "@/lib/sync/adapters/gym-pilot";
import { createBrowserDomainTransport } from "@/lib/sync/adapters/universal-domain-controller";
import type { ReleaseBDomain } from "@/lib/sync/server/universal-sync-server";
import type { EntityAdapter, SyncStatusSummary, SyncTransport } from "@/lib/sync/core/types";

const RELEASE_B_DOMAINS: Array<{ domain: ReleaseBDomain; label: string }> = [
  { domain: "work_projects", label: "Proyectos" },
  { domain: "work_tasks", label: "Tareas" },
  { domain: "reading_books", label: "Biblioteca" },
  { domain: "journal_notes", label: "Diario y Notas" },
  { domain: "calendar_events", label: "Calendario" },
  { domain: "habit_definitions", label: "Hábitos" },
  { domain: "habit_completions", label: "Registros de Hábitos" },
  { domain: "cinema_entries", label: "Cine y Series" },
  { domain: "wishlist_items", label: "Wishlist" },
  { domain: "ink_notebooks", label: "Cuadernos Ink" },
  { domain: "ink_pages", label: "Páginas Ink" },
  { domain: "rubik_solves", label: "Rubik (Solves)" },
  { domain: "learning_resources", label: "Recursos de Estudio" },
  { domain: "knitting_projects", label: "Proyectos Filet / Tejido" },
];

const ALL_ADAPTERS: EntityAdapter[] = [
  GYM_SETS_ADAPTER,
  ...RELEASE_B_DOMAINS.map(({ domain }) => ({
    domain,
    maxBatch: 50,
    serverConfirmsReplays: true,
    validate: (record: { clientId?: string }) => (!record.clientId ? "clientId requerido" : null),
  })),
];

const EMPTY_SUMMARY: SyncStatusSummary = {
  label: "PENDIENTE_DE_SINCRONIZAR",
  inFlight: 0,
  pending: 0,
  retrying: 0,
  conflicts: 0,
  failed: 0,
  byDomain: {},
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
        const q = new DurableSyncQueue({ store, ownerId, adapters: ALL_ADAPTERS, locks });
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
      const gymTransport = createHttpGymTransport(ownerId, (u, i) => fetch(u, i));
      const domainTransport = createBrowserDomainTransport();
      const combinedTransport: SyncTransport = async (domain, ops) => {
        if (domain === "gym_sets") return gymTransport(domain, ops);
        const res = await domainTransport.push(
          domain as ReleaseBDomain,
          ops.map((op) => ({ ...op.record, expectedVersion: op.expectedVersion }))
        );
        return { applied: res.appliedClientIds, conflicts: res.conflicts };
      };
      const rep = await queueRef.flush(combinedTransport, { isOnline });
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

  if (!ownerId) {
    return (
      <div className="rounded-2xl border-2 border-[#3A2E2B]/30 bg-[#FAF6EE] p-4 text-xs font-bold text-[#5C4B3B]">
        Inicia sesión con tu cuenta propietaria para ver el estado real de sincronización.
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="device-hub-sync-panel">
      <SyncCenterPanel
        isOnline={isOnline}
        summary={summary}
        lastConfirmedSyncAt={lastConfirmedSyncAt}
        lastError={lastError}
        onSyncNow={handleSyncNow}
        onRetryFailed={handleRetryFailed}
        onOpenRecoveryCenter={onOpenRecoveryCenter}
        onOpenTrashCenter={onOpenTrashCenter}
      />
      <div className="rounded-2xl border-2 border-[#3A2E2B]/30 bg-[#FAF6EE] p-3 space-y-2">
        <div className="text-[11px] font-black text-[#3A2E2B] uppercase tracking-wide">
          Estado real por dominio (Release A + 13 dominios Release B)
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          {[{ domain: "gym_sets", label: "Gimnasio (Release A)" }, ...RELEASE_B_DOMAINS].map(({ domain, label }) => {
            const stats = summary.byDomain[domain] ?? { pending: 0, conflicts: 0, failed: 0 };
            const stateBadge = !isOnline
              ? { text: "Sin conexión", cls: "bg-stone-200 text-stone-800 border-stone-400" }
              : stats.conflicts > 0
              ? { text: `Conflicto (${stats.conflicts})`, cls: "bg-amber-100 text-amber-900 border-amber-500" }
              : stats.failed > 0
              ? { text: `Error (${stats.failed})`, cls: "bg-rose-100 text-rose-900 border-rose-500" }
              : stats.pending > 0
              ? { text: `Pendiente (${stats.pending})`, cls: "bg-sky-100 text-sky-900 border-sky-400" }
              : { text: "Guardado en la nube", cls: "bg-emerald-100 text-emerald-900 border-emerald-500" };
            return (
              <div
                key={domain}
                data-sync-domain-row={domain}
                className="flex items-center justify-between gap-2 rounded-xl border border-[#3A2E2B]/20 bg-white px-2.5 py-1.5 text-[11px]"
              >
                <span className="font-bold text-[#3A2E2B]">{label}</span>
                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-black ${stateBadge.cls}`}>
                  {stateBadge.text}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
