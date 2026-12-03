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

export type ReleaseBDomain =
  | "work_projects"
  | "work_tasks"
  | "reading_books"
  | "journal_notes"
  | "calendar_events"
  | "habit_definitions"
  | "habit_completions"
  | "cinema_entries"
  | "wishlist_items"
  | "ink_notebooks"
  | "ink_pages"
  | "rubik_solves"
  | "learning_resources"
  | "knitting_projects";

export interface UniversalStoredRow {
  ownerId: string;
  domain: ReleaseBDomain;
  clientId: string;
  version: number;
  payload: Record<string, unknown>;
  payloadHash: string;
  deletedAt: string | null;
  purgedAt?: string | null;
  updatedAt: string;
  lastAction: "create" | "edit" | "delete" | "restore" | "purge";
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
  purge?: boolean;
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
      currentStage: String(raw.currentStage ?? raw.current_stage ?? "En progreso").slice(0, 80),
      status: ["active", "completed", "on_hold", "archived"].includes(String(raw.status))
        ? String(raw.status)
        : "active",
      workScope: (raw.workScope ?? raw.work_scope) === "personal" ? "personal" : "professional",
      dueDate: typeof (raw.dueDate ?? raw.due_date) === "string" ? String(raw.dueDate ?? raw.due_date).slice(0, 40) : null,
      progressPercent: Math.max(0, Math.min(100, Math.floor(Number(raw.progressPercent ?? raw.progress_percent) || 0))),
    };
  }
  if (domain === "work_tasks") {
    const status = ["todo", "in_progress", "done"].includes(String(raw.status ?? raw.stage))
      ? String(raw.status ?? raw.stage)
      : "todo";
    return {
      projectId: String(raw.projectId ?? raw.project_client_id ?? "").trim().slice(0, 120),
      title: String(raw.title ?? "Tarea").trim().slice(0, 200) || "Tarea",
      description: String(raw.description ?? "").slice(0, 800),
      status,
      priority: ["low", "medium", "high"].includes(String(raw.priority)) ? String(raw.priority) : "medium",
      dueDate: typeof (raw.dueDate ?? raw.due_date) === "string" ? String(raw.dueDate ?? raw.due_date).slice(0, 40) : null,
      isCompleted: typeof (raw.isCompleted ?? raw.is_completed) === "boolean"
        ? Boolean(raw.isCompleted ?? raw.is_completed)
        : status === "done",
    };
  }
  if (domain === "journal_notes") {
    const rawTags = Array.isArray(raw.tags) ? raw.tags.slice(0, 30) : [];
    return {
      title: String(raw.title ?? "Nota").trim().slice(0, 200) || "Nota",
      content: String(raw.content ?? "").slice(0, 20000),
      category: String(raw.category ?? "general").trim().slice(0, 60) || "general",
      tags: rawTags.map((t) => String(t).trim().slice(0, 40)).filter(Boolean),
      entryDate: String(raw.entryDate ?? raw.entry_date ?? new Date().toISOString().slice(0, 10)).slice(0, 10),
      isPrivate: raw.isPrivate === undefined && raw.is_private === undefined ? true : Boolean(raw.isPrivate ?? raw.is_private),
      archivedAt: typeof (raw.archivedAt ?? raw.archived_at) === "string" ? String(raw.archivedAt ?? raw.archived_at) : null,
    };
  }
  if (domain === "calendar_events") {
    const startAt = String(raw.startAt ?? raw.start_at ?? new Date().toISOString());
    const endAt = String(raw.endAt ?? raw.end_at ?? startAt);
    const rawEx = Array.isArray(raw.recurrenceExceptions ?? raw.recurrence_exceptions)
      ? ((raw.recurrenceExceptions ?? raw.recurrence_exceptions) as unknown[]).slice(0, 200)
      : [];
    return {
      title: String(raw.title ?? "Evento").trim().slice(0, 200) || "Evento",
      description: String(raw.description ?? "").slice(0, 2000),
      startAt,
      endAt,
      allDay: Boolean(raw.allDay ?? raw.all_day),
      timezone: String(raw.timezone ?? "America/Bogota").slice(0, 60) || "America/Bogota",
      recurrenceRule: typeof (raw.recurrenceRule ?? raw.recurrence_rule) === "string"
        ? String(raw.recurrenceRule ?? raw.recurrence_rule).slice(0, 240)
        : null,
      recurrenceExceptions: rawEx.map((e) => String(e).slice(0, 40)).filter(Boolean),
      status: String(raw.status) === "cancelled" ? "cancelled" : "confirmed",
    };
  }
  if (domain === "habit_definitions") {
    return {
      name: String(raw.name ?? "Hábito").trim().slice(0, 160) || "Hábito",
      frequency: ["daily", "weekly", "custom"].includes(String(raw.frequency)) ? String(raw.frequency) : "daily",
      targetDaysPerWeek: Math.max(1, Math.min(7, Math.floor(Number(raw.targetDaysPerWeek ?? raw.target_days_per_week) || 7))),
      timezone: String(raw.timezone ?? "America/Bogota").slice(0, 60) || "America/Bogota",
      archivedAt: typeof (raw.archivedAt ?? raw.archived_at) === "string" ? String(raw.archivedAt ?? raw.archived_at) : null,
    };
  }
  if (domain === "habit_completions") {
    return {
      habitId: String(raw.habitId ?? raw.habit_client_id ?? "").trim().slice(0, 120),
      occurrenceDate: String(raw.occurrenceDate ?? raw.occurrence_date ?? new Date().toISOString().slice(0, 10)).slice(0, 10),
      completed: raw.completed === undefined ? true : Boolean(raw.completed),
      notes: String(raw.notes ?? "").slice(0, 600),
    };
  }
  if (domain === "cinema_entries") {
    const ratingVal = raw.rating !== undefined && raw.rating !== null ? Math.max(1, Math.min(5, Math.floor(Number(raw.rating)))) : null;
    return {
      title: String(raw.title ?? "Título").trim().slice(0, 200) || "Título",
      kind: ["movie", "series", "musical"].includes(String(raw.kind)) ? String(raw.kind) : "movie",
      status: ["watchlist", "watching", "watched", "favorite"].includes(String(raw.status)) ? String(raw.status) : "watchlist",
      rating: Number.isFinite(ratingVal) ? ratingVal : null,
      season: raw.season !== undefined && raw.season !== null ? Math.max(0, Math.floor(Number(raw.season) || 0)) : null,
      episode: raw.episode !== undefined && raw.episode !== null ? Math.max(0, Math.floor(Number(raw.episode) || 0)) : null,
      favoriteSongOrScene: typeof (raw.favoriteSongOrScene ?? raw.favorite_song_or_scene) === "string"
        ? String(raw.favoriteSongOrScene ?? raw.favorite_song_or_scene).slice(0, 400)
        : null,
      notes: String(raw.notes ?? "").slice(0, 2000),
      watchedAt: typeof (raw.watchedAt ?? raw.watched_at) === "string" ? String(raw.watchedAt ?? raw.watched_at) : null,
      isFavorite: Boolean(raw.isFavorite ?? raw.is_favorite),
    };
  }
  if (domain === "wishlist_items") {
    return {
      name: String(raw.name ?? "Deseo").trim().slice(0, 200) || "Deseo",
      costGp: Math.max(1, Math.floor(Number(raw.costGp ?? raw.cost_gp) || 1)),
      priority: Math.max(1, Math.min(5, Math.floor(Number(raw.priority) || 3))),
      url: typeof raw.url === "string" ? raw.url.slice(0, 500) : null,
      category: String(raw.category ?? "general").trim().slice(0, 80) || "general",
      notes: String(raw.notes ?? "").slice(0, 1000),
      isRedeemed: Boolean(raw.isRedeemed ?? raw.is_redeemed),
      redeemedAt: typeof (raw.redeemedAt ?? raw.redeemed_at) === "string" ? String(raw.redeemedAt ?? raw.redeemed_at) : null,
    };
  }
  if (domain === "ink_notebooks") {
    return {
      title: String(raw.title ?? "Cuaderno").trim().slice(0, 180) || "Cuaderno",
      coverColor: String(raw.coverColor ?? raw.cover_color ?? "#3A2E2B").slice(0, 32),
      category: String(raw.category ?? "general").trim().slice(0, 60) || "general",
      archivedAt: typeof (raw.archivedAt ?? raw.archived_at) === "string" ? String(raw.archivedAt ?? raw.archived_at) : null,
    };
  }
  if (domain === "ink_pages") {
    return {
      notebookId: String(raw.notebookId ?? raw.notebook_client_id ?? "").trim().slice(0, 120),
      pageNumber: Math.max(1, Math.floor(Number(raw.pageNumber ?? raw.page_number) || 1)),
      title: String(raw.title ?? "Página").trim().slice(0, 180) || "Página",
      strokes: Array.isArray(raw.strokes) ? raw.strokes.slice(0, 5000) : [],
      textBlocks: Array.isArray(raw.textBlocks ?? raw.text_blocks) ? ((raw.textBlocks ?? raw.text_blocks) as unknown[]).slice(0, 500) : [],
      attachments: Array.isArray(raw.attachments) ? raw.attachments.slice(0, 100) : [],
    };
  }
  if (domain === "rubik_solves") {
    return {
      cubeType: String(raw.cubeType ?? raw.cube_type ?? "3x3").slice(0, 20),
      cubeModel: typeof (raw.cubeModel ?? raw.cube_model) === "string" ? String(raw.cubeModel ?? raw.cube_model).slice(0, 100) : null,
      timeSeconds: Math.max(0.01, Number(raw.timeSeconds ?? raw.time_seconds) || 0.01),
      penalty: ["NONE", "+2", "DNF"].includes(String(raw.penalty).toUpperCase()) ? String(raw.penalty).toUpperCase() : "NONE",
      scramble: String(raw.scramble ?? "").slice(0, 400),
      isPb: Boolean(raw.isPb ?? raw.is_pb),
      ao5After: raw.ao5After !== undefined && raw.ao5After !== null ? Number(raw.ao5After) : raw.ao5_after !== undefined && raw.ao5_after !== null ? Number(raw.ao5_after) : null,
      ao12After: raw.ao12After !== undefined && raw.ao12After !== null ? Number(raw.ao12After) : raw.ao12_after !== undefined && raw.ao12_after !== null ? Number(raw.ao12_after) : null,
      algorithmPracticed: typeof (raw.algorithmPracticed ?? raw.algorithm_practiced) === "string" ? String(raw.algorithmPracticed ?? raw.algorithm_practiced).slice(0, 120) : null,
    };
  }
  if (domain === "learning_resources") {
    const rawTags = Array.isArray(raw.tags) ? raw.tags.slice(0, 30) : [];
    return {
      buildingId: String(raw.buildingId ?? raw.building_id ?? "biblioteca").slice(0, 60),
      resourceCategory: String(raw.resourceCategory ?? raw.resource_category ?? "study").slice(0, 60),
      title: String(raw.title ?? "Recurso").trim().slice(0, 180) || "Recurso",
      description: String(raw.description ?? "").slice(0, 2000),
      externalUrl: typeof (raw.externalUrl ?? raw.external_url) === "string" ? String(raw.externalUrl ?? raw.external_url).slice(0, 500) : null,
      tags: rawTags.map((t) => String(t).trim().slice(0, 40)).filter(Boolean),
      progressPercent: Math.max(0, Math.min(100, Math.floor(Number(raw.progressPercent ?? raw.progress_percent) || 0))),
    };
  }
  if (domain === "knitting_projects") {
    const rawStatus = String(raw.status ?? "in_progress");
    const safeStatus = ["in_progress", "paused", "completed", "archived"].includes(rawStatus)
      ? rawStatus
      : "in_progress";
    const linkedSnapshot =
      raw.linkedPatternSnapshot ?? raw.linked_pattern_snapshot ?? raw.linked_filet_pattern ?? null;
    return {
      name: String(raw.name ?? "Proyecto de Tejido").trim().slice(0, 180) || "Proyecto de Tejido",
      technique: String(raw.technique ?? "Crochet").trim().slice(0, 60) || "Crochet",
      totalRowsTarget: Math.max(1, Math.min(100000, Math.floor(Number(raw.totalRowsTarget ?? raw.total_rows_target) || 50))),
      completedRows: Math.max(0, Math.min(100000, Math.floor(Number(raw.completedRows ?? raw.completed_rows) || 0))),
      yarnDetails: String(raw.yarnDetails ?? raw.yarn_details ?? "").slice(0, 500),
      status: safeStatus,
      linkedPatternId: typeof (raw.linkedPatternId ?? raw.linked_pattern_id) === "string"
        ? String(raw.linkedPatternId ?? raw.linked_pattern_id).slice(0, 120)
        : null,
      linkedPatternVersionId: typeof (raw.linkedPatternVersionId ?? raw.linked_pattern_version_id) === "string"
        ? String(raw.linkedPatternVersionId ?? raw.linked_pattern_version_id).slice(0, 120)
        : null,
      linkedPatternSnapshot:
        linkedSnapshot && typeof linkedSnapshot === "object"
          ? (linkedSnapshot as Record<string, unknown>)
          : null,
    };
  }
  // reading_books
  const totalPages = Math.max(0, Math.min(50000, Math.floor(Number(raw.totalPages ?? raw.total_pages) || 0)));
  const pagesRead = Math.max(0, Math.min(totalPages || 50000, Math.floor(Number(raw.pagesRead ?? raw.pages_read) || 0)));
  const rawNotes = Array.isArray(raw.readingNotes ?? raw.reading_notes)
    ? ((raw.readingNotes ?? raw.reading_notes) as unknown[]).slice(0, 200)
    : [];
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
    category: String(raw.category ?? "General").trim().slice(0, 80) || "General",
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
    const isPurge = Boolean(rec.purge) && domain === "knitting_projects";
    const isDelete = Boolean(rec.deletedAt) && !isPurge;
    const isRestore = Boolean(rec.restore) && !isDelete && !isPurge;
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
      try {
        const ins = await store.insertNew(row);
        if (ins.inserted) {
          applied.push(clientId);
          serverVersions[clientId] = 1;
          continue;
        }
      } catch (err) {
        if (err instanceof UniversalStoreError && err.code === "23503") {
          conflicts.push({ clientId, reason: err.message });
          continue;
        }
        throw err;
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
      const samePurge = isPurge && Boolean(existing.purgedAt) && existing.lastAction === "purge";
      const sameDelete = isDelete && Boolean(existing.deletedAt) && existing.lastAction === "delete";
      const sameRestore = isRestore && !existing.deletedAt && existing.lastAction === "restore";
      const sameEdit = !isDelete && !isRestore && !isPurge && !existing.deletedAt && existing.payloadHash === payloadHash;
      if (samePurge || sameDelete || sameRestore || sameEdit) {
        applied.push(clientId);
        replayed.push(clientId);
        serverVersions[clientId] = existing.version;
        continue;
      }
    }

    // Protección de purgado definitivo: nunca puede restaurarse ni editarse
    if (existing.purgedAt) {
      conflicts.push({
        clientId,
        reason: "Registro purgado definitivamente: no puede editarse ni restaurarse.",
        remoteRecord: toEnvelope(existing),
      });
      continue;
    }

    // Protección de tombstones: no se permite editar un registro eliminado sin restore o purge explícito
    if (existing.deletedAt && !isRestore && !isPurge) {
      conflicts.push({
        clientId,
        reason: "Tombstone protegido: el registro está en la papelera y requiere restauración explícita.",
        remoteRecord: toEnvelope(existing),
      });
      continue;
    }

    // Purgado definitivo solo permitido sobre registros ya en papelera
    if (isPurge && !existing.deletedAt) {
      conflicts.push({
        clientId,
        reason: "Purgado definitivo requiere que el proyecto esté primero en la papelera.",
        remoteRecord: toEnvelope(existing),
      });
      continue;
    }

    const nextRow: Omit<UniversalStoredRow, "ownerId" | "domain" | "clientId"> = {
      version: expected + 1,
      payload: isDelete || isRestore || isPurge ? existing.payload : sanitized,
      payloadHash: isDelete || isRestore || isPurge ? existing.payloadHash : payloadHash,
      deletedAt: isPurge ? (existing.deletedAt ?? nowIso()) : isDelete ? (rec.deletedAt ?? nowIso()) : null,
      purgedAt: isPurge ? nowIso() : existing.purgedAt ?? null,
      updatedAt: nowIso(),
      lastAction: isPurge ? "purge" : isDelete ? "delete" : isRestore ? "restore" : "edit",
    };

    let upd: { updated: boolean };
    try {
      upd = await store.updateCas({
        ownerId,
        domain,
        clientId,
        expectedVersion: expected,
        nextRow,
        requireDeleted: isRestore || isPurge,
      });
    } catch (err) {
      if (err instanceof UniversalStoreError && err.code === "23503") {
        conflicts.push({ clientId, reason: err.message, remoteRecord: toEnvelope(existing) });
        continue;
      }
      throw err;
    }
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
      .filter((r) => !r.purgedAt && r.ownerId === params.ownerId && r.domain === params.domain && (params.view === "trash" ? Boolean(r.deletedAt) : !r.deletedAt))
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

