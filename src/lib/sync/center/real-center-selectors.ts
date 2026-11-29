/**
 * SELECTORES REALES PARA TRASH CENTER Y SYNC CENTER
 * =================================================
 * Cero datos ficticios. Distingue explícitamente módulos con persistencia remota
 * comprobada frente a módulos locales y pendientes de integración (jamás muestra
 * indicadores verdes para módulos sin persistencia remota real).
 */
import type { SyncStatusSummary } from "../core/types.ts";
import {
  ENTITY_LIFECYCLE_POLICIES,
  type LifecycleEntityKind,
  type LifecycleRecord,
} from "../lifecycle/entity-lifecycle.ts";

export type ModuleIntegrationStage =
  | "REMOTE_CONFIRMED"
  | "PILOT_PENDING_QA"
  | "LOCAL_ONLY"
  | "PENDING_INTEGRATION";

export interface SyncCenterModuleRow {
  kind: LifecycleEntityKind;
  label: string;
  stage: ModuleIntegrationStage;
  /** True SOLO si tiene persistencia remota confirmada y cero pendientes/conflictos/errores. */
  showGreenSynced: boolean;
  pending: number;
  conflicts: number;
  failed: number;
  note: string;
}

export interface TrashCenterRow {
  clientId: string;
  kind: LifecycleEntityKind;
  entityTypeLabel: string;
  title: string;
  deletedAt: string | null;
  version: number;
  dependencies: string[];
  syncState: "PENDIENTE" | "SINCRONIZADO" | "CONFLICTO" | "ERROR";
}

export function buildSyncCenterModuleRows(params: {
  summary: SyncStatusSummary;
  remoteConfirmedDomains: ReadonlySet<string>;
  pilotQaCertified: boolean;
}): SyncCenterModuleRow[] {
  const { summary, remoteConfirmedDomains, pilotQaCertified } = params;
  const domainStats = (d: string) => summary.byDomain[d] ?? { pending: 0, conflicts: 0, failed: 0 };

  const gym = domainStats("gym_sets");
  const gymConfirmed = pilotQaCertified && remoteConfirmedDomains.has("gym_sets") && gym.pending === 0 && gym.conflicts === 0 && gym.failed === 0;

  return [
    {
      kind: "gym_sets",
      label: ENTITY_LIFECYCLE_POLICIES.gym_sets.label,
      stage: pilotQaCertified ? "REMOTE_CONFIRMED" : "PILOT_PENDING_QA",
      showGreenSynced: gymConfirmed,
      ...gym,
      note: pilotQaCertified ? "Piloto certificado en nube." : "Piloto implementado; pendiente certificación QA remota.",
    },
    {
      kind: "work_projects",
      label: "Proyectos y Tareas",
      stage: "PENDING_INTEGRATION",
      showGreenSynced: false,
      ...domainStats("work_projects"),
      note: "Adaptador preparado; espera certificación de Gimnasio.",
    },
    {
      kind: "reading_books",
      label: ENTITY_LIFECYCLE_POLICIES.reading_books.label,
      stage: "PENDING_INTEGRATION",
      showGreenSynced: false,
      pending: 0, conflicts: 0, failed: 0,
      note: "Adaptador preparado; espera certificación de Gimnasio.",
    },
    {
      kind: "filet_projects",
      label: ENTITY_LIFECYCLE_POLICIES.filet_projects.label,
      stage: remoteConfirmedDomains.has("filet_projects") ? "REMOTE_CONFIRMED" : "PILOT_PENDING_QA",
      showGreenSynced: remoteConfirmedDomains.has("filet_projects"),
      pending: 0, conflicts: 0, failed: 0,
      note: "Usa /api/filet/workspace y /api/filet/progress; pendiente E2E QA.",
    },
    {
      kind: "journal_notes",
      label: ENTITY_LIFECYCLE_POLICIES.journal_notes.label,
      stage: "LOCAL_ONLY",
      showGreenSynced: false,
      pending: 0, conflicts: 0, failed: 0,
      note: "Almacenamiento local; respaldable vía Exportador Solo Lectura.",
    },
    {
      kind: "ink_notebooks",
      label: ENTITY_LIFECYCLE_POLICIES.ink_notebooks.label,
      stage: "LOCAL_ONLY",
      showGreenSynced: false,
      pending: 0, conflicts: 0, failed: 0,
      note: "Almacenamiento local; respaldable vía Exportador Solo Lectura.",
    },
  ];
}

export function buildTrashCenterRows(
  records: LifecycleRecord[],
  pendingClientIds: ReadonlySet<string>,
  conflictClientIds: ReadonlySet<string>,
  failedClientIds: ReadonlySet<string>
): TrashCenterRow[] {
  return records
    .filter((r) => r.state === "DELETED")
    .map((r) => ({
      clientId: r.clientId,
      kind: r.kind,
      entityTypeLabel: ENTITY_LIFECYCLE_POLICIES[r.kind].label,
      title: r.title,
      deletedAt: r.deletedAt,
      version: r.version,
      dependencies: r.dependencies ?? [],
      syncState: conflictClientIds.has(r.clientId)
        ? "CONFLICTO"
        : failedClientIds.has(r.clientId)
        ? "ERROR"
        : pendingClientIds.has(r.clientId)
        ? "PENDIENTE"
        : "SINCRONIZADO",
    }));
}
