/**
 * OAKHAVEN — UNIVERSAL ENTITY LIFECYCLE & TOMBSTONE POLICY
 * =========================================================
 * Reutiliza el contrato de sobres (`SyncRecordEnvelope`) y el Sync Core sin crear
 * un segundo motor de sincronización.
 *
 * Garantías:
 *  - Transiciones explícitas y versionadas: CREATE, UPDATE, ARCHIVE, UNARCHIVE, DELETE, RESTORE, PURGE.
 *  - Aislamiento por propietario en toda transición.
 *  - Tombstones (`deletedAt` / `purgedAt`) impiden que dispositivos offline antiguos o
 *    importaciones del Data Recovery Center resuciten registros eliminados intencionalmente.
 *  - `keep_both` y `duplicate` solo en entidades donde duplicar es semánticamente válido;
 *    prohibido en finanzas, recompensas y operaciones de eliminación.
 *  - Sin caducidad automática en papelera; prohibido vaciado autónomo por agentes IA.
 */
import { computePayloadHash, type SyncRecordEnvelope } from "../universal-sync-engine.ts";

export type EntityLifecycleAction =
  | "CREATE"
  | "UPDATE"
  | "ARCHIVE"
  | "UNARCHIVE"
  | "DELETE"
  | "RESTORE"
  | "PURGE";

export type EntityLifecycleState = "ACTIVE" | "ARCHIVED" | "DELETED" | "PURGED";

export type LifecycleEntityKind =
  | "gym_sets"
  | "work_projects"
  | "work_tasks"
  | "reading_books"
  | "cinema_entries"
  | "wishlist_items"
  | "filet_projects"
  | "journal_notes"
  | "calendar_habits"
  | "ink_notebooks"
  | "rubik_cubes"
  | "building_resources"
  | "financial_transactions"
  | "reward_ledgers";

export interface EntityLifecyclePolicy {
  kind: LifecycleEntityKind;
  label: string;
  allowEdit: boolean;
  allowArchive: boolean;
  allowDelete: boolean;
  allowRestore: boolean;
  allowPurge: boolean;
  allowDuplicate: boolean;
  allowKeepBoth: boolean;
  /** Siempre null: jamás caducidad automática de papelera. */
  autoExpireDays: null;
  /** Siempre false: los agentes IA jamás pueden vaciar papelera o purgar. */
  allowAutonomousAiPurge: false;
}

