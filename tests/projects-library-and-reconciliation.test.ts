import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  LibraryBooksLifecycleStore,
  ProjectsAndTasksLifecycleStore,
  WORK_PROJECTS_ADAPTER,
  WORK_TASKS_ADAPTER,
} from "../src/lib/sync/adapters/projects-library-adapters.ts";
import {
  buildSyncCenterModuleRows,
  buildTrashCenterRows,
} from "../src/lib/sync/center/real-center-selectors.ts";
import {
  buildSelectiveRecoveryPlan,
  previewHistoricalBackupReconciliation,
  readHistoricalBackupForReview,
} from "../src/lib/recovery/historical-reconciliation.ts";
import { encryptBackupJson } from "../src/lib/recovery/backup-crypto.ts";
import { exportLocalRecoveryBundle } from "../src/lib/recovery/data-recovery-center.ts";
import { applyLifecycleAction, LifecycleError } from "../src/lib/sync/lifecycle/entity-lifecycle.ts";

const OWNER = "owner-1";

describe("Adaptadores preparatorios — Proyectos, Tareas y Biblioteca", () => {
  test("Proyectos y Tareas: CRUD + archivar + eliminar + restaurar + bloqueo de purga con dependencias", () => {
    const store = new ProjectsAndTasksLifecycleStore();
    const proj = store.createProject(OWNER, "proj-1", {
      name: "OakHaven Cloud",
      description: "Sincronización",
      methodology: "kanban",
      currentStage: "En progreso",
      status: "active",
    });
    assert.equal(WORK_PROJECTS_ADAPTER.validate(proj.envelope), null);

    const task = store.createTask(OWNER, "task-1", {
      projectId: "proj-1",
      title: "Certificar QA",
      status: "in_progress",
      priority: "high",
    });
    assert.equal(WORK_TASKS_ADAPTER.validate(task.envelope), null);

    // Archivar y desarchivar proyecto
    const arch = store.transitionProject(OWNER, "proj-1", "ARCHIVE");
    assert.equal(arch.record.state, "ARCHIVED");
    const unarch = store.transitionProject(OWNER, "proj-1", "UNARCHIVE");
    assert.equal(unarch.record.state, "ACTIVE");

    // Enviar proyecto a papelera; intentar purgar con tarea activa -> bloqueado
    store.transitionProject(OWNER, "proj-1", "DELETE");
    assert.throws(
      () => store.transitionProject(OWNER, "proj-1", "PURGE", { purgeConfirmationId: "proj-1" }),
      (e: unknown) => (e as LifecycleError).code === "HAS_DEPENDENCIES"
    );

    // Restaurar proyecto
    const restored = store.transitionProject(OWNER, "proj-1", "RESTORE");
    assert.equal(restored.record.state, "ACTIVE");
  });

  test("Biblioteca: crear libro, progreso de lectura, notas de lectura, archivar, eliminar y restaurar", () => {
    const lib = new LibraryBooksLifecycleStore();
    lib.createBook(OWNER, "book-1", {
      title: "Dune",
      author: "Frank Herbert",
      totalPages: 500,
      pagesRead: 100,
      status: "reading",
      readingNotes: [],
    });

    const updated = lib.updateProgressAndNotes(OWNER, "book-1", {
      pagesRead: 500,
      addNote: { id: "n1", text: "El miedo mata la mente.", page: 120, createdAt: "2026-11-28T20:00:00.000Z" },
    });
    assert.equal(updated.payload.status, "finished");
    assert.equal(updated.payload.readingNotes.length, 1);

    lib.transitionBook(OWNER, "book-1", "ARCHIVE");
    assert.equal(lib.listByState(OWNER, "ARCHIVED").length, 1);

    lib.transitionBook(OWNER, "book-1", "DELETE");
    assert.equal(lib.listByState(OWNER, "DELETED").length, 1);

    const restored = lib.transitionBook(OWNER, "book-1", "RESTORE");
    assert.equal(restored.state, "ARCHIVED", "conserva estado ARCHIVED previo al borrado");
  });
});

