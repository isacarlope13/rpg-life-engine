import { NextResponse } from "next/server";
import { requireShortcutUser } from "@/lib/request-auth";
import {
  isDemoSyncRecord,
  MAX_SYNC_PAYLOAD_BYTES,
  type SyncEntityDomain,
  type SyncRecordEnvelope,
} from "@/lib/sync/universal-sync-engine";
import {
  applyGymSyncRecords,
  createSupabaseGymStore,
  gymRowToEnvelope,
  GymStoreError,
} from "@/lib/sync/server/gym-sync-server";
import {
  applyUniversalSyncRecords,
  createSupabaseUniversalStore,
  UniversalStoreError,
  type ReleaseBDomain,
  type UniversalSyncRecordInput,
} from "@/lib/sync/server/universal-sync-server";
import {
  listLocalSyncedRecords,
  upsertLocalSyncedRecord,
} from "@/lib/sync/local-sync-memory";

const ALLOWED_DOMAINS = new Set<SyncEntityDomain>([
  "gym_sets",
  "work_projects",
  "work_tasks",
  "reading_books",
  "journal_notes",
  "calendar_events",
  "habit_definitions",
  "habit_completions",
  "cinema_entries",
  "wishlist_items",
  "ink_notebooks",
  "ink_pages",
  "rubik_solves",
  "learning_resources",
  "knitting_projects",
  "rubik_cubes",
]);

const RELEASE_B_BLOCK1_DOMAINS = new Set<ReleaseBDomain>([
  "work_projects",
  "work_tasks",
  "reading_books",
  "journal_notes",
  "calendar_events",
  "habit_definitions",
  "habit_completions",
  "cinema_entries",
  "wishlist_items",
  "ink_notebooks",
  "ink_pages",
  "rubik_solves",
  "learning_resources",
  "knitting_projects",
]);

function isReleaseBBlock1(domain: SyncEntityDomain): domain is ReleaseBDomain {
  return RELEASE_B_BLOCK1_DOMAINS.has(domain as ReleaseBDomain);
}

function isValidCursor(key: string | null): boolean {
  if (!key) return true;
  const [date, id, extra] = key.split("|");
  return (
    extra === undefined &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(date ?? "") &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id ?? "")
  );
}

function isValidDomain(val: string): val is SyncEntityDomain {
  return ALLOWED_DOMAINS.has(val as SyncEntityDomain);
}

/**
 * GET /api/sync?domain=gym_sets|work_projects|work_tasks|rubik_cubes
 * Recupera registros sincronizados del usuario autenticado (con degradación segura
 * si las tablas aditivas de Fase 8 aún no han sido ejecutadas en Supabase).
 */