export const ENTITY_LIFECYCLE_POLICIES: Record<LifecycleEntityKind, EntityLifecyclePolicy> = {
  gym_sets: { kind: "gym_sets", label: "Gimnasio (Series)", allowEdit: true, allowArchive: false, allowDelete: true, allowRestore: true, allowPurge: true, allowDuplicate: true, allowKeepBoth: true, autoExpireDays: null, allowAutonomousAiPurge: false },
  work_projects: { kind: "work_projects", label: "Proyectos", allowEdit: true, allowArchive: true, allowDelete: true, allowRestore: true, allowPurge: true, allowDuplicate: true, allowKeepBoth: false, autoExpireDays: null, allowAutonomousAiPurge: false },
  work_tasks: { kind: "work_tasks", label: "Tareas", allowEdit: true, allowArchive: true, allowDelete: true, allowRestore: true, allowPurge: true, allowDuplicate: true, allowKeepBoth: true, autoExpireDays: null, allowAutonomousAiPurge: false },
  reading_books: { kind: "reading_books", label: "Biblioteca (Libros)", allowEdit: true, allowArchive: true, allowDelete: true, allowRestore: true, allowPurge: true, allowDuplicate: false, allowKeepBoth: false, autoExpireDays: null, allowAutonomousAiPurge: false },
  cinema_entries: { kind: "cinema_entries", label: "Cine y Series", allowEdit: true, allowArchive: true, allowDelete: true, allowRestore: true, allowPurge: true, allowDuplicate: false, allowKeepBoth: false, autoExpireDays: null, allowAutonomousAiPurge: false },
  wishlist_items: { kind: "wishlist_items", label: "Wishlist", allowEdit: true, allowArchive: true, allowDelete: true, allowRestore: true, allowPurge: true, allowDuplicate: false, allowKeepBoth: false, autoExpireDays: null, allowAutonomousAiPurge: false },
  filet_projects: { kind: "filet_projects", label: "Filet Crochet & Atelier", allowEdit: true, allowArchive: true, allowDelete: true, allowRestore: true, allowPurge: true, allowDuplicate: true, allowKeepBoth: false, autoExpireDays: null, allowAutonomousAiPurge: false },
  journal_notes: { kind: "journal_notes", label: "Diario y Notas", allowEdit: true, allowArchive: true, allowDelete: true, allowRestore: true, allowPurge: true, allowDuplicate: true, allowKeepBoth: true, autoExpireDays: null, allowAutonomousAiPurge: false },
  calendar_habits: { kind: "calendar_habits", label: "Calendario y Hábitos", allowEdit: true, allowArchive: true, allowDelete: true, allowRestore: true, allowPurge: true, allowDuplicate: false, allowKeepBoth: false, autoExpireDays: null, allowAutonomousAiPurge: false },
  ink_notebooks: { kind: "ink_notebooks", label: "OakHaven Ink", allowEdit: true, allowArchive: true, allowDelete: true, allowRestore: true, allowPurge: true, allowDuplicate: true, allowKeepBoth: true, autoExpireDays: null, allowAutonomousAiPurge: false },
  rubik_cubes: { kind: "rubik_cubes", label: "Rubik", allowEdit: true, allowArchive: true, allowDelete: true, allowRestore: true, allowPurge: true, allowDuplicate: false, allowKeepBoth: false, autoExpireDays: null, allowAutonomousAiPurge: false },
  building_resources: { kind: "building_resources", label: "Recursos Educativos", allowEdit: true, allowArchive: true, allowDelete: true, allowRestore: true, allowPurge: true, allowDuplicate: false, allowKeepBoth: false, autoExpireDays: null, allowAutonomousAiPurge: false },
  // Finanzas y recompensas: estrictamente protegidas (sin duplicación automática ni purga destructiva)
  financial_transactions: { kind: "financial_transactions", label: "Finanzas (Inmutable)", allowEdit: false, allowArchive: false, allowDelete: false, allowRestore: false, allowPurge: false, allowDuplicate: false, allowKeepBoth: false, autoExpireDays: null, allowAutonomousAiPurge: false },
  reward_ledgers: { kind: "reward_ledgers", label: "Recompensas XP/GP (Inmutable)", allowEdit: false, allowArchive: false, allowDelete: false, allowRestore: false, allowPurge: false, allowDuplicate: false, allowKeepBoth: false, autoExpireDays: null, allowAutonomousAiPurge: false },
};

export interface LifecycleRecord<T extends Record<string, unknown> = Record<string, unknown>> {
  clientId: string;
  ownerId: string;
  kind: LifecycleEntityKind;
  title: string;
  version: number;
  state: EntityLifecycleState;
  lastAction: EntityLifecycleAction;
  updatedAt: string;
  archivedAt: string | null;
  deletedAt: string | null;
  purgedAt: string | null;
  dependencies?: string[];
  payload: T;
}

export class LifecycleError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "LifecycleError";
    this.code = code;
  }
}

export interface LifecycleTransitionInput<T extends Record<string, unknown> = Record<string, unknown>> {
  record: LifecycleRecord<T>;
  action: EntityLifecycleAction;
  actorOwnerId: string;
  actorType?: "human" | "ai";
  nowIso?: string;
  patchPayload?: Partial<T>;
  patchTitle?: string;
  /** Requerido para PURGE: debe coincidir exactamente con record.clientId. */
  purgeConfirmationId?: string;
  /** Dependencias activas que impiden purga ciega en cascada. */
  activeDependencies?: string[];
}

