import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  applyLifecycleAction,
  ENTITY_LIFECYCLE_POLICIES,
  guardBackupImportAgainstTombstones,
  LifecycleError,
  reconcileLifecycleRecords,
  type LifecycleRecord,
} from "../src/lib/sync/lifecycle/entity-lifecycle.ts";

const OWNER = "owner-1";

function baseBook(overrides: Partial<LifecycleRecord> = {}): LifecycleRecord {
  return {
    clientId: "book-1",
    ownerId: OWNER,
    kind: "reading_books",
    title: "El Hobbit",
    version: 1,
    state: "ACTIVE",
    lastAction: "CREATE",
    updatedAt: "2026-11-28T10:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    purgedAt: null,
    payload: { author: "Tolkien", pagesRead: 50 },
    ...overrides,
  };
}

describe("Entity Lifecycle — transiciones, permisos y tombstones", () => {
  test("CREATE → UPDATE → ARCHIVE → UNARCHIVE → DELETE → RESTORE → PURGE con versionado monotónico", () => {
    let rec = applyLifecycleAction({ record: baseBook(), action: "CREATE", actorOwnerId: OWNER, nowIso: "2026-11-28T10:00:00.000Z" });
    assert.equal(rec.version, 1);

    rec = applyLifecycleAction({ record: rec, action: "UPDATE", actorOwnerId: OWNER, patchPayload: { pagesRead: 120 } });
    assert.equal(rec.version, 2);
    assert.equal(rec.payload.pagesRead, 120);

    rec = applyLifecycleAction({ record: rec, action: "ARCHIVE", actorOwnerId: OWNER });
    assert.equal(rec.state, "ARCHIVED");
    assert.equal(rec.version, 3);
    assert.ok(rec.archivedAt);

    rec = applyLifecycleAction({ record: rec, action: "UNARCHIVE", actorOwnerId: OWNER });
    assert.equal(rec.state, "ACTIVE");
    assert.equal(rec.version, 4);
    assert.equal(rec.archivedAt, null);

    rec = applyLifecycleAction({ record: rec, action: "DELETE", actorOwnerId: OWNER });
    assert.equal(rec.state, "DELETED");
    assert.equal(rec.version, 5);
    assert.ok(rec.deletedAt);

    // Restauración explícita y versionada
    rec = applyLifecycleAction({ record: rec, action: "RESTORE", actorOwnerId: OWNER });
    assert.equal(rec.state, "ACTIVE");
    assert.equal(rec.version, 6);
    assert.equal(rec.deletedAt, null);
    assert.equal(rec.lastAction, "RESTORE");

    // Volver a papelera y purgar con confirmación explícita
    rec = applyLifecycleAction({ record: rec, action: "DELETE", actorOwnerId: OWNER });
    rec = applyLifecycleAction({ record: rec, action: "PURGE", actorOwnerId: OWNER, purgeConfirmationId: "book-1" });
    assert.equal(rec.state, "PURGED");
    assert.equal(rec.version, 8);
    assert.ok(rec.purgedAt);

    // Una entidad PURGED jamás puede resucitarse ni editarse
    assert.throws(
      () => applyLifecycleAction({ record: rec, action: "RESTORE", actorOwnerId: OWNER }),
      (e: unknown) => (e as LifecycleError).code === "ALREADY_PURGED"
    );
  });

  test("aislamiento por propietario, prohibición de purga por IA, confirmación y dependencias", () => {
    const deleted = applyLifecycleAction({ record: baseBook(), action: "DELETE", actorOwnerId: OWNER });

    assert.throws(
      () => applyLifecycleAction({ record: deleted, action: "RESTORE", actorOwnerId: "otro" }),
      (e: unknown) => (e as LifecycleError).code === "OWNER_MISMATCH"
    );
    assert.throws(
      () => applyLifecycleAction({ record: deleted, action: "PURGE", actorOwnerId: OWNER, actorType: "ai", purgeConfirmationId: "book-1" }),
      (e: unknown) => (e as LifecycleError).code === "AI_PURGE_FORBIDDEN"
    );
    assert.throws(
      () => applyLifecycleAction({ record: deleted, action: "PURGE", actorOwnerId: OWNER, purgeConfirmationId: "wrong-id" }),
      (e: unknown) => (e as LifecycleError).code === "CONFIRMATION_REQUIRED"
    );
    assert.throws(
      () => applyLifecycleAction({ record: deleted, action: "PURGE", actorOwnerId: OWNER, purgeConfirmationId: "book-1", activeDependencies: ["task-9"] }),
      (e: unknown) => (e as LifecycleError).code === "HAS_DEPENDENCIES"
    );
  });

  test("finanzas y recompensas prohíben edición, borrado, purga y duplicación; sin auto-expiración", () => {
    for (const kind of ["financial_transactions", "reward_ledgers"] as const) {
      const p = ENTITY_LIFECYCLE_POLICIES[kind];
      assert.equal(p.allowDelete, false);
      assert.equal(p.allowPurge, false);
      assert.equal(p.allowDuplicate, false);
      assert.equal(p.allowKeepBoth, false);
      assert.equal(p.autoExpireDays, null);
      assert.equal(p.allowAutonomousAiPurge, false);
    }
    for (const p of Object.values(ENTITY_LIFECYCLE_POLICIES)) {
      assert.equal(p.autoExpireDays, null, "ninguna entidad puede tener caducidad automática en papelera");
      assert.equal(p.allowAutonomousAiPurge, false, "ningún agente IA puede purgar");
    }
  });
});

