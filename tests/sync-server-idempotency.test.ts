import { before, after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import {
  applyGymSyncRecords,
  type GymFields,
  type GymRow,
  type GymSetStore,
} from "../src/lib/sync/server/gym-sync-server.ts";
import type { SyncRecordEnvelope } from "../src/lib/sync/universal-sync-engine.ts";

const USER_A = "10000000-0000-4000-8000-000000000001";
const USER_B = "10000000-0000-4000-8000-000000000002";
const pilotSql = fs.readFileSync("supabase/drafts/20261129_gym_workout_sets_pilot.sql", "utf8");

let db: PGlite;

/** Ejecuta una consulta en PGlite bajo rol `authenticated` con JWT `sub = userId` (RLS activo). */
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
  return {
    async get(userId, clientId) {
      return asUser(userId, async () => {
        const r = await db.query<GymRow>(
          `SELECT client_id, session_id, exercise_name, set_number, reps, weight_kg, rpe, completed, deleted_at, version, updated_at
           FROM public.gym_workout_sets WHERE user_id = $1 AND client_id = $2`,
          [userId, clientId]
        );
        return r.rows[0] ?? null;
      });
    },
    async insert(userId, row) {
      try {
        await asUser(userId, async () => {
          await db.query(
            `INSERT INTO public.gym_workout_sets
             (user_id, client_id, session_id, exercise_name, set_number, reps, weight_kg, rpe, completed, deleted_at, version)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [
              userId, row.client_id, row.session_id, row.exercise_name, row.set_number,
              row.reps, row.weight_kg, row.rpe, row.completed, row.deleted_at, row.version,
            ]
          );
        });
        return { duplicate: false };
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === "23505") return { duplicate: true };
        throw e;
      }
    },
    async updateCas(userId, clientId, expectedVersion, f: GymFields, newVersion) {
      return asUser(userId, async () => {
        const r = await db.query<{ client_id: string }>(
          `UPDATE public.gym_workout_sets
           SET session_id=$1, exercise_name=$2, set_number=$3, reps=$4, weight_kg=$5, rpe=$6, completed=$7, deleted_at=$8, version=$9
           WHERE user_id=$10 AND client_id=$11 AND version=$12
           RETURNING client_id`,
          [
            f.session_id, f.exercise_name, f.set_number, f.reps, f.weight_kg, f.rpe, f.completed,
            f.deleted_at, newVersion, userId, clientId, expectedVersion,
          ]
        );
        return r.rows.length;
      });
    },
    async list(userId, limit) {
      return asUser(userId, async () => {
        const r = await db.query<GymRow>(
          `SELECT client_id, session_id, exercise_name, set_number, reps, weight_kg, rpe, completed, deleted_at, version, updated_at
           FROM public.gym_workout_sets WHERE user_id = $1 ORDER BY updated_at DESC LIMIT $2`,
          [userId, limit]
        );
        return r.rows;
      });
    },
  };
}

function env(
  ownerId: string,
  clientId: string,
  version: number,
  extra: Record<string, unknown> = {},
  deletedAt: string | null = null,
  expectedVersion?: number
): SyncRecordEnvelope & { expectedVersion?: number } {
  return {
    clientId,
    ownerId,
    domain: "gym_sets",
    version,
    updatedAt: "2026-11-28T22:00:00.000Z",
    deletedAt,
    dataOrigin: "real_local",
    expectedVersion,
    payload: {
      exerciseName: "Sentadilla Goblet",
      setNumber: 1,
      reps: 10,
      weightKg: 16,
      rpe: 7,
      completed: false,
      ...extra,
    },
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
    INSERT INTO auth.users VALUES ('${USER_A}'), ('${USER_B}');
  `);
});

after(async () => {
  await db.close();
});

describe("SQL piloto gym_workout_sets + idempotencia en servidor (PGlite)", () => {
  test("migración piloto es aditiva e idempotente (2x consecutivas) y revoca anon + DELETE", async () => {
    await db.exec(pilotSql);
    await db.exec(pilotSql);

    // anon no tiene privilegios
    await db.exec("BEGIN; SET LOCAL ROLE anon;");
    await assert.rejects(db.query("SELECT * FROM public.gym_workout_sets"));
    await db.exec("ROLLBACK;");

    // authenticated no puede hacer DELETE físico
    await assert.rejects(
      asUser(USER_A, () => db.query("DELETE FROM public.gym_workout_sets"))
    );
  });

  test("inserción inicial + replay tras timeout (mismo contenido) sin duplicados", async () => {
    const store = createPgliteGymStore();
    const r1 = await applyGymSyncRecords(store, USER_A, [env(USER_A, "set-1", 1)]);
    assert.deepEqual(r1.applied, ["set-1"]);
    assert.deepEqual(r1.replayed, []);
    assert.equal(r1.serverVersions["set-1"], 1);

    // Repetición idéntica (timeout tras escritura): reconocida como replay sin duplicar
    const r2 = await applyGymSyncRecords(store, USER_A, [env(USER_A, "set-1", 1)]);
    assert.deepEqual(r2.applied, ["set-1"]);
    assert.deepEqual(r2.replayed, ["set-1"]);
    assert.equal(r2.conflicts.length, 0);

    const rows = await store.list(USER_A, 50);
    assert.equal(rows.length, 1);
  });

  test("inserción concurrente con contenido distinto produce conflicto con remoteRecord", async () => {
    const store = createPgliteGymStore();
    const r = await applyGymSyncRecords(store, USER_A, [env(USER_A, "set-1", 1, { reps: 15 })]);
    assert.equal(r.applied.length, 0);
    assert.equal(r.conflicts.length, 1);
    assert.equal(r.conflicts[0].remoteRecord?.version, 1);
    assert.equal(r.conflicts[0].remoteRecord?.payload.reps, 10);
  });

  test("CAS update válido, replay tras timeout y rechazo de versión obsoleta", async () => {
    const store = createPgliteGymStore();
    const upd = await applyGymSyncRecords(store, USER_A, [
      env(USER_A, "set-1", 2, { reps: 12, completed: true }, null, 1),
    ]);
    assert.deepEqual(upd.applied, ["set-1"]);
    assert.equal(upd.serverVersions["set-1"], 2);

    // Replay del mismo CAS update (ack perdido): aplicado sin volver a incrementar versión
    const replay = await applyGymSyncRecords(store, USER_A, [
      env(USER_A, "set-1", 2, { reps: 12, completed: true }, null, 1),
    ]);
    assert.deepEqual(replay.replayed, ["set-1"]);
    assert.equal(replay.serverVersions["set-1"], 2);

    // Versión obsoleta con contenido distinto: rechazada como conflicto
    const stale = await applyGymSyncRecords(store, USER_A, [
      env(USER_A, "set-1", 2, { reps: 99 }, null, 1),
    ]);
    assert.equal(stale.applied.length, 0);
    assert.equal(stale.conflicts.length, 1);
    assert.equal(stale.conflicts[0].remoteRecord?.version, 2);
  });

  test("eliminación controlada (tombstone deleted_at) sin DELETE físico", async () => {
    const store = createPgliteGymStore();
    const del = await applyGymSyncRecords(store, USER_A, [
      env(USER_A, "set-1", 3, { reps: 12, completed: true }, "2026-11-28T22:10:00.000Z", 2),
    ]);
    assert.deepEqual(del.applied, ["set-1"]);
    assert.equal(del.serverVersions["set-1"], 3);
    const row = await store.get(USER_A, "set-1");
    assert.ok(row?.deleted_at, "deleted_at debe quedar persistido");
  });

  test("aislamiento RLS entre propietarios: USER_B no ve ni modifica filas de USER_A", async () => {
    const store = createPgliteGymStore();
    assert.equal(await store.get(USER_B, "set-1"), null);
    assert.equal((await store.list(USER_B, 50)).length, 0);

    // USER_B puede usar el mismo client_id en su propio espacio aislado sin afectar a USER_A
    const bIns = await applyGymSyncRecords(store, USER_B, [env(USER_B, "set-1", 1, { reps: 20 })]);
    assert.deepEqual(bIns.applied, ["set-1"]);
    assert.equal((await store.get(USER_A, "set-1"))?.reps, 12);
    assert.equal((await store.get(USER_B, "set-1"))?.reps, 20);
  });

  test("guardia en DB: bloquea bypass de versión, rollback de versión y mutación de client_id por UPDATE directo", async () => {
    // Intento de INSERT con version != 1 rechazado
    await assert.rejects(
      asUser(USER_A, () =>
        db.query(
          `INSERT INTO public.gym_workout_sets (user_id, client_id, exercise_name, version) VALUES ($1, 'bad-v', 'Curl', 5)`,
          [USER_A]
        )
      )
    );
    // Intento de UPDATE sin incrementar versión rechazado (no se puede eludir CAS)
    await assert.rejects(
      asUser(USER_A, () =>
        db.query(
          `UPDATE public.gym_workout_sets SET reps = 999 WHERE user_id = $1 AND client_id = 'set-1'`,
          [USER_A]
        )
      )
    );
    // Intento de mutar client_id rechazado
    await assert.rejects(
      asUser(USER_A, () =>
        db.query(
          `UPDATE public.gym_workout_sets SET client_id = 'hijacked', version = version + 1 WHERE user_id = $1 AND client_id = 'set-1'`,
          [USER_A]
        )
      )
    );
  });
});