export class UniversalStoreError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "UniversalStoreError";
    this.code = code;
  }
}

const DOMAIN_META: Record<ReleaseBDomain, { table: string; rpc: string; searchCol: string }> = {
  work_projects: { table: "work_projects", rpc: "apply_work_project", searchCol: "name" },
  work_tasks: { table: "work_project_tasks", rpc: "apply_work_task", searchCol: "title" },
  reading_books: { table: "reading_books", rpc: "apply_reading_book", searchCol: "title" },
  journal_notes: { table: "journal_notes", rpc: "apply_journal_note", searchCol: "title" },
  calendar_events: { table: "calendar_events", rpc: "apply_calendar_event", searchCol: "title" },
  habit_definitions: { table: "habit_definitions", rpc: "apply_habit_definition", searchCol: "name" },
  habit_completions: { table: "habit_completions", rpc: "apply_habit_completion", searchCol: "occurrence_date" },
  cinema_entries: { table: "cinema_entries", rpc: "apply_cinema_entry", searchCol: "title" },
  wishlist_items: { table: "wishlist_items", rpc: "apply_wishlist_item", searchCol: "name" },
  ink_notebooks: { table: "ink_notebooks", rpc: "apply_ink_notebook", searchCol: "title" },
  ink_pages: { table: "ink_pages", rpc: "apply_ink_page", searchCol: "title" },
  rubik_solves: { table: "rubik_solves", rpc: "apply_rubik_solve", searchCol: "cube_type" },
  learning_resources: { table: "building_resources", rpc: "apply_learning_resource", searchCol: "title" },
  knitting_projects: { table: "knitting_projects", rpc: "apply_knitting_project", searchCol: "name" },
};

