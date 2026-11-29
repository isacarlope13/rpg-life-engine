import { before, after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { IDBFactory } from "fake-indexeddb";
import {
  applyGymSyncRecords,
  gymRowToEnvelope,
  type GymFields,
  type GymRow,
  type GymSetStore,
} from "../src/lib/sync/server/gym-sync-server.ts";
import {
  GYM_LEGACY_STORAGE_KEY,
  GYM_SYNC_STATE_LABELS,
  GymSyncController,
  type GymHttpFetch,
} from "../src/lib/sync/adapters/gym-pilot.ts";
import { IndexedDbSyncStore, MemorySyncStore } from "../src/lib/sync/core/storage.ts";
import { SyncCoreError } from "../src/lib/sync/core/sync-queue.ts";
import type { KeyValueStore } from "../src/lib/sync/core/types.ts";
import { calculateWorkoutMetrics } from "../src/lib/sanctuary/gym-engine.ts";
import { OFFLINE_OWNER_HEADER } from "../src/lib/offline-owner.ts";
import { RPGEngineMemoryStore } from "../src/lib/demo-store.ts";

const OWNER_A = "10000000-0000-4000-8000-000000000001";
const OWNER_B = "10000000-0000-4000-8000-000000000002";
const pilotSql = fs.readFileSync("supabase/drafts/20261129_gym_workout_sets_pilot.sql", "utf8");

let db: PGlite;

async function asUser<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  await db.exec("BEGIN");
  try {
    await db.exec(`SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userId}', true);`);
    const res = await fn();
    await db.exec("COMMIT");
    return res;
  } catch (e) {
    await db.exec("ROLLBACK");
    throw e;
  }
}

function createPgliteGymStore(): GymSetStore {
  async function mutate(userId: string, clientId: string, expected: number | null, action: string, fields: GymFields) {
    return asUser(userId, async () => {
      const result = await db.query<{ changed: number }>(
        "SELECT public.apply_gym_workout_set($1, $2, $3, $4, $5) AS changed",
        [userId, clientId, expected, action, JSON.stringify(fields)]
      );
      return result.rows[0].changed;
    });
  }
  return {
    async get(userId, clientId) {
      return asUser(userId, async () => {
        const r = await db.query<GymRow>(
          `SELECT client_id, session_id, exercise_name, set_number, reps, weight_kg, rpe, completed, deleted_at, version, updated_at, last_action
           FROM public.gym_workout_sets WHERE user_id=$1 AND client_id=$2`,
          [userId, clientId]
        );
        return r.rows[0] ?? null;
      });
    },
    async insert(userId, row) {
      const changed = await mutate(userId, row.client_id, null, row.deleted_at ? "delete" : "create", row);
      return { duplicate: changed === 0 };
    },
    async updateCas(userId, clientId, expectedVersion, fields, _newVersion, restore) {
      return mutate(userId, clientId, expectedVersion, restore ? "restore" : fields.deleted_at ? "delete" : "edit", fields);
    },
    async list(userId, limit) {
      return asUser(userId, async () => {
        const r = await db.query<GymRow>(
          `SELECT client_id, session_id, exercise_name, set_number, reps, weight_kg, rpe, completed, deleted_at, version, updated_at, last_action
           FROM public.gym_workout_sets WHERE user_id=$1 ORDER BY updated_at DESC LIMIT $2`,
          [userId, limit]
        );
        return r.rows;
      });
    },
  };
}

