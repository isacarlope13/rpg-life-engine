import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { UniversalEntityRegistry } from "../src/lib/sync/adapters/universal-entity-registry.ts";
import { LifecycleError, type LifecycleEntityKind } from "../src/lib/sync/lifecycle/entity-lifecycle.ts";

const OWNER = "owner-1";

describe("Registro Universal de Entidades (9 módulos + papelera paginada + inmutabilidad)", () => {
  test("cubre todos los módulos funcionales con Crear, Consultar, Editar, Archivar, Eliminar y Restaurar", () => {
    const reg = new UniversalEntityRegistry();
    const kinds: LifecycleEntityKind[] = [
      "work_projects",
      "work_tasks",
      "reading_books",
      "cinema_entries",
      "wishlist_items",
      "filet_projects",
      "journal_notes",
      "calendar_habits",
      "ink_notebooks",
      "rubik_cubes",
      "building_resources",
    ];

    for (const kind of kinds) {
      const id = `${kind}-1`;
      const created = reg.create({ ownerId: OWNER, kind, clientId: id, title: `Item ${kind}`, payload: { note: "v1" } });
      assert.equal(created.version, 1);

      const edited = reg.update({ ownerId: OWNER, kind, clientId: id, patchTitle: `Editado ${kind}`, patchPayload: { note: "v2" } });
      assert.equal(edited.version, 2);

      const archived = reg.transition({ ownerId: OWNER, kind, clientId: id, action: "ARCHIVE" });
      assert.equal(archived.state, "ARCHIVED");

      const unarchived = reg.transition({ ownerId: OWNER, kind, clientId: id, action: "UNARCHIVE" });
      assert.equal(unarchived.state, "ACTIVE");

      const deleted = reg.transition({ ownerId: OWNER, kind, clientId: id, action: "DELETE" });
      assert.equal(deleted.state, "DELETED");

      const restored = reg.transition({ ownerId: OWNER, kind, clientId: id, action: "RESTORE" });
      assert.equal(restored.state, "ACTIVE");
      assert.equal(restored.version, 6);
    }
    assert.equal(reg.list(OWNER, { state: "ACTIVE" }).length, kinds.length);
  });

  test("duplicación semántica: permitida en notas/tareas/ink/filet, prohibida en libros/cine/wishlist/rubik", () => {
    const reg = new UniversalEntityRegistry();
    reg.create({ ownerId: OWNER, kind: "journal_notes", clientId: "n1", title: "Diario", payload: { text: "hola" } });
    const dup = reg.duplicate({ ownerId: OWNER, kind: "journal_notes", sourceClientId: "n1", newClientId: "n2" });
    assert.equal(dup.title, "Diario (Copia)");

    reg.create({ ownerId: OWNER, kind: "reading_books", clientId: "b1", title: "Dune", payload: { author: "Herbert" } });
    assert.throws(
      () => reg.duplicate({ ownerId: OWNER, kind: "reading_books", sourceClientId: "b1", newClientId: "b2" }),
      (e: unknown) => (e as LifecycleError).code === "DUPLICATE_FORBIDDEN"
    );
  });

  test("protección estricta: finanzas y recompensas rechazan cualquier creación/mutación en el registro universal", () => {
    const reg = new UniversalEntityRegistry();
    for (const kind of ["financial_transactions", "reward_ledgers"] as const) {
      assert.throws(
        () => reg.create({ ownerId: OWNER, kind, clientId: "f1", title: "No permitido", payload: {} }),
        (e: unknown) => (e as LifecycleError).code === "IMMUTABLE_ENTITY"
      );
    }
  });

  test("papelera centralizada: búsqueda, filtro por módulo, dependencias activas y paginación", () => {
    const reg = new UniversalEntityRegistry();
    reg.create({ ownerId: OWNER, kind: "work_projects", clientId: "p1", title: "Proyecto Alpha", payload: {} });
    reg.create({ ownerId: OWNER, kind: "work_tasks", clientId: "t1", title: "Tarea hija", payload: { projectId: "p1" } });
    reg.create({ ownerId: OWNER, kind: "cinema_entries", clientId: "c1", title: "Interstellar", payload: {} });
    reg.create({ ownerId: OWNER, kind: "ink_notebooks", clientId: "i1", title: "Bocetos S Pen", payload: {} });

    reg.transition({ ownerId: OWNER, kind: "work_projects", clientId: "p1", action: "DELETE", nowIso: "2026-11-29T10:00:00Z" });
    reg.transition({ ownerId: OWNER, kind: "cinema_entries", clientId: "c1", action: "DELETE", nowIso: "2026-11-29T10:01:00Z" });
    reg.transition({ ownerId: OWNER, kind: "ink_notebooks", clientId: "i1", action: "DELETE", nowIso: "2026-11-29T10:02:00Z" });

    // Paginación de 2 elementos por página
    const page1 = reg.queryTrash({ ownerId: OWNER, page: 1, pageSize: 2 });
    assert.equal(page1.total, 3);
    assert.equal(page1.totalPages, 2);
    assert.equal(page1.items.length, 2);

    const page2 = reg.queryTrash({ ownerId: OWNER, page: 2, pageSize: 2 });
    assert.equal(page2.items.length, 1);
    assert.equal(page2.items[0].clientId, "p1");
    assert.deepEqual(page2.items[0].dependencies, ["t1"]);

    // Purga bloqueada por dependencia activa y por actor IA
    assert.throws(
      () => reg.transition({ ownerId: OWNER, kind: "work_projects", clientId: "p1", action: "PURGE", purgeConfirmationId: "p1" }),
      (e: unknown) => (e as LifecycleError).code === "HAS_DEPENDENCIES"
    );
    assert.throws(
      () => reg.transition({ ownerId: OWNER, kind: "cinema_entries", clientId: "c1", action: "PURGE", actorType: "ai", purgeConfirmationId: "c1" }),
      (e: unknown) => (e as LifecycleError).code === "AI_PURGE_FORBIDDEN"
    );

    // Filtro por módulo y búsqueda
    const onlyCinema = reg.queryTrash({ ownerId: OWNER, kind: "cinema_entries", query: "inter" });
    assert.equal(onlyCinema.total, 1);
    assert.equal(onlyCinema.items[0].title, "Interstellar");
  });
});
