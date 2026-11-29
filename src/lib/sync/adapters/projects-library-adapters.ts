/**
 * ADAPTADORES PREPARATORIOS — PROYECTOS, TAREAS Y BIBLIOTECA (LIBROS / NOTAS / PROGRESO)
 * =======================================================================================
 * Reutiliza Sync Core (`DurableSyncQueue`) y Entity Lifecycle (`applyLifecycleAction`).
 * NO crea otro motor de sincronización. NO se despliega ni activa en producción hasta
 * certificar el piloto de Gimnasio en Staging QA.
 */
import type { EntityAdapter } from "../core/types.ts";
import type { SyncRecordEnvelope } from "../universal-sync-engine.ts";
import {
  applyLifecycleAction,
  lifecycleRecordToEnvelope,
  type LifecycleRecord,
} from "../lifecycle/entity-lifecycle.ts";

export interface WorkProjectPayload extends Record<string, unknown> {
  name: string;
  description: string;
  methodology: "none" | "scrum" | "kanban" | "lean";
  currentStage: string;
  status: "active" | "completed" | "on_hold" | "archived";
}

export interface WorkTaskPayload extends Record<string, unknown> {
  projectId: string;
  title: string;
  status: "todo" | "in_progress" | "done";
  priority: "low" | "medium" | "high";
}

export interface ReadingBookPayload extends Record<string, unknown> {
  title: string;
  author: string;
  totalPages: number;
  pagesRead: number;
  status: "wishlist" | "reading" | "finished" | "archived";
  readingNotes: Array<{ id: string; text: string; page?: number; createdAt: string }>;
}

export const WORK_PROJECTS_ADAPTER: EntityAdapter = {
  domain: "work_projects",
  maxBatch: 50,
  validate(record: SyncRecordEnvelope): string | null {
    const p = record.payload;
    if (typeof p.name !== "string" || p.name.trim().length === 0) return "name requerido.";
    if (p.name.length > 180) return "name excede 180 caracteres.";
    return null;
  },
};

export const WORK_TASKS_ADAPTER: EntityAdapter = {
  domain: "work_tasks",
  maxBatch: 50,
  validate(record: SyncRecordEnvelope): string | null {
    const p = record.payload;
    if (typeof p.projectId !== "string" || p.projectId.trim().length === 0) return "projectId requerido.";
    if (typeof p.title !== "string" || p.title.trim().length === 0) return "title requerido.";
    return null;
  },
};

/** Repositorio en memoria/local preparatorio para validar CRUD + Lifecycle + dependencias sin tocar producción. */
export class ProjectsAndTasksLifecycleStore {
  private projects = new Map<string, LifecycleRecord<WorkProjectPayload>>();
  private tasks = new Map<string, LifecycleRecord<WorkTaskPayload>>();

  createProject(ownerId: string, clientId: string, payload: WorkProjectPayload, nowIso?: string) {
    const rec = applyLifecycleAction<WorkProjectPayload>({
      record: {
        clientId, ownerId, kind: "work_projects", title: payload.name, version: 1,
        state: "ACTIVE", lastAction: "CREATE", updatedAt: nowIso ?? new Date().toISOString(),
        archivedAt: null, deletedAt: null, purgedAt: null, payload,
      },
      action: "CREATE",
      actorOwnerId: ownerId,
      nowIso,
    });
    this.projects.set(clientId, rec);
    return { record: rec, envelope: lifecycleRecordToEnvelope(rec, "work_projects") };
  }

  createTask(ownerId: string, clientId: string, payload: WorkTaskPayload, nowIso?: string) {
    const rec = applyLifecycleAction<WorkTaskPayload>({
      record: {
        clientId, ownerId, kind: "work_tasks", title: payload.title, version: 1,
        state: "ACTIVE", lastAction: "CREATE", updatedAt: nowIso ?? new Date().toISOString(),
        archivedAt: null, deletedAt: null, purgedAt: null, payload,
      },
      action: "CREATE",
      actorOwnerId: ownerId,
      nowIso,
    });
    this.tasks.set(clientId, rec);
    return { record: rec, envelope: lifecycleRecordToEnvelope(rec, "work_tasks") };
  }

  listActiveProjects(ownerId: string) {
    return [...this.projects.values()].filter((p) => p.ownerId === ownerId && p.state === "ACTIVE");
  }

  listTrash(ownerId: string) {
    const all: LifecycleRecord[] = [
      ...[...this.projects.values()].map((p) => ({
        ...p,
        dependencies: this.getActiveTaskIdsForProject(ownerId, p.clientId),
      })),
      ...this.tasks.values(),
    ];
    return all.filter((r) => r.ownerId === ownerId && r.state === "DELETED");
  }

  getActiveTaskIdsForProject(ownerId: string, projectId: string): string[] {
    return [...this.tasks.values()]
      .filter((t) => t.ownerId === ownerId && t.payload.projectId === projectId && (t.state === "ACTIVE" || t.state === "ARCHIVED"))
      .map((t) => t.clientId);
  }