/** Simula /api/sync respaldado por PostgreSQL PGlite real + control de fallos (timeout / 401). */
function createPgliteSyncFetch(opts: {
  sessionUserId: () => string | null;
  dropResponseAfterWrite?: () => boolean;
}): GymHttpFetch {
  const store = createPgliteGymStore();
  return async (url, init) => {
    const authed = opts.sessionUserId();
    if (!authed) {
      return { ok: false, status: 401, json: async () => ({ success: false, error: "No autenticado" }) };
    }
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const headerOwner = headers[OFFLINE_OWNER_HEADER];
    if (headerOwner && headerOwner !== authed) {
      return { ok: false, status: 409, json: async () => ({ success: false, code: "OFFLINE_OWNER_MISMATCH" }) };
    }
    if ((init?.method || "GET") === "GET" && url.includes("domain=gym_sets")) {
      const rows = await store.list(authed, 100);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          synced: true,
          status: "SINCRONIZADO",
          domain: "gym_sets",
          records: rows.map((r) => gymRowToEnvelope(authed, r)),
        }),
      };
    }
    const body = JSON.parse(String(init?.body || "{}"));
    const result = await applyGymSyncRecords(store, authed, body.records || []);
    if (opts.dropResponseAfterWrite?.()) {
      throw new Error("ETIMEDOUT: respuesta perdida tras escritura en servidor");
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        synced: result.conflicts.length === 0,
        status: result.conflicts.length > 0 ? "CONFLICTO_REQUIERE_REVISION" : "SINCRONIZADO",
        appliedCount: result.applied.length,
        appliedClientIds: result.applied,
        replayedClientIds: result.replayed,
        serverVersions: result.serverVersions,
        conflicts: result.conflicts,
      }),
    };
  };
}

function makeKv(): KeyValueStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k, v) => { map.set(k, v); },
  };
}

