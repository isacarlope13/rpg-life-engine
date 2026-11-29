/**
 * PILOTO DE PERSISTENCIA CLOUD — GIMNASIO (`gym_workout_sets`)
 * ============================================================
 * Depende de `feat/cloud-sync-core` (`DurableSyncQueue`, `SyncOpStore`, `applyGymSyncRecords`).
 *
 * Principios estrictos:
 * 1. Reutiliza `GET/POST /api/sync?domain=gym_sets` y la tabla `gym_workout_sets`.
 * 2. Jamás modifica ni elimina `oakhaven_gym_sets_v1` (solo lectura diagnóstica compatible
 *    con el Data Recovery Center).
 * 3. Jamás muestra "Guardado en la nube" sin confirmación efectiva del servidor.
 * 4. Bajas lógicas (`deletedAt`) versionadas; cero DELETE físicos.
 * 5. Cero modificaciones a XP, GP ni recompensas.
 */
import type { GymSetRecord } from "../../sanctuary/gym-engine.ts";
import { OFFLINE_OWNER_HEADER } from "../../offline-owner.ts";
import { isDemoSyncRecord, type SyncRecordEnvelope } from "../universal-sync-engine.ts";
import { DurableSyncQueue, SyncCoreError, type ConflictStrategy } from "../core/sync-queue.ts";
import { createBestSyncStore, isQuotaError, migrateLegacyQueue, type SyncOpStore } from "../core/storage.ts";
import { createBestLockProvider, type SyncLockProvider } from "../core/locks.ts";
import {
  TransportError,
  type SyncStatusSummary,
  type EntityAdapter,
  type KeyValueStore,
  type SyncOperation,
  type SyncTransport,
} from "../core/types.ts";

export const GYM_LEGACY_STORAGE_KEY = "oakhaven_gym_sets_v1";

export function getGymCacheStorageKey(ownerId: string): string {
  return `oakhaven_gym_cloud_cache_v1_${encodeURIComponent(ownerId)}`;
}

export type GymVisibleSyncState =
  | "PENDING"
  | "SYNCING"
  | "SAVED_CLOUD"
  | "OFFLINE"
  | "ERROR"
  | "CONFLICT";

export const GYM_SYNC_STATE_LABELS: Record<GymVisibleSyncState, string> = {
  PENDING: "Pendiente de sincronización",
  SYNCING: "Sincronizando",
  SAVED_CLOUD: "Guardado en la nube",
  OFFLINE: "Sin conexión",
  ERROR: "Error de sincronización",
  CONFLICT: "Conflicto pendiente",
};

export interface GymConflictView {
  clientId: string;
  reason: string;
  local: GymSetRecord;
  remote?: GymSetRecord;
  localVersion: number;
  remoteVersion?: number;
}

export interface GymSyncSnapshot {
  isOnline?: boolean;
  queueSummary?: SyncStatusSummary;
  deletedSets?: SyncRecordEnvelope[];
  state: GymVisibleSyncState;
  label: string;
  sets: GymSetRecord[];
  pendingCount: number;
  conflictCount: number;
  failedCount: number;
  conflicts: GymConflictView[];
  lastSyncedAt: string | null;
  lastError: string | null;
  migrationPending: boolean;
  legacyRealCount: number;
  serverConfirmed: boolean;
}

export interface GymHttpFetch {
  (input: string, init?: RequestInit): Promise<{
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
  }>;
}

