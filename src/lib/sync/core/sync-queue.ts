/**
 * OAKHAVEN SYNC CORE — cola offline durable, idempotente y aislada por propietario.
 * Garantías:
 *  - Persiste ANTES de tocar la red; jamás elimina una operación sin ack o decisión explícita.
 *  - Aislamiento: clave de almacenamiento por owner; registros de otro owner se rechazan.
 *  - Idempotencia: clave = owner:domain:clientId:vN; re-envío tras ack perdido = aplicado.
 *  - Datos corruptos: se respaldan en `<key>__corrupt`, nunca se descartan en silencio.
 *  - Sin DELETE físico: las bajas son `deletedAt` (tombstone) versionadas.
 */
import {
  computeBackoffMs,
  computePayloadHash,
  getOfflineSyncQueueStorageKey,
  isDemoSyncRecord,
  isForbiddenFinancialOrSecretKey,
  MAX_SYNC_PAYLOAD_BYTES,
  resolveSyncConflict,
} from "../universal-sync-engine.ts";
import {
  TransportError,
  type EntityAdapter,
  type FlushReport,
  type KeyValueStore,
  type SyncEntityDomain,
  type SyncOpKind,
  type SyncOperation,
  type SyncRecordEnvelope,
  type SyncStatusLabel,
  type SyncStatusSummary,
  type SyncTransport,
} from "./types.ts";

export interface DurableSyncQueueOptions {
  store: KeyValueStore;
  ownerId: string;
  adapters: EntityAdapter[];
  now?: () => number;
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

export class DurableSyncQueue {
  private store: KeyValueStore;
  private ownerId: string;
  private adapters: Map<SyncEntityDomain, EntityAdapter>;
  private now: () => number;
  private inFlight: Promise<FlushReport> | null = null;

  constructor(opts: DurableSyncQueueOptions) {
    if (!opts.ownerId) throw new SyncCoreError("NO_OWNER", "Se requiere ownerId autenticado.");
    this.store = opts.store;
    this.ownerId = opts.ownerId;
    this.adapters = new Map(opts.adapters.map((a) => [a.domain, a]));
    this.now = opts.now ?? (() => Date.now());
  }

  private get key(): string {
    return getOfflineSyncQueueStorageKey(this.ownerId);
  }

  /** Lee la cola del propietario. Contenido corrupto se respalda, no se pierde. */
  load(): SyncOperation[] {
    const raw = this.store.getItem(this.key);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error("not-array");
      return parsed.filter(
        (o): o is SyncOperation =>
          !!o &&
          typeof o.idempotencyKey === "string" &&
          o.ownerId === this.ownerId &&
          !!o.record &&
          !isDemoSyncRecord(o.record)
      );
    } catch {
      this.store.setItem(`${this.key}__corrupt`, raw);
      return [];
    }
  }

  private save(ops: SyncOperation[]): void {
    this.store.setItem(this.key, JSON.stringify(ops));
  }

  /** Encola una escritura. Fusiona ediciones pendientes del mismo registro conservando el CAS base. */
  enqueue(input: {
    record: SyncRecordEnvelope;
    kind?: SyncOpKind;
    expectedVersion?: number;
  }): { queued: boolean; reason?: string; op?: SyncOperation } {
    const { record } = input;
    const kind: SyncOpKind = input.kind ?? (record.deletedAt ? "delete" : "upsert");

    if (record.ownerId !== this.ownerId) {
      throw new SyncCoreError("OWNER_MISMATCH", "El registro pertenece a otra cuenta.");
    }
    if (isDemoSyncRecord(record)) return { queued: false, reason: "demo" };
    if (containsForbiddenKey(record.payload)) {
      throw new SyncCoreError("FORBIDDEN_FIELD", "Payload contiene campos sensibles no sincronizables.");
    }
    const adapter = this.adapters.get(record.domain);
    if (!adapter) throw new SyncCoreError("NO_ADAPTER", `Dominio sin adaptador: ${record.domain}`);
    if (!Number.isInteger(record.version) || record.version < 1) {
      throw new SyncCoreError("BAD_VERSION", "version debe ser entero >= 1.");
    }
    if (JSON.stringify(record).length > MAX_SYNC_PAYLOAD_BYTES) {
      throw new SyncCoreError("TOO_LARGE", "Registro excede el límite de tamaño.");
    }
    const invalid = adapter.validate(record);
    if (invalid) throw new SyncCoreError("INVALID", invalid);

    const ops = this.load();
    const idem = opKey(this.ownerId, record.domain, record.clientId, record.version);
    const dup = ops.find((o) => o.idempotencyKey === idem);
    if (dup) return { queued: false, reason: "duplicate", op: dup };

    // Fusión: una sola operación viva por registro; hereda el CAS base de la más antigua.
    const prevIdx = ops.findIndex(
      (o) => o.domain === record.domain && o.record.clientId === record.clientId && o.state !== "CONFLICT"
    );
    let expectedVersion = input.expectedVersion;
    if (prevIdx >= 0) {
      expectedVersion = ops[prevIdx].expectedVersion;
      ops.splice(prevIdx, 1);
    }

    const op: SyncOperation = {
      idempotencyKey: idem,
      ownerId: this.ownerId,
      domain: record.domain,
      kind,
      record,
      expectedVersion,
      attempts: 0,
      enqueuedAt: new Date(this.now()).toISOString(),
      nextAttemptAt: 0,
      state: "PENDING",
    };
    ops.push(op);
    this.save(ops);
    return { queued: true, op };
  }

