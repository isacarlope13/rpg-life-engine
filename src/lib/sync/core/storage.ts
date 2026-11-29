/**
 * SYNC STORAGE — interfaz asíncrona única para la cola de operaciones.
 * Adaptadores: IndexedDB (preferente), localStorage (transición), memoria (pruebas).
 * Una sola cola lógica: todos los adaptadores guardan el mismo contrato `SyncOperation`.
 *
 * Contrato de `transact`: lectura-modificación-escritura ATÓMICA y serializada por propietario.
 * `fn` es síncrona (necesario para que la transacción IndexedDB no se cierre sola).
 */
import type { KeyValueStore, SyncOperation } from "./types.ts";
import type { SyncLockProvider } from "./locks.ts";
import { getOfflineSyncQueueStorageKey } from "../universal-sync-engine.ts";

export const SYNC_STORAGE_SCHEMA_VERSION = 1;

export type StorageErrorCode = "QUOTA_EXCEEDED" | "UNAVAILABLE" | "VERIFY_FAILED";

export class SyncStorageError extends Error {
  code: StorageErrorCode;
  constructor(code: StorageErrorCode, message: string) {
    super(message);
    this.name = "SyncStorageError";
    this.code = code;
  }
}

export interface TransactionOutcome<T> {
  ops: SyncOperation[];
  result: T;
}

export interface SyncOpStore {
  readonly kind: "indexeddb" | "localstorage" | "memory";
  list(ownerId: string): Promise<SyncOperation[]>;
  transact<T>(ownerId: string, fn: (ops: SyncOperation[]) => TransactionOutcome<T>): Promise<T>;
  getMeta(ownerId: string, key: string): Promise<string | null>;
  setMeta(ownerId: string, key: string, value: string): Promise<void>;
  /** Estimación de uso/cuota si la plataforma la expone. */
  estimate?(): Promise<{ usage: number; quota: number } | null>;
}

export function isQuotaError(e: unknown): boolean {
  const err = e as { name?: string; code?: number } | null;
  return !!err && (err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED" || err.code === 22 || err.code === 1014);
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** Mutex por clave dentro del proceso (cadena de promesas). */
class KeyedMutex {
  private tails = new Map<string, Promise<unknown>>();
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.tails.set(key, next.catch(() => undefined));
    return next;
  }
}

/* ------------------------------ Memoria ------------------------------ */
export class MemorySyncStore implements SyncOpStore {
  readonly kind = "memory" as const;
  private data = new Map<string, SyncOperation[]>();
  private meta = new Map<string, string>();
  private mutex = new KeyedMutex();
  /** Para simular cuota en pruebas: límite de operaciones. */
  maxOps = Number.POSITIVE_INFINITY;

  async list(ownerId: string): Promise<SyncOperation[]> {
    return clone(this.data.get(ownerId) ?? []);
  }
  transact<T>(ownerId: string, fn: (ops: SyncOperation[]) => TransactionOutcome<T>): Promise<T> {
    return this.mutex.run(ownerId, async () => {
      const out = fn(clone(this.data.get(ownerId) ?? []));
      if (out.ops.length > this.maxOps) throw new SyncStorageError("QUOTA_EXCEEDED", "Cuota simulada excedida.");
      this.data.set(ownerId, clone(out.ops));
      return out.result;
    });
  }
  async getMeta(ownerId: string, key: string): Promise<string | null> {
    return this.meta.get(`${ownerId}\u0000${key}`) ?? null;
  }
  async setMeta(ownerId: string, key: string, value: string): Promise<void> {
    this.meta.set(`${ownerId}\u0000${key}`, value);
  }
}

/* ---------------------------- localStorage ---------------------------- */
export const LOCALSTORAGE_QUEUE_V2_PREFIX = "oakhaven_sync_queue_v2_";

export class LocalStorageSyncStore implements SyncOpStore {
  readonly kind = "localstorage" as const;
  private kv: KeyValueStore;
  private mutex = new KeyedMutex();
  private locks?: SyncLockProvider;

  constructor(kv: KeyValueStore, locks?: SyncLockProvider) {
    this.kv = kv;
    this.locks = locks;
  }
  private key(ownerId: string): string {
    return `${LOCALSTORAGE_QUEUE_V2_PREFIX}${encodeURIComponent(ownerId)}`;
  }
  private read(ownerId: string): SyncOperation[] {
    const raw = this.kv.getItem(this.key(ownerId));
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as { schema?: number; ops?: SyncOperation[] };
      if (!parsed || !Array.isArray(parsed.ops)) throw new Error("bad-shape");
      return parsed.ops;
    } catch {
      // Nunca descartar en silencio: respaldo del contenido ilegible.
      try { this.kv.setItem(`${this.key(ownerId)}__corrupt`, raw); } catch { /* sin espacio para el respaldo */ }
      return [];
    }
  }
  async list(ownerId: string): Promise<SyncOperation[]> {
    return this.read(ownerId);
  }
  transact<T>(ownerId: string, fn: (ops: SyncOperation[]) => TransactionOutcome<T>): Promise<T> {
    const work = () =>
      this.mutex.run(ownerId, async () => {
        const out = fn(this.read(ownerId));
        const payload = JSON.stringify({ schema: SYNC_STORAGE_SCHEMA_VERSION, ops: out.ops });
        try {
          this.kv.setItem(this.key(ownerId), payload);
        } catch (e) {
          if (isQuotaError(e)) throw new SyncStorageError("QUOTA_EXCEEDED", "Almacenamiento local lleno.");
          throw new SyncStorageError("UNAVAILABLE", "No se pudo escribir en localStorage.");
        }
        // Verificación de persistencia (lectura posterior) antes de confirmar.
        if (this.kv.getItem(this.key(ownerId)) !== payload) {
          throw new SyncStorageError("VERIFY_FAILED", "La escritura no quedó persistida.");
        }
        return out.result;
      });
    return this.locks ? this.locks.run(`oakhaven-sync-store:${ownerId}`, work) : work();
  }
  async getMeta(ownerId: string, key: string): Promise<string | null> {
    return this.kv.getItem(`${this.key(ownerId)}__meta_${key}`);
  }
  async setMeta(ownerId: string, key: string, value: string): Promise<void> {
    try { this.kv.setItem(`${this.key(ownerId)}__meta_${key}`, value); }
    catch (e) { throw new SyncStorageError(isQuotaError(e) ? "QUOTA_EXCEEDED" : "UNAVAILABLE", "No se pudo guardar metadato."); }
  }
}

