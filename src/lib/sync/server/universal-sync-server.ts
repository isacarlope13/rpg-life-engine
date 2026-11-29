/**
 * OAKHAVEN RELEASE B — SERVIDOR CAS + IDEMPOTENCIA PARA DOMINIOS UNIVERSALES
 * ==========================================================================
 * Reutiliza el mismo patrón certificado del piloto de Gimnasio (`gym-sync-server.ts`):
 *  - Aislamiento estricto por propietario (`userId` del servidor, nunca del cliente).
 *  - Compare-And-Swap (CAS) por `expectedVersion` (cero sobrescrituras silenciosas).
 *  - Replay idempotente: reintentos con el mismo contenido/estado se reconocen sin duplicar.
 *  - Protección de tombstones: no se permite editar un registro eliminado sin `restore: true`.
 *  - Paginación determinista por cursor (`updatedAt|clientId`) para activos y papelera.
 */
import { computePayloadHash, type SyncRecordEnvelope } from "../universal-sync-engine.ts";

export type ReleaseBDomain = "work_projects" | "work_tasks" | "reading_books";

export interface UniversalStoredRow {
  ownerId: string;
  domain: ReleaseBDomain;
  clientId: string;
  version: number;
  payload: Record<string, unknown>;
  payloadHash: string;
  deletedAt: string | null;
  updatedAt: string;
  lastAction: "create" | "edit" | "delete" | "restore";
}

export interface UniversalSyncStore {
  getByClientId(ownerId: string, domain: ReleaseBDomain, clientId: string): Promise<UniversalStoredRow | null>;
  insertNew(row: UniversalStoredRow): Promise<{ inserted: boolean }>;
  updateCas(params: {
    ownerId: string;
    domain: ReleaseBDomain;
    clientId: string;
    expectedVersion: number;
    nextRow: Omit<UniversalStoredRow, "ownerId" | "domain" | "clientId">;
    requireDeleted: boolean;
  }): Promise<{ updated: boolean }>;
  listPage(params: {
    ownerId: string;
    domain: ReleaseBDomain;
    view: "active" | "trash";
    limit?: number;
    cursor?: string | null;
  }): Promise<{ records: UniversalStoredRow[]; nextCursor: string | null }>;
}

export interface UniversalSyncRecordInput extends SyncRecordEnvelope {
  expectedVersion?: number;
  restore?: boolean;
}

export interface UniversalSyncApplyResult {
  applied: string[];
  replayed: string[];
  serverVersions: Record<string, number>;
  conflicts: Array<{
    clientId: string;
    reason: string;
    remoteRecord?: SyncRecordEnvelope;
  }>;
}

function toEnvelope(row: UniversalStoredRow): SyncRecordEnvelope {
  return {
    clientId: row.clientId,
    ownerId: row.ownerId,
    domain: row.domain as SyncRecordEnvelope["domain"],
    version: row.version,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
    payload: row.payload,
  };
}

export function sanitizeDomainPayload(domain: ReleaseBDomain, raw: Record<string, unknown>): Record<string, unknown> {
  if (domain === "work_projects") {
    return {
      name: String(raw.name ?? "Proyecto").trim().slice(0, 180) || "Proyecto",
      description: String(raw.description ?? "").slice(0, 800),
      methodology: ["none", "scrum", "kanban", "lean"].includes(String(raw.methodology))
        ? String(raw.methodology)
        : "kanban",
      currentStage: String(raw.currentStage ?? "En progreso").slice(0, 80),
      status: ["active", "completed", "on_hold", "archived"].includes(String(raw.status))
        ? String(raw.status)
        : "active",
      workScope: raw.workScope === "personal" ? "personal" : "professional",
    };
  }
  if (domain === "work_tasks") {
    return {
      projectId: String(raw.projectId ?? "").trim().slice(0, 120),
      title: String(raw.title ?? "Tarea").trim().slice(0, 200) || "Tarea",
      status: ["todo", "in_progress", "done"].includes(String(raw.status)) ? String(raw.status) : "todo",
      priority: ["low", "medium", "high"].includes(String(raw.priority)) ? String(raw.priority) : "medium",
    };
  }
  // reading_books
  const totalPages = Math.max(0, Math.min(50000, Math.floor(Number(raw.totalPages) || 0)));
  const pagesRead = Math.max(0, Math.min(totalPages || 50000, Math.floor(Number(raw.pagesRead) || 0)));
  const rawNotes = Array.isArray(raw.readingNotes) ? raw.readingNotes.slice(0, 200) : [];
  const readingNotes = rawNotes
    .filter((n): n is Record<string, unknown> => Boolean(n && typeof n === "object"))
    .map((n) => ({
      id: String(n.id ?? "").slice(0, 80),
      text: String(n.text ?? "").slice(0, 1000),
      ...(typeof n.page === "number" && Number.isFinite(n.page) ? { page: Math.max(0, Math.floor(n.page)) } : {}),
      createdAt: String(n.createdAt ?? ""),
    }));
  return {
    title: String(raw.title ?? "Libro").trim().slice(0, 200) || "Libro",
    author: String(raw.author ?? "").trim().slice(0, 160),
    totalPages,
    pagesRead,
    status: ["wishlist", "reading", "finished", "archived"].includes(String(raw.status))
      ? String(raw.status)
      : "reading",
    readingNotes,
  };
}

