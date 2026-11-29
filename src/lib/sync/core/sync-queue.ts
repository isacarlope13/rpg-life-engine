/**
 * OAKHAVEN SYNC CORE — cola offline durable, idempotente y aislada por propietario.
 * Única cola lógica sobre un `SyncOpStore` asíncrono (IndexedDB / localStorage / memoria).
 *
 * Garantías:
 *  - Persiste ANTES de tocar la red (op → IN_FLIGHT con concesión) y verifica el almacenamiento.
 *  - Una op solo sale de la cola con ack del servidor, replay idempotente verificado o decisión explícita.
 *  - Recuperación: IN_FLIGHT con concesión vencida vuelve a PENDING (reenvío idempotente).
 *  - Aislamiento: almacenamiento por propietario; ownerId ajeno se rechaza.
 *  - Orden por registro: solo la op de menor versión de cada (dominio, clientId) es elegible.
 *  - Concurrencia entre pestañas: Web Locks (tryRun) + transacciones atómicas del almacén.
 *  - Cuota: se rechaza con QUOTA_EXCEEDED / QUEUE_FULL; jamás se descarta una op existente.
 */
import {
  computeBackoffMs,
  computePayloadHash,
  isDemoSyncRecord,
  isForbiddenFinancialOrSecretKey,
  MAX_SYNC_PAYLOAD_BYTES,
  resolveSyncConflict,
} from "../universal-sync-engine.ts";
import { createMemoryLockProvider, type SyncLockProvider } from "./locks.ts";
import { SyncStorageError, type SyncOpStore } from "./storage.ts";
import {
  TransportError,
  type EntityAdapter,
  type FlushReport,
  type SyncEntityDomain,
  type SyncOpKind,
  type SyncOperation,
  type SyncRecordEnvelope,
  type SyncStatusLabel,
  type SyncStatusSummary,
  type SyncTransport,
} from "./types.ts";

export interface DurableSyncQueueOptions {
  store: SyncOpStore;
  ownerId: string;
  adapters: EntityAdapter[];
  now?: () => number;
  /** Fuente de aleatoriedad para jitter (inyectable para pruebas). */
  random?: () => number;
  locks?: SyncLockProvider;
  /** Duración de la concesión de envío (ms). */
  leaseMs?: number;
  maxOps?: number;
  maxQueueBytes?: number;
}

export type ConflictStrategy = "keep_local" | "keep_remote" | "keep_both";

export class SyncCoreError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SyncCoreError";
    this.code = code;
  }
}

function opKey(ownerId: string, domain: string, clientId: string, version: number): string {
  return `${ownerId}:${domain}:${clientId}:v${version}`;
}

function containsForbiddenKey(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== "object" || depth > 6) return false;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (isForbiddenFinancialOrSecretKey(k) || containsForbiddenKey(v, depth + 1)) return true;
  }
  return false;
}

const recordId = (o: SyncOperation) => `${o.domain}\u0000${o.record.clientId}`;

export class DurableSyncQueue {
  private store: SyncOpStore;
  private ownerId: string;
  private adapters: Map<SyncEntityDomain, EntityAdapter>;
  private now: () => number;
  private random: () => number;
  private locks: SyncLockProvider;
  private leaseMs: number;
  private maxOps: number;
  private maxQueueBytes: number;
  private inFlight: Promise<FlushReport> | null = null;

  constructor(opts: DurableSyncQueueOptions) {
    if (!opts.ownerId) throw new SyncCoreError("NO_OWNER", "Se requiere ownerId autenticado.");
    this.store = opts.store;
    this.ownerId = opts.ownerId;
    this.adapters = new Map(opts.adapters.map((a) => [a.domain, a]));
    this.now = opts.now ?? (() => Date.now());
    this.random = opts.random ?? Math.random;
    this.locks = opts.locks ?? createMemoryLockProvider();
    this.leaseMs = opts.leaseMs ?? 60_000;
    this.maxOps = opts.maxOps ?? 2000;
    this.maxQueueBytes = opts.maxQueueBytes ?? 4_000_000;
  }

  async load(): Promise<SyncOperation[]> {
    return (await this.store.list(this.ownerId)).filter((o) => o.ownerId === this.ownerId && !isDemoSyncRecord(o.record));
  }

  private mapStorageError(e: unknown): never {
    if (e instanceof SyncStorageError) {
      throw new SyncCoreError(e.code === "QUOTA_EXCEEDED" ? "QUOTA_EXCEEDED" : "STORAGE_ERROR", e.message);
    }
    throw e;
  }