export const GYM_SETS_ADAPTER: EntityAdapter = {
  domain: "gym_sets",
  maxBatch: 50,
  serverConfirmsReplays: true,
  validate(record: SyncRecordEnvelope): string | null {
    const p = record.payload;
    if (typeof p.exerciseName !== "string" || p.exerciseName.trim().length === 0) {
      return "exerciseName requerido.";
    }
    if (typeof p.setNumber !== "number" || p.setNumber < 1 || p.setNumber > 100) {
      return "setNumber fuera de rango (1..100).";
    }
    if (typeof p.reps !== "number" || p.reps < 0 || p.reps > 1000) {
      return "reps fuera de rango (0..1000).";
    }
    if (typeof p.weightKg !== "number" || p.weightKg < 0 || p.weightKg > 1500) {
      return "weightKg fuera de rango (0..1500).";
    }
    if (typeof p.rpe !== "number" || p.rpe < 1 || p.rpe > 10) {
      return "rpe fuera de rango (1..10).";
    }
    return null;
  },
};

export function envelopeToGymSet(env: SyncRecordEnvelope): GymSetRecord {
  const p = env.payload;
  return {
    id: env.clientId,
    exerciseName: String(p.exerciseName || "Ejercicio"),
    setNumber: Number(p.setNumber) || 1,
    reps: Number(p.reps) || 0,
    weightKg: Number(p.weightKg) || 0,
    rpe: Number(p.rpe) || 7,
    completed: Boolean(p.completed),
    isDemo: false,
    dataOrigin: env.dataOrigin ?? "real_synced",
  };
}

export function gymSetToEnvelope(
  ownerId: string,
  set: GymSetRecord,
  version: number,
  updatedAt: string,
  deletedAt: string | null = null
): SyncRecordEnvelope {
  return {
    clientId: set.id,
    ownerId,
    domain: "gym_sets",
    version,
    updatedAt,
    deletedAt,
    isDemo: false,
    dataOrigin: "real_local",
    payload: {
      exerciseName: set.exerciseName,
      setNumber: set.setNumber,
      reps: set.reps,
      weightKg: set.weightKg,
      rpe: set.rpe,
      completed: set.completed,
    },
  };
}

/**
 * Inspección de solo lectura de `oakhaven_gym_sets_v1` (compatible con Data Recovery Center).
 * Nunca modifica, importa ni elimina los registros históricos.
 */
export function inspectLegacyGymSets(kv?: KeyValueStore): { total: number; realCount: number } {
  if (!kv) return { total: 0, realCount: 0 };
  const raw = kv.getItem(GYM_LEGACY_STORAGE_KEY);
  if (!raw) return { total: 0, realCount: 0 };
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { total: 0, realCount: 0 };
    const real = parsed.filter(
      (s) => s && typeof s === "object" && !isDemoSyncRecord({ clientId: String(s.id || ""), isDemo: s.isDemo, dataOrigin: s.dataOrigin })
    );
    return { total: parsed.length, realCount: real.length };
  } catch {
    return { total: 0, realCount: 0 };
  }
}

interface StoredGymRecord {
  envelope: SyncRecordEnvelope;
  /** Última versión confirmada por el servidor (undefined si aún nunca se confirmó). */
  serverVersion?: number;
}

export function createHttpGymTransport(ownerId: string, fetchFn: GymHttpFetch): SyncTransport {
  return async (domain, ops) => {
    let res: Awaited<ReturnType<GymHttpFetch>>;
    try {
      res = await fetchFn("/api/sync", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          [OFFLINE_OWNER_HEADER]: ownerId,
        },
        body: JSON.stringify({
          domain,
          records: ops.map((o) => ({ ...o.record, expectedVersion: o.expectedVersion })),
        }),
      });
    } catch (e) {
      throw new TransportError(e instanceof Error ? e.message : "Error de red al sincronizar.", true);
    }

    if (res.status === 401 || res.status === 403) {
      throw new TransportError("Sesión no autenticada o expirada (401/403).", false);
    }
    if (res.status === 409) {
      throw new TransportError("Conflicto de propietario de sesión (409).", false);
    }
    if (res.status === 400 || res.status === 413) {
      throw new TransportError(`Solicitud rechazada por el servidor (${res.status}).`, false);
    }
    if (!res.ok) {
      throw new TransportError(`Error temporal del servidor (${res.status}).`, true);
    }

    const data = (await res.json().catch(() => null)) as {
      success?: boolean;
      synced?: boolean;
      migrationPending?: boolean;
      syncDisabled?: boolean;
      appliedClientIds?: string[];
      conflicts?: Array<{ clientId: string; reason: string; remoteRecord?: SyncRecordEnvelope }>;
      notice?: string;
    } | null;

    if (!data || !data.success) {
      throw new TransportError("Respuesta inválida del servidor.", true);
    }
    if (data.migrationPending || data.syncDisabled) {
      throw new TransportError(data.notice || "Sincronización en nube no disponible todavía.", true);
    }
    if (!Array.isArray(data.appliedClientIds) && data.synced !== true && (!data.conflicts || data.conflicts.length === 0)) {
      throw new TransportError(data.notice || "Sin confirmación efectiva de escritura en la nube.", true);
    }

    return {
      applied: Array.isArray(data.appliedClientIds) ? data.appliedClientIds : [],
      conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
    };
  };
}

