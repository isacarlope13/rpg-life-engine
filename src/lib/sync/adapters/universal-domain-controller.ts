/**
 * OAKHAVEN RELEASE B — CONTROLADOR UNIVERSAL SOBRE SYNC CORE
 * ==========================================================
 * Reutiliza directamente `DurableSyncQueue` (Sync Core) y `EntityAdapter`
 * para cualquier dominio Release B (`work_projects`, `work_tasks`, `reading_books`)
 * sin duplicar el motor de sincronización.
 */
import { DurableSyncQueue } from "../core/sync-queue.ts";
import { createBestLockProvider, type SyncLockProvider } from "../core/locks.ts";
import { createBestSyncStore, type SyncOpStore } from "../core/storage.ts";
import {
  TransportError,
  type EntityAdapter,
  type KeyValueStore,
  type SyncOperation,
  type SyncStatusSummary,
  type SyncTransport,
} from "../core/types.ts";
import type { SyncRecordEnvelope } from "../universal-sync-engine.ts";
import type { ReleaseBDomain, UniversalSyncRecordInput } from "../server/universal-sync-server.ts";

export type DomainSyncVisualState = "SAVED_CLOUD" | "SYNCING" | "PENDING" | "OFFLINE" | "CONFLICT" | "ERROR";

export interface DomainSyncedEntity<T extends Record<string, unknown> = Record<string, unknown>> {
  clientId: string;
  ownerId: string;
  domain: ReleaseBDomain;
  version: number;
  updatedAt: string;
  deletedAt: string | null;
  payload: T;
  syncState: DomainSyncVisualState;
}

export interface UniversalDomainTransport {
  push(domain: ReleaseBDomain, records: UniversalSyncRecordInput[]): Promise<{
    synced: boolean;
    appliedClientIds: string[];
    serverVersions: Record<string, number>;
    conflicts: Array<{ clientId: string; reason: string; remoteRecord?: SyncRecordEnvelope }>;
  }>;
  pull(domain: ReleaseBDomain, view: "active" | "trash", cursor?: string | null): Promise<{
    synced: boolean;
    records: SyncRecordEnvelope[];
    nextCursor: string | null;
  }>;
}

function defaultAdapterFor(domain: ReleaseBDomain): EntityAdapter {
  return {
    domain,
    maxBatch: 50,
    serverConfirmsReplays: true,
    validate(record: SyncRecordEnvelope): string | null {
      if (!record.clientId || record.clientId.trim().length === 0) return "clientId requerido.";
      return null;
    },
  };
}

export class UniversalDomainSyncController<T extends Record<string, unknown> = Record<string, unknown>> {
  private readonly ownerId: string;
  private readonly domain: ReleaseBDomain;
  private readonly queue: DurableSyncQueue;
  private readonly cacheKv?: KeyValueStore;
  private readonly transport: UniversalDomainTransport;
  private readonly isOnline: () => boolean;
  private readonly nowIso: () => string;
  private entities = new Map<string, DomainSyncedEntity<T>>();

  constructor(opts: {
    ownerId: string;
    domain: ReleaseBDomain;
    store: SyncOpStore;
    adapter?: EntityAdapter;
    cacheKv?: KeyValueStore;
    locks?: SyncLockProvider;
    transport: UniversalDomainTransport;
    isOnline?: () => boolean;
    nowIso?: () => string;
  }) {
    this.ownerId = opts.ownerId;
    this.domain = opts.domain;
    this.cacheKv = opts.cacheKv;
    this.transport = opts.transport;
    this.isOnline = opts.isOnline ?? (() => true);
    this.nowIso = opts.nowIso ?? (() => new Date().toISOString());

    this.queue = new DurableSyncQueue({
      ownerId: opts.ownerId,
      store: opts.store,
      adapters: [opts.adapter ?? defaultAdapterFor(opts.domain)],
      locks: opts.locks,
    });
  }

  private cacheKey() {
    return `oakhaven_release_b_cache:${this.ownerId}:${this.domain}`;
  }

  private persistCache() {
    if (!this.cacheKv) return;
    this.cacheKv.setItem(this.cacheKey(), JSON.stringify([...this.entities.values()]));
  }

  hydrateLocalCache() {
    if (!this.cacheKv) return;
    const raw = this.cacheKv.getItem(this.cacheKey());
    if (!raw) return;
    const parsed = JSON.parse(raw) as DomainSyncedEntity<T>[];
    this.entities.clear();
    for (const item of parsed) {
      if (item.ownerId === this.ownerId && item.domain === this.domain) {
        this.entities.set(item.clientId, item);
      }
    }
  }