function dbRowToStored(domain: ReleaseBDomain, ownerId: string, row: Record<string, unknown>): UniversalStoredRow {
  const payload = sanitizeDomainPayload(domain, row);
  return {
    ownerId,
    domain,
    clientId: String(row.client_id ?? row.id ?? ""),
    version: Math.max(1, Number(row.version ?? 1)),
    payload,
    payloadHash: computePayloadHash(payload),
    deletedAt: typeof row.deleted_at === "string" ? row.deleted_at : null,
    purgedAt: typeof row.purged_at === "string" ? row.purged_at : null,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : new Date().toISOString(),
    lastAction: (["create", "edit", "delete", "restore", "purge"].includes(String(row.last_action))
      ? String(row.last_action)
      : "edit") as UniversalStoredRow["lastAction"],
  };
}

export function universalRowToEnvelope(domain: ReleaseBDomain, ownerId: string, row: Record<string, unknown>): SyncRecordEnvelope {
  const stored = dbRowToStored(domain, ownerId, row);
  return {
    clientId: stored.clientId,
    remoteId: typeof row.id === "string" ? row.id : undefined,
    ownerId: stored.ownerId,
    domain: stored.domain as SyncRecordEnvelope["domain"],
    version: stored.version,
    updatedAt: stored.updatedAt,
    deletedAt: stored.deletedAt,
    payload: stored.payload,
  };
}

