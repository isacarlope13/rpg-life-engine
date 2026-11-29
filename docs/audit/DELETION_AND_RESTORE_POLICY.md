# Política de Eliminación, Restauración y Conflictos con Tombstones

Archivo ejecutable: `src/lib/sync/lifecycle/entity-lifecycle.ts` (verificado en `tests/entity-lifecycle.test.ts`).

## Matriz de resolución de conflictos

| Escenario | Comportamiento determinista | Opciones permitidas |
|---|---|---|
| **Edición vs Eliminación** | Jamás descarta la edición ni resucita en silencio: emite conflicto `EDIT_VS_DELETE`. | `keep_deleted`, `restore_with_edit`, y `keep_both` **solo** si `policy.allowKeepBoth === true`. |
| **Eliminación vs Eliminación** | Converge idempotentemente a `DELETED` con `max(version)` (sin conflicto). | Automático |
| **Restauración vs Edición** | Si el contenido difiere, emite conflicto `RESTORE_VS_EDIT`. Si coincide, converge. | `keep_local`, `keep_remote`, y `keep_both` solo si permitido. |
| **Restauración vs Eliminación** | Emite conflicto explícito `RESTORE_VS_DELETE` (prohibido LWW silencioso). | `keep_local`, `keep_remote` |
| **Importación de respaldos históricos** | `guardBackupImportAgainstTombstones` bloquea cualquier registro con tombstone `DELETED` o `PURGED`. Data Recovery Center jamás resucita elementos eliminados intencionalmente. | Solo restauración explícita individual por el propietario (y jamás para `PURGED`). |
| **Dispositivo desconectado prolongadamente** | Una versión antigua (`version < remote.version`) contra un tombstone `DELETED` o `PURGED` converge al tombstone y no resucita el registro. | Automático (no resurrección) |
| **Purga definitiva (`PURGED`)** | Irreversible. Deja tombstone versionado con `purgedAt` y redacta `payload`. Vence a cualquier edición offline tardía. | Ninguna (irreversible) |

## Reglas semánticas de duplicación (`keep_both` / `duplicate`)
- **Permitido:** `gym_sets`, `work_tasks`, `journal_notes`, `ink_notebooks`.
- **Prohibido:** `financial_transactions`, `reward_ledgers`, `reading_books`, `cinema_entries`, `wishlist_items`, `rubik_cubes`, `calendar_habits`, `building_resources` y cualquier operación de eliminación.
