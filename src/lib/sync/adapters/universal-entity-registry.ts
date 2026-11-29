/**
 * OAKHAVEN — REGISTRO UNIVERSAL DE CICLO DE VIDA DE ENTIDADES (FASE 2 & 3)
 * =========================================================================
 * Unifica los 9 módulos funcionales (Proyectos/Tareas, Biblioteca, Cine/Wishlist,
 * Filet/Atelier, Diario/Notas, Calendario/Hábitos, Ink, Rubik/Recursos y Gimnasio)
 * sobre el mismo contrato `EntityLifecycle` + `Sync Core` (cero motores duplicados).
 *
 * Restricciones absolutas:
 *  - `financial_transactions` y `reward_ledgers` son estrictamente inmutables.
 *  - `duplicate()` solo opera en entidades donde `policy.allowDuplicate === true`.
 *  - `purge()` exige confirmación explícita, 0 dependencias activas y actor humano.
 *  - Sin caducidad automática en papelera.
 */
import {
  applyLifecycleAction,
  ENTITY_LIFECYCLE_POLICIES,
  LifecycleError,
  type EntityLifecycleState,
  type LifecycleEntityKind,
  type LifecycleRecord,
} from "../lifecycle/entity-lifecycle.ts";

export interface UniversalTrashPage {
  items: LifecycleRecord[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export class UniversalEntityRegistry {
  private records = new Map<string, LifecycleRecord>();

  private key(ownerId: string, kind: LifecycleEntityKind, clientId: string): string {
    return `${ownerId}::${kind}::${clientId}`;
  }

  create<T extends Record<string, unknown>>(params: {
    ownerId: string;
    kind: LifecycleEntityKind;
    clientId: string;
    title: string;
    payload: T;
    dependencies?: string[];
    nowIso?: string;
  }): LifecycleRecord<T> {
    const policy = ENTITY_LIFECYCLE_POLICIES[params.kind];
    if (!policy.allowEdit && !policy.allowDelete) {
      throw new LifecycleError("IMMUTABLE_ENTITY", `${policy.label} no admite gestión mutable en el registro universal.`);
    }
    const rec = applyLifecycleAction<T>({
      record: {
        clientId: params.clientId,
        ownerId: params.ownerId,
        kind: params.kind,
        title: params.title,
        version: 1,
        state: "ACTIVE",
        lastAction: "CREATE",
        updatedAt: params.nowIso ?? new Date().toISOString(),
        archivedAt: null,
        deletedAt: null,
        purgedAt: null,
        dependencies: params.dependencies,
        payload: params.payload,
      },
      action: "CREATE",
      actorOwnerId: params.ownerId,
      nowIso: params.nowIso,
    });
    this.records.set(this.key(params.ownerId, params.kind, params.clientId), rec);
    return rec;
  }

  get(ownerId: string, kind: LifecycleEntityKind, clientId: string): LifecycleRecord | null {
    return this.records.get(this.key(ownerId, kind, clientId)) ?? null;
  }

  list(ownerId: string, opts: { kind?: LifecycleEntityKind; state?: EntityLifecycleState } = {}): LifecycleRecord[] {
    return [...this.records.values()].filter((r) => {
      if (r.ownerId !== ownerId) return false;
      if (opts.kind && r.kind !== opts.kind) return false;
      if (opts.state && r.state !== opts.state) return false;
      return true;
    });
  }

  update<T extends Record<string, unknown>>(params: {
    ownerId: string;
    kind: LifecycleEntityKind;
    clientId: string;
    patchTitle?: string;
    patchPayload?: Partial<T>;
    nowIso?: string;
  }): LifecycleRecord<T> {
    const cur = this.get(params.ownerId, params.kind, params.clientId) as LifecycleRecord<T> | null;
    if (!cur) throw new LifecycleError("NOT_FOUND", `Entidad no encontrada: ${params.kind}/${params.clientId}`);
    const next = applyLifecycleAction<T>({
      record: cur,
      action: "UPDATE",
      actorOwnerId: params.ownerId,
      patchTitle: params.patchTitle,
      patchPayload: params.patchPayload,
      nowIso: params.nowIso,
    });
    this.records.set(this.key(params.ownerId, params.kind, params.clientId), next);
    return next;
  }

  duplicate(params: {
    ownerId: string;
    kind: LifecycleEntityKind;
    sourceClientId: string;
    newClientId: string;
    nowIso?: string;
  }): LifecycleRecord {
    const policy = ENTITY_LIFECYCLE_POLICIES[params.kind];
    if (!policy.allowDuplicate) {
      throw new LifecycleError("DUPLICATE_FORBIDDEN", `Duplicar no está permitido semánticamente para ${policy.label}.`);
    }
    const src = this.get(params.ownerId, params.kind, params.sourceClientId);
    if (!src || src.state === "DELETED" || src.state === "PURGED") {
      throw new LifecycleError("NOT_FOUND", "Entidad origen no disponible para duplicar.");
    }
    return this.create({
      ownerId: params.ownerId,
      kind: params.kind,
      clientId: params.newClientId,
      title: `${src.title} (Copia)`,
      payload: JSON.parse(JSON.stringify(src.payload)) as Record<string, unknown>,
      nowIso: params.nowIso,
    });
  }

  transition(params: {
    ownerId: string;
    kind: LifecycleEntityKind;
    clientId: string;
    action: "ARCHIVE" | "UNARCHIVE" | "DELETE" | "RESTORE" | "PURGE";
    actorType?: "human" | "ai";
    purgeConfirmationId?: string;
    activeDependencies?: string[];
    nowIso?: string;
  }): LifecycleRecord {
    const cur = this.get(params.ownerId, params.kind, params.clientId);
    if (!cur) throw new LifecycleError("NOT_FOUND", `Entidad no encontrada: ${params.kind}/${params.clientId}`);
    const deps = params.activeDependencies ?? this.computeActiveDependents(params.ownerId, params.kind, params.clientId);
    const next = applyLifecycleAction({
      record: cur,
      action: params.action,
      actorOwnerId: params.ownerId,
      actorType: params.actorType,
      purgeConfirmationId: params.purgeConfirmationId,
      activeDependencies: params.action === "PURGE" ? deps : undefined,
      nowIso: params.nowIso,
    });
    this.records.set(this.key(params.ownerId, params.kind, params.clientId), next);
    return next;
  }

  /** Detecta hijos activos (p. ej. work_tasks activas de un work_project) para bloquear purgas ciegas. */
  computeActiveDependents(ownerId: string, kind: LifecycleEntityKind, clientId: string): string[] {
    if (kind !== "work_projects") return [];
    return [...this.records.values()]
      .filter(
        (r) =>
          r.ownerId === ownerId &&
          r.kind === "work_tasks" &&
          (r.state === "ACTIVE" || r.state === "ARCHIVED") &&
          r.payload.projectId === clientId
      )
      .map((r) => r.clientId);
  }

  /** Papelera universal centralizada con búsqueda, filtro por módulo, dependencias y paginación. */
  queryTrash(params: {
    ownerId: string;
    query?: string;
    kind?: LifecycleEntityKind | "ALL";
    page?: number;
    pageSize?: number;
  }): UniversalTrashPage {
    const q = (params.query ?? "").trim().toLowerCase();
    const pageSize = Math.max(1, Math.min(50, Math.floor(params.pageSize ?? 10)));
    const filtered = [...this.records.values()]
      .filter((r) => {
        if (r.ownerId !== params.ownerId || r.state !== "DELETED") return false;
        if (params.kind && params.kind !== "ALL" && r.kind !== params.kind) return false;
        if (q && !r.title.toLowerCase().includes(q) && !r.clientId.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => (b.deletedAt ?? "").localeCompare(a.deletedAt ?? ""))
      .map((r) => ({
        ...r,
        dependencies: this.computeActiveDependents(params.ownerId, r.kind, r.clientId),
      }));

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.max(1, Math.min(totalPages, Math.floor(params.page ?? 1)));
    const start = (page - 1) * pageSize;
    return {
      items: filtered.slice(start, start + pageSize),
      total,
      page,
      pageSize,
      totalPages,
    };
  }
}