function payloadToRpcFields(domain: ReleaseBDomain, payload: Record<string, unknown>, deletedAt: string | null): Record<string, unknown> {
  if (domain === "work_projects") {
    return {
      name: payload.name,
      description: payload.description,
      methodology: payload.methodology,
      current_stage: payload.currentStage,
      status: payload.status,
      work_scope: payload.workScope,
      due_date: payload.dueDate ?? null,
      progress_percent: payload.progressPercent ?? 0,
      deleted_at: deletedAt,
    };
  }
  if (domain === "work_tasks") {
    return {
      project_client_id: payload.projectId,
      title: payload.title,
      description: payload.description ?? "",
      stage: payload.status,
      priority: payload.priority,
      due_date: payload.dueDate ?? null,
      is_completed: payload.isCompleted ?? payload.status === "done",
      deleted_at: deletedAt,
    };
  }
  if (domain === "journal_notes") {
    return {
      title: payload.title,
      content: payload.content ?? "",
      category: payload.category ?? "general",
      tags: payload.tags ?? [],
      entry_date: payload.entryDate,
      is_private: payload.isPrivate ?? true,
      archived_at: payload.archivedAt ?? null,
      deleted_at: deletedAt,
    };
  }
  if (domain === "calendar_events") {
    return {
      title: payload.title,
      description: payload.description ?? "",
      start_at: payload.startAt,
      end_at: payload.endAt,
      all_day: payload.allDay ?? false,
      timezone: payload.timezone ?? "America/Bogota",
      recurrence_rule: payload.recurrenceRule ?? null,
      recurrence_exceptions: payload.recurrenceExceptions ?? [],
      status: payload.status ?? "confirmed",
      deleted_at: deletedAt,
    };
  }
  if (domain === "habit_definitions") {
    return {
      name: payload.name,
      frequency: payload.frequency ?? "daily",
      target_days_per_week: payload.targetDaysPerWeek ?? 7,
      timezone: payload.timezone ?? "America/Bogota",
      archived_at: payload.archivedAt ?? null,
      deleted_at: deletedAt,
    };
  }
  if (domain === "habit_completions") {
    return {
      habit_client_id: payload.habitId,
      occurrence_date: payload.occurrenceDate,
      completed: payload.completed ?? true,
      notes: payload.notes ?? "",
      deleted_at: deletedAt,
    };
  }
  if (domain === "cinema_entries") {
    return {
      title: payload.title,
      kind: payload.kind ?? "movie",
      status: payload.status ?? "watchlist",
      rating: payload.rating ?? null,
      season: payload.season ?? null,
      episode: payload.episode ?? null,
      favorite_song_or_scene: payload.favoriteSongOrScene ?? null,
      notes: payload.notes ?? "",
      watched_at: payload.watchedAt ?? null,
      is_favorite: payload.isFavorite ?? false,
      deleted_at: deletedAt,
    };
  }
  if (domain === "wishlist_items") {
    return {
      name: payload.name,
      cost_gp: payload.costGp ?? 0,
      priority: payload.priority ?? 3,
      url: payload.url ?? null,
      category: payload.category ?? "general",
      notes: payload.notes ?? "",
      is_redeemed: payload.isRedeemed ?? false,
      redeemed_at: payload.redeemedAt ?? null,
      deleted_at: deletedAt,
    };
  }
  if (domain === "ink_notebooks") {
    return {
      title: payload.title,
      cover_color: payload.coverColor ?? "#3A2E2B",
      category: payload.category ?? "general",
      archived_at: payload.archivedAt ?? null,
      deleted_at: deletedAt,
    };
  }
  if (domain === "ink_pages") {
    return {
      notebook_client_id: payload.notebookId,
      page_number: payload.pageNumber ?? 1,
      title: payload.title ?? "Página",
      strokes: payload.strokes ?? [],
      text_blocks: payload.textBlocks ?? [],
      attachments: payload.attachments ?? [],
      deleted_at: deletedAt,
    };
  }
  if (domain === "rubik_solves") {
    return {
      cube_type: payload.cubeType ?? "3x3",
      cube_model: payload.cubeModel ?? null,
      time_seconds: payload.timeSeconds ?? 0.01,
      penalty: payload.penalty ?? "NONE",
      scramble: payload.scramble ?? "",
      is_pb: payload.isPb ?? false,
      ao5_after: payload.ao5After ?? null,
      ao12_after: payload.ao12After ?? null,
      algorithm_practiced: payload.algorithmPracticed ?? null,
      deleted_at: deletedAt,
    };
  }
  if (domain === "learning_resources") {
    return {
      building_id: payload.buildingId ?? "biblioteca",
      resource_category: payload.resourceCategory ?? "study",
      title: payload.title ?? "Recurso",
      description: payload.description ?? "",
      external_url: payload.externalUrl ?? null,
      tags: payload.tags ?? [],
      progress_percent: payload.progressPercent ?? 0,
      deleted_at: deletedAt,
    };
  }
  if (domain === "knitting_projects") {
    return {
      name: payload.name ?? "Proyecto de Tejido",
      technique: payload.technique ?? "Crochet",
      total_rows_target: payload.totalRowsTarget ?? 50,
      completed_rows: payload.completedRows ?? 0,
      yarn_details: payload.yarnDetails ?? "",
      status: payload.status ?? "in_progress",
      linked_pattern_id: payload.linkedPatternId ?? null,
      linked_pattern_version_id: payload.linkedPatternVersionId ?? null,
      linked_pattern_snapshot: payload.linkedPatternSnapshot ?? null,
      deleted_at: deletedAt,
    };
  }
  return {
    title: payload.title,
    author: payload.author,
    category: payload.category ?? "General",
    total_pages: payload.totalPages ?? 0,
    pages_read: payload.pagesRead ?? 0,
    status: payload.status ?? "reading",
    reading_notes: payload.readingNotes ?? [],
    deleted_at: deletedAt,
  };
}