  /** Encola una escritura. Fusiona ediciones pendientes (no en vuelo) conservando el CAS base. */
  async enqueue(input: {
    record: SyncRecordEnvelope;
    kind?: SyncOpKind;
    expectedVersion?: number;
  }): Promise<{ queued: boolean; reason?: string; op?: SyncOperation }> {
    const { record } = input;
    const kind: SyncOpKind = input.kind ?? (record.deletedAt ? "delete" : "upsert");

    if (record.ownerId !== this.ownerId) throw new SyncCoreError("OWNER_MISMATCH", "El registro pertenece a otra cuenta.");
    if (isDemoSyncRecord(record)) return { queued: false, reason: "demo" };
    if (containsForbiddenKey(record.payload)) throw new SyncCoreError("FORBIDDEN_FIELD", "Payload contiene campos sensibles no sincronizables.");
    const adapter = this.adapters.get(record.domain);
    if (!adapter) throw new SyncCoreError("NO_ADAPTER", `Dominio sin adaptador: ${record.domain}`);
    if (!Number.isInteger(record.version) || record.version < 1) throw new SyncCoreError("BAD_VERSION", "version debe ser entero >= 1.");
    if (JSON.stringify(record).length > MAX_SYNC_PAYLOAD_BYTES) throw new SyncCoreError("TOO_LARGE", "Registro excede el límite de tamaño.");
    const invalid = adapter.validate(record);
    if (invalid) throw new SyncCoreError("INVALID", invalid);

    const idem = opKey(this.ownerId, record.domain, record.clientId, record.version);
    try {
      return await this.store.transact<{ queued: boolean; reason?: string; op?: SyncOperation }>(this.ownerId, (ops) => {
        const dup = ops.find((o) => o.idempotencyKey === idem);
        if (dup) return { ops, result: { queued: false, reason: "duplicate", op: dup } };

        const same = ops.filter((o) => o.domain === record.domain && o.record.clientId === record.clientId);
        const newest = same.length ? same.reduce((a, b) => (a.record.version >= b.record.version ? a : b)) : undefined;
        if (newest && record.version <= newest.record.version) {
          throw new SyncCoreError("STALE_LOCAL_VERSION", "Ya existe una operación con versión igual o superior para este registro.");
        }

        let expectedVersion = input.expectedVersion;
        let next = ops;
        const mergeable = same.find((o) => o.state === "PENDING" || o.state === "RETRY_WAIT" || o.state === "FAILED_PERMANENT");
        if (mergeable) {
          expectedVersion = mergeable.expectedVersion; // hereda el CAS base más antiguo
          next = ops.filter((o) => o.idempotencyKey !== mergeable.idempotencyKey);
        } else if (newest && newest.state === "IN_FLIGHT") {
          expectedVersion = newest.record.version; // se encadena sobre la op en vuelo
        }

        if (next.length + 1 > this.maxOps) throw new SyncCoreError("QUEUE_FULL", "La cola local alcanzó su límite de operaciones.");
        const op: SyncOperation = {
          idempotencyKey: idem, ownerId: this.ownerId, domain: record.domain, kind, record, expectedVersion,
          attempts: 0, enqueuedAt: new Date(this.now()).toISOString(), nextAttemptAt: 0, state: "PENDING",
        };
        const out = [...next, op];
        if (JSON.stringify(out).length > this.maxQueueBytes) throw new SyncCoreError("QUEUE_FULL", "La cola local alcanzó su límite de tamaño.");
        return { ops: out, result: { queued: true, op } };
      });
    } catch (e) {
      return this.mapStorageError(e);
    }
  }

  /** Procesa operaciones vencidas. Reentrante en la pestaña; exclusivo entre pestañas. */
  flush(transport: SyncTransport, opts: { isOnline?: boolean } = {}): Promise<FlushReport> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.doFlush(transport, opts).finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  private emptyReport(): FlushReport {
    return { attempted: 0, applied: 0, conflicts: 0, retryScheduled: 0, failed: 0, skippedOffline: false, skippedLocked: false };
  }

  private async doFlush(transport: SyncTransport, opts: { isOnline?: boolean }): Promise<FlushReport> {
    const report = this.emptyReport();
    if (opts.isOnline === false) { report.skippedOffline = true; return report; }
    const lock = await this.locks.tryRun(`oakhaven-sync-flush:${this.ownerId}`, () => this.flushLocked(transport, report));
    if (!lock.ran) report.skippedLocked = true;
    return report;
  }

