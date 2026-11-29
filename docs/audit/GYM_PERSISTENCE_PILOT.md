# Piloto de Persistencia Cloud — Gimnasio (`gym_workout_sets`)

Rama: `feat/cloud-gym-persistence` (dependiente de `feat/cloud-sync-core` @ `4984e71`).
**Alcance acotado:** únicamente el módulo de Gimnasio. No se extiende a otros módulos hasta aprobación del propietario.

## Dependencia de ramas

`main (948fe61)` → `feat/cloud-sync-core (4984e71)` → `feat/cloud-gym-persistence`

## Esquema y backend

- Reutiliza el contrato de `public.gym_workout_sets` (`supabase/drafts/20261129_gym_workout_sets_pilot.sql`, subconjunto exacto de Fase 8) y `GET/POST /api/sync?domain=gym_sets`.
- **Estado en Staging QA (`tklsdqfuzbyyaxqezlab`):** la tabla aún no ha sido ejecutada. Mientras no se apruebe y ejecute la migración SQL, el endpoint devuelve `migrationPending: true, synced: false` y la UI muestra estado real (`Pendiente de sincronización` / `Error de sincronización`), jamás `Guardado en la nube`.
- **Bajas lógicas:** `deleteSet` marca `deleted_at` versionado (sin `DELETE` físico).

## Integración implementada

| Archivo | Rol |
|---|---|
| `src/lib/sync/adapters/gym-pilot.ts` | `GYM_SETS_ADAPTER`, `createHttpGymTransport`, `GymSyncController`, `inspectLegacyGymSets` (solo lectura sobre `oakhaven_gym_sets_v1`), `createBrowserGymSyncController`. |
| `src/components/sanctuary/gym-building.tsx` | Conecta creación, edición, marcado y baja lógica al `GymSyncController`; elimina todos los `catch {}` vacíos de persistencia; expone los 6 estados visibles reales, resolución guiada de conflictos y aviso no destructivo de registros históricos. |
| `src/components/cozy-rpg-dashboard.tsx` | Pasa `ownerId={state?.user?.id}` a `GymBuilding`. |

## Estados visibles reales en Gimnasio

| Estado interno | Etiqueta visible | Condición exacta |
|---|---|---|
| `PENDING` | Pendiente de sincronización | Operaciones en cola o sin confirmación aún del servidor. |
| `SYNCING` | Sincronizando | `hydrateFromCloud()` o `syncNow()` en curso / ops `IN_FLIGHT`. |
| `SAVED_CLOUD` | Guardado en la nube | **Exclusivamente** cuando `serverConfirmed === true` y `pending === 0 && conflicts === 0 && failed === 0`. |
| `OFFLINE` | Sin conexión | `navigator.onLine === false`. |
| `ERROR` | Error de sincronización | `FAILED_PERMANENT` (401/403/409/400), error de cuota (`QUOTA_EXCEEDED`) o reintento tras fallo de red/migración. |
| `CONFLICT` | Conflicto pendiente | Divergencia CAS con `remoteRecord`; ofrece `Mantener local`, `Mantener nube` y `Conservar ambos`. |

## Preservación de datos históricos y reglas RPG

- `oakhaven_gym_sets_v1` **no se modifica, no se importa automáticamente ni se elimina**. `inspectLegacyGymSets` solo informa cuántos registros reales existen para respaldo en el Data Recovery Center.
- `useUniversalSession`, `handleFinishWorkout`, XP, GP y recompensas permanecen 100% intactos.

## Cobertura de pruebas (clasificada por tipo)

| Tipo | Archivo | Escenarios cubiertos | Estado |
|---|---|---|---|
| Unitarias (Sync Core + storage + cripto) | `tests/sync-core.test.ts` | 71 pruebas (IndexedDB, localStorage, memoria, Web Locks, jitter, cuota, migración v1, SHA-256 NIST) | PASS |
| SQL / RLS / Idempotencia servidor (PGlite) | `tests/sync-server-idempotency.test.ts` | 6 pruebas (migración 2x, anon/DELETE revocados, replay tras timeout, CAS, tombstone, RLS multiusuario) | PASS |
| Integración local Piloto Gimnasio (IndexedDB + PGlite) | `tests/gym-sync-pilot.test.ts` | 11 tests cubriendo los 15 escenarios requeridos (online, offline, recarga, reconexión, timeout, replay sin duplicados, concurrencia, conflicto, 401, aislamiento, cuota, preservación `oakhaven_gym_sets_v1`, baja lógica, navegador limpio, regresión XP/GP) | PASS |
| E2E remoto en Staging QA | `scripts/qa/filet-e2e-multidevice-staging.mjs` | Bloqueado por ausencia de cuenta temporal QA en `tklsdqfuzbyyaxqezlab` | BLOCKED (sin credenciales QA) |