export async function GET(req: Request) {
  const authCtx = await requireShortcutUser(req);
  if (!authCtx.ok) return authCtx.response;
  const { userId, db, mode } = authCtx;

  if (process.env.OAKHAVEN_SYNC_ENABLED === "false") {
    return NextResponse.json({
      success: true,
      synced: false,
      syncDisabled: true,
      status: "PENDIENTE_DE_SINCRONIZAR",
      records: [],
      notice: "Sincronización en nube pausada por kill-switch (OAKHAVEN_SYNC_ENABLED=false); tus datos locales permanecen intactos.",
    });
  }

  const url = new URL(req.url);
  const domain = (url.searchParams.get("domain") || "").trim();
  if (!isValidDomain(domain)) {
    return NextResponse.json(
      { success: false, error: "Dominio de sincronización inválido." },
      { status: 400 }
    );
  }

  if (domain === "gym_sets" && url.searchParams.get("view") === "trash") {
    const key = url.searchParams.get("cursor");
    const [date, id, extra] = key?.split("|") ?? [];
    if (key && (extra !== undefined ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(date ?? "") ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id ?? ""))) {
      return NextResponse.json({ error: "Cursor de papelera invalido." }, { status: 400 });
    }
    if (mode !== "supabase" || !db) {
      return NextResponse.json({ synced: false, records: [], nextCursor: null });
    }
    const ascending = url.searchParams.get("sort") === "oldest";
    const search = (url.searchParams.get("q") ?? "").trim().slice(0, 160);
    const size = 50;
    let query = db.from("gym_workout_sets").select("*").eq("user_id", userId)
      .not("deleted_at", "is", null)
      .order("deleted_at", { ascending }).order("id", { ascending }).limit(size + 1);
    if (key) {
      const comparison = ascending ? "gt" : "lt";
      query = query.or(`deleted_at.${comparison}.${date},and(deleted_at.eq.${date},id.${comparison}.${id})`);
    }
    if (search) query = query.ilike("exercise_name", `%${search.replace(/[\\%_]/g, "\\$&")}%`);
    const { data, error } = await query;
    if (error || !data) return NextResponse.json({ error: "Papelera remota no disponible." }, { status: 503 });
    const page = data.slice(0, size);
    const last = page.at(-1);
    return NextResponse.json({
      synced: true,
      records: page.map((row) => gymRowToEnvelope(userId, row)),
      nextCursor: data.length > size && last ? `${last.deleted_at}|${last.id}` : null,
    }, { headers: { "cache-control": "private, no-store" } });
  }

  if (mode !== "supabase" || !db) {
    return NextResponse.json({
      success: true,
      synced: false,
      status: "PENDIENTE_DE_SINCRONIZAR",
      domain,
      records: listLocalSyncedRecords(userId, domain),
    });
  }

  if (domain === "gym_sets") {
    const key = url.searchParams.get("cursor");
    const [date, id, extra] = key?.split("|") ?? [];
    if (key && (extra !== undefined ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(date ?? "") ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id ?? ""))) {
      return NextResponse.json({ success: false, error: "Cursor de sincronización inválido." }, { status: 400 });
    }
    const size = 100;
    let query = db
      .from("gym_workout_sets")
      .select("*")
      .eq("user_id", userId)
      .is("deleted_at", null)
      .order("updated_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(size + 1);
    if (key) {
      query = query.or(`updated_at.lt.${date},and(updated_at.eq.${date},id.lt.${id})`);
    }
    const { data, error } = await query;
    if (error) {
      return NextResponse.json({
        success: true,
        synced: false,
        migrationPending: true,
        status: "PENDIENTE_DE_SINCRONIZAR",
        domain,
        records: [],
        nextCursor: null,
        notice: 'La tabla "gym_workout_sets" aún requiere aprobación y ejecución de la migración SQL de Fase 8 en Supabase.',
      });
    }
    const rows = (data || []) as Array<Parameters<typeof gymRowToEnvelope>[1] & { id?: string }>;
    const page = rows.slice(0, size);
    const last = page.at(-1);
    return NextResponse.json({
      success: true,
      synced: true,
      status: "SINCRONIZADO",
      domain,
      records: page.map((row) => gymRowToEnvelope(userId, row)),
      nextCursor: rows.length > size && last?.updated_at && last?.id ? `${last.updated_at}|${last.id}` : null,
    }, { headers: { "cache-control": "private, no-store" } });
  }

  if (isReleaseBBlock1(domain)) {
    const view = url.searchParams.get("view") === "trash" ? "trash" : "active";
    const key = url.searchParams.get("cursor");
    if (!isValidCursor(key)) {
      return NextResponse.json({ success: false, error: "Cursor de sincronización inválido." }, { status: 400 });
    }
    try {
      const store = createSupabaseUniversalStore(db as never);
      const page = await store.listPage({ ownerId: userId, domain, view, limit: 100, cursor: key });
      return NextResponse.json({
        success: true,
        synced: true,
        status: "SINCRONIZADO",
        domain,
        view,
        records: page.records.map((r) => ({
          clientId: r.clientId,
          ownerId: r.ownerId,
          domain: r.domain,
          version: r.version,
          updatedAt: r.updatedAt,
          deletedAt: r.deletedAt,
          payload: r.payload,
        })),
        nextCursor: page.nextCursor,
      }, { headers: { "cache-control": "private, no-store" } });
    } catch (e) {
      const code = e instanceof UniversalStoreError ? e.code : undefined;
      const migrationPending = ["PGRST202", "42P01", "42703", "42883"].includes(code ?? "");
      return NextResponse.json({
        success: true,
        synced: false,
        migrationPending,
        status: "PENDIENTE_DE_SINCRONIZAR",
        domain,
        records: [],
        nextCursor: null,
        notice: migrationPending
          ? `Migración SQL de "${domain}" pendiente en Supabase.`
          : `No se pudo leer "${domain}" desde Supabase.`,
      }, { status: migrationPending ? 200 : 503 });
    }
  }

  const tableName = "rubik_cubes";

  const { data, error } = await db
    .from(tableName)
    .select("*")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false })
    .limit(100);

  if (error) {
    return NextResponse.json({
      success: true,
      synced: false,
      migrationPending: true,
      status: "PENDIENTE_DE_SINCRONIZAR",
      domain,
      records: [],
      notice: `La tabla "${tableName}" aún requiere aprobación y ejecución de la migración SQL de Fase 8 en Supabase.`,
    });
  }

  return NextResponse.json({
    success: true,
    synced: true,
    status: "SINCRONIZADO",
    domain,
    records: data || [],
  });
}

