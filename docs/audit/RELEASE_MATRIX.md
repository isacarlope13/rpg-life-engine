# Matriz de Releases y Estado Real de Funcionalidades — OakHaven

Fecha: 2026-11-28. **Ninguna de las ramas listadas ha sido fusionada a `main` (`948fe61`) ni desplegada en producción.**

## 1. Diferenciación honesta de madurez (Fase 5 — `feat/universal-entity-lifecycle`)

| Capacidad | Contratos TS | Componentes UI | Conectado a entidades reales | Persistencia remota | Certificado (local / QA remoto) |
|---|---|---|---|---|---|
| **Exportador de respaldo solo lectura** | Sí | Sí (`RecoveryExportReadOnlyPanel` en `DeviceHubModal`) | Sí (todas las claves reales `localStorage`) | N/A (solo lectura) | Local: **PASS (392/392, build 37/37)** / Prod: pendiente autorización de merge |
| **Sync Core + IndexedDB + Web Locks** | Sí | N/A (motor) | Conectado al piloto Gimnasio | `/api/sync` (CAS + replay) | Local: **PASS (71/71 + 6/6 PGlite)** / QA remoto: pendiente SQL + creds |
| **Piloto Gimnasio (`gym_workout_sets`)** | Sí | Sí (6 estados en `GymBuilding`) | Sí (`GymSyncController`) | `/api/sync` (`gym_workout_sets`) | Local: **PASS (15 escenarios, PGlite+IDB)** / QA remoto: pendiente SQL + creds |
| **Entity Lifecycle (contratos + tombstones)** | Sí | Sí (`EntityActionMenu`) | **Aún NO conectado** a Proyectos/Biblioteca (bloqueado hasta certificar piloto Gimnasio) | Pendiente de adaptadores | Local: **PASS (8/8 unitarias)** / E2E: pendiente |
| **Papelera Global (`TrashCenterPanel`)** | Sí | Sí (componente listo) | **Aún NO conectado** a datos reales (pendiente adaptadores de Proyectos/Biblioteca) | Pendiente | Local: compilado (`tsc=0`, `eslint=0`) / Producción: **NO disponible** |
| **Sync Center (`SyncCenterPanel`)** | Sí | Sí (componente listo) | **Aún NO conectado** al shell principal (pendiente certificar piloto Gimnasio) | Consume `SyncStatusSummary` real | Local: compilado (`tsc=0`, `eslint=0`) / Producción: **NO disponible** |

> [!NOTE]
> Proyectos (`work_projects`) y Biblioteca (`reading_books`) son los dos primeros módulos priorizados **inmediatamente después** de certificar Gimnasio en QA remoto. No se declaran disponibles en producción mientras sus adaptadores remotos no estén conectados y certificados.

## 2. Matriz completa de releases y PRs

| Rama | Commit | PR / URL | Dependencia | CI / Validación | Certificación | Migración SQL | Riesgos | Rollback |
|---|---|---|---|---|---|---|---|---|
| `release/recovery-export-readonly` | `c96268c` | https://github.com/isacarlope13/rpg-life-engine/pull/new/release/recovery-export-readonly | `main` (`948fe61`) | `tsc=0`, 392/392 tests, build 37/37 | **Listo para release prioritario** | Ninguna | Mínimo (solo lectura, 0 escrituras, PWA segura) | Railway rollback a deployment **`2a04f13f-b35e-4d53-b823-2fd482e98894`** (`main @ 948fe61`) |
| `chore/eslint-ci-hardening` | `b3511dc` | https://github.com/isacarlope13/rpg-life-engine/pull/new/chore/eslint-ci-hardening | `main` | ESLint 9 + CI workflow; 0 errores en código nuevo; 39 errores heredados en `main` | Listo para PR | Ninguna | Bajo (`ignoreDuringBuilds` evita romper build) | Revert commit `b3511dc` |
| `feat/playwright-setup` | `f48a4d1` | https://github.com/isacarlope13/rpg-life-engine/pull/new/feat/playwright-setup | `main` | 385/385 tests, bloqueo prod verificado | Listo para QA | Ninguna | Ninguno (solo devDependency) | Revert commit `f48a4d1` |
| `feat/cloud-sync-core` | `4984e71` | https://github.com/isacarlope13/rpg-life-engine/pull/new/feat/cloud-sync-core | `main` | `tsc=0`, 462/462 tests, 6/6 PGlite | Local PASS; pendiente QA | Borrador `20261129_gym_workout_sets_pilot.sql` (no ejecutado) | Medio (nuevo núcleo de cola) | Kill-switch `OAKHAVEN_SYNC_ENABLED=false` / revert |
| `feat/cloud-gym-persistence` | `b46a4cc` | https://github.com/isacarlope13/rpg-life-engine/compare/feat/cloud-sync-core...feat/cloud-gym-persistence | `feat/cloud-sync-core` | `tsc=0`, 15 escenarios PASS | Local PASS; **pendiente QA remoto** | Requiere `gym_workout_sets` en QA | Bajo (`oakhaven_gym_sets_v1` intacto) | Kill-switch / revert |
| `feat/universal-entity-lifecycle` | HEAD actual | https://github.com/isacarlope13/rpg-life-engine/compare/feat/cloud-gym-persistence...feat/universal-entity-lifecycle | `feat/cloud-gym-persistence` | `tsc=0`, `eslint=0`, 8/8 lifecycle tests | Contratos+UI listos; **espera certificación de Gimnasio** | Futuras columnas `archived_at`/`deleted_at` por módulo | Bajo (aún no expuesto en prod) | Revert rama |
| `integration/cloud-pilot-validation` | `692e4e7` | Rama temporal local (NO desplegar) | Todas las anteriores + PR #11 + PR #12 | `tsc=0`, **493/493 tests**, 16/16 SQL, build 37/37 | Solo validación integrada | — | No apta para producción | Descartar rama temporal |