export function applyLifecycleAction<T extends Record<string, unknown>>(
  input: LifecycleTransitionInput<T>
): LifecycleRecord<T> {
  const { record, action, actorOwnerId } = input;
  const actorType = input.actorType ?? "human";
  const nowIso = input.nowIso ?? new Date().toISOString();
  const policy = ENTITY_LIFECYCLE_POLICIES[record.kind];

  if (!actorOwnerId || actorOwnerId !== record.ownerId) {
    throw new LifecycleError("OWNER_MISMATCH", "Aislamiento violado: la entidad pertenece a otra cuenta.");
  }
  if (record.state === "PURGED" && action !== "PURGE") {
    throw new LifecycleError("ALREADY_PURGED", "Una entidad eliminada definitivamente (tombstone PURGED) no puede modificarse ni resucitarse.");
  }
  if (action === "PURGE" && actorType === "ai") {
    throw new LifecycleError("AI_PURGE_FORBIDDEN", "Los agentes IA no pueden vaciar la papelera ni ejecutar eliminaciones definitivas.");
  }

  const nextVersion = action === "CREATE" ? Math.max(1, record.version) : record.version + 1;

  switch (action) {
    case "CREATE":
      return {
        ...record,
        version: 1,
        state: "ACTIVE",
        lastAction: "CREATE",
        updatedAt: nowIso,
        archivedAt: null,
        deletedAt: null,
        purgedAt: null,
      };

    case "UPDATE":
      if (!policy.allowEdit) throw new LifecycleError("ACTION_FORBIDDEN", `Edición no permitida para ${policy.label}.`);
      if (record.state === "DELETED") throw new LifecycleError("INVALID_STATE", "Restaura la entidad antes de editarla.");
      return {
        ...record,
        title: input.patchTitle ?? record.title,
        payload: { ...record.payload, ...(input.patchPayload ?? {}) },
        version: nextVersion,
        lastAction: "UPDATE",
        updatedAt: nowIso,
      };

    case "ARCHIVE":
      if (!policy.allowArchive) throw new LifecycleError("ACTION_FORBIDDEN", `Archivado no permitido para ${policy.label}.`);
      if (record.state !== "ACTIVE") throw new LifecycleError("INVALID_STATE", "Solo se pueden archivar entidades activas.");
      return {
        ...record,
        version: nextVersion,
        state: "ARCHIVED",
        lastAction: "ARCHIVE",
        archivedAt: nowIso,
        updatedAt: nowIso,
      };

    case "UNARCHIVE":
      if (!policy.allowArchive) throw new LifecycleError("ACTION_FORBIDDEN", `Desarchivado no permitido para ${policy.label}.`);
      if (record.state !== "ARCHIVED") throw new LifecycleError("INVALID_STATE", "La entidad no está archivada.");
      return {
        ...record,
        version: nextVersion,
        state: "ACTIVE",
        lastAction: "UNARCHIVE",
        archivedAt: null,
        updatedAt: nowIso,
      };

    case "DELETE":
      if (!policy.allowDelete) throw new LifecycleError("ACTION_FORBIDDEN", `Eliminación no permitida para ${policy.label}.`);
      return {
        ...record,
        version: nextVersion,
        state: "DELETED",
        lastAction: "DELETE",
        deletedAt: nowIso,
        updatedAt: nowIso,
      };

    case "RESTORE":
      if (!policy.allowRestore) throw new LifecycleError("ACTION_FORBIDDEN", `Restauración no permitida para ${policy.label}.`);
      if (record.state !== "DELETED") throw new LifecycleError("INVALID_STATE", "Solo se pueden restaurar entidades en papelera.");
      return {
        ...record,
        version: nextVersion,
        state: record.archivedAt ? "ARCHIVED" : "ACTIVE",
        lastAction: "RESTORE",
        deletedAt: null,
        updatedAt: nowIso,
      };

    case "PURGE":
      if (!policy.allowPurge) throw new LifecycleError("ACTION_FORBIDDEN", `Eliminación definitiva prohibida para ${policy.label}.`);
      if (record.state !== "DELETED") {
        throw new LifecycleError("MUST_BE_DELETED_FIRST", "La entidad debe pasar primero por la papelera antes de eliminarse definitivamente.");
      }
      if (input.purgeConfirmationId !== record.clientId) {
        throw new LifecycleError("CONFIRMATION_REQUIRED", "Se requiere confirmación explícita coincidente con el identificador de la entidad.");
      }
      if (input.activeDependencies && input.activeDependencies.length > 0) {
        throw new LifecycleError(
          "HAS_DEPENDENCIES",
          `Existen dependencias activas (${input.activeDependencies.join(", ")}); resuélvelas antes de eliminar definitivamente.`
        );
      }
      return {
        ...record,
        version: nextVersion,
        state: "PURGED",
        lastAction: "PURGE",
        purgedAt: nowIso,
        updatedAt: nowIso,
        payload: {} as T, // cuerpo redactado; el tombstone versionado permanece para impedir resurrección
      };
  }
}