  private createQueueTransport(): SyncTransport {
    return async (_domain, ops: SyncOperation[]) => {
      const records: UniversalSyncRecordInput[] = ops.map((op) => {
        const rec = op.record as SyncRecordEnvelope & { restore?: boolean };
        return {
          ...rec,
          expectedVersion: op.expectedVersion,
        };
      });
      const res = await this.transport.push(this.domain, records);
      if (!res.synced && res.conflicts.length === 0 && res.appliedClientIds.length === 0) {
        throw new TransportError("Sincronización en nube no confirmada.", true);
      }
      for (const cid of res.appliedClientIds) {
        const cur = this.entities.get(cid);
        if (cur) {
          cur.version = res.serverVersions[cid] ?? cur.version;
          cur.syncState = "SAVED_CLOUD";
        }
      }
      for (const conf of res.conflicts) {
        const cur = this.entities.get(conf.clientId);
        if (cur) cur.syncState = "CONFLICT";
      }
      this.persistCache();
      return {
        applied: res.appliedClientIds,
        conflicts: res.conflicts,
      };
    };
  }

  async create(clientId: string, payload: T): Promise<DomainSyncedEntity<T>> {
    const now = this.nowIso();
    const entity: DomainSyncedEntity<T> = {
      clientId,
      ownerId: this.ownerId,
      domain: this.domain,
      version: 1,
      updatedAt: now,
      deletedAt: null,
      payload,
      syncState: this.isOnline() ? "PENDING" : "OFFLINE",
    };
    this.entities.set(clientId, entity);
    await this.queue.enqueue({
      kind: "upsert",
      record: {
        clientId,
        ownerId: this.ownerId,
        domain: this.domain,
        version: 1,
        updatedAt: now,
        deletedAt: null,
        payload,
      },
    });
    this.persistCache();
    if (this.isOnline()) await this.flush();
    return this.entities.get(clientId)!;
  }

  async edit(clientId: string, patch: Partial<T>): Promise<DomainSyncedEntity<T>> {
    const cur = this.entities.get(clientId);
    if (!cur || cur.deletedAt) throw new Error(`Entidad activa no encontrada: ${clientId}`);
    const expectedVersion = cur.version;
    const now = this.nowIso();
    const nextPayload = { ...cur.payload, ...patch };
    const updated: DomainSyncedEntity<T> = {
      ...cur,
      payload: nextPayload,
      updatedAt: now,
      syncState: this.isOnline() ? "PENDING" : "OFFLINE",
    };
    this.entities.set(clientId, updated);
    await this.queue.enqueue({
      kind: "upsert",
      expectedVersion,
      record: {
        clientId,
        ownerId: this.ownerId,
        domain: this.domain,
        version: expectedVersion + 1,
        updatedAt: now,
        deletedAt: null,
        payload: nextPayload,
      },
    });
    this.persistCache();
    if (this.isOnline()) await this.flush();
    return this.entities.get(clientId)!;
  }

  async softDelete(clientId: string): Promise<DomainSyncedEntity<T>> {
    const cur = this.entities.get(clientId);
    if (!cur || cur.deletedAt) throw new Error(`Entidad activa no encontrada para baja lógica: ${clientId}`);
    const expectedVersion = cur.version;
    const deletedAt = this.nowIso();
    const next: DomainSyncedEntity<T> = {
      ...cur,
      deletedAt,
      updatedAt: deletedAt,
      syncState: this.isOnline() ? "PENDING" : "OFFLINE",
    };
    this.entities.set(clientId, next);
    await this.queue.enqueue({
      kind: "delete",
      expectedVersion,
      record: {
        clientId,
        ownerId: this.ownerId,
        domain: this.domain,
        version: expectedVersion + 1,
        updatedAt: deletedAt,
        deletedAt,
        payload: cur.payload,
      },
    });
    this.persistCache();
    if (this.isOnline()) await this.flush();
    return this.entities.get(clientId)!;
  }

  async restore(clientId: string): Promise<DomainSyncedEntity<T>> {
    const cur = this.entities.get(clientId);
    if (!cur || !cur.deletedAt) throw new Error(`Entidad en papelera no encontrada: ${clientId}`);
    const expectedVersion = cur.version;
    const now = this.nowIso();
    const next: DomainSyncedEntity<T> = {
      ...cur,
      deletedAt: null,
      updatedAt: now,
      syncState: this.isOnline() ? "PENDING" : "OFFLINE",
    };
    this.entities.set(clientId, next);
    const restoreEnvelope: SyncRecordEnvelope & { restore?: boolean } = {
      clientId,
      ownerId: this.ownerId,
      domain: this.domain,
      version: expectedVersion + 1,
      updatedAt: now,
      deletedAt: null,
      payload: cur.payload,
      restore: true,
    };
    await this.queue.enqueue({
      kind: "upsert",
      expectedVersion,
      record: restoreEnvelope,
    });
    this.persistCache();
    if (this.isOnline()) await this.flush();
    return this.entities.get(clientId)!;
  }

