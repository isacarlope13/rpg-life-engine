# Arquitectura del Ciclo de Vida Universal de Entidades (Entity Lifecycle)

Rama: `feat/universal-entity-lifecycle` (basada en `feat/cloud-gym-persistence` @ `b46a4cc`).
**Reutiliza Sync Core y `universal-sync-engine.ts` — cero motores de sincronización duplicados.**

## Modelo de estados y transiciones

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: CREATE (v1)
  ACTIVE --> ACTIVE: UPDATE (v+1)
  ACTIVE --> ARCHIVED: ARCHIVE (v+1)
  ARCHIVED --> ACTIVE: UNARCHIVE (v+1)
  ACTIVE --> DELETED: DELETE (v+1, deletedAt)
  ARCHIVED --> DELETED: DELETE (v+1, deletedAt)
  DELETED --> ACTIVE: RESTORE (v+1, deletedAt=null)
  DELETED --> ARCHIVED: RESTORE (si archivedAt!=null)
  DELETED --> PURGED: PURGE (v+1, confirmación explícita + 0 deps, purgedAt)
```

## Componentes implementados

| Archivo | Responsabilidad |
|---|---|
| `src/lib/sync/lifecycle/entity-lifecycle.ts` | Contratos `CREATE/UPDATE/ARCHIVE/UNARCHIVE/DELETE/RESTORE/PURGE`, `ENTITY_LIFECYCLE_POLICIES`, `applyLifecycleAction`, `reconcileLifecycleRecords`, `guardBackupImportAgainstTombstones`, `lifecycleRecordToEnvelope`. |
| `src/components/cozy/entity-action-menu.tsx` | Menú contextual Cozy RPG accesible por teclado/ratón/táctil (jamás solo hover) con Editar, Archivar/Desarchivar, Duplicar (solo si permitido), Enviar a papelera y Restaurar. |
| `src/components/cozy/trash-center-panel.tsx` | Papelera global con búsqueda, filtro por módulo, fecha de eliminación, dependencias, restauración y purga con confirmación explícita por ID. |
| `src/components/cozy/sync-center-panel.tsx` | Panel Sync Center alimentado exclusivamente por `SyncStatusSummary` real del Sync Core (conexión, última confirmación, pendientes, errores, conflictos, estado por módulo, reintentos y accesos a Recovery Center y Trash Center). |