export type LifecycleConflictKind =
  | "EDIT_VS_DELETE"
  | "RESTORE_VS_EDIT"
  | "RESTORE_VS_DELETE"
  | "EDIT_VS_EDIT";

export type LifecycleResolutionOption = "keep_local" | "keep_remote" | "keep_both" | "keep_deleted" | "restore_with_edit";

export interface LifecycleReconciliationOutcome<T extends Record<string, unknown>> {
  converged: boolean;
  winner?: LifecycleRecord<T>;
  conflict?: {
    kind: LifecycleConflictKind;
    reason: string;
    local: LifecycleRecord<T>;
    remote: LifecycleRecord<T>;
    allowedOptions: LifecycleResolutionOption[];
  };
}

/**
 * Reconcilia dos estados de ciclo de vida del mismo (ownerId, kind, clientId).
 * Garantiza que tombstones (DELETED/PURGED) nunca se revierten por datos antiguos.
 */
export function reconcileLifecycleRecords<T extends Record<string, unknown>>(
  local: LifecycleRecord<T>,
  remote: LifecycleRecord<T>
): LifecycleReconciliationOutcome<T> {
  if (local.ownerId !== remote.ownerId || local.clientId !== remote.clientId || local.kind !== remote.kind) {
    throw new LifecycleError("IDENTITY_MISMATCH", "No se pueden reconciliar registros de identidad distinta.");
  }

  const policy = ENTITY_LIFECYCLE_POLICIES[local.kind];

  // PURGED siempre vence de forma irreversible (tombstone definitivo impide resurrección)
  if (local.state === "PURGED" || remote.state === "PURGED") {
    const purged = local.state === "PURGED" ? local : remote;
    return {
      converged: true,
      winner: { ...purged, version: Math.max(local.version, remote.version) },
    };
  }

  // Eliminación contra eliminación: converge idempotentemente sin conflicto
  if (local.state === "DELETED" && remote.state === "DELETED") {
    return {
      converged: true,
      winner: remote.version >= local.version ? remote : local,
    };
  }

  // Dispositivo desconectado con versión antigua contra tombstone más reciente (no resucitar)
  if (remote.state === "DELETED" && local.version < remote.version && local.lastAction !== "UPDATE" && local.lastAction !== "RESTORE") {
    return { converged: true, winner: remote };
  }
  if (local.state === "DELETED" && remote.version < local.version && remote.lastAction !== "UPDATE" && remote.lastAction !== "RESTORE") {
    return { converged: true, winner: local };
  }

  // Restauración contra eliminación
  if (
    (local.lastAction === "RESTORE" && remote.state === "DELETED") ||
    (remote.lastAction === "RESTORE" && local.state === "DELETED")
  ) {
    return {
      converged: false,
      conflict: {
        kind: "RESTORE_VS_DELETE",
        reason: "Un dispositivo restauró la entidad mientras otro la eliminó.",
        local,
        remote,
        allowedOptions: ["keep_local", "keep_remote"],
      },
    };
  }

  // Edición contra eliminación (sin pérdida silenciosa y sin resurrección silenciosa)
  if (
    (local.state === "DELETED" && remote.state !== "DELETED") ||
    (remote.state === "DELETED" && local.state !== "DELETED")
  ) {
    const allowed: LifecycleResolutionOption[] = ["keep_deleted", "restore_with_edit"];
    if (policy.allowKeepBoth) allowed.push("keep_both");
    return {
      converged: false,
      conflict: {
        kind: "EDIT_VS_DELETE",
        reason: "Un dispositivo editó la entidad mientras otro la envió a la papelera.",
        local,
        remote,
        allowedOptions: allowed,
      },
    };
  }

  // Restauración contra edición
  if (
    (local.lastAction === "RESTORE" && remote.lastAction === "UPDATE") ||
    (remote.lastAction === "RESTORE" && local.lastAction === "UPDATE")
  ) {
    if (computePayloadHash(local.payload) === computePayloadHash(remote.payload) && local.state === remote.state) {
      return { converged: true, winner: remote.version >= local.version ? remote : local };
    }
    const allowed: LifecycleResolutionOption[] = ["keep_local", "keep_remote"];
    if (policy.allowKeepBoth) allowed.push("keep_both");
    return {
      converged: false,
      conflict: {
        kind: "RESTORE_VS_EDIT",
        reason: "Conflicto entre restauración y edición concurrente.",
        local,
        remote,
        allowedOptions: allowed,
      },
    };
  }

  // Contenido y estado idénticos: convergencia limpia
  if (local.state === remote.state && computePayloadHash(local.payload) === computePayloadHash(remote.payload)) {
    return { converged: true, winner: remote.version >= local.version ? remote : local };
  }

  const allowed: LifecycleResolutionOption[] = ["keep_local", "keep_remote"];
  if (policy.allowKeepBoth) allowed.push("keep_both");
  return {
    converged: false,
    conflict: {
      kind: "EDIT_VS_EDIT",
      reason: `Edición concurrente detectada (v${local.version} vs v${remote.version}).`,
      local,
      remote,
      allowedOptions: allowed,
    },
  };
}

