import { describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { sha256Hex } from "../src/lib/sync/sha256.ts";
import { computeBackoffMs, getOfflineSyncQueueStorageKey } from "../src/lib/sync/universal-sync-engine.ts";
import { DurableSyncQueue, createMemoryStore, SyncCoreError } from "../src/lib/sync/core/sync-queue.ts";
import { TransportError, type EntityAdapter, type SyncRecordEnvelope, type SyncTransport } from "../src/lib/sync/core/types.ts";

const OWNER = "owner-a";
const adapter: EntityAdapter = {
  domain: "gym_sets",
  maxBatch: 2,
  validate: (r) => (typeof r.payload.exerciseName === "string" && r.payload.exerciseName ? null : "exerciseName requerido"),
};

function rec(clientId: string, version = 1, extra: Record<string, unknown> = {}, over: Partial<SyncRecordEnvelope> = {}): SyncRecordEnvelope {
  return {
    clientId, ownerId: OWNER, domain: "gym_sets", version, updatedAt: "2026-01-01T00:00:00.000Z",
    dataOrigin: "real_local", payload: { exerciseName: "Sentadilla", reps: 5, ...extra }, ...over,
  };
}

function setup(now = { t: 1_000_000 }) {
  const store = createMemoryStore();
  const q = new DurableSyncQueue({ store, ownerId: OWNER, adapters: [adapter], now: () => now.t });
  return { store, q, now };
}

const ok: SyncTransport = async (_d, ops) => ({ applied: ops.map((o) => o.record.clientId), conflicts: [] });

describe("sha256 isomórfico", () => {
  test("coincide con node:crypto", () => {
    for (const s of ["", "abc", "ñandú ✓", "x".repeat(1000), "a".repeat(55), "a".repeat(56), "a".repeat(64)]) {
      assert.equal(sha256Hex(s), crypto.createHash("sha256").update(s).digest("hex"));
    }
  });
});

describe("Sync Core — encolado", () => {
  test("persiste, es idempotente y fusiona ediciones del mismo registro conservando CAS base", () => {
    const { q, store } = setup();
    const a = q.enqueue({ record: rec("g1", 2), expectedVersion: 1 });
    assert.equal(a.queued, true);
    assert.equal(q.enqueue({ record: rec("g1", 2) }).reason, "duplicate");
    q.enqueue({ record: rec("g1", 3, { reps: 8 }) });
    const ops = q.load();
    assert.equal(ops.length, 1);
    assert.equal(ops[0].record.version, 3);
    assert.equal(ops[0].expectedVersion, 1);
    // otra instancia (reinicio de app) lee lo mismo
    const q2 = new DurableSyncQueue({ store, ownerId: OWNER, adapters: [adapter] });
    assert.equal(q2.load().length, 1);
  });

  test("rechaza owner ajeno, campos sensibles, demos, dominio sin adaptador y payload inválido", () => {
    const { q } = setup();
    assert.throws(() => q.enqueue({ record: rec("g1", 1, {}, { ownerId: "intruso" }) }), (e: unknown) => (e as SyncCoreError).code === "OWNER_MISMATCH");
    assert.throws(() => q.enqueue({ record: rec("g2", 1, { nested: { api_token: "x" } }) }), (e: unknown) => (e as SyncCoreError).code === "FORBIDDEN_FIELD");
    assert.equal(q.enqueue({ record: rec("demo-1") }).reason, "demo");
    assert.throws(() => q.enqueue({ record: rec("w1", 1, {}, { domain: "work_tasks" }) }), (e: unknown) => (e as SyncCoreError).code === "NO_ADAPTER");
    assert.throws(() => q.enqueue({ record: rec("g3", 1, { exerciseName: "" }) }), (e: unknown) => (e as SyncCoreError).code === "INVALID");
    assert.throws(() => q.enqueue({ record: rec("g4", 0) }), (e: unknown) => (e as SyncCoreError).code === "BAD_VERSION");
    assert.equal(q.load().length, 0);
  });

  test("aislamiento: la cola de otro propietario no es visible ni se mezcla", () => {
    const store = createMemoryStore();
    const a = new DurableSyncQueue({ store, ownerId: OWNER, adapters: [adapter] });
    const b = new DurableSyncQueue({ store, ownerId: "owner-b", adapters: [adapter] });
    a.enqueue({ record: rec("g1") });
    assert.equal(b.load().length, 0);
    // Contenido inyectado con owner distinto bajo la clave de A se filtra
    const key = getOfflineSyncQueueStorageKey(OWNER);
    const injected = JSON.parse(store.getItem(key)!);
    injected.push({ ...injected[0], idempotencyKey: "x", ownerId: "owner-b" });
    store.setItem(key, JSON.stringify(injected));
    assert.equal(a.load().length, 1);
  });

  test("datos corruptos se respaldan sin perder el contenido", () => {
    const { q, store } = setup();
    store.setItem(getOfflineSyncQueueStorageKey(OWNER), "{corrupto");
    assert.deepEqual(q.load(), []);
    assert.equal(store.getItem(`${getOfflineSyncQueueStorageKey(OWNER)}__corrupt`), "{corrupto");
  });
});

describe("Sync Core — flush", () => {
  test("aplica por lotes y vacía la cola", async () => {
    const { q } = setup();
    for (const id of ["a", "b", "c"]) q.enqueue({ record: rec(id) });
    const batches: number[] = [];
    const rep = await q.flush(async (d, ops) => { batches.push(ops.length); return ok(d, ops); });
    assert.deepEqual(batches, [2, 1]);
    assert.equal(rep.applied, 3);
    assert.equal(q.load().length, 0);
    assert.equal(q.getStatus().label, "SINCRONIZADO");
  });

  test("offline: no llama a la red ni consume intentos", async () => {
    const { q } = setup();
    q.enqueue({ record: rec("a") });
    let calls = 0;
    const rep = await q.flush(async (d, o) => { calls++; return ok(d, o); }, { isOnline: false });
    assert.equal(rep.skippedOffline, true);
    assert.equal(calls, 0);
    assert.equal(q.load()[0].attempts, 0);
    assert.equal(q.getStatus(false).label, "SIN_CONEXION");
  });

  test("error transitorio: backoff exponencial determinista y recuperación; nunca pierde la op", async () => {
    const { q, now } = setup();
    q.enqueue({ record: rec("a") });
    const fail: SyncTransport = async () => { throw new TransportError("503", true); };
    await q.flush(fail);
    let op = q.load()[0];
    assert.equal(op.state, "RETRY_WAIT");
    assert.equal(op.nextAttemptAt, now.t + computeBackoffMs(1));
    // aún no vence: no se intenta
    let calls = 0;
    await q.flush(async (d, o) => { calls++; return ok(d, o); });
    assert.equal(calls, 0);
    now.t = op.nextAttemptAt;
    await q.flush(fail);
    op = q.load()[0];
    assert.equal(op.attempts, 2);
    assert.equal(op.nextAttemptAt, now.t + computeBackoffMs(2));
    now.t = op.nextAttemptAt;
    const rep = await q.flush(ok);
    assert.equal(rep.applied, 1);
    assert.equal(q.load().length, 0);
  });

  test("error permanente → FAILED_PERMANENT conservado; retryFailed lo reactiva", async () => {
    const { q } = setup();
    q.enqueue({ record: rec("a") });
    await q.flush(async () => { throw new TransportError("400", false); });
    assert.equal(q.load()[0].state, "FAILED_PERMANENT");
    assert.equal(q.getStatus().label, "ERROR_RECUPERABLE");
    assert.equal(q.retryFailed(), 1);
    await q.flush(ok);
    assert.equal(q.load().length, 0);
  });

  test("respuesta sin ack no se interpreta como éxito", async () => {
    const { q } = setup();
    q.enqueue({ record: rec("a") });
    await q.flush(async () => ({ applied: [], conflicts: [] }));
    assert.equal(q.load()[0].state, "RETRY_WAIT");
  });

  test("replay idempotente: ack perdido → conflicto CAS con remoto idéntico se trata como aplicado", async () => {
    const { q } = setup();
    q.enqueue({ record: rec("a", 2), expectedVersion: 1 });
    const remote = rec("a", 2);
    const rep = await q.flush(async () => ({ applied: [], conflicts: [{ clientId: "a", reason: "CAS", remoteRecord: remote }] }));
    assert.equal(rep.applied, 1);
    assert.equal(rep.conflicts, 0);
    assert.equal(q.load().length, 0);
  });

  test("flush concurrente comparte una sola ejecución (sin doble envío)", async () => {
    const { q } = setup();
    q.enqueue({ record: rec("a") });
    let calls = 0;
    const slow: SyncTransport = async (d, o) => { calls++; await new Promise((r) => setTimeout(r, 10)); return ok(d, o); };
    const [r1, r2] = await Promise.all([q.flush(slow), q.flush(slow)]);
    assert.equal(calls, 1);
    assert.equal(r1, r2);
  });
});

describe("Sync Core — conflictos", () => {
  async function conflicted() {
    const s = setup();
    s.q.enqueue({ record: rec("a", 2, { reps: 9 }), expectedVersion: 1 });
    const remote = rec("a", 2, { reps: 3 });
    await s.q.flush(async () => ({ applied: [], conflicts: [{ clientId: "a", reason: "CAS", remoteRecord: remote }] }));
    return s;
  }

  test("detecta conflicto real, lo conserva y expone estado", async () => {
    const { q } = await conflicted();
    assert.equal(q.load()[0].state, "CONFLICT");
    assert.equal(q.getStatus().label, "CONFLICTO_REQUIERE_REVISION");
    assert.equal(q.getStatus().byDomain.gym_sets.conflicts, 1);
  });

  test("keep_local re-encola con versión superior basada en el remoto", async () => {
    const { q } = await conflicted();
    const [op] = q.resolveConflict("gym_sets", "a", "keep_local");
    assert.equal(op.record.version, 3);
    assert.equal(op.expectedVersion, 2);
    assert.equal(op.record.payload.reps, 9);
    assert.equal(q.load().length, 1);
  });

  test("keep_remote descarta la op local solo por decisión explícita", async () => {
    const { q } = await conflicted();
    assert.deepEqual(q.resolveConflict("gym_sets", "a", "keep_remote"), []);
    assert.equal(q.load().length, 0);
  });

  test("keep_both crea copia local nueva como inserción sin tocar el remoto", async () => {
    const { q } = await conflicted();
    const [op] = q.resolveConflict("gym_sets", "a", "keep_both");
    assert.notEqual(op.record.clientId, "a");
    assert.equal(op.record.version, 1);
    assert.equal(op.expectedVersion, undefined);
    assert.equal(op.record.payload.reps, 9);
  });

  test("resolver sin conflicto lanza error", () => {
    const { q } = setup();
    assert.throws(() => q.resolveConflict("gym_sets", "zz", "keep_local"), (e: unknown) => (e as SyncCoreError).code === "NO_CONFLICT");
  });
});
