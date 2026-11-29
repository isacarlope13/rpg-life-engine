/**
 * SERVIDOR — aplicación idempotente y atómica de series de Gimnasio (`gym_workout_sets`).
 * La idempotencia NO depende del cliente: se apoya en UNIQUE(user_id, client_id) + CAS por `version`
 * (una sentencia atómica por registro) y en la comparación de contenido para reconocer repeticiones
 * tras timeout (ack perdido). El `user_id` sale SIEMPRE de la sesión verificada.
 */
import type { SyncRecordEnvelope } from "../universal-sync-engine.ts";

export interface GymRow {
  client_id: string;
  session_id: string | null;
  exercise_name: string;
  set_number: number;
  reps: number;
  weight_kg: number | string;
  rpe: number | string;
  completed: boolean;
  deleted_at: string | null;
  version: number;
  updated_at?: string;
  last_action?: string | null;
}

export type GymFields = Omit<GymRow, "client_id" | "version" | "updated_at" | "last_action">;

export class GymStoreError extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "GymStoreError";
    this.code = code;
  }
}

/** Puerto de persistencia (Supabase en producción, PGlite/memoria en pruebas). Siempre acotado por userId. */
export interface GymSetStore {
  get(userId: string, clientId: string): Promise<GymRow | null>;
  /** INSERT; devuelve duplicate:true si viola UNIQUE(user_id, client_id). Otros errores lanzan GymStoreError. */
  insert(userId: string, row: Omit<GymRow, "updated_at">): Promise<{ duplicate: boolean }>;
  /** UPDATE ... WHERE user_id AND client_id AND version = expected. Devuelve filas afectadas (0/1). */
  updateCas(userId: string, clientId: string, expectedVersion: number, fields: GymFields, newVersion: number, restore?: boolean): Promise<number>;
  list(userId: string, limit: number): Promise<GymRow[]>;
}