  transitionProject(
    ownerId: string,
    clientId: string,
    action: "UPDATE" | "ARCHIVE" | "UNARCHIVE" | "DELETE" | "RESTORE" | "PURGE",
    opts: { patchPayload?: Partial<WorkProjectPayload>; purgeConfirmationId?: string; nowIso?: string } = {}
  ) {
    const current = this.projects.get(clientId);
    if (!current) throw new Error(`Proyecto no encontrado: ${clientId}`);
    const next = applyLifecycleAction<WorkProjectPayload>({
      record: current,
      action,
      actorOwnerId: ownerId,
      patchTitle: opts.patchPayload?.name,
      patchPayload: opts.patchPayload,
      purgeConfirmationId: opts.purgeConfirmationId,
      activeDependencies: action === "PURGE" ? this.getActiveTaskIdsForProject(ownerId, clientId) : undefined,
      nowIso: opts.nowIso,
    });
    this.projects.set(clientId, next);
    return { record: next, envelope: lifecycleRecordToEnvelope(next, "work_projects") };
  }

  transitionTask(
    ownerId: string,
    clientId: string,
    action: "UPDATE" | "ARCHIVE" | "UNARCHIVE" | "DELETE" | "RESTORE" | "PURGE",
    opts: { patchPayload?: Partial<WorkTaskPayload>; purgeConfirmationId?: string; nowIso?: string } = {}
  ) {
    const current = this.tasks.get(clientId);
    if (!current) throw new Error(`Tarea no encontrada: ${clientId}`);
    const next = applyLifecycleAction<WorkTaskPayload>({
      record: current,
      action,
      actorOwnerId: ownerId,
      patchTitle: opts.patchPayload?.title,
      patchPayload: opts.patchPayload,
      purgeConfirmationId: opts.purgeConfirmationId,
      nowIso: opts.nowIso,
    });
    this.tasks.set(clientId, next);
    return { record: next, envelope: lifecycleRecordToEnvelope(next, "work_tasks") };
  }
}

export class LibraryBooksLifecycleStore {
  private books = new Map<string, LifecycleRecord<ReadingBookPayload>>();

  createBook(ownerId: string, clientId: string, payload: ReadingBookPayload, nowIso?: string) {
    const safePages = Math.max(0, Math.min(payload.totalPages, payload.pagesRead));
    const rec = applyLifecycleAction<ReadingBookPayload>({
      record: {
        clientId, ownerId, kind: "reading_books", title: payload.title, version: 1,
        state: "ACTIVE", lastAction: "CREATE", updatedAt: nowIso ?? new Date().toISOString(),
        archivedAt: null, deletedAt: null, purgedAt: null,
        payload: { ...payload, pagesRead: safePages },
      },
      action: "CREATE",
      actorOwnerId: ownerId,
      nowIso,
    });
    this.books.set(clientId, rec);
    return rec;
  }

  updateProgressAndNotes(
    ownerId: string,
    clientId: string,
    update: { pagesRead?: number; addNote?: { id: string; text: string; page?: number; createdAt: string }; title?: string },
    nowIso?: string
  ) {
    const cur = this.books.get(clientId);
    if (!cur) throw new Error(`Libro no encontrado: ${clientId}`);
    const pagesRead = update.pagesRead !== undefined
      ? Math.max(0, Math.min(cur.payload.totalPages, update.pagesRead))
      : cur.payload.pagesRead;
    const readingNotes = update.addNote
      ? [...cur.payload.readingNotes, update.addNote]
      : cur.payload.readingNotes;
    const status = pagesRead >= cur.payload.totalPages && cur.payload.totalPages > 0 ? "finished" : cur.payload.status;

    const next = applyLifecycleAction<ReadingBookPayload>({
      record: cur,
      action: "UPDATE",
      actorOwnerId: ownerId,
      patchTitle: update.title,
      patchPayload: { title: update.title ?? cur.payload.title, pagesRead, readingNotes, status },
      nowIso,
    });
    this.books.set(clientId, next);
    return next;
  }

  transitionBook(
    ownerId: string,
    clientId: string,
    action: "ARCHIVE" | "UNARCHIVE" | "DELETE" | "RESTORE" | "PURGE",
    opts: { purgeConfirmationId?: string; nowIso?: string } = {}
  ) {
    const cur = this.books.get(clientId);
    if (!cur) throw new Error(`Libro no encontrado: ${clientId}`);
    const next = applyLifecycleAction<ReadingBookPayload>({
      record: cur,
      action,
      actorOwnerId: ownerId,
      purgeConfirmationId: opts.purgeConfirmationId,
      nowIso: opts.nowIso,
    });
    this.books.set(clientId, next);
    return next;
  }

  listByState(ownerId: string, state: LifecycleRecord["state"]) {
    return [...this.books.values()].filter((b) => b.ownerId === ownerId && b.state === state);
  }
}

/** Detecta posibles libros duplicados (mismo título+autor normalizado) sin fusionarlos automáticamente. */
export function detectDuplicateBooks(
  books: Array<{ clientId: string; title: string; author: string }>
): Array<{ signature: string; clientIds: string[]; title: string; author: string }> {
  const bySig = new Map<string, { clientIds: string[]; title: string; author: string }>();
  for (const b of books) {
    const normTitle = b.title.trim().toLowerCase().replace(/\s+/g, " ");
    const normAuthor = b.author.trim().toLowerCase().replace(/\s+/g, " ");
    if (!normTitle) continue;
    const sig = `${normTitle}::${normAuthor}`;
    const existing = bySig.get(sig);
    if (existing) existing.clientIds.push(b.clientId);
    else bySig.set(sig, { clientIds: [b.clientId], title: b.title.trim(), author: b.author.trim() });
  }
  return [...bySig.entries()]
    .filter(([, v]) => v.clientIds.length > 1)
    .map(([signature, v]) => ({ signature, ...v }));
}