describe("Selectores reales — Sync Center y Trash Center", () => {
  test("Sync Center jamás muestra verde para módulos no certificados o solo locales", () => {
    const rows = buildSyncCenterModuleRows({
      summary: { label: "SINCRONIZADO", inFlight: 0, pending: 0, retrying: 0, conflicts: 0, failed: 0, byDomain: {} },
      remoteConfirmedDomains: new Set(),
      pilotQaCertified: false,
    });
    assert.equal(rows.some((r) => r.showGreenSynced), false);
    assert.equal(rows.find((r) => r.kind === "journal_notes")?.stage, "LOCAL_ONLY");
    assert.equal(rows.find((r) => r.kind === "work_projects")?.stage, "PENDING_INTEGRATION");
  });

  test("Trash Center reporta tipo, nombre, fecha, dependencias y estado de sincronización real", () => {
    const store = new ProjectsAndTasksLifecycleStore();
    store.createProject(OWNER, "proj-trash", {
      name: "Proyecto Viejo", description: "", methodology: "none", currentStage: "Done", status: "active",
    });
    store.createTask(OWNER, "task-dep", { projectId: "proj-trash", title: "Subtarea", status: "todo", priority: "low" });
    store.transitionProject(OWNER, "proj-trash", "DELETE");

    const rows = buildTrashCenterRows(store.listTrash(OWNER), new Set(["proj-trash"]), new Set(), new Set());
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, "Proyecto Viejo");
    assert.deepEqual(rows[0].dependencies, ["task-dep"]);
    assert.equal(rows[0].syncState, "PENDIENTE");
  });
});