/* ------------------------------ IndexedDB ------------------------------ */
export const IDB_NAME = "oakhaven-sync";

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export class IndexedDbSyncStore implements SyncOpStore {
  readonly kind = "indexeddb" as const;
  private factory: IDBFactory;
  private dbName: string;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private mutex = new KeyedMutex();

  constructor(factory: IDBFactory, dbName = IDB_NAME) {
    this.factory = factory;
    this.dbName = dbName;
  }

  /** v1: ops (keyPath idempotencyKey, índice por owner) + meta. Futuras versiones migran en onupgradeneeded. */
  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const r = this.factory.open(this.dbName, SYNC_STORAGE_SCHEMA_VERSION);
      r.onupgradeneeded = (ev) => {
        const db = r.result;
        if ((ev.oldVersion ?? 0) < 1) {
          const ops = db.createObjectStore("ops", { keyPath: "idempotencyKey" });
          ops.createIndex("by_owner", "ownerId", { unique: false });
          db.createObjectStore("meta", { keyPath: "id" });
        }
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(new SyncStorageError("UNAVAILABLE", "IndexedDB no disponible."));
      r.onblocked = () => reject(new SyncStorageError("UNAVAILABLE", "IndexedDB bloqueada por otra pestaña."));
    }).catch((e) => { this.dbPromise = null; throw e; });
    return this.dbPromise;
  }

  async list(ownerId: string): Promise<SyncOperation[]> {
    const db = await this.open();
    const tx = db.transaction("ops", "readonly");
    return req(tx.objectStore("ops").index("by_owner").getAll(ownerId)) as Promise<SyncOperation[]>;
  }

  transact<T>(ownerId: string, fn: (ops: SyncOperation[]) => TransactionOutcome<T>): Promise<T> {
    return this.mutex.run(ownerId, async () => {
      const db = await this.open();
      return new Promise<T>((resolve, reject) => {
        let result: T;
        const tx = db.transaction("ops", "readwrite");
        const store = tx.objectStore("ops");
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => {
          const e = tx.error;
          reject(isQuotaError(e) ? new SyncStorageError("QUOTA_EXCEEDED", "Cuota de IndexedDB excedida.") : e ?? new SyncStorageError("UNAVAILABLE", "Transacción abortada."));
        };
        const getAll = store.index("by_owner").getAll(ownerId);
        getAll.onerror = () => tx.abort();
        getAll.onsuccess = () => {
          try {
            const before = getAll.result as SyncOperation[];
            const out = fn(before);
            result = out.result;
            const beforeJson = new Map(before.map((o) => [o.idempotencyKey, JSON.stringify(o)]));
            const keep = new Set(out.ops.map((o) => o.idempotencyKey));
            for (const o of before) if (!keep.has(o.idempotencyKey)) store.delete(o.idempotencyKey);
            for (const o of out.ops) {
              if (o.ownerId !== ownerId) throw new SyncStorageError("VERIFY_FAILED", "Operación de otro propietario.");
              if (beforeJson.get(o.idempotencyKey) !== JSON.stringify(o)) store.put(o);
            }
          } catch (e) {
            tx.abort();
            reject(e);
          }
        };
      });
    });
  }

  async getMeta(ownerId: string, key: string): Promise<string | null> {
    const db = await this.open();
    const row = await req(db.transaction("meta", "readonly").objectStore("meta").get(`${ownerId}\u0000${key}`));
    return row ? (row as { value: string }).value : null;
  }
  async setMeta(ownerId: string, key: string, value: string): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("meta", "readwrite");
      tx.objectStore("meta").put({ id: `${ownerId}\u0000${key}`, value });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(isQuotaError(tx.error) ? new SyncStorageError("QUOTA_EXCEEDED", "Cuota excedida.") : tx.error);
    });
  }
  async estimate(): Promise<{ usage: number; quota: number } | null> {
    const nav = (globalThis as { navigator?: { storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> } } }).navigator;
    if (!nav?.storage?.estimate) return null;
    const e = await nav.storage.estimate();
    return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
  }
}