interface SupabaseQueryLike {
  select(cols: string): SupabaseQueryLike;
  eq(col: string, val: unknown): SupabaseQueryLike;
  is(col: string, val: null): SupabaseQueryLike;
  not(col: string, op: string, val: null): SupabaseQueryLike;
  order(col: string, opts: { ascending: boolean }): SupabaseQueryLike;
  limit(n: number): SupabaseQueryLike;
  or(expr: string): SupabaseQueryLike;
  maybeSingle(): Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
  then: Promise<{ data: unknown; error: { code?: string; message?: string } | null }>["then"];
}

export interface SupabaseLikeClient {
  from(table: string): SupabaseQueryLike;
  rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
}

export function createSupabaseUniversalStore(
  rawDb: SupabaseLikeClient | { from(table: string): unknown; rpc(fn: string, args: Record<string, unknown>): unknown }
): UniversalSyncStore {
  const db = rawDb as SupabaseLikeClient;
  return {
    async getByClientId(ownerId, domain, clientId) {
      const { table } = DOMAIN_META[domain];
      const { data, error } = await db
        .from(table)
        .select("*")
        .eq("user_id", ownerId)
        .eq("client_id", clientId)
        .maybeSingle();
      if (error) throw new UniversalStoreError(error.message ?? "Error de lectura", error.code);
      if (!data) return null;
      return dbRowToStored(domain, ownerId, data as Record<string, unknown>);
    },

    async insertNew(row) {
      const { rpc } = DOMAIN_META[row.domain];
      const { data, error } = await db.rpc(rpc, {
        p_owner: row.ownerId,
        p_client_id: row.clientId,
        p_expected: null,
        p_action: row.lastAction,
        p_fields: payloadToRpcFields(row.domain, row.payload, row.deletedAt),
      });
      if (error) {
        if (error.code === "23503") {
          throw new UniversalStoreError(error.message ?? "Dependencia o proyecto padre inválido.", "23503");
        }
        throw new UniversalStoreError(error.message ?? "Error en RPC de creación", error.code);
      }
      return { inserted: Number(data) > 0 };
    },

    async updateCas({ ownerId, domain, clientId, expectedVersion, nextRow }) {
      const { rpc } = DOMAIN_META[domain];
      const { data, error } = await db.rpc(rpc, {
        p_owner: ownerId,
        p_client_id: clientId,
        p_expected: expectedVersion,
        p_action: nextRow.lastAction,
        p_fields: payloadToRpcFields(domain, nextRow.payload, nextRow.deletedAt),
      });
      if (error) {
        if (error.code === "23503") {
          throw new UniversalStoreError(error.message ?? "Dependencia activa impide esta operación.", "23503");
        }
        throw new UniversalStoreError(error.message ?? "Error en RPC CAS", error.code);
      }
      return { updated: Number(data) > 0 };
    },

    async listPage({ ownerId, domain, view, limit = 100, cursor }) {
      const { table } = DOMAIN_META[domain];
      const size = Math.max(1, Math.min(100, limit));
      const col = view === "trash" ? "deleted_at" : "updated_at";
      let query = db
        .from(table)
        .select("*")
        .eq("user_id", ownerId);
      query = view === "trash" ? query.not("deleted_at", "is", null) : query.is("deleted_at", null);
      if (domain === "knitting_projects") {
        query = query.is("purged_at", null);
      }
      query = query.order(col, { ascending: false }).order("id", { ascending: false }).limit(size + 1);
      if (cursor) {
        const [date, id] = cursor.split("|");
        if (date && id) {
          query = query.or(`${col}.lt.${date},and(${col}.eq.${date},id.lt.${id})`);
        }
      }
      const { data, error } = await query;
      if (error || !data) throw new UniversalStoreError(error?.message ?? "Error listando registros", error?.code);
      const rows = data as Array<Record<string, unknown>>;
      const page = rows.slice(0, size);
      const last = page.at(-1);
      return {
        records: page.map((r) => dbRowToStored(domain, ownerId, r)),
        nextCursor: rows.length > size && last?.[col] && last?.id ? `${last[col]}|${last.id}` : null,
      };
    },
  };
}