/**
 * POST /api/sync
 * Sincronización incremental idempotente con lista blanca de campos (previene mass assignment),
 * exclusión de demos y límite estricto de tamaño por solicitud (256 KB).
 */
export async function POST(req: Request) {
  const authCtx = await requireShortcutUser(req);
  if (!authCtx.ok) return authCtx.response;
  const { userId, db, mode } = authCtx;

  if (process.env.OAKHAVEN_SYNC_ENABLED === "false") {
    return NextResponse.json({
      success: true,
      synced: false,
      syncDisabled: true,
      status: "PENDIENTE_DE_SINCRONIZAR",
      records: [],
      notice: "Sincronización en nube pausada por kill-switch (OAKHAVEN_SYNC_ENABLED=false); tus datos locales permanecen intactos.",
    });
  }

  const rawText = await req.text();
  if (Buffer.byteLength(rawText, "utf8") > MAX_SYNC_PAYLOAD_BYTES) {
    return NextResponse.json(
      { success: false, error: "La solicitud excede el límite máximo de 256 KB." },
      { status: 413 }
    );
  }

  let body: { domain?: string; records?: SyncRecordEnvelope[] };
  try {
    body = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ success: false, error: "JSON inválido." }, { status: 400 });
  }

  const domain = String(body.domain || "").trim();
  if (!isValidDomain(domain)) {
    return NextResponse.json(
      { success: false, error: "Dominio de sincronización no permitido." },
      { status: 400 }
    );
  }

  if (!Array.isArray(body.records) || body.records.length === 0 || body.records.length > 50) {
    return NextResponse.json(
      { success: false, error: "Envía entre 1 y 50 registros válidos para sincronizar." },
      { status: 400 }
    );
  }

  // Filtrar estrictamente registros demo y forzar ownerId = userId autenticado del servidor
  const cleanRecords = body.records.filter(
    (r) => r && typeof r.clientId === "string" && r.clientId.trim().length > 0 && !isDemoSyncRecord(r)
  );

  if (cleanRecords.length === 0) {
    return NextResponse.json({
      success: true,
      synced: false,
      status: "SINCRONIZADO",
      appliedCount: 0,
      conflicts: [],
      notice: "Todos los registros enviados eran plantillas demostrativas y fueron excluidos.",
    });
  }

  if (mode !== "supabase" || !db) {
    const applied: SyncRecordEnvelope[] = [];
    const conflicts: Array<{ clientId: string; remoteRecord: SyncRecordEnvelope }> = [];
    for (const rec of cleanRecords) {
      const res = upsertLocalSyncedRecord(userId, domain, {
        ...rec,
        ownerId: userId,
        domain,
        version: Math.max(1, Math.floor(Number(rec.version) || 1)),
        updatedAt: rec.updatedAt || new Date().toISOString(),
      });
      if (res.ok) applied.push(res.record);
      else conflicts.push({ clientId: rec.clientId, remoteRecord: res.conflict });
    }
    return NextResponse.json({
      success: true,
      synced: false,
      status: conflicts.length > 0 ? "CONFLICTO_REQUIERE_REVISION" : "PENDIENTE_DE_SINCRONIZAR",
      appliedCount: applied.length,
      conflicts,
    });
  }

  // Modo Supabase: Compare-And-Swap (CAS) atómico por (user_id, client_id, version) — cero pérdidas silenciosas
  if (domain === "gym_sets") {
    // Idempotencia en servidor: UNIQUE(user_id, client_id) + CAS por version + reconocimiento de repeticiones.
    try {
      const result = await applyGymSyncRecords(
        createSupabaseGymStore(db),
        userId,
        cleanRecords as Array<SyncRecordEnvelope & { expectedVersion?: number; restore?: boolean }>
      );
      return NextResponse.json({
        success: true,
        synced: result.conflicts.length === 0,
        status: result.conflicts.length > 0 ? "CONFLICTO_REQUIERE_REVISION" : "SINCRONIZADO",
        appliedCount: result.applied.length,
        appliedClientIds: result.applied,
        replayedClientIds: result.replayed,
        serverVersions: result.serverVersions,
        conflicts: result.conflicts,
      });
    } catch (e) {
      if (e instanceof GymStoreError) {
        const migrationPending = ["PGRST202", "42P01", "42883"].includes(e.code ?? "");
        // Sin confirmación: el cliente NO debe marcar nada como guardado en la nube.
        return NextResponse.json({
          success: true,
          synced: false,
          migrationPending,
          status: "PENDIENTE_DE_SINCRONIZAR",
          appliedClientIds: [],
          conflicts: [],
          notice: migrationPending
            ? "Falta aplicar la migración SQL de Gimnasio en Supabase."
            : "No se pudo confirmar la escritura de Gimnasio en Supabase.",
        }, { status: migrationPending ? 200 : 503 });
      }
      throw e;
    }
  }
  if (isReleaseBBlock1(domain)) {
    try {
      const sanitizedForOwner: UniversalSyncRecordInput[] = cleanRecords.map((r) => ({
        ...(r as UniversalSyncRecordInput),
        ownerId: userId,
        domain,
      }));
      const preConflicts: Array<{ clientId: string; reason: string }> = [];
      let recordsToApply = sanitizedForOwner;

      // Protección en servidor contra borrado de proyectos de tejido con sesión guiada activa reciente
      if (domain === "knitting_projects") {
        const deleteTargets = sanitizedForOwner.filter((r) => Boolean(r.deletedAt) && !r.purge);
        if (deleteTargets.length > 0) {
          const clientIds = deleteTargets.map((r) => r.clientId);
          const { data: projRows } = await db
            .from("knitting_projects")
            .select("id, client_id")
            .eq("user_id", userId)
            .in("client_id", clientIds);
          const idToClientId = new Map<string, string>();
          for (const p of (projRows ?? []) as Array<{ id: string; client_id: string }>) {
            idToClientId.set(String(p.id), String(p.client_id));
          }
          if (idToClientId.size > 0) {
            const cutoffIso = new Date(Date.now() - 15 * 60 * 1000).toISOString();
            const { data: activeGuided } = await db
              .from("filet_guided_progress")
              .select("project_id, completed_segments, updated_at")
              .eq("user_id", userId)
              .in("project_id", [...idToClientId.keys()])
              .gt("updated_at", cutoffIso);
            const blockedClientIds = new Set<string>();
            for (const g of (activeGuided ?? []) as Array<{
              project_id: string;
              completed_segments?: unknown[];
            }>) {
              if (Array.isArray(g.completed_segments) && g.completed_segments.length > 0) {
                const cid = idToClientId.get(String(g.project_id));
                if (cid) blockedClientIds.add(cid);
              }
            }
            if (blockedClientIds.size > 0) {
              recordsToApply = sanitizedForOwner.filter((r) => {
                if (Boolean(r.deletedAt) && !r.purge && blockedClientIds.has(r.clientId)) {
                  preConflicts.push({
                    clientId: r.clientId,
                    reason:
                      "ACTIVE_GUIDED_SESSION: existe una sesión guiada activa en este proyecto; finalízala o páusala antes de eliminarlo.",
                  });
                  return false;
                }
                return true;
              });
            }
          }
        }
      }

      const result =
        recordsToApply.length > 0
          ? await applyUniversalSyncRecords(
              createSupabaseUniversalStore(db as never),
              userId,
              domain,
              recordsToApply
            )
          : { applied: [], replayed: [], serverVersions: {}, conflicts: [] };
      const allConflicts = [...preConflicts, ...result.conflicts];
      return NextResponse.json({
        success: true,
        synced: allConflicts.length === 0,
        status: allConflicts.length > 0 ? "CONFLICTO_REQUIERE_REVISION" : "SINCRONIZADO",
        appliedCount: result.applied.length,
        appliedClientIds: result.applied,
        replayedClientIds: result.replayed,
        serverVersions: result.serverVersions,
        conflicts: allConflicts,
      });
    } catch (e) {
      if (e instanceof UniversalStoreError) {
        const migrationPending = ["PGRST202", "42P01", "42703", "42883"].includes(e.code ?? "");
        return NextResponse.json({
          success: true,
          synced: false,
          migrationPending,
          status: "PENDIENTE_DE_SINCRONIZAR",
          appliedClientIds: [],
          conflicts: [],
          notice: migrationPending
            ? `Falta aplicar la migración SQL de "${domain}" en Supabase.`
            : `No se pudo confirmar la escritura de "${domain}" en Supabase.`,
        }, { status: migrationPending ? 200 : 503 });
      }
      throw e;
    }
  }

  if (domain === "rubik_cubes") {
    let appliedCount = 0;
    const conflicts: Array<{ clientId: string; expectedVersion: number; reason: string }> = [];
    for (const r of cleanRecords) {
      const cubeId = r.clientId.slice(0, 50);
      const expectedVersion = Math.max(
        1,
        Math.floor(Number((r as SyncRecordEnvelope & { expectedVersion?: number }).expectedVersion ?? r.version) || 1)
      );
      const { data: updated, error: updErr } = await db
        .from("rubik_cubes")
        .update({
          tension_notes: String(r.payload.tensionNotes || "").slice(0, 400),
          lube_notes: String(r.payload.lubeNotes || "").slice(0, 400),
          maintenance_needs: String(r.payload.maintenanceNeeds || "").slice(0, 400),
          custom_notes: String(r.payload.customNotes || "").slice(0, 800),
          algorithms_to_master: String(r.payload.algorithmsToMaster || "").slice(0, 600),
          sync_version: expectedVersion + 1,
        })
        .eq("user_id", userId)
        .eq("cube_id", cubeId)
        .eq("sync_version", expectedVersion)
        .select("cube_id, sync_version");

      if (updErr) {
        return NextResponse.json({
          success: true,
          synced: false,
          migrationPending: true,
          status: "PENDIENTE_DE_SINCRONIZAR",
          notice: "Columnas aditivas de rubik_cubes pendientes de migración SQL en Supabase.",
        });
      }
      if (!updated || updated.length === 0) {
        conflicts.push({
          clientId: cubeId,
          expectedVersion,
          reason: "Conflicto CAS en rubik_cubes: otro dispositivo ya actualizó estas notas.",
        });
        continue;
      }
      appliedCount += 1;
    }

    return NextResponse.json({
      success: true,
      synced: conflicts.length === 0,
      status: conflicts.length > 0 ? "CONFLICTO_REQUIERE_REVISION" : "SINCRONIZADO",
      appliedCount,
      conflicts,
    });
  }

  // work_tasks
  return NextResponse.json({
    success: true,
    synced: false,
    migrationPending: true,
    status: "PENDIENTE_DE_SINCRONIZAR",
    notice: `Sincronización remota de "${domain}" lista para activarse tras aplicar la migración SQL de Fase 8.`,
  });
}
