# Auditoría de Idempotencia y Seguridad del Servidor (`/api/sync` + SQL Fase 8)

Fecha: 2026-11-28. Entorno inspeccionado: código en `src/app/api/sync/route.ts`, borrador `supabase/drafts/20261119_phase8_data_continuity_sync.sql` y estado real de tablas en Supabase Staging QA (`tklsdqfuzbyyaxqezlab`). **No se consultó ni modificó producción.**

## Hallazgos críticos

1. **Tabla `gym_workout_sets` ausente en Staging QA (`tklsdqfuzbyyaxqezlab`):** al listar `public.*` en QA solo existen 24 tablas; ninguna de las tablas de Fase 8 (`gym_workout_sets`, `work_projects`, `work_project_tasks`) ha sido aplicada aún. Cuando la tabla falta, `/api/sync` devuelve `synced: false, migrationPending: true` (el cliente no debe mostrar "Guardado en la nube").
2. **Repeticiones tras timeout en `/api/sync` (antes de esta auditoría):** el endpoint anterior devolvía conflicto ante `23505` o CAS con 0 filas sin devolver `remoteRecord` ni comprobar si el contenido remoto ya coincidía con el enviado. Con eso, un timeout tras escritura exitosa bloqueaba innecesariamente al usuario en estado de conflicto.
3. **Ausencia de `appliedClientIds` en la respuesta anterior:** solo devolvía `appliedCount`, impidiendo confirmar por registro qué `clientId` quedó efectivamente persistido.

## Correcciones implementadas en `feat/cloud-sync-core`

- **Módulo servidor `src/lib/sync/server/gym-sync-server.ts`:**
  - `user_id` proviene siempre de `requireShortcutUser(req)` (sesión autenticada + verificación de cabecera `X-RPG-Offline-Owner`). Jamás del cuerpo de la solicitud.
  - Restricción `UNIQUE (user_id, client_id)` + `UPDATE ... WHERE user_id = $1 AND client_id = $2 AND version = $expected` (CAS atómico por registro).
  - Ante `23505` o CAS con 0 filas, lee la fila del propietario: si el contenido normalizado coincide y la versión ya avanzó, responde como **replay idempotente** (`appliedClientIds` + `replayedClientIds` + `serverVersions`) sin duplicar ni incrementar versión. Si difiere, devuelve conflicto incluyendo `remoteRecord` completo.
  - Bajas lógicas mediante `deleted_at` versionado (sin `DELETE` físico).
- **Propuesta SQL versionada y acotada al piloto:** `supabase/drafts/20261129_gym_workout_sets_pilot.sql` (subconjunto exacto de Fase 8 para `gym_workout_sets` únicamente, 100% aditiva e idempotente, `REVOKE ALL FROM PUBLIC, anon`, `REVOKE DELETE FROM authenticated`, RLS `auth.uid() = user_id` en SELECT/INSERT/UPDATE). **No ejecutada en producción ni en QA todavía.**

## Evidencia ejecutada localmente (PGlite)

Suite: `tests/sync-server-idempotency.test.ts` (6/6 PASS contra PostgreSQL PGlite real con `SET LOCAL ROLE authenticated` y `request.jwt.claim.sub`):

| Verificación | Resultado |
|---|---|
| Migración piloto 2x consecutivas (idempotencia DDL) | PASS |
| `anon` bloqueado; `DELETE` físico revocado a `authenticated` | PASS |
| Inserción + replay tras timeout (mismo contenido) sin duplicados | PASS |
| Inserción concurrente con contenido distinto → conflicto con `remoteRecord` | PASS |
| CAS `expectedVersion` válido + replay + rechazo de versión obsoleta | PASS |
| Eliminación lógica (`deleted_at`) + aislamiento RLS entre `USER_A` y `USER_B` | PASS |