before(async () => {
  db = await PGlite.create();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    INSERT INTO auth.users VALUES ('${OWNER_A}'), ('${OWNER_B}');
  `);
  await db.exec(pilotSql);
});

after(async () => {
  await db.close();
});

describe("Piloto Gimnasio (integración local: Sync Core + IndexedDB + PGlite RLS)", () => {
  test("1. Registro online exitoso → confirmación real del servidor (Guardado en la nube)", async () => {
    const store = new IndexedDbSyncStore(new IDBFactory(), "gym-1");
    const ctrl = new GymSyncController({
      ownerId: OWNER_A,
      store,
      cacheKv: makeKv(),
      fetchFn: createPgliteSyncFetch({ sessionUserId: () => OWNER_A }),
    });
    const snap = await ctrl.createSet({
      id: "online-1",
      exerciseName: "Sentadilla Goblet",
      setNumber: 1,
      reps: 10,
      weightKg: 20,
      rpe: 8,
      completed: true,
    });
    assert.equal(snap.state, "SAVED_CLOUD");
    assert.equal(snap.label, GYM_SYNC_STATE_LABELS.SAVED_CLOUD);
    assert.equal(snap.serverConfirmed, true);
    assert.equal(snap.pendingCount, 0);
    assert.equal(snap.sets.length, 1);
  });

  test("2, 3 y 4. Registro offline → recarga con pendientes → recuperación de conexión", async () => {
    const idb = new IDBFactory();
    const kv = makeKv();
    let online = false;
    const fetchFn = createPgliteSyncFetch({ sessionUserId: () => OWNER_A });

    const c1 = new GymSyncController({
      ownerId: OWNER_A,
      store: new IndexedDbSyncStore(idb, "gym-offline"),
      cacheKv: kv,
      fetchFn,
      isOnline: () => online,
    });
    const offSnap = await c1.createSet({
      id: "off-1",
      exerciseName: "Peso Muerto Rumano",
      setNumber: 1,
      reps: 8,
      weightKg: 40,
      rpe: 8,
      completed: false,
    });
    assert.equal(offSnap.state, "OFFLINE");
    assert.equal(offSnap.serverConfirmed, false);
    assert.equal(offSnap.pendingCount, 1);

    // 3. Recarga (nueva instancia sobre el mismo IndexedDB) conserva la op pendiente
    const c2 = new GymSyncController({
      ownerId: OWNER_A,
      store: new IndexedDbSyncStore(idb, "gym-offline"),
      cacheKv: kv,
      fetchFn,
      isOnline: () => online,
    });
    const reloaded = await c2.getSnapshot();
    assert.equal(reloaded.pendingCount, 1);
    assert.equal(reloaded.sets.some((s) => s.id === "off-1"), true);
    assert.equal(reloaded.state, "OFFLINE");

    // 4. Recuperación de conexión → sincroniza y confirma en nube
    online = true;
    const recovered = await c2.syncNow();
    assert.equal(recovered.state, "SAVED_CLOUD");
    assert.equal(recovered.pendingCount, 0);
    assert.equal(recovered.serverConfirmed, true);
  });

  test("5 y 6. Timeout después de escritura remota → reintento idempotente sin duplicados", async () => {
    let dropOnce = true;
    const clock = { t: 1_000_000 };
    const fetchFn = createPgliteSyncFetch({
      sessionUserId: () => OWNER_A,
      dropResponseAfterWrite: () => {
        if (dropOnce) { dropOnce = false; return true; }
        return false;
      },
    });
    const ctrl = new GymSyncController({
      ownerId: OWNER_A,
      store: new IndexedDbSyncStore(new IDBFactory(), "gym-timeout"),
      cacheKv: makeKv(),
      fetchFn,
      now: () => clock.t,
      random: () => 0.5,
    });

    const afterTimeout = await ctrl.createSet({
      id: "timeout-1",
      exerciseName: "Press de Banca",
      setNumber: 1,
      reps: 8,
      weightKg: 30,
      rpe: 8,
      completed: true,
    });
    assert.notEqual(afterTimeout.state, "SAVED_CLOUD");
    assert.equal(afterTimeout.pendingCount, 1);

    // Avanzar reloj tras backoff y reintentar: servidor reconoce replay, 0 duplicados
    clock.t += 10_000;
    const retried = await ctrl.syncNow();
    assert.equal(retried.state, "SAVED_CLOUD");
    assert.equal(retried.pendingCount, 0);

    const rows = await createPgliteGymStore().list(OWNER_A, 100);
    assert.equal(rows.filter((r) => r.client_id === "timeout-1").length, 1);
  });

  test("7 y 8. Edición concurrente y conflicto de versiones entre dos dispositivos", async () => {
    const fetchFn = createPgliteSyncFetch({ sessionUserId: () => OWNER_A });
    const devA = new GymSyncController({
      ownerId: OWNER_A,
      store: new IndexedDbSyncStore(new IDBFactory(), "gym-dev-a"),
      cacheKv: makeKv(),
      fetchFn,
    });
    const devB = new GymSyncController({
      ownerId: OWNER_A,
      store: new IndexedDbSyncStore(new IDBFactory(), "gym-dev-b"),
      cacheKv: makeKv(),
      fetchFn,
    });

    await devA.createSet({ id: "shared-1", exerciseName: "Remo", setNumber: 1, reps: 10, weightKg: 20, rpe: 7, completed: false });
    await devB.hydrateFromCloud();

    // Dispositivo A actualiza v1 -> v2 en la nube
    const snapA = await devA.updateSet("shared-1", { reps: 12 });
    assert.equal(snapA.state, "SAVED_CLOUD");

    // Dispositivo B (que seguía en v1) edita distinto → conflicto explícito
    const snapB = await devB.updateSet("shared-1", { reps: 15 });
    assert.equal(snapB.state, "CONFLICT");
    assert.equal(snapB.label, GYM_SYNC_STATE_LABELS.CONFLICT);
    assert.equal(snapB.conflicts.length, 1);
    assert.equal(snapB.conflicts[0].remote?.reps, 12);

    // Resolución keep_both: preserva remoto (12) y sube copia nueva (15)
    const resolved = await devB.resolveConflict("shared-1", "keep_both");
    assert.equal(resolved.state, "SAVED_CLOUD");
    assert.equal(resolved.conflictCount, 0);
    assert.equal(resolved.sets.some((s) => s.id === "shared-1" && s.reps === 12), true);
    assert.equal(resolved.sets.some((s) => s.id !== "shared-1" && s.reps === 15), true);
  });

  test("9. Fallo de autenticación (401) → Error de sincronización; se recupera con retryFailed", async () => {
    let authed: string | null = null;
    const ctrl = new GymSyncController({
      ownerId: OWNER_A,
      store: new IndexedDbSyncStore(new IDBFactory(), "gym-auth"),
      cacheKv: makeKv(),
      fetchFn: createPgliteSyncFetch({ sessionUserId: () => authed }),
    });
    const errSnap = await ctrl.createSet({
      id: "auth-1",
      exerciseName: "Zancadas",
      setNumber: 1,
      reps: 12,
      weightKg: 10,
      rpe: 7,
      completed: false,
    });
    assert.equal(errSnap.state, "ERROR");
    assert.equal(errSnap.failedCount, 1);
    assert.equal(errSnap.serverConfirmed, false);

    // Re-autenticación + reintento manual
    authed = OWNER_A;
    const okSnap = await ctrl.retryFailed();
    assert.equal(okSnap.state, "SAVED_CLOUD");
    assert.equal(okSnap.failedCount, 0);
  });

  test("10. Aislamiento entre propietarios (IndexedDB + caché + PGlite RLS)", async () => {
    const sharedIdb = new IDBFactory();
    const sharedKv = makeKv();
    const ctrlA = new GymSyncController({
      ownerId: OWNER_A,
      store: new IndexedDbSyncStore(sharedIdb, "gym-iso"),
      cacheKv: sharedKv,
      fetchFn: createPgliteSyncFetch({ sessionUserId: () => OWNER_A }),
    });
    const ctrlB = new GymSyncController({
      ownerId: OWNER_B,
      store: new IndexedDbSyncStore(sharedIdb, "gym-iso"),
      cacheKv: sharedKv,
      fetchFn: createPgliteSyncFetch({ sessionUserId: () => OWNER_B }),
    });
    await ctrlA.createSet({ id: "priv-a", exerciseName: "Dominadas", setNumber: 1, reps: 6, weightKg: 0, rpe: 9, completed: true });
    const snapB = await ctrlB.hydrateFromCloud();
    assert.equal(snapB.sets.some((s) => s.id === "priv-a"), false);
  });

  test("11. Cuota local excedida → error explícito sin perder datos existentes", async () => {
    const store = new MemorySyncStore();
    store.maxOps = 1;
    const ctrl = new GymSyncController({
      ownerId: OWNER_A,
      store,
      cacheKv: makeKv(),
      fetchFn: createPgliteSyncFetch({ sessionUserId: () => OWNER_A }),
      isOnline: () => false,
    });
    await ctrl.createSet({ id: "q-1", exerciseName: "Plancha", setNumber: 1, reps: 1, weightKg: 0, rpe: 7, completed: false });
    await assert.rejects(
      ctrl.createSet({ id: "q-2", exerciseName: "Plancha", setNumber: 2, reps: 1, weightKg: 0, rpe: 7, completed: false }),
      (e: unknown) => (e as SyncCoreError).code === "QUOTA_EXCEEDED"
    );
    const snap = await ctrl.getSnapshot();
    assert.equal(snap.pendingCount, 1);
    assert.equal(snap.sets.some((s) => s.id === "q-1"), true);
  });

  test("12. Conservación de registros históricos en oakhaven_gym_sets_v1 (cero mutación ni borrado)", async () => {
    const kv = makeKv();
    const legacyPayload = JSON.stringify([
      { id: "old-real-1", exerciseName: "Sentadilla", setNumber: 1, reps: 10, weightKg: 50, rpe: 8, completed: true },
      { id: "demo-set-1", exerciseName: "Demo", setNumber: 1, reps: 10, weightKg: 10, rpe: 7, completed: false, isDemo: true },
    ]);
    kv.setItem(GYM_LEGACY_STORAGE_KEY, legacyPayload);

    const ctrl = new GymSyncController({
      ownerId: OWNER_A,
      store: new IndexedDbSyncStore(new IDBFactory(), "gym-legacy"),
      cacheKv: kv,
      legacyKv: kv,
      fetchFn: createPgliteSyncFetch({ sessionUserId: () => OWNER_A }),
    });
    await ctrl.hydrateFromCloud();
    const snap = await ctrl.createSet({ id: "new-cloud-1", exerciseName: "Curl", setNumber: 1, reps: 12, weightKg: 10, rpe: 7, completed: true });
    assert.equal(snap.legacyRealCount, 1, "detecta 1 serie real histórica (excluye demo)");
    assert.equal(kv.getItem(GYM_LEGACY_STORAGE_KEY), legacyPayload, "oakhaven_gym_sets_v1 permanece byte-a-byte intacto");
  });

  test("13. Eliminación controlada (tombstone deleted_at, sin DELETE físico)", async () => {
    const ctrl = new GymSyncController({
      ownerId: OWNER_A,
      store: new IndexedDbSyncStore(new IDBFactory(), "gym-del"),
      cacheKv: makeKv(),
      fetchFn: createPgliteSyncFetch({ sessionUserId: () => OWNER_A }),
    });
    await ctrl.createSet({ id: "del-1", exerciseName: "Fondos", setNumber: 1, reps: 10, weightKg: 0, rpe: 8, completed: false });
    const afterDel = await ctrl.deleteSet("del-1");
    assert.equal(afterDel.state, "SAVED_CLOUD");
    assert.equal(afterDel.sets.some((s) => s.id === "del-1"), false);
    const row = await createPgliteGymStore().get(OWNER_A, "del-1");
    assert.ok(row?.deleted_at, "el registro existe en DB con deleted_at (baja lógica)");
  });

  test("14. Recuperación desde un navegador completamente limpio (IndexedDB y caché vacíos)", async () => {
    const cleanBrowser = new GymSyncController({
      ownerId: OWNER_A,
      store: new IndexedDbSyncStore(new IDBFactory(), "gym-clean-browser"),
      cacheKv: makeKv(),
      fetchFn: createPgliteSyncFetch({ sessionUserId: () => OWNER_A }),
    });
    const snap = await cleanBrowser.hydrateFromCloud();
    assert.equal(snap.state, "SAVED_CLOUD");
    assert.equal(snap.sets.some((s) => s.id === "online-1"), true);
    assert.equal(snap.sets.some((s) => s.id === "off-1"), true);
    assert.equal(snap.sets.some((s) => s.id === "del-1"), false, "series archivadas no reaparecen activas");
  });

  test("restores a confirmed tombstone from a clean controller", async () => {
    const clean = new GymSyncController({
      ownerId: OWNER_A,
      store: new IndexedDbSyncStore(new IDBFactory(), "gym-restore"),
      cacheKv: makeKv(),
      fetchFn: createPgliteSyncFetch({ sessionUserId: () => OWNER_A }),
    });
    const hydrated = await clean.hydrateFromCloud();
    assert.ok(hydrated.deletedSets?.some((record) => record.clientId === "del-1"));
    await assert.rejects(clean.updateSet("del-1", { reps: 15 }));
    const restored = await clean.restoreSet("del-1");
    assert.equal(restored.state, "SAVED_CLOUD");
    assert.equal(restored.sets.find((set) => set.id === "del-1")?.reps, 10);
    assert.equal(restored.deletedSets?.some((record) => record.clientId === "del-1"), false);
    assert.equal((await createPgliteGymStore().get(OWNER_A, "del-1"))?.deleted_at, null);
  });

  test("loads successive trash pages and caches only confirmed owner tombstones", async () => {
    const requested: URL[] = [];
    const record = { clientId: "trash-1", ownerId: OWNER_A, domain: "gym_sets",
      version: 3, updatedAt: "2026-11-29", deletedAt: "2026-11-29",
      payload: { exerciseName: "Fondos" } };
    const ctrl = new GymSyncController({
      ownerId: OWNER_A,
      store: new MemorySyncStore(),
      fetchFn: async (path) => {
        const url = new URL(path, "http://127.0.0.1");
        requested.push(url);
        const cursor = url.searchParams.get("cursor");
        return { ok: true, status: 200, json: async () => cursor
          ? { synced: true, records: [{ ...record, clientId: "trash-2" }, { ...record, ownerId: OWNER_B, clientId: "other" }], nextCursor: null }
          : { synced: true, records: [record], nextCursor: "next-page" } };
      },
    });
    const first = await ctrl.loadTrashPage({ query: "Fondos", sort: "oldest" });
    const second = await ctrl.loadTrashPage({ query: "Fondos", sort: "oldest", cursor: first.nextCursor ?? undefined });
    assert.equal(requested[0].searchParams.get("q"), "Fondos");
    assert.equal(requested[1].searchParams.get("cursor"), "next-page");
    assert.deepEqual(second.records.map(({ clientId }) => clientId), ["trash-2"]);
    assert.deepEqual((await ctrl.getSnapshot()).deletedSets?.map(({ clientId }) => clientId), ["trash-1", "trash-2"]);
  });

  test("15. Regresión de métricas de Gimnasio, XP y GP intactos", () => {
    const metrics = calculateWorkoutMetrics([
      { id: "1", exerciseName: "Sentadilla", setNumber: 1, reps: 10, weightKg: 20, rpe: 8, completed: true },
      { id: "2", exerciseName: "Sentadilla", setNumber: 2, reps: 10, weightKg: 20, rpe: 8, completed: false },
    ]);
    assert.equal(metrics.completedCount, 1);
    assert.equal(metrics.totalVolumeKg, 200);
    assert.equal(metrics.avgRpe, 8);

    const rpgStore = new RPGEngineMemoryStore();
    const sessionRes = rpgStore.logSkillSession({
      domain: "sports",
      duration_minutes: 30,
      notes: "Piloto Gym regresión XP/GP",
    });
    assert.ok(sessionRes.reward_impact.transferred_gp > 0, "GP de sesión deportiva intacto");
    assert.ok(sessionRes.session.xp_earned > 0, "XP de sesión deportiva intacto");
  });

  test("16. Paginación de registros activos (>100 series): recupera 125 series sin pérdida de historial", async () => {
    const all125 = Array.from({ length: 125 }, (_, i) => ({
      clientId: `active-set-${String(i + 1).padStart(3, "0")}`,
      ownerId: OWNER_A,
      domain: "gym_sets" as const,
      version: 1,
      updatedAt: new Date(Date.UTC(2026, 10, 29, 0, 0, i)).toISOString(),
      deletedAt: null,
      dataOrigin: "real_synced" as const,
      payload: {
        exerciseName: "Sentadilla",
        setNumber: (i % 5) + 1,
        reps: 10,
        weightKg: 40,
        rpe: 8,
        completed: true,
      },
    }));

    const calls: string[] = [];
    const ctrl = new GymSyncController({
      ownerId: OWNER_A,
      store: new IndexedDbSyncStore(new IDBFactory(), "gym-active-125"),
      cacheKv: makeKv(),
      fetchFn: async (input) => {
        calls.push(input);
        const u = new URL(input, "http://127.0.0.1:3100");
        const cursor = u.searchParams.get("cursor");
        const page = cursor === "page-2" ? all125.slice(100) : all125.slice(0, 100);
        const nextCursor = cursor === "page-2" ? null : "page-2";
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            synced: true,
            status: "SINCRONIZADO",
            domain: "gym_sets",
            records: page,
            nextCursor,
          }),
        };
      },
    });

    const snap = await ctrl.hydrateFromCloud();
    assert.equal(calls.length, 2, "debe solicitar 2 páginas para 125 registros activos");
    assert.equal(snap.sets.length, 125, "todas las 125 series activas deben recuperarse sin truncamiento");
    assert.equal(snap.state, "SAVED_CLOUD");
  });
});