/** Selección: IndexedDB si responde; si no, localStorage de transición; memoria como último recurso (NO durable). */
export async function createBestSyncStore(env: {
  indexedDB?: IDBFactory;
  kv?: KeyValueStore;
  locks?: SyncLockProvider;
}): Promise<SyncOpStore> {
  if (env.indexedDB) {
    try {
      const s = new IndexedDbSyncStore(env.indexedDB);
      await s.list("__probe__");
      return s;
    } catch { /* Safari modo privado / bloqueo: se degrada */ }
  }
  if (env.kv) return new LocalStorageSyncStore(env.kv, env.locks);
  return new MemorySyncStore();
}

/* ------------------- Migración no destructiva de v1 ------------------- */
export interface LegacyMigrationReport {
  found: number;
  migrated: number;
  alreadyPresent: number;
  verified: boolean;
  skipped: boolean;
}

/**
 * Copia la cola legacy `oakhaven_sync_queue_v1_<owner>` (formato OfflineSyncQueueItem) al almacén nuevo.
 * Verifica por relectura que TODAS las operaciones existen; NO borra la clave legacy jamás.
 */
export async function migrateLegacyQueue(
  ownerId: string,
  legacy: KeyValueStore,
  store: SyncOpStore
): Promise<LegacyMigrationReport> {
  const marker = await store.getMeta(ownerId, "legacy_v1_migrated");
  if (marker) return { found: 0, migrated: 0, alreadyPresent: 0, verified: true, skipped: true };

  const raw = legacy.getItem(getOfflineSyncQueueStorageKey(ownerId));
  if (!raw) return { found: 0, migrated: 0, alreadyPresent: 0, verified: true, skipped: false };

  let items: Array<Record<string, unknown>>;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("bad");
    items = parsed;
  } catch {
    try { legacy.setItem(`${getOfflineSyncQueueStorageKey(ownerId)}__corrupt`, raw); } catch { /* sin espacio */ }
    return { found: 0, migrated: 0, alreadyPresent: 0, verified: false, skipped: false };
  }

  const converted: SyncOperation[] = items
    .filter((it) => it && it.ownerId === ownerId && it.record && typeof it.idempotencyKey === "string")
    .map((it) => {
      const record = it.record as SyncOperation["record"];
      return {
        idempotencyKey: `legacy:${it.idempotencyKey as string}`,
        ownerId,
        domain: record.domain,
        kind: record.deletedAt ? "delete" : "upsert",
        record,
        attempts: 0,
        enqueuedAt: typeof it.enqueuedAt === "string" ? it.enqueuedAt : new Date().toISOString(),
        nextAttemptAt: 0,
        state: "PENDING",
      } as SyncOperation;
    });

  let alreadyPresent = 0;
  let migrated = 0;
  await store.transact(ownerId, (ops) => {
    const have = new Set(ops.map((o) => o.idempotencyKey));
    const next = [...ops];
    for (const c of converted) {
      if (have.has(c.idempotencyKey)) alreadyPresent += 1;
      else { next.push(c); migrated += 1; }
    }
    return { ops: next, result: undefined };
  });

  const after = new Set((await store.list(ownerId)).map((o) => o.idempotencyKey));
  const verified = converted.every((c) => after.has(c.idempotencyKey));
  if (verified) await store.setMeta(ownerId, "legacy_v1_migrated", new Date().toISOString());
  return { found: converted.length, migrated, alreadyPresent, verified, skipped: false };
}