  /** Procesa operaciones vencidas. Reentrante: llamadas concurrentes comparten la misma ejecución. */
  flush(transport: SyncTransport, opts: { isOnline?: boolean } = {}): Promise<FlushReport> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.doFlush(transport, opts).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async doFlush(transport: SyncTransport, opts: { isOnline?: boolean }): Promise<FlushReport> {
    const report: FlushReport = {
      attempted: 0, applied: 0, conflicts: 0, retryScheduled: 0, failed: 0, skippedOffline: false,
    };
    if (opts.isOnline === false) {
      report.skippedOffline = true;
      return report;
    }

    const nowMs = this.now();
    const all = this.load();
    const due = all.filter(
      (o) => (o.state === "PENDING" || o.state === "RETRY_WAIT") && o.nextAttemptAt <= nowMs
    );
    const byDomain = new Map<SyncEntityDomain, SyncOperation[]>();
    for (const o of due) byDomain.set(o.domain, [...(byDomain.get(o.domain) ?? []), o]);

    for (const [domain, ops] of byDomain) {
      const batchSize = this.adapters.get(domain)?.maxBatch ?? 50;
      for (let i = 0; i < ops.length; i += batchSize) {
        const batch = ops.slice(i, i + batchSize);
        report.attempted += batch.length;
        let current = this.load(); // relectura: respeta cambios hechos durante el await previo
        try {
          const res = await transport(domain, batch);
          const applied = new Set(res.applied);
          const conflictMap = new Map(res.conflicts.map((c) => [c.clientId, c]));
          current = this.load();
          const next: SyncOperation[] = [];
          for (const o of current) {
            const inBatch = batch.find((b) => b.idempotencyKey === o.idempotencyKey);
            if (!inBatch) { next.push(o); continue; }
            const cid = o.record.clientId;
            const conflict = conflictMap.get(cid);
            if (applied.has(cid)) { report.applied += 1; continue; }
            if (conflict) {
              // Replay idempotente: ack perdido; el remoto ya contiene exactamente este contenido.
              if (
                conflict.remoteRecord &&
                conflict.remoteRecord.version >= o.record.version &&
                computePayloadHash(conflict.remoteRecord.payload) === computePayloadHash(o.record.payload) &&
                Boolean(conflict.remoteRecord.deletedAt) === Boolean(o.record.deletedAt)
              ) { report.applied += 1; continue; }
              report.conflicts += 1;
              next.push({
                ...o, state: "CONFLICT", attempts: o.attempts + 1,
                conflict: { reason: conflict.reason, remoteRecord: conflict.remoteRecord },
              });
              continue;
            }
            // Sin ack ni conflicto: no se asume éxito; se reintenta.
            report.retryScheduled += 1;
            next.push(this.scheduleRetry(o, "Respuesta sin confirmación del registro."));
          }
          this.save(next);
        } catch (err) {
          const retryable = err instanceof TransportError ? err.retryable : true;
          const message = err instanceof Error ? err.message : "Error desconocido";
          const next = current.map((o) => {
            if (!batch.some((b) => b.idempotencyKey === o.idempotencyKey)) return o;
            if (!retryable) { report.failed += 1; return { ...o, state: "FAILED_PERMANENT" as const, attempts: o.attempts + 1, lastError: message }; }
            report.retryScheduled += 1;
            return this.scheduleRetry(o, message);
          });
          this.save(next);
        }
      }
    }
    return report;
  }

