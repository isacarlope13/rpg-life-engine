"use client";

/**
 * Conector real de Papelera Global para DeviceHubModal.
 * Reutiliza `GymTrashCenter` + `createBrowserGymSyncController` (datos reales del propietario;
 * cero elementos ficticios). Se ampliará automáticamente al conectar los adaptadores remotos
 * de Proyectos y Biblioteca tras certificar QA.
 */
import React, { useEffect, useRef, useState } from "react";
import { GymTrashCenter } from "@/components/sanctuary/gym-trash-center";
import { safeLocalStorage } from "@/lib/storage-safe";
import {
  createBrowserGymSyncController,
  type GymSyncController,
  type GymSyncSnapshot,
} from "@/lib/sync/adapters/gym-pilot";

export function DeviceHubTrashPanel({ ownerId }: { ownerId?: string }) {
  const controllerRef = useRef<GymSyncController | null>(null);
  const [snapshot, setSnapshot] = useState<GymSyncSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ownerId) return;
    let cancelled = false;
    (async () => {
      try {
        const ctrl = await createBrowserGymSyncController(ownerId, safeLocalStorage);
        if (cancelled) return;
        controllerRef.current = ctrl;
        const snap = await ctrl.hydrateFromCloud();
        if (!cancelled) setSnapshot(snap);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "No se pudo cargar la papelera.");
      }
    })();
    return () => { cancelled = true; };
  }, [ownerId]);

  if (!ownerId) {
    return (
      <div className="rounded-2xl border-2 border-[#3A2E2B]/30 bg-[#FAF6EE] p-4 text-xs font-bold text-[#5C4B3B]">
        Inicia sesión con tu cuenta propietaria para consultar tu papelera centralizada.
      </div>
    );
  }
  if (error) {
    return (
      <div className="rounded-2xl border-2 border-rose-400 bg-rose-50 p-4 text-xs font-bold text-rose-900">
        {error}
      </div>
    );
  }
  if (!controllerRef.current || !snapshot) {
    return (
      <div className="rounded-2xl border-2 border-[#3A2E2B]/20 bg-[#FAF6EE] p-4 text-xs font-bold text-[#6B5A4E]">
        Cargando papelera real del propietario...
      </div>
    );
  }

  return (
    <GymTrashCenter
      controller={controllerRef.current}
      snapshot={snapshot}
      onSnapshot={setSnapshot}
    />
  );
}