export async function applyUniversalSyncRecords(
  store: UniversalSyncStore,
  ownerId: string,
  domain: ReleaseBDomain,
  records: UniversalSyncRecordInput[],
  nowIso = () => new Date().toISOString()
): Promise<UniversalSyncApplyResult> {
  const applied: string[] = [];
  const replayed: string[] = [];
  const serverVersions: Record<string, number> = {};
  const conflicts: UniversalSyncApplyResult["conflicts"] = [];

  for (const rec of records) {
    const clientId = String(rec.clientId || "").trim().slice(0, 120);
    if (!clientId) continue;

    // Aislamiento estricto por propietario: rechazar suplantación explícita
    if (rec.ownerId && rec.ownerId !== ownerId) {
      conflicts.push({ clientId, reason: "Aislamiento de propietario: ownerId no coincide con la sesión autenticada." });
      continue;
    }

    const sanitized = sanitizeDomainPayload(domain, rec.payload ?? {});
    const payloadHash = computePayloadHash(sanitized);
    const isDelete = Boolean(rec.deletedAt);
    const isRestore = Boolean(rec.restore) && !isDelete;
    const expected = typeof rec.expectedVersion === "number" && rec.expectedVersion >= 1 ? Math.floor(rec.expectedVersion) : null;

    if (expected === null) {
      // Creación inicial (versión 1)
      const row: UniversalStoredRow = {
        ownerId,
        domain,
        clientId,
        version: 1,
        payload: sanitized,
        payloadHash,
        deletedAt: isDelete ? (rec.deletedAt ?? nowIso()) : null,
        updatedAt: nowIso(),
        lastAction: isDelete ? "delete" : "create",
      };
      const ins = await store.insertNew(row);
      if (ins.inserted) {
        applied.push(clientId);
        serverVersions[clientId] = 1;
        continue;
      }
      // Ya existe: comprobar replay idempotente vs conflicto concurrente
      const existing = await store.getByClientId(ownerId, domain, clientId);
      if (existing && existing.version === 1 && existing.payloadHash === payloadHash && Boolean(existing.deletedAt) === isDelete) {
        applied.push(clientId);
        replayed.push(clientId);
        serverVersions[clientId] = existing.version;
      } else {
        conflicts.push({
          clientId,
          reason: "Conflicto de creación concurrente: el registro ya existe con otro estado.",
          remoteRecord: existing ? toEnvelope(existing) : undefined,
        });
      }
      continue;
    }

    // Mutación CAS sobre versión existente
    const existing = await store.getByClientId(ownerId, domain, clientId);
    if (!existing) {
      conflicts.push({ clientId, reason: "Registro no encontrado para actualización CAS." });
      continue;
    }

    // Detección de replay idempotente tras pérdida de ACK (versión ya avanzó a expected + 1 con el mismo efecto)
    if (existing.version === expected + 1) {
      const sameDelete = isDelete && Boolean(existing.deletedAt) && existing.lastAction === "delete";
      const sameRestore = isRestore && !existing.deletedAt && existing.lastAction === "restore";
      const sameEdit = !isDelete && !isRestore && !existing.deletedAt && existing.payloadHash === payloadHash;
      if (sameDelete || sameRestore || sameEdit) {
        applied.push(clientId);
        replayed.push(clientId);
        serverVersions[clientId] = existing.version;
        continue;
      }
    }

    // Protección de tombstones: no se permite editar un registro eliminado sin restore explícito
    if (existing.deletedAt && !isRestore) {
      conflicts.push({
        clientId,
        reason: "Tombstone protegido: el registro está en la papelera y requiere restauración explícita.",
        remoteRecord: toEnvelope(existing),
      });
      continue;
    }

    const nextRow: Omit<UniversalStoredRow, "ownerId" | "domain" | "clientId"> = {
      version: expected + 1,
      payload: isDelete || isRestore ? existing.payload : sanitized,
      payloadHash: isDelete || isRestore ? existing.payloadHash : payloadHash,
      deletedAt: isDelete ? (rec.deletedAt ?? nowIso()) : null,
      updatedAt: nowIso(),
      lastAction: isDelete ? "delete" : isRestore ? "restore" : "edit",
    };

    const upd = await store.updateCas({
      ownerId,
      domain,
      clientId,
      expectedVersion: expected,
      nextRow,
      requireDeleted: isRestore,
    });
    if (upd.updated) {
      applied.push(clientId);
      serverVersions[clientId] = expected + 1;
    } else {
      const latest = await store.getByClientId(ownerId, domain, clientId);
      conflicts.push({
        clientId,
        reason: "Conflicto CAS: otro dispositivo actualizó este registro antes.",
        remoteRecord: latest ? toEnvelope(latest) : undefined,
      });
    }
  }

  return { applied, replayed, serverVersions, conflicts };
}