export interface GymSyncControllerOptions {
  ownerId: string;
  store: SyncOpStore;
  cacheKv?: KeyValueStore;
  legacyKv?: KeyValueStore;
  fetchFn: GymHttpFetch;
  locks?: SyncLockProvider;
  now?: () => number;
  random?: () => number;
  isOnline?: () => boolean;
}

export class GymSyncController {
  private ownerId: string;
  private queue: DurableSyncQueue;
  private cacheKv?: KeyValueStore;
  private legacyKv?: KeyValueStore;
  private fetchFn: GymHttpFetch;
  private transport: SyncTransport;
  private now: () => number;
  private isOnlineFn: () => boolean;

  private records = new Map<string, StoredGymRecord>();
  private serverConfirmed = false;
  private isSyncing = false;
  private migrationPending = false;
  private lastSyncedAt: string | null = null;
  private lastError: string | null = null;

  constructor(opts: GymSyncControllerOptions) {
    this.ownerId = opts.ownerId;
    this.cacheKv = opts.cacheKv;
    this.legacyKv = opts.legacyKv;
    this.fetchFn = opts.fetchFn;
    this.now = opts.now ?? (() => Date.now());
    this.isOnlineFn = opts.isOnline ?? (() => true);
    this.transport = createHttpGymTransport(opts.ownerId, opts.fetchFn);
    this.queue = new DurableSyncQueue({
      store: opts.store,
      ownerId: opts.ownerId,
      adapters: [GYM_SETS_ADAPTER],
      locks: opts.locks,
      now: this.now,
      random: opts.random,
    });
    this.loadCache();
  }