describe("Reconciliación histórica multidispositivo (Dry-Run)", () => {
  test("valida checksum, colapsa duplicados exactos, detecta conflictos entre dispositivos y bloquea tombstones", () => {
    const deletedTomb = applyLifecycleAction({
      record: {
        clientId: "set-deleted", ownerId: OWNER, kind: "gym_sets", title: "Serie borrada", version: 1,
        state: "ACTIVE", lastAction: "CREATE", updatedAt: "2026-11-28T10:00:00.000Z",
        archivedAt: null, deletedAt: null, purgedAt: null, payload: {},
      },
      action: "DELETE",
      actorOwnerId: OWNER,
    });

    const report = previewHistoricalBackupReconciliation({
      bundles: [
        {
          deviceId: "win", deviceLabel: "Windows", exportedAt: "2026-11-28T12:00:00Z", checksumVerified: true,
          entries: [
            {
              moduleId: "gym", storageKey: "oakhaven_gym_sets_v1",
              payload: [
                { id: "set-same", exerciseName: "Sentadilla", reps: 10 },
                { id: "set-diff", exerciseName: "Press", reps: 8 },
                { id: "set-deleted", exerciseName: "Vieja", reps: 5 },
                { id: "demo-set-1", exerciseName: "Demo", reps: 10, isDemo: true },
              ],
            },
          ],
        },
        {
          deviceId: "ios", deviceLabel: "iPhone PWA", exportedAt: "2026-11-28T13:00:00Z", checksumVerified: true,
          entries: [
            {
              moduleId: "gym", storageKey: "oakhaven_gym_sets_v1",
              payload: [
                { id: "set-same", exerciseName: "Sentadilla", reps: 10 }, // duplicado exacto
                { id: "set-diff", exerciseName: "Press", reps: 12 }, // conflicto real
              ],
            },
          ],
        },
        {
          deviceId: "bad", deviceLabel: "Archivo Alterado", exportedAt: "2026-11-28T13:00:00Z", checksumVerified: false,
          entries: [],
        },
      ],
      existingTombstones: [deletedTomb],
    });

    assert.equal(report.dryRun, true);
    assert.equal(report.approvalRequired, true);
    assert.equal(report.rejectedBundles.length, 1);
    assert.deepEqual(report.acceptedDevices, ["Windows", "iPhone PWA"]);
    assert.equal(report.exactDuplicatesCollapsed, 1);
    assert.equal(report.uniqueReadyToImport.map((i) => i.clientId).join(","), "set-same");
    assert.equal(report.conflictsRequiringDecision.length, 1);
    assert.equal(report.conflictsRequiringDecision[0].clientId, "set-diff");
    assert.equal(report.blockedByTombstone.length, 1);
    assert.equal(report.blockedByTombstone[0].clientId, "set-deleted");
  });

  test("Reconciliacion cifrada 3 dispositivos (Windows, iPhone, Galaxy Tab) + diff remoto Gimnasio + seleccion individual", async () => {
    const pass = "qa-synthetic-recovery-2026!";
    const mkStorage = (entries: Record<string, unknown>) => {
      const m = new Map<string, string>(Object.entries(entries).map(([k, v]) => [k, JSON.stringify(v)]));
      return {
        get length() { return m.size; },
        key(i: number) { return [...m.keys()][i] ?? null; },
        getItem(k: string) { return m.get(k) ?? null; },
      };
    };

    const winBundle = await exportLocalRecoveryBundle({
      storage: mkStorage({
        oakhaven_gym_sets_v1: [
          { id: "set-local-only", ownerId: OWNER, exerciseName: "Peso Muerto", reps: 6 },
          { id: "set-already-cloud", ownerId: OWNER, exerciseName: "Press Banca", reps: 8 },
        ],
      }),
      deviceId: "dev-win-qa",
      deviceLabel: "Windows QA",
    });
    const iosBundle = await exportLocalRecoveryBundle({
      storage: mkStorage({
        oakhaven_gym_sets_v1: [
          { id: "set-ios-only", ownerId: OWNER, exerciseName: "Dominadas", reps: 10 },
          { id: "set-already-cloud", ownerId: OWNER, exerciseName: "Press Banca", reps: 8 },
        ],
      }),
      deviceId: "dev-ios-qa",
      deviceLabel: "iPhone QA",
    });
    const tabBundle = await exportLocalRecoveryBundle({
      storage: mkStorage({
        oakhaven_gym_sets_v1: [
          { id: "set-remote-conflict", ownerId: OWNER, exerciseName: "Remo", reps: 12 },
        ],
      }),
      deviceId: "dev-tab-qa",
      deviceLabel: "Galaxy Tab QA",
    });

    const encWin = JSON.stringify(await encryptBackupJson(JSON.stringify(winBundle), pass));
    const encIos = JSON.stringify(await encryptBackupJson(JSON.stringify(iosBundle), pass));
    const encTab = JSON.stringify(await encryptBackupJson(JSON.stringify(tabBundle), pass));

    const [rWin, rIos, rTab] = await Promise.all([
      readHistoricalBackupForReview(encWin, pass, OWNER),
      readHistoricalBackupForReview(encIos, pass, OWNER),
      readHistoricalBackupForReview(encTab, pass, OWNER),
    ]);
    assert.equal(rWin.ownership, "matching");
    assert.equal(rIos.ownership, "matching");
    assert.equal(rTab.ownership, "matching");

    const report = previewHistoricalBackupReconciliation({
      bundles: [rWin.bundle, rIos.bundle, rTab.bundle],
      existingTombstones: [],
      existingRemoteRecords: [
        { clientId: "set-already-cloud", moduleId: "gym", payload: { id: "set-already-cloud", ownerId: OWNER, exerciseName: "Press Banca", reps: 8 } },
        { clientId: "set-remote-conflict", moduleId: "gym", payload: { id: "set-remote-conflict", ownerId: OWNER, exerciseName: "Remo", reps: 15 } },
      ],
    });

    assert.deepEqual(report.acceptedDevices, ["Windows QA", "iPhone QA", "Galaxy Tab QA"]);
    assert.equal(report.alreadyInRemote.length, 1);
    assert.equal(report.alreadyInRemote[0].clientId, "set-already-cloud");
    assert.deepEqual(report.gymMissingFromRemote.map((i) => i.clientId).sort(), ["set-ios-only", "set-local-only"]);
    assert.equal(report.conflictsRequiringDecision.length, 1);
    assert.equal(report.conflictsRequiringDecision[0].clientId, "set-remote-conflict");
    assert.equal(report.moduleSummaries.length, 1);
    assert.equal(report.moduleSummaries[0].moduleId, "gym");

    // Selección individual: elegir solo set-local-only, omitir set-ios-only
    const plan = buildSelectiveRecoveryPlan(report, ["gym::set-local-only"]);
    assert.equal(plan.dryRun, true);
    assert.equal(plan.approvalRequired, true);
    assert.deepEqual(plan.toImport.map((i) => i.clientId), ["set-local-only"]);
    assert.deepEqual(plan.toKeep.map((i) => i.clientId).sort(), ["set-already-cloud", "set-ios-only"]);
    assert.deepEqual(plan.toReject.map((i) => i.clientId), ["set-remote-conflict"]);
  });
});
