"use client";

/**
 * Conector real de Papelera Global para DeviceHubModal.
 * Reutiliza `GymTrashCenter` + `UniversalDomainSyncController` para mostrar y restaurar
 * bajas lógicas reales de Gimnasio, Proyectos, Tareas y Biblioteca (cero datos ficticios).
 */
import React, { useEffect, useRef, useState } from "react";
import { GymTrashCenter } from "@/components/sanctuary/gym-trash-center";
import { safeLocalStorage } from "@/lib/storage-safe";
import {
  createBrowserGymSyncController,
  type GymSyncController,
  type GymSyncSnapshot,
} from "@/lib/sync/adapters/gym-pilot";
import {
  createBrowserDomainController,
  type DomainSyncedEntity,
  type UniversalDomainSyncController,
} from "@/lib/sync/adapters/universal-domain-controller";
import type { ReleaseBDomain } from "@/lib/sync/server/universal-sync-server";

const BLOCK1_LABELS: Record<ReleaseBDomain, string> = {
  work_projects: "Proyecto",
  work_tasks: "Tarea",
  reading_books: "Libro",
  journal_notes: "Diario/Nota",
  calendar_events: "Evento",
  habit_definitions: "Hábito",
  habit_completions: "Registro Hábito",
  cinema_entries: "Cine",
  wishlist_items: "Wishlist",
  ink_notebooks: "Cuaderno Ink",
  ink_pages: "Página Ink",
  rubik_solves: "Solve Rubik",
  learning_resources: "Recurso Estudio",
  knitting_projects: "Proyecto Filet / Tejido",
};

const UNIVERSAL_TRASH_DOMAINS: ReleaseBDomain[] = [
  "work_projects",
  "work_tasks",
  "reading_books",
  "journal_notes",
  "calendar_events",
  "habit_definitions",
  "habit_completions",
  "cinema_entries",
  "wishlist_items",
  "ink_notebooks",
  "ink_pages",
  "rubik_solves",
  "learning_resources",
  "knitting_projects",
];

export function DeviceHubTrashPanel({ ownerId }: { ownerId?: string }) {
  const controllerRef = useRef<GymSyncController | null>(null);
  const block1Refs = useRef<Partial<Record<ReleaseBDomain, UniversalDomainSyncController>>>({});
  const [snapshot, setSnapshot] = useState<GymSyncSnapshot | null>(null);
  const [block1Trash, setBlock1Trash] = useState<DomainSyncedEntity[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refreshBlock1Trash = () => {
    const items: DomainSyncedEntity[] = [];
    for (const domain of UNIVERSAL_TRASH_DOMAINS) {
      const ctrl = block1Refs.current[domain];
      if (ctrl) items.push(...ctrl.listTrash());
    }
    setBlock1Trash(items);
  };

  useEffect(() => {
    if (!ownerId) return;
    let cancelled = false;
    (async () => {
      try {
        const [ctrl, ...domainCtrls] = await Promise.all([
          createBrowserGymSyncController(ownerId, safeLocalStorage),
          ...UNIVERSAL_TRASH_DOMAINS.map((d) => createBrowserDomainController(ownerId, d, safeLocalStorage)),
        ]);
        if (cancelled) return;
        controllerRef.current = ctrl;
        const map: Partial<Record<ReleaseBDomain, UniversalDomainSyncController>> = {};
        UNIVERSAL_TRASH_DOMAINS.forEach((d, idx) => {
          map[d] = domainCtrls[idx];
        });
        block1Refs.current = map;
        const [snap] = await Promise.all([
          ctrl.hydrateFromCloud(),
          ...domainCtrls.map((c) => c.pullFromCloud()),
        ]);
        if (!cancelled) {
          setSnapshot(snap);
          refreshBlock1Trash();
        }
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

  async function handleRestoreBlock1(item: DomainSyncedEntity) {
    const ctrl = block1Refs.current[item.domain];
    if (!ctrl) return;
    await ctrl.restore(item.clientId);
    refreshBlock1Trash();
  }

  async function handlePurgeKnitting(item: DomainSyncedEntity) {
    if (item.domain !== "knitting_projects") return;
    const ctrl = block1Refs.current.knitting_projects;
    if (!ctrl) return;
    const title = String(item.payload.name ?? item.clientId);
    const confirmed =
      typeof window !== "undefined"
        ? window.prompt(
            `Purgar definitivamente "${title}"? Esta acción es irreversible. Los recibos históricos (GP/XP) y patrones de biblioteca se conservan intactos. Escribe PURGAR para confirmar:`
          )
        : "PURGAR";
    if (confirmed !== "PURGAR") return;
    await ctrl.purge(item.clientId);
    refreshBlock1Trash();
  }

  return (
    <div className="space-y-4">
      <GymTrashCenter
        controller={controllerRef.current}
        snapshot={snapshot}
        onSnapshot={setSnapshot}
      />
      <section
        className="rounded-2xl border-2 border-[#3A2E2B]/30 bg-[#FAF6EE] p-4 text-xs space-y-2"
        data-testid="global-trash-block1"
      >
        <h5 className="font-black text-[#3A2E2B]">
          Papelera Universal — Proyectos, Filet, Tareas y Dominios ({block1Trash.length})
        </h5>
        {block1Trash.length === 0 ? (
          <p className="text-[#6B5A4E]">Sin bajas lógicas pendientes en Papelera Universal.</p>
        ) : (
          <ul className="space-y-1.5">
            {block1Trash.map((item) => {
              const title = String(item.payload.name ?? item.payload.title ?? item.clientId);
              return (
                <li
                  key={`${item.domain}::${item.clientId}`}
                  data-trash-item={`${item.domain}::${item.clientId}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[#3A2E2B]/20 bg-white px-3 py-1.5"
                >
                  <span>
                    <strong>[{BLOCK1_LABELS[item.domain]}]</strong> {title}{" "}
                    <span className="text-[10px] text-[#795548]">(v{item.version})</span>
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      className="underline font-bold text-[#1B5E20]"
                      onClick={() => void handleRestoreBlock1(item)}
                    >
                      Restaurar
                    </button>
                    {item.domain === "knitting_projects" && (
                      <button
                        type="button"
                        className="underline font-bold text-rose-700"
                        onClick={() => void handlePurgeKnitting(item)}
                      >
                        Purgar definitivamente
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