  private scheduleRetry(o: SyncOperation, message: string): SyncOperation {
    const attempts = o.attempts + 1;
    return {
      ...o, attempts, state: "RETRY_WAIT", lastError: message,
      nextAttemptAt: this.now() + computeBackoffMs(attempts),
    };
  }

  /** Reintento manual de operaciones en FAILED_PERMANENT (acción explícita del usuario). */
  retryFailed(): number {
    let n = 0;
    const ops = this.load().map((o) => {
      if (o.state !== "FAILED_PERMANENT") return o;
      n += 1;
      return { ...o, state: "PENDING" as const, nextAttemptAt: 0, lastError: undefined };
    });
    this.save(ops);
    return n;
  }

  /** Resuelve un conflicto explícito. Nunca descarta datos locales sin decisión del usuario. */
  resolveConflict(domain: SyncEntityDomain, clientId: string, strategy: ConflictStrategy): SyncOperation[] {
    const ops = this.load();
    const idx = ops.findIndex((o) => o.domain === domain && o.record.clientId === clientId && o.state === "CONFLICT");
    if (idx < 0) throw new SyncCoreError("NO_CONFLICT", "No hay conflicto pendiente para ese registro.");
    const op = ops[idx];
    const remote = op.conflict?.remoteRecord;
    ops.splice(idx, 1);
    this.save(ops);

    if (strategy === "keep_remote") return []; // el llamador aplica el remoto localmente

    if (strategy === "keep_local") {
      const nextVersion = Math.max(op.record.version, remote?.version ?? op.expectedVersion ?? 0) + 1;
      const rec = { ...op.record, version: nextVersion, updatedAt: new Date(this.now()).toISOString() };
      const r = this.enqueue({ record: rec, kind: op.kind, expectedVersion: remote?.version ?? op.expectedVersion });
      return r.op ? [r.op] : [];
    }

    // keep_both: copia local con nuevo clientId (inserción), el remoto permanece intacto.
    const base = remote ?? { ...op.record, version: op.record.version };
    const [, copy] = resolveSyncConflict(
      { clientId, domain, localRecord: op.record, remoteRecord: base, reason: "", resolutionOptions: ["keep_local", "keep_remote", "keep_both"] },
      "keep_both"
    );
    const r = this.enqueue({ record: { ...copy, deletedAt: null }, kind: "upsert" });
    return r.op ? [r.op] : [];
  }

  getStatus(isOnline = true): SyncStatusSummary {
    const ops = this.load();
    const byDomain: SyncStatusSummary["byDomain"] = {};
    let pending = 0, retrying = 0, conflicts = 0, failed = 0;
    for (const o of ops) {
      const d = (byDomain[o.domain] ??= { pending: 0, conflicts: 0, failed: 0 });
      if (o.state === "PENDING") { pending += 1; d.pending += 1; }
      else if (o.state === "RETRY_WAIT") { retrying += 1; d.pending += 1; }
      else if (o.state === "CONFLICT") { conflicts += 1; d.conflicts += 1; }
      else { failed += 1; d.failed += 1; }
    }
    let label: SyncStatusLabel = "SINCRONIZADO";
    if (conflicts > 0) label = "CONFLICTO_REQUIERE_REVISION";
    else if (failed > 0) label = "ERROR_RECUPERABLE";
    else if (!isOnline && pending + retrying > 0) label = "SIN_CONEXION";
    else if (pending + retrying > 0) label = "PENDIENTE_DE_SINCRONIZAR";
    return { label, pending, retrying, conflicts, failed, byDomain };
  }
}

/** Almacén en memoria para pruebas deterministas. */
export function createMemoryStore(): KeyValueStore & { dump(): Record<string, string> } {
  const m = new Map<string, string>();
  return {
    getItem: (k) => (m.has(k) ? (m.get(k) as string) : null),
    setItem: (k, v) => { m.set(k, v); },
    dump: () => Object.fromEntries(m),
  };
}
