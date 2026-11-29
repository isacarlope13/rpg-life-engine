# Especificación de Papelera Global (Trash Center)

Componente: `src/components/cozy/trash-center-panel.tsx`. Integrable en Configuración, Device Hub y Sync Center.

## Capacidades obligatorias
- **Búsqueda** por título en tiempo real.
- **Filtro por módulo** (`ENTITY_LIFECYCLE_POLICIES` con `allowDelete: true`).
- **Fecha de eliminación** (`deletedAt`) y versión (`vN`).
- **Restauración** explícita y versionada (`RESTORE`, `version + 1`, `deletedAt = null`).
- **Consulta de dependencias** activas antes de purgar.
- **Eliminación definitiva (`PURGE`)** únicamente tras escribir exactamente el `clientId` de la entidad; bloqueada si existen dependencias activas (`HAS_DEPENDENCIES`).
- **Estado de sincronización** real derivado del Sync Core.

## Prohibiciones absolutas
- **Sin caducidad automática** (`autoExpireDays: null` en todas las políticas).
- **Sin vaciado autónomo por agentes IA** (`allowAutonomousAiPurge: false`, validado en `applyLifecycleAction` con `AI_PURGE_FORBIDDEN`).
- **Sin borrado de respaldos exportados ni recompensas históricas (XP/GP/COP).**
- Todo `PURGE` deja un tombstone versionado (`purgedAt`) que impide la resurrección desde dispositivos offline o importaciones históricas.