export interface GymApplyResult {
  applied: string[];
  replayed: string[];
  serverVersions: Record<string, number>;
  conflicts: Array<{ clientId: string; reason: string; remoteRecord?: SyncRecordEnvelope }>;
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export function sanitizeGymFields(payload: Record<string, unknown>, deletedAt: string | null | undefined): GymFields {
  return {
    session_id: payload.sessionId ? String(payload.sessionId).slice(0, 120) : null,
    exercise_name: String(payload.exerciseName || "Ejercicio").slice(0, 160),
    set_number: clamp(Math.floor(Number(payload.setNumber) || 1), 1, 100),
    reps: clamp(Math.floor(Number(payload.reps) || 0), 0, 1000),
    weight_kg: Number(clamp(Number(payload.weightKg) || 0, 0, 1500).toFixed(2)),
    rpe: Number(clamp(Number(payload.rpe) || 7, 1, 10).toFixed(1)),
    completed: Boolean(payload.completed),
    deleted_at: deletedAt || null,
  };
}

function sameContent(row: GymRow, f: GymFields): boolean {
  return (
    (row.session_id ?? null) === f.session_id &&
    row.exercise_name === f.exercise_name &&
    Number(row.set_number) === Number(f.set_number) &&
    Number(row.reps) === Number(f.reps) &&
    Number(row.weight_kg) === Number(f.weight_kg) &&
    Number(row.rpe) === Number(f.rpe) &&
    Boolean(row.completed) === Boolean(f.completed) &&
    row.deleted_at === null && f.deleted_at === null
  );
}

export function gymRowToEnvelope(userId: string, row: GymRow): SyncRecordEnvelope {
  return {
    clientId: row.client_id,
    ownerId: userId,
    domain: "gym_sets",
    version: row.version,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date(0).toISOString(),
    deletedAt: row.deleted_at ? new Date(row.deleted_at).toISOString() : null,
    dataOrigin: "real_synced",
    payload: {
      sessionId: row.session_id ?? undefined,
      exerciseName: row.exercise_name,
      setNumber: Number(row.set_number),
      reps: Number(row.reps),
      weightKg: Number(row.weight_kg),
      rpe: Number(row.rpe),
      completed: Boolean(row.completed),
    },
  };
}

export async function applyGymSyncRecords(
  store: GymSetStore,
  userId: string,
  records: Array<SyncRecordEnvelope & { expectedVersion?: number; restore?: boolean }>
): Promise<GymApplyResult> {
  const out: GymApplyResult = { applied: [], replayed: [], serverVersions: {}, conflicts: [] };

  for (const r of records) {
    const cid = r.clientId;
    if (cid.length > 120 || !r.payload || typeof r.payload !== "object" || Array.isArray(r.payload) ||
        (r.deletedAt != null && (typeof r.deletedAt !== "string" || !Number.isFinite(Date.parse(r.deletedAt))))) {
      out.conflicts.push({ clientId: cid, reason: "Registro de gimnasio invalido." });
      continue;
    }
    const fields = sanitizeGymFields(r.payload, r.deletedAt);
    const expected = r.expectedVersion;
    const restore = r.restore === true;
    if ((expected !== undefined && (!Number.isInteger(expected) || expected < 1 || expected >= 2147483647)) ||
        (restore && (expected === undefined || fields.deleted_at !== null))) {
      out.conflicts.push({ clientId: r.clientId, reason: "Versión esperada o restauración inválida." });
      continue;
    }
    const action = restore ? "restore" : fields.deleted_at ? "delete" : expected === undefined ? "create" : "edit";

    const resolveAgainstRemote = async (reason: string) => {
      const row = await store.get(userId, cid);
      if (row && row.version === (expected ?? 0) + 1 && row.last_action === action &&
          (action === "delete" ? new Date(row.deleted_at ?? 0).getTime() === new Date(fields.deleted_at!).getTime()
            : action === "restore" ? row.deleted_at === null : sameContent(row, fields))) {
        out.applied.push(r.clientId); // repetición tras timeout: ya estaba aplicado con este contenido
        out.replayed.push(r.clientId);
        out.serverVersions[r.clientId] = row.version;
        return;
      }
      out.conflicts.push({ clientId: r.clientId, reason, remoteRecord: row ? gymRowToEnvelope(userId, row) : undefined });
    };

    if (typeof expected === "number" && expected >= 1) {
      const n = await store.updateCas(userId, cid, expected, fields, expected + 1, restore);
      if (n === 1) {
        out.applied.push(r.clientId);
        out.serverVersions[r.clientId] = expected + 1;
      } else {
        await resolveAgainstRemote("Conflicto CAS: otro dispositivo ya actualizó esta versión (o el registro no existe).");
      }
    } else {
      const ins = await store.insert(userId, { client_id: cid, ...fields, version: 1 });
      if (!ins.duplicate) {
        out.applied.push(r.clientId);
        out.serverVersions[r.clientId] = 1;
      } else {
        await resolveAgainstRemote("Conflicto de inserción concurrente: client_id ya existe en la nube.");
      }
    }
  }
  return out;
}

/** Implementación Supabase del puerto (acotada por user_id; funciona con RLS o service role). */
export function createSupabaseGymStore(db: {
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
  from: (t: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
}): GymSetStore {
  const T = "gym_workout_sets";
  async function mutate(userId: string, clientId: string, expected: number | null, action: string, fields: GymFields) {
    const { data, error } = await db.rpc("apply_gym_workout_set", {
      p_owner: userId,
      p_client_id: clientId,
      p_expected: expected,
      p_action: action,
      p_fields: fields,
    });
    if (error) throw new GymStoreError(error.message, error.code);
    return Number(data);
  }
  return {
    async get(userId, clientId) {
      const { data, error } = await db.from(T).select("*").eq("user_id", userId).eq("client_id", clientId).maybeSingle();
      if (error) throw new GymStoreError(error.message, error.code);
      return (data as GymRow | null) ?? null;
    },
    async insert(userId, row) {
      return { duplicate: await mutate(userId, row.client_id, null, row.deleted_at ? "delete" : "create", row) === 0 };
    },
    async updateCas(userId, clientId, expectedVersion, fields, _newVersion, restore) {
      return mutate(userId, clientId, expectedVersion, restore ? "restore" : fields.deleted_at ? "delete" : "edit", fields);
    },
    async list(userId, limit) {
      const { data, error } = await db.from(T).select("*").eq("user_id", userId).order("updated_at", { ascending: false }).limit(limit);
      if (error) throw new GymStoreError(error.message, error.code);
      return (data as GymRow[]) ?? [];
    },
  };
}
