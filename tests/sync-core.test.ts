import { describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { sha256Hex } from "../src/lib/sync/sha256.ts";
import { computeBackoffMs, computePayloadHash, enqueueOfflineSyncItem, getOfflineSyncQueueStorageKey } from "../src/lib/sync/universal-sync-engine.ts";
import { DurableSyncQueue, SyncCoreError } from "../src/lib/sync/core/sync-queue.ts";
import {
  IndexedDbSyncStore, LocalStorageSyncStore, MemorySyncStore, migrateLegacyQueue, createBestSyncStore,
  SyncStorageError, type SyncOpStore,
} from "../src/lib/sync/core/storage.ts";
import { createMemoryLockProvider } from "../src/lib/sync/core/locks.ts";
import { TransportError, type EntityAdapter, type KeyValueStore, type SyncRecordEnvelope, type SyncTransport } from "../src/lib/sync/core/types.ts";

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

function mapKv(): KeyValueStore & { map: Map<string, string>; failWrites: boolean } {
  const map = new Map<string, string>();
  const kv = {
    map, failWrites: false,
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k: string, v: string) => {
      if (kv.failWrites) { const e = new Error("full"); e.name = "QuotaExceededError"; throw e; }
      map.set(k, v);
    },
  };
  return kv;
}

type Factory = { name: string; make: () => SyncOpStore };
const factories: Factory[] = [
  { name: "memory", make: () => new MemorySyncStore() },
  { name: "localStorage", make: () => new LocalStorageSyncStore(mapKv()) },
  { name: "indexedDB(fake)", make: () => new IndexedDbSyncStore(new IDBFactory(), `t-${Math.random()}`) },
];

function setup(store: SyncOpStore, now = { t: 1_000_000 }, extra: Partial<ConstructorParameters<typeof DurableSyncQueue>[0]> = {}) {
  const q = new DurableSyncQueue({ store, ownerId: OWNER, adapters: [adapter], now: () => now.t, random: () => 0.5, ...extra });
  return { store, q, now };
}
const ok: SyncTransport = async (_d, ops) => ({ applied: ops.map((o) => o.record.clientId), conflicts: [] });