/**
 * Guardia para Data Recovery Center: jamás restaura automáticamente registros
 * que ya poseen un tombstone DELETED o PURGED en el estado actual.
 */
export function guardBackupImportAgainstTombstones<T extends { clientId: string }>(
  backupItems: T[],
  tombstones: Pick<LifecycleRecord, "clientId" | "state" | "deletedAt" | "purgedAt">[]
): { eligible: T[]; blockedByTombstone: Array<{ item: T; state: "DELETED" | "PURGED" }> } {
  const tombMap = new Map<string, "DELETED" | "PURGED">();
  for (const t of tombstones) {
    if (t.state === "DELETED" || t.state === "PURGED") {
      tombMap.set(t.clientId, t.state);
    }
  }
  const eligible: T[] = [];
  const blockedByTombstone: Array<{ item: T; state: "DELETED" | "PURGED" }> = [];
  for (const item of backupItems) {
    const st = tombMap.get(item.clientId);
    if (st) blockedByTombstone.push({ item, state: st });
    else eligible.push(item);
  }
  return { eligible, blockedByTombstone };
}

/** Convierte un LifecycleRecord en SyncRecordEnvelope compatible con Sync Core. */
export function lifecycleRecordToEnvelope<T extends Record<string, unknown>>(
  rec: LifecycleRecord<T>,
  domain: SyncRecordEnvelope["domain"]
): SyncRecordEnvelope<T> {
  return {
    clientId: rec.clientId,
    ownerId: rec.ownerId,
    domain,
    version: rec.version,
    updatedAt: rec.updatedAt,
    deletedAt: rec.deletedAt ?? rec.purgedAt,
    isDemo: false,
    dataOrigin: "real_local",
    payload: rec.payload,
  };
}
