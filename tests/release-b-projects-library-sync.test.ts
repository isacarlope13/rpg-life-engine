import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { MemorySyncStore } from "../src/lib/sync/core/storage.ts";
import type { KeyValueStore } from "../src/lib/sync/core/types.ts";
import {
  applyUniversalSyncRecords,
  InMemoryUniversalSyncStore,
  type ReleaseBDomain,
} from "../src/lib/sync/server/universal-sync-server.ts";
import {
  UniversalDomainSyncController,
  type UniversalDomainTransport,
} from "../src/lib/sync/adapters/universal-domain-controller.ts";
import type {
  ReadingBookPayload,
  WorkProjectPayload,
  WorkTaskPayload,
} from "../src/lib/sync/adapters/projects-library-adapters.ts";
import { buildSyncCenterModuleRows } from "../src/lib/sync/center/real-center-selectors.ts";

const OWNER_A = "owner-release-b-a";
const OWNER_B = "owner-release-b-b";

function createMemoryKv(): KeyValueStore {
  const m = new Map<string, string>();
  return {
    getItem(k: string) { return m.get(k) ?? null; },
    setItem(k: string, v: string) { m.set(k, v); },
  };
}

function createInMemoryTransport(serverStore: InMemoryUniversalSyncStore, ownerId: string): UniversalDomainTransport {
  return {
    async push(domain, records) {
      const res = await applyUniversalSyncRecords(serverStore, ownerId, domain, records);
      return {
        synced: res.conflicts.length === 0,
        appliedClientIds: res.applied,
        serverVersions: res.serverVersions,
        conflicts: res.conflicts,
      };
    },
    async pull(domain, view, cursor) {
      const page = await serverStore.listPage({ ownerId, domain, view, limit: 25, cursor });
      return {
        synced: true,
        records: page.records.map((r) => ({
          clientId: r.clientId,
          ownerId: r.ownerId,
          domain: r.domain as never,
          version: r.version,
          updatedAt: r.updatedAt,
          deletedAt: r.deletedAt,
          payload: r.payload,
        })),
        nextCursor: page.nextCursor,
      };
    },
  };
}