  private async flushLocked(transport: SyncTransport, report: FlushReport): Promise<void> {
    // 1) Recuperar concesiones vencidas y reservar el lote (persistido antes de la red).
    const claimed = await this.store.transact(this.ownerId, (ops) => {
      const nowMs = this.now();
      let list = ops.map((o) =>
        o.state === "IN_FLIGHT" && (o.leaseUntil ?? 0) <= nowMs ? { ...o, state: "PENDING" as const, leaseUntil: undefined } : o
      );
      // Solo la op de menor versión por registro es elegible (orden causal).
      const lowest = new Map<string, number>();
      for (const o of list) {
        const id = recordId(o);
        lowest.set(id, Math.min(lowest.get(id) ?? Infinity, o.record.version));
      }
      const due = list.filter(
        (o) => (o.state === "PENDING" || o.state === "RETRY_WAIT") && o.nextAttemptAt <= nowMs && o.record.version === lowest.get(recordId(o))
      );
      const dueKeys = new Set(due.map((o) => o.idempotencyKey));
      list = list.map((o) => (dueKeys.has(o.idempotencyKey) ? { ...o, state: "IN_FLIGHT" as const, leaseUntil: nowMs + this.leaseMs } : o));
      return { ops: list, result: due.map((o) => o.idempotencyKey) };
    }).catch((e) => this.mapStorageError(e));

    if (claimed.length === 0) return;
    const claimedSet = new Set(claimed);
    const current = (await this.load()).filter((o) => claimedSet.has(o.idempotencyKey));
    const byDomain = new Map<SyncEntityDomain, SyncOperation[]>();
    for (const o of current) byDomain.set(o.domain, [...(byDomain.get(o.domain) ?? []), o]);

    for (const [domain, ops] of byDomain) {
      const batchSize = this.adapters.get(domain)?.maxBatch ?? 50;
      for (let i = 0; i < ops.length; i += batchSize) {
        const batch = ops.slice(i, i + batchSize);
        report.attempted += batch.length;
        const keys = new Set(batch.map((b) => b.idempotencyKey));
        let outcome: { kind: "ok"; applied: Set<string>; conflicts: Map<string, { reason: string; remoteRecord?: SyncRecordEnvelope }> } | { kind: "err"; retryable: boolean; message: string };
        try {
          const res = await transport(domain, batch);
          outcome = {
            kind: "ok",
            applied: new Set(res.applied),
            conflicts: new Map(res.conflicts.map((c) => [c.clientId, { reason: c.reason, remoteRecord: c.remoteRecord }])),
          };
        } catch (err) {
          outcome = {
            kind: "err",
            retryable: err instanceof TransportError ? err.retryable : true,
            message: err instanceof Error ? err.message : "Error desconocido",
          };
        }
        await this.store.transact(this.ownerId, (ops2) => {
          const next: SyncOperation[] = [];
          for (const o of ops2) {
            if (!keys.has(o.idempotencyKey)) { next.push(o); continue; }
            if (outcome.kind === "err") {
              if (!outcome.retryable) {
                report.failed += 1;
                next.push({ ...o, state: "FAILED_PERMANENT", leaseUntil: undefined, attempts: o.attempts + 1, lastError: outcome.message });
              } else {
                report.retryScheduled += 1;
                next.push(this.scheduleRetry(o, outcome.message));
              }
              continue;
            }
            const cid = o.record.clientId;
            const conflict = outcome.conflicts.get(cid);
            if (outcome.applied.has(cid)) { report.applied += 1; continue; }
            if (conflict) {
              const r = conflict.remoteRecord;
              if (!this.adapters.get(o.domain)?.serverConfirmsReplays && r && r.version >= o.record.version && computePayloadHash(r.payload) === computePayloadHash(o.record.payload) && Boolean(r.deletedAt) === Boolean(o.record.deletedAt)) {
                report.applied += 1; continue; // replay idempotente verificado
              }
              report.conflicts += 1;
              next.push({ ...o, state: "CONFLICT", leaseUntil: undefined, attempts: o.attempts + 1, conflict: { reason: conflict.reason, remoteRecord: r } });
              continue;
            }
            report.retryScheduled += 1;
            next.push(this.scheduleRetry(o, "Respuesta sin confirmación del registro."));
          }
          return { ops: next, result: undefined };
        }).catch((e) => this.mapStorageError(e));
      }
    }
  }