  private loadCache(): void {
    if (!this.cacheKv) return;
    const raw = this.cacheKv.getItem(getGymCacheStorageKey(this.ownerId));
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as StoredGymRecord[];
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (item?.envelope?.ownerId === this.ownerId && !isDemoSyncRecord(item.envelope)) {
          this.records.set(item.envelope.clientId, item);
        }
      }
    } catch {
      this.lastError = "Caché local de gimnasio ilegible; se recuperará desde la nube.";
    }
  }

  private saveCache(): void {
    if (!this.cacheKv) return;
    try {
      this.cacheKv.setItem(
        getGymCacheStorageKey(this.ownerId),
        JSON.stringify([...this.records.values()])
      );
    } catch (e) {
      if (isQuotaError(e)) {
        this.lastError = "Cuota de almacenamiento local excedida al guardar caché.";
        throw new SyncCoreError("QUOTA_EXCEEDED", "Cuota de almacenamiento local excedida.");
      }
      throw e;
    }
  }

  /** Reconstruye el estado combinando caché + operaciones pendientes de la cola durable. */
  private async applyPendingOpsToView(): Promise<SyncOperation[]> {
    const ops = (await this.queue.load()).filter((o) => o.domain === "gym_sets");
    for (const op of ops) {
      const prev = this.records.get(op.record.clientId);
      const serverVersion = op.expectedVersion ?? prev?.serverVersion;
      if (!prev || op.record.version >= prev.envelope.version) {
        this.records.set(op.record.clientId, { envelope: op.record, serverVersion });
      }
    }
    return ops;
  }

  /** Hidrata todas las páginas activas desde la nube (GET /api/sync?domain=gym_sets&cursor=...) sin sobrescribir pendientes locales. */
  async hydrateFromCloud(): Promise<GymSyncSnapshot> {
    await this.applyPendingOpsToView();
    if (!this.isOnlineFn()) return this.getSnapshot();

    this.isSyncing = true;
    try {
      const pendingIds = new Set((await this.queue.load()).map((o) => o.record.clientId));
      const allRemote: SyncRecordEnvelope[] = [];
      let cursor: string | null = null;
      let pages = 0;

      do {
        const endpoint = cursor
          ? `/api/sync?domain=gym_sets&cursor=${encodeURIComponent(cursor)}`
          : "/api/sync?domain=gym_sets";
        const res = await this.fetchFn(endpoint, {
          method: "GET",
          credentials: "include",
          headers: { [OFFLINE_OWNER_HEADER]: this.ownerId },
        });
        if (res.status === 401 || res.status === 403) {
          this.serverConfirmed = false;
          this.lastError = "Sesión no autenticada o expirada (401/403).";
          return this.getSnapshot();
        }
        if (!res.ok) {
          this.serverConfirmed = false;
          this.lastError = `Error al consultar la nube (${res.status}).`;
          return this.getSnapshot();
        }
        const data = (await res.json().catch(() => null)) as {
          success?: boolean;
          synced?: boolean;
          migrationPending?: boolean;
          records?: SyncRecordEnvelope[];
          nextCursor?: string | null;
          notice?: string;
        } | null;

        if (!data || !data.success) {
          this.serverConfirmed = false;
          this.lastError = "Respuesta inválida al consultar la nube.";
          return this.getSnapshot();
        }
        if (data.migrationPending || data.synced !== true) {
          this.migrationPending = Boolean(data.migrationPending);
          this.serverConfirmed = false;
          this.lastError = data.notice || null;
          return this.getSnapshot();
        }

        if (Array.isArray(data.records)) allRemote.push(...data.records);
        cursor = typeof data.nextCursor === "string" && data.nextCursor.length > 0 ? data.nextCursor : null;
        pages += 1;
      } while (cursor && pages < 50);

      this.migrationPending = false;
      this.serverConfirmed = true;
      this.lastSyncedAt = new Date(this.now()).toISOString();
      this.lastError = null;

      for (const remote of allRemote) {
        if (!remote || remote.ownerId !== this.ownerId || isDemoSyncRecord(remote)) continue;
        if (!pendingIds.has(remote.clientId)) {
          this.records.set(remote.clientId, {
            envelope: { ...remote, dataOrigin: "real_synced" },
            serverVersion: remote.version,
          });
        }
      }
      try { this.saveCache(); } catch { /* error ya registrado en lastError */ }
    } catch (e) {
      this.serverConfirmed = false;
      this.lastError = e instanceof Error ? e.message : "Error de red al hidratar.";
    } finally {
      this.isSyncing = false;
    }
    return this.getSnapshot();
  }

  async createSet(input: Omit<GymSetRecord, "id" | "isDemo" | "dataOrigin"> & { id?: string }): Promise<GymSyncSnapshot> {
    const id = input.id || `gym-${this.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const set: GymSetRecord = { ...input, id, isDemo: false, dataOrigin: "real_local" };
    const env = gymSetToEnvelope(this.ownerId, set, 1, new Date(this.now()).toISOString(), null);
    try {
      await this.queue.enqueue({ record: env, kind: "upsert" });
      this.records.set(id, { envelope: env, serverVersion: undefined });
      this.lastError = null;
      try { this.saveCache(); } catch { /* cuota en caché: cola durable sigue intacta */ }
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : "No se pudo guardar localmente.";
      throw e;
    }
    if (this.isOnlineFn()) return this.syncNow();
    return this.getSnapshot();
  }

  async updateSet(
    clientId: string,
    patch: Partial<Pick<GymSetRecord, "exerciseName" | "setNumber" | "reps" | "weightKg" | "rpe" | "completed">>
  ): Promise<GymSyncSnapshot> {
    await this.applyPendingOpsToView();
    const current = this.records.get(clientId);
    if (!current) throw new SyncCoreError("NOT_FOUND", `Serie no encontrada: ${clientId}`);
    if (current.envelope.deletedAt) throw new SyncCoreError("INVALID", "Restaura la serie antes de editarla.");
    const base = envelopeToGymSet(current.envelope);
    const updated: GymSetRecord = { ...base, ...patch, id: clientId, isDemo: false, dataOrigin: "real_local" };
    const nextVersion = current.envelope.version + 1;
    const env = gymSetToEnvelope(this.ownerId, updated, nextVersion, new Date(this.now()).toISOString(), null);
    try {
      await this.queue.enqueue({
        record: env,
        kind: "upsert",
        expectedVersion: current.serverVersion,
      });
      this.records.set(clientId, { envelope: env, serverVersion: current.serverVersion });
      this.lastError = null;
      try { this.saveCache(); } catch { /* cuota en caché */ }
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : "No se pudo actualizar localmente.";
      throw e;
    }
    if (this.isOnlineFn()) return this.syncNow();
    return this.getSnapshot();
  }

  /** Eliminación controlada (tombstone `deletedAt`). Jamás ejecuta DELETE físico. */
  async deleteSet(clientId: string): Promise<GymSyncSnapshot> {
    await this.applyPendingOpsToView();
    const current = this.records.get(clientId);
    if (!current) throw new SyncCoreError("NOT_FOUND", `Serie no encontrada: ${clientId}`);
    const base = envelopeToGymSet(current.envelope);
    const nowIso = new Date(this.now()).toISOString();
    const nextVersion = current.envelope.version + 1;
    const env = gymSetToEnvelope(this.ownerId, base, nextVersion, nowIso, nowIso);
    try {
      await this.queue.enqueue({
        record: env,
        kind: "delete",
        expectedVersion: current.serverVersion,
      });
      this.records.set(clientId, { envelope: env, serverVersion: current.serverVersion });
      this.lastError = null;
      try { this.saveCache(); } catch { /* cuota en caché */ }
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : "No se pudo archivar localmente.";
      throw e;
    }
    if (this.isOnlineFn()) return this.syncNow();
    return this.getSnapshot();
  }

  async loadTrashPage(options: { cursor?: string; query: string; sort: "newest" | "oldest"; signal?: AbortSignal }) {
    const params = new URLSearchParams({ domain: "gym_sets", view: "trash", q: options.query, sort: options.sort });
    if (options.cursor) params.set("cursor", options.cursor);
    const response = await this.fetchFn("/api/sync?" + params, {
      credentials: "include", signal: options.signal, headers: { [OFFLINE_OWNER_HEADER]: this.ownerId },
    });
    const page = await response.json() as { synced?: boolean; records?: SyncRecordEnvelope[]; nextCursor?: string | null };
    if (!response.ok || !page.synced || !Array.isArray(page.records)) {
      throw new Error("No se pudo consultar la papelera en la nube.");
    }
    const pending = new Set((await this.queue.load()).map((entry) => entry.record.clientId));
    const records = page.records.filter((record) => record.ownerId === this.ownerId &&
      record.deletedAt && !pending.has(record.clientId) && !isDemoSyncRecord(record));
    for (const record of records) this.records.set(record.clientId, { envelope: record, serverVersion: record.version });
    return { records, nextCursor: page.nextCursor ?? null };
  }

  async restoreSet(clientId: string): Promise<GymSyncSnapshot> {
    const ops = await this.applyPendingOpsToView();
    const current = this.records.get(clientId);
    if (!current?.envelope.deletedAt || !current.serverVersion ||
        ops.some((op) => op.record.clientId === clientId)) {
      throw new SyncCoreError("INVALID", "La restauracion requiere una baja confirmada y ninguna operacion pendiente.");
    }
    const record = {
      ...current.envelope,
      deletedAt: null,
      restore: true,
      version: current.envelope.version + 1,
      updatedAt: new Date(this.now()).toISOString(),
      dataOrigin: "real_local" as const,
    };
    await this.queue.enqueue({ record, expectedVersion: current.serverVersion });
    this.records.set(clientId, { envelope: record, serverVersion: current.serverVersion });
    if (this.isOnlineFn()) return this.syncNow();
    return this.getSnapshot();
  }

  async syncNow(): Promise<GymSyncSnapshot> {
    const online = this.isOnlineFn();
    if (!online) return this.getSnapshot();

    this.isSyncing = true;
    try {
      const beforeOps = (await this.queue.load()).filter((o) => o.domain === "gym_sets");
      const rep = await this.queue.flush(this.transport, { isOnline: true });
      const afterOps = (await this.queue.load()).filter((o) => o.domain === "gym_sets");
      const stillQueued = new Set(afterOps.map((o) => o.idempotencyKey));

      if (rep.applied > 0) {
        this.serverConfirmed = true;
        this.migrationPending = false;
        this.lastSyncedAt = new Date(this.now()).toISOString();
        this.lastError = null;
        for (const op of beforeOps) {
          if (!stillQueued.has(op.idempotencyKey)) {
            const cur = this.records.get(op.record.clientId);
            const confirmedVersion = op.expectedVersion ? op.expectedVersion + 1 : 1;
            const syncedVersion = confirmedVersion;
            if (cur) {
              this.records.set(op.record.clientId, {
                envelope: { ...cur.envelope, version: syncedVersion, dataOrigin: "real_synced" },
                serverVersion: syncedVersion,
              });
            }
          }
        }
        try { this.saveCache(); } catch { /* cuota */ }
      }

      const failedOp = afterOps.find((o) => o.state === "FAILED_PERMANENT" || o.state === "RETRY_WAIT");
      if (failedOp?.lastError) {
        this.lastError = failedOp.lastError;
        if (failedOp.lastError.toLowerCase().includes("migración")) {
          this.migrationPending = true;
        }
      }
    } finally {
      this.isSyncing = false;
    }
    return this.getSnapshot();
  }

  async resolveConflict(clientId: string, strategy: ConflictStrategy): Promise<GymSyncSnapshot> {
    const ops = await this.queue.load();
    const conflictOp = ops.find((o) => o.domain === "gym_sets" && o.record.clientId === clientId && o.state === "CONFLICT");
    const remote = conflictOp?.conflict?.remoteRecord;

    const created = await this.queue.resolveConflict("gym_sets", clientId, strategy);
    if (strategy === "keep_remote" && remote) {
      this.records.set(clientId, {
        envelope: { ...remote, dataOrigin: "real_synced" },
        serverVersion: remote.version,
      });
    } else if (strategy === "keep_local" && created[0]) {
      this.records.set(clientId, {
        envelope: created[0].record,
        serverVersion: created[0].expectedVersion,
      });
    } else if (strategy === "keep_both") {
      if (remote) {
        this.records.set(clientId, {
          envelope: { ...remote, dataOrigin: "real_synced" },
          serverVersion: remote.version,
        });
      }
      if (created[0]) {
        this.records.set(created[0].record.clientId, {
          envelope: created[0].record,
          serverVersion: undefined,
        });
      }
    }
    try { this.saveCache(); } catch { /* cuota */ }
    if (this.isOnlineFn() && created.length > 0) return this.syncNow();
    return this.getSnapshot();
  }

  async retryFailed(): Promise<GymSyncSnapshot> {
    await this.queue.retryFailed();
    this.lastError = null;
    if (this.isOnlineFn()) return this.syncNow();
    return this.getSnapshot();
  }

  async getSnapshot(): Promise<GymSyncSnapshot> {
    const ops = await this.applyPendingOpsToView();
    const online = this.isOnlineFn();
    const status = await this.queue.getStatus(online);

    const conflicts: GymConflictView[] = ops
      .filter((o) => o.state === "CONFLICT")
      .map((o) => ({
        clientId: o.record.clientId,
        reason: o.conflict?.reason || "Conflicto de versión detectado.",
        local: envelopeToGymSet(o.record),
        remote: o.conflict?.remoteRecord ? envelopeToGymSet(o.conflict.remoteRecord) : undefined,
        localVersion: o.record.version,
        remoteVersion: o.conflict?.remoteRecord?.version,
      }));

    const pendingCount = status.pending + status.retrying + status.inFlight;
    let state: GymVisibleSyncState;
    if (this.isSyncing || status.inFlight > 0) {
      state = "SYNCING";
    } else if (status.conflicts > 0) {
      state = "CONFLICT";
    } else if (status.failed > 0 || (this.lastError !== null && online && (!this.serverConfirmed || status.retrying > 0 || this.lastError.toLowerCase().includes("cuota")))) {
      state = "ERROR";
    } else if (!online) {
      state = "OFFLINE";
    } else if (pendingCount > 0 || !this.serverConfirmed) {
      state = "PENDING";
    } else {
      state = "SAVED_CLOUD";
    }

    const activeSets = [...this.records.values()]
      .filter((r) => !r.envelope.deletedAt)
      .sort((a, b) => a.envelope.clientId.localeCompare(b.envelope.clientId))
      .map((r) => envelopeToGymSet(r.envelope));

    const legacy = inspectLegacyGymSets(this.legacyKv);

    return {
      state,
      label: GYM_SYNC_STATE_LABELS[state],
      sets: activeSets,
      isOnline: online,
      queueSummary: {
        ...status,
        label: state === "SAVED_CLOUD" ? "SINCRONIZADO"
          : state === "OFFLINE" ? "SIN_CONEXION"
          : state === "CONFLICT" ? "CONFLICTO_REQUIERE_REVISION"
          : state === "ERROR" ? "ERROR_RECUPERABLE" : "PENDIENTE_DE_SINCRONIZAR",
      },
      deletedSets: [...this.records.values()]
        .filter(({ envelope, serverVersion }) => envelope.deletedAt && envelope.version === serverVersion &&
          !ops.some((op) => op.record.clientId === envelope.clientId))
        .map(({ envelope }) => envelope),
      pendingCount,
      conflictCount: status.conflicts,
      failedCount: status.failed,
      conflicts,
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError,
      migrationPending: this.migrationPending,
      legacyRealCount: legacy.realCount,
      serverConfirmed: this.serverConfirmed,
    };
  }
}

/** Fábrica lista para navegador (IndexedDB preferente + Web Locks + migración no destructiva v1). */
export async function createBrowserGymSyncController(
  ownerId: string,
  kv: KeyValueStore
): Promise<GymSyncController> {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  const locks = createBestLockProvider(nav as Parameters<typeof createBestLockProvider>[0]);
  const idb = typeof indexedDB !== "undefined" ? indexedDB : undefined;
  const store = await createBestSyncStore({ indexedDB: idb, kv, locks });
  await migrateLegacyQueue(ownerId, kv, store).catch(() => undefined);
  return new GymSyncController({
    ownerId,
    store,
    cacheKv: kv,
    legacyKv: kv,
    locks,
    fetchFn: (url, init) => fetch(url, init),
    isOnline: () => (typeof navigator === "undefined" ? true : navigator.onLine),
  });
}
