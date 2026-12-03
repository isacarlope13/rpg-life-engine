# OAKHAVEN — RELEASE B: MATRIZ FINAL DE CERTIFICACIÓN, ACCEPTANCE GATE Y RUNBOOK DE PRODUCCIÓN

- **Rama / PR Borrador:** `feat/universal-cloud-persistence` — **PR #17** (https://github.com/isacarlope13/rpg-life-engine/pull/17)
- **Producción intacta (estrictamente solo lectura):** `main @ b03ab9e`, Railway `9447c939-9930-4e0e-82de-2b076717cf29`, Supabase `rauxyrqvebyupdbhfwdz` (**0 modificaciones en producción**).
- **Supabase QA Certificada:** `tklsdqfuzbyyaxqezlab` (servidor aislado `x-oakhaven-qa=tklsdqfuzbyyaxqezlab` + Storage privado `ink-attachments`).
- **Veredicto Final (8 Banderas):**
  - `BACKEND_READY: YES`
  - `UI_READY: YES`
  - `STORAGE_READY: YES`
  - `RECOVERY_READY: YES`
  - `MIGRATIONS_READY: YES`
  - `CI_READY: YES` *(verificado en GitHub Actions sobre el commit definitivo de PR #17)*
  - `PHYSICAL_VALIDATION: PENDING` *(Windows, iPhone Safari/PWA y Galaxy Tab S Pen real — diferenciada explícitamente de WebKit/Chromium automatizado)*
  - `RELEASE_READY: YES` *(listo para despliegue controlado cuando el propietario lo autorice; NO fusionado ni desplegado)*

---

## 1. Auditoría de Cobertura UI Real (13 Dominios Release B en Componentes Originales)

Ninguna RPC se contó como evidencia de integración visual. Cada dominio utiliza `UniversalDomainSyncController` directamente desde su componente original preservando estética Cozy RPG, datos históricos locales y 0 mutaciones en COP/GP/XP:

| Dominio | Componente visual original | Lectura / Hidratación nube | Creación | Edición | Eliminación (Soft-Delete) | Restauración | Offline + Reconexión | Navegador limpio |
|---|---|---|---|---|---|---|---|---|
| `work_projects` | `OfficeBuilding` (`WorkProjectsCloudPanel`) | `pullFromCloud()` | Sí | Sí | Sí | `DeviceHubTrashPanel` | Sí (`online` flush) | Sí |
| `work_project_tasks` | `OfficeBuilding` (`WorkProjectsCloudPanel`) | `pullFromCloud()` | Sí | Sí | Sí | `DeviceHubTrashPanel` | Sí | Sí |
| `reading_books` | `LibreriaBuilding` & `BibliotecaBuilding` (`ReadingBooksCloudPanel`) | `pullFromCloud()` + `onRefreshState` | Sí | Sí (progreso + notas) | Sí | `DeviceHubTrashPanel` | Sí | Sí |
| `journal_notes` | `JournalingBuilding` | `pullFromCloud()` | Sí (sin IA) | Sí + archivar | Sí | `DeviceHubTrashPanel` | Sí | Sí (Chromium + WebKit) |
| `calendar_events` | `BotanicalGardenBuilding` (pestaña *Calendario & Agenda*, `America/Bogota`) | `pullFromCloud()` | Sí (`allDay`, `recurrenceRule`) | Sí + cancelar | Sí | `DeviceHubTrashPanel` | Sí | Sí |
| `habit_definitions` | `BotanicalGardenBuilding` (*Hábitos Diarios Sincronizados*) | `pullFromCloud()` | Sí | Sí | Sí | `DeviceHubTrashPanel` | Sí | Sí |
| `habit_completions` | `BotanicalGardenBuilding` (`computeHabitStreak`, 0 GP/XP) | `pullFromCloud()` | Sí (toggle diario idempotente) | Sí | Sí | `DeviceHubTrashPanel` | Sí | Sí |
| `cinema_entries` | `CinemaBuilding` | `pullFromCloud()` | Sí | Sí | Sí | `DeviceHubTrashPanel` | Sí | Sí |
| `wishlist_items` | `BankBuilding` (pestaña `wishlist`, 0 cambios COP/GP/XP) | `pullFromCloud()` + merge histórico | Sí | Sí + canje sync | Sí | `DeviceHubTrashPanel` | Sí | Sí |
| `ink_notebooks` | `OakHavenInkPad` (en `DeviceHubModal`) | `pullFromCloud()` + hidratación | Sí | Sí | Sí | `DeviceHubTrashPanel` | Sí | Sí |
| `ink_pages` | `OakHavenInkPad` (en `DeviceHubModal`) | `pullFromCloud()` + hidratación defensiva | Sí (trazos + texto + adjuntos) | Sí (Undo/Redo + CAS anti-sobrescritura) | Sí | `DeviceHubTrashPanel` | Sí | Sí |
| `rubik_solves` | `ClubPuzzlesBuilding` | `pullFromCloud()` + lista sincronizada | Sí (cronómetro/manual) | Sí | Sí | `DeviceHubTrashPanel` | Sí | Sí |
| `building_resources` (`learning_resources`) | `SkillResourceHubPanel` (Atelier, Biblioteca, Librería, Oficina; excluye finanzas) | `pullFromCloud()` + merge histórico | Sí | Sí (edición inline) | Sí | `DeviceHubTrashPanel` | Sí | Sí |

---

## 2. Certificación WebKit, Ink + Adjuntos Referenciados y Recuperación Histórica UI

Ejecutado en vivo contra servidor QA aislado (`http://127.0.0.1:3100` → `tklsdqfuzbyyaxqezlab`) mediante `scripts/qa/release-b-final-acceptance-e2e.mjs` (**`FINAL_GATE_EXIT: 0`**, **0 pruebas omitidas**):

1. **WebKit Automatizado Real (`webkit-2388` instalado localmente):**
   - **PASS** (`WEBKIT_ACCEPTANCE: PASS`): Desktop (`1280×800`) + Móvil (`390×844`, `isMobile: true`, `hasTouch: true`).
   - Verificado: login con cookies `HttpOnly`, lectura/escritura real en `IndexedDB`, `POST`/`GET /api/sync`, recuperación en navegador móvil limpio y ausencia de desbordamiento horizontal (`overflow <= 24px`).
   - *Nota explícita:* WebKit automatizado **no reemplaza** la validación física en Safari iOS/iPadOS ni S Pen físico (`PHYSICAL_VALIDATION: PENDING`).
2. **OakHaven Ink UI & Seguridad de Adjuntos Referenciados:**
   - **PASS** (`INK_UI_AND_ATTACHMENT_SAFETY: PASS`): trazos reales sobre lienzo SVG, `Deshacer`/`Rehacer`, nota de texto, carga de PNG privado a `ink-attachments` con verificación de SHA-256 en descarga, guardado en nube (`POST /api/sync`), **bloqueo `409 ATTACHMENT_REFERENCED`** al intentar eliminar un adjunto referenciado por una página activa (conservando el objeto descargable en `200`), edición offline + sincronización al reconectar, recuperación en navegador limpio y limpieza de huérfano tras desvincularlo explícitamente.
   - *Defectos reales corregidos durante la certificación:* hidratación defensiva en `OakHavenInkPad` para adjuntos históricos sin `sha256` y trazos históricos sin `baseWidth`/`pressure` (`NaN` eliminado), `stopPropagation` en `<svg>`, y guarda servidor `409 ATTACHMENT_REFERENCED` en `DELETE /api/ink/attachments`.
3. **Centro de Recuperación Histórica UI (10 casos reales vía `DataRecoveryCenterPanel` con respaldos cifrados AES-256-GCM sintéticos):**
   - **PASS** (`HISTORICAL_RECOVERY_UI_E2E: PASS`): contraseña incorrecta rechazada, respaldo alterado (GCM tag) rechazado, propietario incorrecto rechazado, vista previa con selección individual, aprobación explícita vinculada a `planHash`, rechazo por deriva remota tras aprobar, fallo parcial recuperable con recibo, reintento idempotente, recibo final y **0 duplicados** verificados en Supabase QA. (**0 datos personales importados**).
4. **Sync Center & Papelera Global:**
   - **PASS** (`SYNC_CENTER_AND_DOMAINS_UI: PASS`): 14 dominios activos (Release A + 13 Release B).

---

## 3. Auditoría de Convergencia de Esquema QA vs Producción (Solo Lectura en `rauxyrqvebyupdbhfwdz`)

| Tabla | Estado en Producción (`rauxyrqvebyupdbhfwdz`) | Filas históricas en Producción | Estado en QA (`tklsdqfuzbyyaxqezlab`) | Convergencia CHECK / Grants / RPC |
|---|---|---|---|---|
| `building_resources` | Existe (25 cols, grants amplios `auth`) | **8** | 29 cols, RLS, `SELECT`-only, 1 trigger, `apply_learning_resource` | `size_bytes > 0` converge 100% |
| `cinema_entries` | Existe (13 cols, grants amplios `auth`) | **2** | 18 cols, RLS, `SELECT`-only, 1 trigger, `apply_cinema_entry` | `kind`, `status`, `rating 1..5` convergen 100% |
| `reading_books` | Existe (15 cols, grants amplios `auth`) | **3** | 21 cols, RLS, `SELECT`-only, 1 trigger, `apply_reading_book` | `total_pages > 0`, `pages_read >= 0` convergen 100% |
| `wishlist_items` | Existe (9 cols, grants amplios `auth`) | **6** | 16 cols, RLS, `SELECT`-only, 1 trigger, `apply_wishlist_item` | `cost_gp > 0` converge 100% |
| `work_projects` | Existe (14 cols, 6 CHECKs) | **0** | 18 cols, RLS, `SELECT`-only, 1 trigger, `apply_work_project` | Todos los CHECKs convergen 100% |
| `work_project_tasks` | Existe (14 cols, 4 CHECKs) | **0** | 18 cols, RLS, `SELECT`-only, 1 trigger, `apply_work_task` | Todos los CHECKs convergen 100% |
| `rubik_solves` | Existe (11 cols, 2 CHECKs) | **0** | 17 cols, RLS, `SELECT`-only, 1 trigger, `apply_rubik_solve` | `penalty IN ('NONE','+2','DNF')`, `time_seconds > 0` convergen 100% |
| `journal_notes` | Nueva (no existe aún) | — | 15 cols, RLS, `SELECT`-only, 1 trigger, `apply_journal_note` | Creada en Migración 2 |
| `calendar_events` | Nueva (no existe aún) | — | 17 cols, RLS, `SELECT`-only, 1 trigger, `apply_calendar_event` | Creada en Migración 2 |
| `habit_definitions` | Nueva (no existe aún) | — | 13 cols, RLS, `SELECT`-only, 1 trigger, `apply_habit_definition` | Creada en Migración 2 |
| `habit_completions` | Nueva (no existe aún) | — | 13 cols, RLS, `SELECT`-only, 1 trigger, `apply_habit_completion` | Creada en Migración 2 |
| `ink_notebooks` | Nueva (no existe aún) | — | 12 cols, RLS, `SELECT`-only, 1 trigger, `apply_ink_notebook` | Creada en Migración 4 |
| `ink_pages` | Nueva (no existe aún) | — | 15 cols, RLS, `SELECT`-only, 1 trigger, `apply_ink_page` | Creada en Migración 4 |
| `storage.buckets` (`ink-attachments`) | Nuevo (no existe aún) | — | Privado (`public: false`, 10 MB, 5 MIMEs, 3 políticas `storage.objects`) | Creado en Migración 4B |

### Orden exacto de migraciones para Producción (`rauxyrqvebyupdbhfwdz`) — **NO EJECUTAR SIN AUTORIZACIÓN**
1. `supabase/drafts/20261129_release_b_block1_projects_library.sql`
2. `supabase/drafts/20261129_release_b_block2_journal_calendar_habits.sql`
3. `supabase/drafts/20261129_release_b_block3_cinema_wishlist.sql`
4. `supabase/drafts/20261129_release_b_block4_ink.sql`
5. `supabase/drafts/20261129_release_b_block4_ink_storage.sql`
6. `supabase/drafts/20261129_release_b_block5_rubik_learning.sql`

### Compatibilidad con Release A y Rollback (cero pérdida de datos)
- **Release A (`gym_workout_sets`, `apply_gym_workout_set`, Filet Crochet):** 100% intacto; ninguna migración altera tablas o RPCs de Release A.
- **Activación gradual:** respaldo previo obligatorio → `OAKHAVEN_SYNC_ENABLED=false` en Railway → aplicar migraciones 1–6 → validar postchecks (`SELECT`-only para `authenticated`, 13 RPCs + `apply_gym_workout_set`, bucket `ink-attachments` privado) → desplegar código → verificar `/api/health` y `/login` (`200`) → `OAKHAVEN_SYNC_ENABLED=true`.
- **Rollback inmediato:** `OAKHAVEN_SYNC_ENABLED=false` y revertir Railway a **`9447c939-9930-4e0e-82de-2b076717cf29`** (`main @ b03ab9e`). **Nunca ejecutar `DROP TABLE`**.

---

## 4. Quality Gate Final

- `npx tsc --noEmit`: **PASS (0 errores)**
- `npx eslint` (archivos modificados): **PASS (0 errores)**
- `npm test`: **PASS (0 fallos)**
- `npm run test:sql`: **PASS (16/16, 0 regresiones COP/GP/XP)**
- `npm run build` (QA): **PASS (38/38 páginas, `BUILD_EXIT: 0`)**
- Escaneo de secretos (`git ls-files`): **PASS (0 secretos rastreados)**
- Playwright QA (`scripts/qa/release-b-final-acceptance-e2e.mjs` + bloques 1–5): **PASS (`EXIT: 0`, 0 omitidos)**

---

## 5. Opción B — Estrategia Expand–Migrate–Contract y Rollback Certificado (Resolución de Bloqueo FASE 1)

Todas las escrituras directas legacy sobre las 5 tablas existentes (`building_resources`, `cinema_entries`, `reading_books`, `wishlist_items`, `rubik_solves`) fueron migradas a RPCs atómicas `SECURITY DEFINER` con aislamiento estricto por propietario (`auth.uid() = p_user_id`, **0 usos de `service_role`**, **0 escrituras directas restantes en `src/`**, **0 cambios a COP/GP/XP**):

- `/api/cinema` (`POST`/`PATCH`/`DELETE`) → `apply_cinema_entry_legacy` (soft-delete tombstone, preserva contrato HTTP)
- `/api/resources` (`POST`/`PATCH`/`DELETE`) → `apply_building_resource_upload` + `apply_building_resource_lifecycle` (preserva Storage privado y rollback sin huérfanos)
- `/api/shortcuts/skill-session` (`add_book`, `reading`, `rubik`, `redeem_wishlist`) → `apply_reading_book_legacy`, `apply_rubik_solve_legacy`, `apply_wishlist_legacy`
- `src/lib/onboarding/onboarding-persistence.ts` → `applyUniversalSyncRecords` (`apply_wishlist_item`)
- `src/lib/auth.ts` (`seedUserWorkspace`) → `apply_reading_book_legacy` (`seed_if_empty`) + `apply_wishlist_legacy` (`insert_if_missing`)

### Secuencia Exacta Expand – Migrate – Contract – Rollback para Producción (`rauxyrqvebyupdbhfwdz`)
1. **EXPAND (antes de desplegar código Release B — compatible con Release A y Release B):**
   - Aplicar los bloques base (sin `REVOKE` en las 5 tablas legacy) + `supabase/drafts/20261129_release_b_block4_ink_storage.sql` + `supabase/drafts/20261129_release_b_01_expand.sql`.
2. **MIGRATE (backfill idempotente de metadatos de sincronización en filas históricas):**
   - Ejecutar `supabase/drafts/20261129_release_b_02_migrate.sql` (verificado en QA con `version = CASE WHEN version IS NULL THEN 1 ELSE version + 1 END`, 0 filas perdidas).
3. **DEPLOY RELEASE B (PR #17):**
   - Fusionar PR #17 y desplegar en Railway con `OAKHAVEN_SYNC_ENABLED=false`, verificar `/api/health`, `/login`, rutas legacy y logs, y activar `OAKHAVEN_SYNC_ENABLED=true`.
4. **CONTRACT (solo tras verificar Release B estable en producción):**
   - Ejecutar `supabase/drafts/20261129_release_b_03_contract.sql` (adjunta `fn_release_b_version_guard()` estricto vía `CREATE OR REPLACE TRIGGER` y revoca `INSERT, UPDATE, DELETE, TRUNCATE` en las 13 tablas para `authenticated` y `anon`).
5. **ROLLBACK CERTIFICADO (solo si Railway debiera revertir a Release A `9447c939-9930-4e0e-82de-2b076717cf29` / `b03ab9e` tras Contract):**
   - Fijar `OAKHAVEN_SYNC_ENABLED=false`, ejecutar `supabase/drafts/20261129_release_b_04_rollback_compat.sql` (`0 DROP TABLE`, `0` pérdida de datos, restaura permisos bajo RLS + `fn_release_b_legacy_compat_guard()` solo en las 5 tablas legacy manteniendo las 8 nuevas en `SELECT`-only) y revertir Railway.

### Evidencia en Vivo sobre Supabase QA (`tklsdqfuzbyyaxqezlab`)
- `scripts/qa/release-b-expand-migrate-contract-e2e.mjs` (`EMC_MODE=rollback`): **`ROLLBACK_COMPAT_QA: PASS`** (`EMC_ROLLBACK_EXIT: 0`).
- `scripts/qa/release-b-expand-migrate-contract-e2e.mjs` (`EMC_MODE=contracted`): **`CONTRACT_DIRECT_REVOKED: PASS`** (5/5 `403`/`42501`), **`LEGACY_ROUTES_AFTER_CONTRACT: PASS`** (`/api/cinema`, `/api/resources`, `reading_books`, `wishlist_items`, `rubik_solves`), **`CROSS_OWNER_LEGACY_RPCS: PASS`** (5/5 `owner_isolation_violation`), **`EMC_CONTRACTED_EXIT: 0`**.
- **Veredicto Opción B:** `LEGACY_COMPATIBILITY: PASS`, `EXPAND_READY: YES`, `MIGRATE_READY: YES`, `CONTRACT_READY: YES`, `ROLLBACK_CERTIFIED: YES`, `SECURITY_READY: YES`, `CI_READY: YES`.

---

## Integración Final — Filet Studio: Alphabet Library & Project Lifecycle (PR #18 -> PR #17)

- **Alcance integrado:**
  1. **Biblioteca de Alfabetos, Importador Visual y Editor Individual de Glifos** (`filet-alphabet-library.ts`, `filet-alphabet-library-panel.tsx`, `/api/filet/workspace` con lista blanca `alphabetLibraries` y fusión sin pérdida en `filet-sync-engine.ts` por carácter Unicode exacto `A ≠ a`, `Ñ ≠ ñ`). El motor de lectura Filet (`COLUMN`/`ROW`, `BOTTOM_LEFT`, `SERPENTINE`, PDF vectorial, sesiones guiadas) permaneció intacto; solo se amplió `FILET_MAX_PATTERN_DIM` a `256` (y `/api/filet/progress` a `row <= 256`) para soportar patrones reales `203×147`.
  2. **Ciclo de vida completo de `knitting_projects`** integrado en Sync Core (`UniversalDomainSyncController`, `DeviceHubTrashPanel`, `DeviceHubSyncPanel`, `AtelierBuilding`): Editar, Duplicar, Archivar/Desarchivar, Eliminar (baja lógica), Restaurar, Sincronización offline sin resurrección y Purgado definitivo con confirmación explícita `"PURGAR"` (preservando recibos históricos, patrones de biblioteca y `delta GP/XP/COP = 0`).
  3. **Endurecimiento en servidor y Expand–Migrate–Contract:**
     - Rutas legacy `add_knitting_project`, `update_knitting_project_status` y progreso de filas en `/api/shortcuts/skill-session` migradas a `applyUniversalSyncRecords(..., "knitting_projects", ...)`.
     - Protección en servidor contra progreso guiado sobre proyectos eliminados/purgados (`POST /api/filet/progress` HTTP 409 + trigger `trg_block_guided_progress_deleted` en `filet_guided_progress`) y contra eliminación de proyectos con sesión guiada activa reciente (`POST /api/sync` + `apply_knitting_project` `ACTIVE_GUIDED_SESSION`).
     - Trigger compatible `fn_knitting_projects_compat_guard()` que mantiene `purged_at` inmutable y permite `confirm_filet_row_atomic_v1`, `undo_filet_row_atomic_v1`, `complete_skill_session_atomic` y rollback a Release A sin errores de versión.
- **Orden SQL definitivo en producción (cuando se autorice):**
  1. `supabase/drafts/20261129_release_b_01_expand.sql` + `supabase/drafts/20261202_filet_project_lifecycle_and_alphabets.sql` (Expand + compat guard + RPC `apply_knitting_project`).
  2. `supabase/drafts/20261129_release_b_02_migrate.sql` (Migrate backfill).
  3. Desplegar código integrado de PR #17 en Railway y verificar salud.
  4. `supabase/drafts/20261129_release_b_03_contract.sql` (Contract SELECT-only en los 14 dominios, incluido `knitting_projects`).
  5. Rollback de emergencia certificado: revertir Railway a `9447c939-9930-4e0e-82de-2b076717cf29` y ejecutar `supabase/drafts/20261129_release_b_04_rollback_compat.sql` (incluye `knitting_projects` + 5 tablas legacy, cero pérdida de datos).
- **Veredicto Integrado:** `ALPHABET_LIBRARY_READY: YES`, `GLYPH_IMPORTER_READY: YES`, `PROJECT_LIFECYCLE_READY: YES`, `FILET_ENGINE_REGRESSION: PASS`, `MULTIDEVICE_SYNC: PASS`, `LEGACY_COMPATIBILITY: PASS`, `ROLLBACK_CERTIFIED: YES`, `PHYSICAL_VALIDATION: PENDING`.