describe("Entity Lifecycle — matriz de conflictos y guardia contra resurrección", () => {
  test("edición vs eliminación → conflicto explícito; keep_both solo si la política lo permite", () => {
    const bookEdited = applyLifecycleAction({ record: baseBook(), action: "UPDATE", actorOwnerId: OWNER, patchPayload: { pagesRead: 99 } });
    const bookDeleted = applyLifecycleAction({ record: baseBook(), action: "DELETE", actorOwnerId: OWNER });
    const resBook = reconcileLifecycleRecords(bookEdited, bookDeleted);
    assert.equal(resBook.converged, false);
    assert.equal(resBook.conflict?.kind, "EDIT_VS_DELETE");
    assert.equal(resBook.conflict?.allowedOptions.includes("keep_both"), false, "libros no permiten keep_both");

    const noteBase = baseBook({ clientId: "note-1", kind: "journal_notes" });
    const noteEdited = applyLifecycleAction({ record: noteBase, action: "UPDATE", actorOwnerId: OWNER, patchPayload: { body: "v2" } });
    const noteDeleted = applyLifecycleAction({ record: noteBase, action: "DELETE", actorOwnerId: OWNER });
    const resNote = reconcileLifecycleRecords(noteEdited, noteDeleted);
    assert.equal(resNote.conflict?.allowedOptions.includes("keep_both"), true, "notas sí permiten keep_both");
  });

  test("eliminación vs eliminación converge idempotentemente sin conflicto", () => {
    const d1 = applyLifecycleAction({ record: baseBook(), action: "DELETE", actorOwnerId: OWNER });
    const d2 = applyLifecycleAction({ record: baseBook({ version: 2 }), action: "DELETE", actorOwnerId: OWNER });
    const res = reconcileLifecycleRecords(d1, d2);
    assert.equal(res.converged, true);
    assert.equal(res.winner?.state, "DELETED");
    assert.equal(res.winner?.version, 3);
  });

  test("restauración vs eliminación y restauración vs edición generan conflicto explícito", () => {
    const deleted = applyLifecycleAction({ record: baseBook(), action: "DELETE", actorOwnerId: OWNER });
    const restored = applyLifecycleAction({ record: deleted, action: "RESTORE", actorOwnerId: OWNER });
    const deletedAgain = applyLifecycleAction({ record: deleted, action: "DELETE", actorOwnerId: OWNER });

    const rVsD = reconcileLifecycleRecords(restored, deletedAgain);
    assert.equal(rVsD.converged, false);
    assert.equal(rVsD.conflict?.kind, "RESTORE_VS_DELETE");

    const edited = applyLifecycleAction({ record: baseBook({ version: 2 }), action: "UPDATE", actorOwnerId: OWNER, patchPayload: { pagesRead: 200 } });
    const rVsE = reconcileLifecycleRecords(restored, edited);
    assert.equal(rVsE.converged, false);
    assert.equal(rVsE.conflict?.kind, "RESTORE_VS_EDIT");
  });

  test("dispositivo desconectado con versión antigua no resucita registro eliminado o purgado", () => {
    const staleOld = baseBook({ version: 1, lastAction: "CREATE" });
    const deletedRemote = applyLifecycleAction({ record: baseBook({ version: 2 }), action: "DELETE", actorOwnerId: OWNER });
    const resDel = reconcileLifecycleRecords(staleOld, deletedRemote);
    assert.equal(resDel.converged, true);
    assert.equal(resDel.winner?.state, "DELETED");

    const purgedRemote = applyLifecycleAction({ record: deletedRemote, action: "PURGE", actorOwnerId: OWNER, purgeConfirmationId: "book-1" });
    const localEdit = applyLifecycleAction({ record: baseBook(), action: "UPDATE", actorOwnerId: OWNER, patchPayload: { pagesRead: 300 } });
    const resPurge = reconcileLifecycleRecords(localEdit, purgedRemote);
    assert.equal(resPurge.converged, true);
    assert.equal(resPurge.winner?.state, "PURGED");
  });

  test("guardBackupImportAgainstTombstones impide que Data Recovery Center resucite eliminados/purgados", () => {
    const deleted = applyLifecycleAction({ record: baseBook({ clientId: "b-del" }), action: "DELETE", actorOwnerId: OWNER });
    const purged = applyLifecycleAction({
      record: applyLifecycleAction({ record: baseBook({ clientId: "b-pur" }), action: "DELETE", actorOwnerId: OWNER }),
      action: "PURGE",
      actorOwnerId: OWNER,
      purgeConfirmationId: "b-pur",
    });

    const guard = guardBackupImportAgainstTombstones(
      [{ clientId: "b-ok" }, { clientId: "b-del" }, { clientId: "b-pur" }],
      [deleted, purged]
    );
    assert.deepEqual(guard.eligible.map((x) => x.clientId), ["b-ok"]);
    assert.deepEqual(
      guard.blockedByTombstone.map((x) => [x.item.clientId, x.state]),
      [["b-del", "DELETED"], ["b-pur", "PURGED"]]
    );
  });
});
