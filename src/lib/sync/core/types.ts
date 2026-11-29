/**
 * OAKHAVEN SYNC CORE — contratos tipados.
 * Reutiliza el sobre (`SyncRecordEnvelope`), dominios y etiquetas del motor Fase 8.
 */
import type {
  SyncEntityDomain,
  SyncRecordEnvelope,
  SyncStatusLabel,
} from "../universal-sync-engine.ts";

export type { SyncEntityDomain, SyncRecordEnvelope, SyncStatusLabel };

export type SyncOpKind = "upsert" | "delete";

/** Estados persistentes reales de una operación pendiente (las sincronizadas se eliminan). */
export type SyncOpState = "PENDING" | "IN_FLIGHT" | "RETRY_WAIT" | "CONFLICT" | "FAILED_PERMANENT";

export interface SyncOperation {
  idempotencyKey: string;
  ownerId: string;
  domain: SyncEntityDomain;
  kind: SyncOpKind;
  record: SyncRecordEnvelope;
  /** Versión remota sobre la que se basó la edición (CAS). undefined = inserción. */
  expectedVersion?: number;
  attempts: number;
  enqueuedAt: string;
  nextAttemptAt: number;
  /** Concesión de envío: si expira (pestaña cerrada/crash) la op vuelve a PENDING y se reenvía (idempotente). */
  leaseUntil?: number;
  state: SyncOpState;
  lastError?: string;
  conflict?: { reason: string; remoteRecord?: SyncRecordEnvelope };
}

/** Almacenamiento clave-valor síncrono (localStorage / safeLocalStorage / memoria). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface TransportConflict {
  clientId: string;
  reason: string;
  remoteRecord?: SyncRecordEnvelope;
}

export interface TransportResult {
  /** clientIds aplicados con éxito en la nube. */
  applied: string[];
  conflicts: TransportConflict[];
}

export class TransportError extends Error {
  retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = "TransportError";
    this.retryable = retryable;
  }
}

export type SyncTransport = (domain: SyncEntityDomain, ops: SyncOperation[]) => Promise<TransportResult>;

/** Adaptador por entidad: valida el payload y define límites de lote. Sin acceso a red. */
export interface EntityAdapter {
  domain: SyncEntityDomain;
  maxBatch: number;
  serverConfirmsReplays?: boolean;
  /** Devuelve un mensaje de error o null si el payload es válido. */
  validate(record: SyncRecordEnvelope): string | null;
}

export interface SyncStatusSummary {
  label: SyncStatusLabel;
  /** Operaciones con envío en curso (estado visible "Sincronizando"). */
  inFlight: number;
  pending: number;
  retrying: number;
  conflicts: number;
  failed: number;
  byDomain: Record<string, { pending: number; conflicts: number; failed: number }>;
}

export interface FlushReport {
  attempted: number;
  applied: number;
  conflicts: number;
  retryScheduled: number;
  failed: number;
  skippedOffline: boolean;
  /** Otra pestaña/instancia ya está sincronizando este propietario. */
  skippedLocked: boolean;
}