  /** Backoff exponencial con jitter (50%–100% del retardo base) para evitar tormentas de reintentos. */
  private scheduleRetry(o: SyncOperation, message: string): SyncOperation {
    const attempts = o.attempts + 1;
    const base = computeBackoffMs(attempts);
    const delay = Math.round(base * (0.5 + this.random() * 0.5));
    return { ...o, attempts, state: "RETRY_WAIT", leaseUntil: undefined, lastError: message, nextAttemptAt: this.now() + delay };
  }

  /** Reintento manual de operaciones FAILED_PERMANENT (p. ej. tras volver a iniciar sesión). */
  async retryFailed(): Promise<number> {
    return this.store.transact(this.ownerId, (ops) => {
      let n = 0;
      const out = ops.map((o) => {
        if (o.state !== "FAILED_PERMANENT") return o;
        n += 1;
        return { ...o, state: "PENDING" as const, nextAttemptAt: 0, lastError: undefined };
      });
      return { ops: out, result: n };
    }).catch((e) => this.mapStorageError(e));
  }

  /** Resuelve un conflicto explícito. Nunca descarta datos locales sin decisión del usuario. */
  async resolveConflict(domain: SyncEntityDomain, clientId: string, strategy: ConflictStrategy): Promise<SyncOperation[]> {
    const ops = await this.load();
    const op = ops.find((o) => o.domain === domain && o.record.clientId === clientId && o.state === "CONFLICT");
    if (!op) throw new SyncCoreError("NO_CONFLICT", "No hay conflicto pendiente para ese registro.");
    const remote = op.conflict?.remoteRecord;

    if (strategy === "keep_remote") {
      await this.removeOps([op.idempotencyKey]);
      return [];
    }
    if (strategy === "keep_local") {
      const nextVersion = Math.max(op.record.version, remote?.version ?? op.expectedVersion ?? 0) + 1;
      await this.removeOps([op.idempotencyKey]);
      const rec = { ...op.record, version: nextVersion, updatedAt: new Date(this.now()).toISOString() };
      const r = await this.enqueue({ record: rec, kind: op.kind, expectedVersion: remote?.version ?? op.expectedVersion });
      return r.op ? [r.op] : [];
    }
    const base = remote ?? { ...op.record };
    const [, copy] = resolveSyncConflict(
      { clientId, domain, localRecord: op.record, remoteRecord: base, reason: "", resolutionOptions: ["keep_local", "keep_remote", "keep_both"] },
      "keep_both"
    );
    // Primero se persiste la copia; solo entonces se retira la op en conflicto (sin ventana de pérdida).
    const r = await this.enqueue({ record: { ...copy, deletedAt: null }, kind: "upsert" });
    await this.removeOps([op.idempotencyKey]);
    return r.op ? [r.op] : [];
  }

  private async removeOps(keys: string[]): Promise<void> {
    const set = new Set(keys);
    await this.store.transact(this.ownerId, (ops) => ({ ops: ops.filter((o) => !set.has(o.idempotencyKey)), result: undefined }))
      .catch((e) => this.mapStorageError(e));
  }

  async getStatus(isOnline = true): Promise<SyncStatusSummary> {
    const ops = await this.load();
    const byDomain: SyncStatusSummary["byDomain"] = {};
    let pending = 0, retrying = 0, conflicts = 0, failed = 0, inFlight = 0;
    for (const o of ops) {
      const d = (byDomain[o.domain] ??= { pending: 0, conflicts: 0, failed: 0 });
      if (o.state === "PENDING") { pending += 1; d.pending += 1; }
      else if (o.state === "IN_FLIGHT") { inFlight += 1; d.pending += 1; }
      else if (o.state === "RETRY_WAIT") { retrying += 1; d.pending += 1; }
      else if (o.state === "CONFLICT") { conflicts += 1; d.conflicts += 1; }
      else { failed += 1; d.failed += 1; }
    }
    let label: SyncStatusLabel = "SINCRONIZADO";
    if (conflicts > 0) label = "CONFLICTO_REQUIERE_REVISION";
    else if (failed > 0) label = "ERROR_RECUPERABLE";
    else if (!isOnline && pending + retrying + inFlight > 0) label = "SIN_CONEXION";
    else if (pending + retrying + inFlight > 0) label = "PENDIENTE_DE_SINCRONIZAR";
    return { label, inFlight, pending, retrying, conflicts, failed, byDomain };
  }
}