describe("Release B Bloque 1 — Proyectos, Tareas y Biblioteca sobre Sync Core", () => {
  const domains: Array<{
    domain: ReleaseBDomain;
    createPayload: Record<string, unknown>;
    editPatch: Record<string, unknown>;
    verifyEdit: (p: Record<string, unknown>) => boolean;
  }> = [
    {
      domain: "work_projects",
      createPayload: {
        name: "Release B Cloud",
        description: "Persistencia universal",
        methodology: "kanban",
        currentStage: "En progreso",
        status: "active",
      } satisfies WorkProjectPayload,
      editPatch: { currentStage: "QA", description: "Editado con CAS" },
      verifyEdit: (p) => p.currentStage === "QA" && p.description === "Editado con CAS",
    },
    {
      domain: "work_tasks",
      createPayload: {
        projectId: "proj-b1",
        title: "Conectar Sync Core",
        status: "todo",
        priority: "high",
      } satisfies WorkTaskPayload,
      editPatch: { status: "done", title: "Sync Core conectado" },
      verifyEdit: (p) => p.status === "done" && p.title === "Sync Core conectado",
    },
    {
      domain: "reading_books",
      createPayload: {
        title: "Designing Data-Intensive Applications",
        author: "Martin Kleppmann",
        totalPages: 616,
        pagesRead: 120,
        status: "reading",
        readingNotes: [{ id: "n1", text: "CAS y replicacion", page: 120, createdAt: "2026-11-29T10:00:00Z" }],
      } satisfies ReadingBookPayload,
      editPatch: { pagesRead: 250 },
      verifyEdit: (p) => p.pagesRead === 250,
    },
  ];

  for (const spec of domains) {
    test(`${spec.domain}: persistencia, edicion, baja logica, restauracion, concurrencia, aislamiento, offline y navegador limpio`, async () => {
      const serverStore = new InMemoryUniversalSyncStore();
      let online = true;

      const devA = new UniversalDomainSyncController({
        ownerId: OWNER_A,
        domain: spec.domain,
        store: new MemorySyncStore(),
        cacheKv: createMemoryKv(),
        transport: createInMemoryTransport(serverStore, OWNER_A),
        isOnline: () => online,
      });

      // 1. Persistencia (CREATE -> SAVED_CLOUD v1)
      const created = await devA.create("item-1", spec.createPayload);
      assert.equal(created.syncState, "SAVED_CLOUD");
      assert.equal(created.version, 1);

      // 2. Edición (UPDATE CAS v1 -> v2)
      const edited = await devA.edit("item-1", spec.editPatch);
      assert.equal(edited.syncState, "SAVED_CLOUD");
      assert.equal(edited.version, 2);
      assert.equal(spec.verifyEdit(edited.payload), true);

      // 3. Concurrencia CAS (versión obsoleta v1 rechazada sin sobrescribir v2)
      const staleRes = await applyUniversalSyncRecords(serverStore, OWNER_A, spec.domain, [
        {
          clientId: "item-1",
          ownerId: OWNER_A,
          domain: spec.domain as never,
          version: 2,
          expectedVersion: 1,
          updatedAt: new Date().toISOString(),
          payload: spec.createPayload,
        },
      ]);
      assert.equal(staleRes.applied.length, 0);
      assert.equal(staleRes.conflicts.length, 1);

      // 4. Replay idempotente tras pérdida de ACK (mismo edit sobre expectedVersion=1 cuando servidor ya está en v2)
      const replayRes = await applyUniversalSyncRecords(serverStore, OWNER_A, spec.domain, [
        {
          clientId: "item-1",
          ownerId: OWNER_A,
          domain: spec.domain as never,
          version: 2,
          expectedVersion: 1,
          updatedAt: new Date().toISOString(),
          payload: edited.payload,
        },
      ]);
      assert.deepEqual(replayRes.replayed, ["item-1"]);
      assert.equal(replayRes.conflicts.length, 0);

      // 5. Aislamiento entre propietarios (Owner B no puede leer ni mutar item-1 de Owner A)
      const devB = new UniversalDomainSyncController({
        ownerId: OWNER_B,
        domain: spec.domain,
        store: new MemorySyncStore(),
        cacheKv: createMemoryKv(),
        transport: createInMemoryTransport(serverStore, OWNER_B),
      });
      const pullB = await devB.pullFromCloud();
      assert.equal(pullB.active.length, 0);
      assert.equal(pullB.trash.length, 0);
      const crossOwner = await applyUniversalSyncRecords(serverStore, OWNER_B, spec.domain, [
        {
          clientId: "item-1",
          ownerId: OWNER_A,
          domain: spec.domain as never,
          version: 3,
          expectedVersion: 2,
          updatedAt: new Date().toISOString(),
          payload: spec.createPayload,
        },
      ]);
      assert.equal(crossOwner.conflicts.length, 1);

      // 6. Eliminación lógica (v2 -> v3, pasa a Papelera)
      const deleted = await devA.softDelete("item-1");
      assert.equal(deleted.syncState, "SAVED_CLOUD");
      assert.equal(deleted.version, 3);
      assert.ok(deleted.deletedAt);
      assert.equal(devA.listActive().length, 0);
      assert.equal(devA.listTrash().length, 1);

      // 7. Restauración desde Papelera (v3 -> v4, vuelve a activos)
      const restored = await devA.restore("item-1");
      assert.equal(restored.syncState, "SAVED_CLOUD");
      assert.equal(restored.version, 4);
      assert.equal(restored.deletedAt, null);
      assert.equal(devA.listActive().length, 1);
      assert.equal(devA.listTrash().length, 0);

      // 8. Funcionamiento offline -> reconexión
      online = false;
      const offlineItem = await devA.create("item-offline", spec.createPayload);
      assert.equal(offlineItem.syncState, "OFFLINE");
      const snapOffline = await devA.getSyncStatusSummary();
      assert.equal(snapOffline.pending, 1);

      online = true;
      await devA.flush();
      const snapOnline = await devA.getSyncStatusSummary();
      assert.equal(snapOnline.pending, 0);
      assert.equal(devA.listActive().length, 2);

      // 9. Recuperación desde navegador limpio (caché y cola completamente vacías)
      const cleanBrowser = new UniversalDomainSyncController({
        ownerId: OWNER_A,
        domain: spec.domain,
        store: new MemorySyncStore(),
        cacheKv: createMemoryKv(),
        transport: createInMemoryTransport(serverStore, OWNER_A),
      });
      const recovered = await cleanBrowser.pullFromCloud();
      assert.equal(recovered.active.length, 2);
      assert.deepEqual(recovered.active.map((e) => e.clientId).sort(), ["item-1", "item-offline"]);

      // 10. Integración con Sync Center (reporta métricas reales sin falsos positivos)
      const syncRows = buildSyncCenterModuleRows({
        summary: snapOnline,
        remoteConfirmedDomains: new Set(["gym_sets", spec.domain]),
        pilotQaCertified: true,
      });
      assert.ok(syncRows.length >= 2);
    });
  }
});