  /** Purgado definitivo (solo para entidades ya en papelera; irreversible). */
  async purge(clientId: string): Promise<void> {
    const cur = this.entities.get(clientId);
    if (!cur || !cur.deletedAt) {
      throw new Error(`El registro debe estar en papelera antes de purgarse definitivamente: ${clientId}`);
    }
    const expectedVersion = cur.version;
    const now = this.nowIso();
    const purgeEnvelope: SyncRecordEnvelope & { purge?: boolean } = {
      clientId,
      ownerId: this.ownerId,
      domain: this.domain,
      version: expectedVersion + 1,
      updatedAt: now,
      deletedAt: cur.deletedAt,
      payload: cur.payload,
      purge: true,
    };
    await this.queue.enqueue({
      kind: "delete",
      expectedVersion,
      record: purgeEnvelope,
    });
    this.entities.delete(clientId);
    this.persistCache();
    if (this.isOnline()) await this.flush();
  }

  async flush() {
    return this.queue.flush(this.createQueueTransport(), { isOnline: this.isOnline() });
  }

  /** Recuperación completa desde navegador limpio (activos + papelera paginados). */
  async pullFromCloud(): Promise<{ active: DomainSyncedEntity<T>[]; trash: DomainSyncedEntity<T>[] }> {
    const fetchAll = async (view: "active" | "trash") => {
      const out: SyncRecordEnvelope[] = [];
      let cursor: string | null = null;
      const seen = new Set<string>();
      do {
        const page = await this.transport.pull(this.domain, view, cursor);
        if (!page.synced) break;
        out.push(...page.records);
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) break;
        if (cursor) seen.add(cursor);
      } while (cursor);
      return out;
    };

    const [activeRecs, trashRecs] = await Promise.all([fetchAll("active"), fetchAll("trash")]);
    for (const r of [...activeRecs, ...trashRecs]) {
      if (r.ownerId !== this.ownerId) continue;
      this.entities.set(r.clientId, {
        clientId: r.clientId,
        ownerId: r.ownerId,
        domain: this.domain,
        version: r.version,
        updatedAt: r.updatedAt,
        deletedAt: r.deletedAt ?? null,
        payload: r.payload as T,
        syncState: "SAVED_CLOUD",
      });
    }
    this.persistCache();
    return { active: this.listActive(), trash: this.listTrash() };
  }

  listActive(): DomainSyncedEntity<T>[] {
    return [...this.entities.values()].filter((e) => !e.deletedAt);
  }

  listTrash(): DomainSyncedEntity<T>[] {
    return [...this.entities.values()].filter((e) => Boolean(e.deletedAt));
  }

  async getSyncStatusSummary(): Promise<SyncStatusSummary> {
    return this.queue.getStatus(this.isOnline());
  }
}

export function createBrowserDomainTransport(fetchFn: typeof fetch = fetch): UniversalDomainTransport {
  return {
    async push(domain, records) {
      const res = await fetchFn("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain, records }),
      });
      if (res.status === 401 || res.status === 403) {
        throw new TransportError("Sesión no autorizada para sincronizar.", false);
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
        serverVersions?: Record<string, number>;
        conflicts?: Array<{ clientId: string; reason: string; remoteRecord?: SyncRecordEnvelope }>;
        notice?: string;
      } | null;
      if (!data || !data.success) throw new TransportError("Respuesta inválida del servidor.", true);
      if (data.migrationPending || data.syncDisabled) {
        throw new TransportError(data.notice || "Sincronización en nube pausada.", true);
      }
      return {
        synced: Boolean(data.synced),
        appliedClientIds: Array.isArray(data.appliedClientIds) ? data.appliedClientIds : [],
        serverVersions: data.serverVersions ?? {},
        conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
      };
    },
    async pull(domain, view, cursor) {
      const params = new URLSearchParams({ domain, view });
      if (cursor) params.set("cursor", cursor);
      const res = await fetchFn(`/api/sync?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) return { synced: false, records: [], nextCursor: null };
      const data = (await res.json().catch(() => null)) as {
        synced?: boolean;
        records?: SyncRecordEnvelope[];
        nextCursor?: string | null;
      } | null;
      if (!data?.synced || !Array.isArray(data.records)) {
        return { synced: false, records: [], nextCursor: null };
      }
      return { synced: true, records: data.records, nextCursor: data.nextCursor ?? null };
    },
  };
}

export async function createBrowserDomainController<T extends Record<string, unknown>>(
  ownerId: string,
  domain: ReleaseBDomain,
  kv?: KeyValueStore
): Promise<UniversalDomainSyncController<T>> {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  const locks = createBestLockProvider(nav as Parameters<typeof createBestLockProvider>[0]);
  const idb = typeof indexedDB !== "undefined" ? indexedDB : undefined;
  const store = await createBestSyncStore({ indexedDB: idb, kv, locks });
  const ctrl = new UniversalDomainSyncController<T>({
    ownerId,
    domain,
    store,
    cacheKv: kv,
    locks,
    transport: createBrowserDomainTransport(),
    isOnline: () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
  });
  ctrl.hydrateLocalCache();
  return ctrl;
}