describe("SHA-256 (@noble/hashes) — equivalencia con node:crypto e histórico", () => {
  const vectors: Array<[string, string]> = [
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    ["abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"],
  ];
  test("vectores estándar NIST", () => { for (const [i, h] of vectors) assert.equal(sha256Hex(i), h); });
  test("millón de 'a' (NIST)", () => {
    assert.equal(sha256Hex("a".repeat(1_000_000)), "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  });
  test("ASCII, UTF-8, Unicode, emojis, JSON y entradas grandes", () => {
    const inputs = ["Hola mundo", "ñandú áéíóú", "日本語テキスト", "😀👨‍👩‍👧‍👦🏋️", JSON.stringify({ b: 1, a: [1, 2, { z: "ü" }] }), "x".repeat(65_537), "\u0000\u0001", "a".repeat(55), "a".repeat(56), "a".repeat(64)];
    for (const s of inputs) assert.equal(sha256Hex(s), crypto.createHash("sha256").update(s, "utf8").digest("hex"));
  });
  test("hashes históricos del motor no cambian (computePayloadHash y clave de cola)", () => {
    const payload = { b: 2, a: "ñ", c: [1, 2] };
    const legacy = crypto.createHash("sha256").update(JSON.stringify({ a: "ñ", b: 2, c: [1, 2] })).digest("hex").slice(0, 16);
    assert.equal(computePayloadHash(payload), legacy);
    const q = enqueueOfflineSyncItem([], { ownerId: "o", domain: "gym_sets", record: rec("c1", 3, {}, { ownerId: "o" }) });
    const expected = crypto.createHash("sha256").update("o:gym_sets:c1:v3").digest("hex").slice(0, 20);
    assert.equal(q[0].idempotencyKey, expected);
  });
});

for (const f of factories) {
  describe(`Sync Core [${f.name}] — encolado y aislamiento`, () => {
    test("persiste, es idempotente, fusiona y sobrevive a reinicio", async () => {
      const { q, store } = setup(f.make());
      assert.equal((await q.enqueue({ record: rec("g1", 2), expectedVersion: 1 })).queued, true);
      assert.equal((await q.enqueue({ record: rec("g1", 2) })).reason, "duplicate");
      await q.enqueue({ record: rec("g1", 3, { reps: 8 }) });
      const ops = await q.load();
      assert.equal(ops.length, 1);
      assert.equal(ops[0].record.version, 3);
      assert.equal(ops[0].expectedVersion, 1);
      const q2 = new DurableSyncQueue({ store, ownerId: OWNER, adapters: [adapter] });
      assert.equal((await q2.load()).length, 1);
    });

    test("rechaza owner ajeno, sensibles, demos, sin adaptador, inválidos y versiones obsoletas", async () => {
      const { q } = setup(f.make());
      const code = (c: string) => (e: unknown) => (e as SyncCoreError).code === c;
      await assert.rejects(q.enqueue({ record: rec("g1", 1, {}, { ownerId: "intruso" }) }), code("OWNER_MISMATCH"));
      await assert.rejects(q.enqueue({ record: rec("g2", 1, { nested: { api_token: "x" } }) }), code("FORBIDDEN_FIELD"));
      assert.equal((await q.enqueue({ record: rec("demo-1") })).reason, "demo");
      await assert.rejects(q.enqueue({ record: rec("w1", 1, {}, { domain: "work_tasks" }) }), code("NO_ADAPTER"));
      await assert.rejects(q.enqueue({ record: rec("g3", 1, { exerciseName: "" }) }), code("INVALID"));
      await assert.rejects(q.enqueue({ record: rec("g4", 0) }), code("BAD_VERSION"));
      await q.enqueue({ record: rec("g5", 5) });
      await assert.rejects(q.enqueue({ record: rec("g5", 4) }), code("STALE_LOCAL_VERSION"));
      assert.equal((await q.load()).length, 1);
    });

    test("separación por propietario", async () => {
      const store = f.make();
      const a = new DurableSyncQueue({ store, ownerId: OWNER, adapters: [adapter] });
      const b = new DurableSyncQueue({ store, ownerId: "owner-b", adapters: [adapter] });
      await a.enqueue({ record: rec("g1") });
      assert.equal((await b.load()).length, 0);
      await b.enqueue({ record: rec("g1", 1, {}, { ownerId: "owner-b" }) });
      assert.equal((await a.load()).length, 1);
      assert.equal((await b.load()).length, 1);
    });
  });

  describe(`Sync Core [${f.name}] — flush`, () => {
    test("lotes y vaciado", async () => {
      const { q } = setup(f.make());
      for (const id of ["a", "b", "c"]) await q.enqueue({ record: rec(id) });
      const batches: number[] = [];
      const rep = await q.flush(async (d, ops) => { batches.push(ops.length); return ok(d, ops); });
      assert.deepEqual(batches, [2, 1]);
      assert.equal(rep.applied, 3);
      assert.equal((await q.load()).length, 0);
      assert.equal((await q.getStatus()).label, "SINCRONIZADO");
    });

    test("offline: sin red ni intentos", async () => {
      const { q } = setup(f.make());
      await q.enqueue({ record: rec("a") });
      let calls = 0;
      const rep = await q.flush(async (d, o) => { calls++; return ok(d, o); }, { isOnline: false });
      assert.equal(rep.skippedOffline, true);
      assert.equal(calls, 0);
      assert.equal((await q.load())[0].attempts, 0);
      assert.equal((await q.getStatus(false)).label, "SIN_CONEXION");
    });

    test("backoff con jitter determinista y recuperación", async () => {
      const { q, now } = setup(f.make());
      await q.enqueue({ record: rec("a") });
      const fail: SyncTransport = async () => { throw new TransportError("503", true); };
      await q.flush(fail);
      let op = (await q.load())[0];
      assert.equal(op.state, "RETRY_WAIT");
      assert.equal(op.nextAttemptAt, now.t + Math.round(computeBackoffMs(1) * 0.75)); // random=0.5 → 75%
      let calls = 0;
      await q.flush(async (d, o) => { calls++; return ok(d, o); });
      assert.equal(calls, 0);
      now.t = op.nextAttemptAt;
      await q.flush(fail);
      op = (await q.load())[0];
      assert.equal(op.attempts, 2);
      now.t = op.nextAttemptAt;
      assert.equal((await q.flush(ok)).applied, 1);
      assert.equal((await q.load()).length, 0);
    });

    test("jitter queda acotado entre 50% y 100% del backoff", async () => {
      for (const r of [0, 0.999]) {
        const { q, now } = setup(f.make(), { t: 5000 }, { random: () => r });
        await q.enqueue({ record: rec("a") });
        await q.flush(async () => { throw new TransportError("x", true); });
        const d = (await q.load())[0].nextAttemptAt - now.t;
        assert.ok(d >= computeBackoffMs(1) * 0.5 - 1 && d <= computeBackoffMs(1));
      }
    });

    test("error permanente conservado; retryFailed lo reactiva", async () => {
      const { q } = setup(f.make());
      await q.enqueue({ record: rec("a") });
      await q.flush(async () => { throw new TransportError("401", false); });
      assert.equal((await q.load())[0].state, "FAILED_PERMANENT");
      assert.equal((await q.getStatus()).label, "ERROR_RECUPERABLE");
      assert.equal(await q.retryFailed(), 1);
      await q.flush(ok);
      assert.equal((await q.load()).length, 0);
    });

    test("respuesta sin ack no es éxito", async () => {
      const { q } = setup(f.make());
      await q.enqueue({ record: rec("a") });
      await q.flush(async () => ({ applied: [], conflicts: [] }));
      assert.equal((await q.load())[0].state, "RETRY_WAIT");
    });

    test("replay idempotente tras ack perdido", async () => {
      const { q } = setup(f.make());
      await q.enqueue({ record: rec("a", 2), expectedVersion: 1 });
      const rep = await q.flush(async () => ({ applied: [], conflicts: [{ clientId: "a", reason: "CAS", remoteRecord: rec("a", 2) }] }));
      assert.equal(rep.applied, 1);
      assert.equal((await q.load()).length, 0);
    });

    test("recuperación tras interrupción: IN_FLIGHT con concesión vencida se reenvía", async () => {
      const { q, store, now } = setup(f.make(), { t: 10_000 }, { leaseMs: 5_000 });
      await q.enqueue({ record: rec("a") });
      // Simula crash: la pestaña reservó el lote y murió antes de la respuesta.
      await store.transact(OWNER, (ops) => ({ ops: ops.map((o) => ({ ...o, state: "IN_FLIGHT" as const, leaseUntil: now.t + 5_000 })), result: undefined }));
      let calls = 0;
      await q.flush(async (d, o) => { calls++; return ok(d, o); });
      assert.equal(calls, 0, "la concesión sigue vigente: otra instancia podría estar enviando");
      now.t += 5_001;
      const rep = await q.flush(async (d, o) => { calls++; return ok(d, o); });
      assert.equal(calls, 1);
      assert.equal(rep.applied, 1);
    });

    test("dos pestañas: el bloqueo evita doble envío", async () => {
      const store = f.make();
      const locks = createMemoryLockProvider();
      const t1 = new DurableSyncQueue({ store, ownerId: OWNER, adapters: [adapter], locks });
      const t2 = new DurableSyncQueue({ store, ownerId: OWNER, adapters: [adapter], locks });
      await t1.enqueue({ record: rec("a") });
      let calls = 0;
      const slow: SyncTransport = async (d, o) => { calls++; await new Promise((r) => setTimeout(r, 15)); return ok(d, o); };
      const [r1, r2] = await Promise.all([t1.flush(slow), t2.flush(slow)]);
      assert.equal(calls, 1);
      assert.equal([r1, r2].filter((r) => r.skippedLocked).length, 1);
    });

    test("flush concurrente en la misma instancia comparte ejecución", async () => {
      const { q } = setup(f.make());
      await q.enqueue({ record: rec("a") });
      let calls = 0;
      const slow: SyncTransport = async (d, o) => { calls++; await new Promise((r) => setTimeout(r, 10)); return ok(d, o); };
      const [r1, r2] = await Promise.all([q.flush(slow), q.flush(slow)]);
      assert.equal(calls, 1);
      assert.equal(r1, r2);
    });

    test("edición durante el envío se encadena (CAS sobre la versión en vuelo) sin perder cambios", async () => {
      const { q } = setup(f.make());
      await q.enqueue({ record: rec("a", 1) });
      const sent: Array<{ v: number; exp?: number }> = [];
      let injected = false;
      await q.flush(async (d, ops) => {
        sent.push(...ops.map((o) => ({ v: o.record.version, exp: o.expectedVersion })));
        if (!injected) { injected = true; await q.enqueue({ record: rec("a", 2, { reps: 9 }) }); }
        return ok(d, ops);
      });
      let remaining = await q.load();
      assert.equal(remaining.length, 1);
      assert.equal(remaining[0].record.version, 2);
      assert.equal(remaining[0].expectedVersion, 1);
      await q.flush(async (d, ops) => { sent.push(...ops.map((o) => ({ v: o.record.version, exp: o.expectedVersion }))); return ok(d, ops); });
      assert.deepEqual(sent, [{ v: 1, exp: undefined }, { v: 2, exp: 1 }]);
      remaining = await q.load();
      assert.equal(remaining.length, 0);
    });
  });

  describe(`Sync Core [${f.name}] — conflictos`, () => {
    async function conflicted() {
      const s = setup(f.make());
      await s.q.enqueue({ record: rec("a", 2, { reps: 9 }), expectedVersion: 1 });
      await s.q.flush(async () => ({ applied: [], conflicts: [{ clientId: "a", reason: "CAS", remoteRecord: rec("a", 2, { reps: 3 }) }] }));
      return s;
    }
    test("detecta y conserva el conflicto", async () => {
      const { q } = await conflicted();
      assert.equal((await q.load())[0].state, "CONFLICT");
      const st = await q.getStatus();
      assert.equal(st.label, "CONFLICTO_REQUIERE_REVISION");
      assert.equal(st.byDomain.gym_sets.conflicts, 1);
    });
    test("keep_local", async () => {
      const { q } = await conflicted();
      const [op] = await q.resolveConflict("gym_sets", "a", "keep_local");
      assert.equal(op.record.version, 3);
      assert.equal(op.expectedVersion, 2);
      assert.equal(op.record.payload.reps, 9);
      assert.equal((await q.load()).length, 1);
    });
    test("keep_remote", async () => {
      const { q } = await conflicted();
      assert.deepEqual(await q.resolveConflict("gym_sets", "a", "keep_remote"), []);
      assert.equal((await q.load()).length, 0);
    });
    test("keep_both", async () => {
      const { q } = await conflicted();
      const [op] = await q.resolveConflict("gym_sets", "a", "keep_both");
      assert.notEqual(op.record.clientId, "a");
      assert.equal(op.expectedVersion, undefined);
      assert.equal((await q.load()).length, 1);
    });
    test("una edición posterior queda bloqueada hasta resolver el conflicto", async () => {
      const { q } = await conflicted();
      await q.enqueue({ record: rec("a", 3, { reps: 11 }), expectedVersion: 2 });
      let calls = 0;
      await q.flush(async (d, o) => { calls++; return ok(d, o); });
      assert.equal(calls, 0);
      await assert.rejects(q.resolveConflict("gym_sets", "zz", "keep_local"), (e: unknown) => (e as SyncCoreError).code === "NO_CONFLICT");
    });
  });
}

describe("Sync Core — cuota y límites", () => {
  test("cuota excedida: error explícito y la cola existente permanece intacta", async () => {
    const store = new MemorySyncStore();
    store.maxOps = 1;
    const { q } = setup(store);
    await q.enqueue({ record: rec("a") });
    await assert.rejects(q.enqueue({ record: rec("b") }), (e: unknown) => (e as SyncCoreError).code === "QUOTA_EXCEEDED");
    assert.deepEqual((await q.load()).map((o) => o.record.clientId), ["a"]);
  });
  test("localStorage lleno → QUOTA_EXCEEDED sin perder lo ya guardado", async () => {
    const kv = mapKv();
    const { q } = setup(new LocalStorageSyncStore(kv));
    await q.enqueue({ record: rec("a") });
    kv.failWrites = true;
    await assert.rejects(q.enqueue({ record: rec("b") }), (e: unknown) => (e as SyncCoreError).code === "QUOTA_EXCEEDED");
    kv.failWrites = false;
    assert.equal((await q.load()).length, 1);
  });
  test("límite lógico de operaciones y de bytes (QUEUE_FULL)", async () => {
    const a = setup(new MemorySyncStore(), undefined, { maxOps: 1 });
    await a.q.enqueue({ record: rec("a") });
    await assert.rejects(a.q.enqueue({ record: rec("b") }), (e: unknown) => (e as SyncCoreError).code === "QUEUE_FULL");
    const b = setup(new MemorySyncStore(), undefined, { maxQueueBytes: 100 });
    await assert.rejects(b.q.enqueue({ record: rec("a") }), (e: unknown) => (e as SyncCoreError).code === "QUEUE_FULL");
  });
  test("localStorage corrupto se respalda", async () => {
    const kv = mapKv();
    const store = new LocalStorageSyncStore(kv);
    kv.setItem(`oakhaven_sync_queue_v2_${OWNER}`, "{corrupto");
    assert.deepEqual(await store.list(OWNER), []);
    assert.equal(kv.getItem(`oakhaven_sync_queue_v2_${OWNER}__corrupt`), "{corrupto");
  });
  test("verificación de escritura: si no queda persistida lanza VERIFY_FAILED", async () => {
    const kv: KeyValueStore = { getItem: () => null, setItem: () => {} };
    await assert.rejects(new LocalStorageSyncStore(kv).transact(OWNER, (ops) => ({ ops, result: 1 })), (e: unknown) => (e as SyncStorageError).code === "VERIFY_FAILED");
  });
});

describe("Almacenamiento — IndexedDB, selección y migración", () => {
  test("IndexedDB persiste entre instancias de store (reapertura de la base)", async () => {
    const factory = new IDBFactory();
    const s1 = new IndexedDbSyncStore(factory, "reopen");
    const { q } = setup(s1);
    await q.enqueue({ record: rec("a") });
    const s2 = new IndexedDbSyncStore(factory, "reopen");
    assert.equal((await s2.list(OWNER)).length, 1);
    await s2.setMeta(OWNER, "k", "v");
    assert.equal(await new IndexedDbSyncStore(factory, "reopen").getMeta(OWNER, "k"), "v");
  });
  test("transacción IndexedDB atómica: si fn lanza, nada se escribe", async () => {
    const s = new IndexedDbSyncStore(new IDBFactory(), "atomic");
    const { q } = setup(s);
    await q.enqueue({ record: rec("a") });
    await assert.rejects(s.transact(OWNER, (ops) => { ops.length = 0; throw new Error("boom"); }));
    assert.equal((await s.list(OWNER)).length, 1);
  });
  test("createBestSyncStore: IndexedDB preferente; degrada a localStorage y luego memoria", async () => {
    assert.equal((await createBestSyncStore({ indexedDB: new IDBFactory(), kv: mapKv() })).kind, "indexeddb");
    const broken = { open: () => { throw new Error("SecurityError"); } } as unknown as IDBFactory;
    assert.equal((await createBestSyncStore({ indexedDB: broken, kv: mapKv() })).kind, "localstorage");
    assert.equal((await createBestSyncStore({})).kind, "memory");
  });
  test("migración no destructiva v1 → almacén nuevo: copia, verifica, no borra el legacy y es idempotente", async () => {
    const legacy = mapKv();
    const items = [
      { idempotencyKey: "k1", ownerId: OWNER, domain: "gym_sets", record: rec("a"), attempts: 0, enqueuedAt: "2026-01-01T00:00:00.000Z" },
      { idempotencyKey: "k2", ownerId: "otro", domain: "gym_sets", record: rec("b", 1, {}, { ownerId: "otro" }), attempts: 0, enqueuedAt: "x" },
    ];
    const legacyKey = getOfflineSyncQueueStorageKey(OWNER);
    legacy.setItem(legacyKey, JSON.stringify(items));
    const before = legacy.getItem(legacyKey);
    const store = new IndexedDbSyncStore(new IDBFactory(), "mig");
    const r1 = await migrateLegacyQueue(OWNER, legacy, store);
    assert.deepEqual([r1.found, r1.migrated, r1.verified], [1, 1, true]);
    assert.equal(legacy.getItem(legacyKey), before, "la cola legacy permanece intacta");
    const r2 = await migrateLegacyQueue(OWNER, legacy, store);
    assert.equal(r2.skipped, true);
    assert.equal((await store.list(OWNER)).length, 1);
    const q = new DurableSyncQueue({ store, ownerId: OWNER, adapters: [adapter] });
    const rep = await q.flush(ok);
    assert.equal(rep.applied, 1);
  });
  test("migración con legacy corrupto: respalda y no migra", async () => {
    const legacy = mapKv();
    legacy.setItem(getOfflineSyncQueueStorageKey(OWNER), "{x");
    const r = await migrateLegacyQueue(OWNER, legacy, new MemorySyncStore());
    assert.equal(r.verified, false);
    assert.equal(legacy.getItem(`${getOfflineSyncQueueStorageKey(OWNER)}__corrupt`), "{x");
  });
});