/** Implementación en memoria de `UniversalSyncStore` para pruebas deterministas y aislamiento de cuentas. */
export class InMemoryUniversalSyncStore implements UniversalSyncStore {
  private rows = new Map<string, UniversalStoredRow>();

  private key(ownerId: string, domain: ReleaseBDomain, clientId: string) {
    return `${ownerId}::${domain}::${clientId}`;
  }

  async getByClientId(ownerId: string, domain: ReleaseBDomain, clientId: string) {
    const row = this.rows.get(this.key(ownerId, domain, clientId));
    return row ? { ...row, payload: { ...row.payload } } : null;
  }

  async insertNew(row: UniversalStoredRow) {
    const k = this.key(row.ownerId, row.domain, row.clientId);
    if (this.rows.has(k)) return { inserted: false };
    this.rows.set(k, { ...row, payload: { ...row.payload } });
    return { inserted: true };
  }

  async updateCas(params: {
    ownerId: string;
    domain: ReleaseBDomain;
    clientId: string;
    expectedVersion: number;
    nextRow: Omit<UniversalStoredRow, "ownerId" | "domain" | "clientId">;
    requireDeleted: boolean;
  }) {
    const k = this.key(params.ownerId, params.domain, params.clientId);
    const cur = this.rows.get(k);
    if (!cur || cur.version !== params.expectedVersion) return { updated: false };
    if (params.requireDeleted && !cur.deletedAt) return { updated: false };
    if (!params.requireDeleted && cur.deletedAt) return { updated: false };
    this.rows.set(k, {
      ownerId: params.ownerId,
      domain: params.domain,
      clientId: params.clientId,
      ...params.nextRow,
      payload: { ...params.nextRow.payload },
    });
    return { updated: true };
  }

  async listPage(params: {
    ownerId: string;
    domain: ReleaseBDomain;
    view: "active" | "trash";
    limit?: number;
    cursor?: string | null;
  }) {
    const limit = Math.max(1, Math.min(100, params.limit ?? 50));
    const matching = [...this.rows.values()]
      .filter((r) => r.ownerId === params.ownerId && r.domain === params.domain && (params.view === "trash" ? Boolean(r.deletedAt) : !r.deletedAt))
      .sort((a, b) => (b.updatedAt + "|" + b.clientId).localeCompare(a.updatedAt + "|" + a.clientId));

    const startIdx = params.cursor
      ? matching.findIndex((r) => `${r.updatedAt}|${r.clientId}` < params.cursor!)
      : 0;
    const slice = startIdx === -1 ? [] : matching.slice(startIdx, startIdx + limit);
    const hasMore = startIdx !== -1 && startIdx + limit < matching.length;
    const last = slice[slice.length - 1];
    return {
      records: slice.map((r) => ({ ...r, payload: { ...r.payload } })),
      nextCursor: hasMore && last ? `${last.updatedAt}|${last.clientId}` : null,
    };
  }
}
