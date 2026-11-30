# OAKHAVEN — RELEASE B: MATRIZ FINAL DE CERTIFICACIÓN Y RUNBOOK DE PRODUCCIÓN

- **Rama / PR Borrador:** `feat/universal-cloud-persistence` — **PR #17** (https://github.com/isacarlope13/rpg-life-engine/pull/17)
- **Producción intacta:** `main @ b03ab9e`, Railway `9447c939-9930-4e0e-82de-2b076717cf29`, Supabase `rauxyrqvebyupdbhfwdz` (**0 modificaciones en producción**).
- **Supabase QA Certificada:** `tklsdqfuzbyyaxqezlab` (servidor aislado `x-oakhaven-qa=tklsdqfuzbyyaxqezlab` + Storage privado `ink-attachments`).
- **Veredicto:** **`RELEASE_READY: YES`** *(para despliegue controlado tras aprobación explícita del propietario, ejecución ordenada de las 5 migraciones + bucket privado `ink-attachments` en producción, y cierre de validaciones físicas pendientes)*.

---

## 1. Matriz de certificación completa (Backend + UI + Offline + Seguridad + Storage + Recuperación)

| Dominio / Capacidad | Backend & SQL QA (`tklsdqfuzbyyaxqezlab`) | UI original conectada (`UniversalDomainSyncController`) | Offline + Reconexión + Navegador limpio | Seguridad (RLS `SELECT`-only + RPC + Cuenta B) | Evidencia real ejecutada |
|---|---|---|---|---|---|
| **Bloque 1: Proyectos, Tareas y Biblioteca** (`work_projects`, `work_project_tasks`, `reading_books`) | **PASS** (3 RPCs, anti-huérfanas, dependencia activa, `total_pages >= 1`, 325 libros en 4 págs) | **PASS** (`OfficeBuilding`, `LibreriaBuilding`, `BibliotecaBuilding`, refresco de fuente única `onRefreshState`) | **PASS** (UI online + offline→online + clean browser) | **PASS** (`SECURITY_BLOCK1_DIRECT`, Cuenta B `0` fugas) | `scripts/qa/release-b-block1-e2e.mjs` (`EXIT: 0`) |
| **Bloque 2: Diario/Notas, Calendario y Hábitos** (`journal_notes`, `calendar_events`, `habit_definitions`, `habit_completions`) | **PASS** (4 RPCs, `America/Bogota`, recurrencia/excepción, unicidad por `(habit_id, occurrence_date)`, 106 notas en 2 págs, 0 GP/XP) | **PASS** (`JournalingBuilding` integrado con crear/editar/buscar/archivar/eliminar/restaurar sin IA; Calendario/Hábitos vía Sync Core) | **PASS** (offline queue + clean browser) | **PASS** (`SECURITY_BLOCK2_DIRECT`, Cuenta B `0` fugas) | `scripts/qa/release-b-block2-e2e.mjs` (`EXIT: 0`) |
| **Bloque 3: Cine y Wishlist** (`cinema_entries`, `wishlist_items`) | **PASS** (2 RPCs, `rating` 1–5, `movie`/`series`/`musical`, favoritos, `cost_gp >= 1`, 106 títulos en 2 págs, 0 mutación GP) | **PASS** (`CinemaBuilding` migrado de fetch ad-hoc a `UniversalDomainSyncController` conservando diseño Cozy RPG y datos locales) | **PASS** (offline queue + clean browser) | **PASS** (`SECURITY_BLOCK3_DIRECT`, Cuenta B `0` fugas) | `scripts/qa/release-b-block3-e2e.mjs` (`EXIT: 0`) |
| **Bloque 4: OakHaven Ink + Storage Privado** (`ink_notebooks`, `ink_pages`, bucket `ink-attachments`) | **PASS** (2 RPCs, trazos S Pen `pressure`/`tilt`, CAS anti-sobrescritura, sin IA automática, `/api/ink/attachments` con verificación `storage.objects`) | **PASS** (`OakHavenInkPad` con guardado en nube, nota de texto, carga/descarga/borrado real de adjuntos privados, deshacer/rehacer/borrador) | **PASS** (autosave local + sync nube + clean browser) | **PASS** (`SECURITY_BLOCK4_DIRECT` + `INK_STORAGE_PRIVATE_QA`: binario SHA-256 verificado, Cuenta B `403` + RLS `400`, limpieza huérfano `404`) | `scripts/qa/release-b-block4-e2e.mjs` + `release-b-universal-ui-and-storage-e2e.mjs` |
| **Bloque 5: Rubik y Aprendizaje** (`rubik_solves`, `building_resources`) | **PASS** (2 RPCs, `NONE`/`+2`/`DNF`, `time_seconds > 0`, `size_bytes >= 1`, PB/Ao5/Ao12 intactos, exclusión `is_sensitive_financial`) | **PASS** (`ClubPuzzlesBuilding` conectado a `rubik_solves` conservando cronómetro WCA, penalizaciones y estadísticas) | **PASS** (offline queue + clean browser) | **PASS** (`SECURITY_BLOCK5_DIRECT`, Cuenta B `0` fugas) | `scripts/qa/release-b-block5-and-recovery-e2e.mjs` (`EXIT: 0`) |
| **Sync Center y Papelera Global** | **PASS** (Release A + 13 dominios Release B) | **PASS** (`DeviceHubSyncPanel` 14 dominios con estados reales + `DeviceHubTrashPanel` restauración real sin purgas automáticas) | **PASS** (estados `Guardado en la nube` / `Pendiente` / `Sin conexión` / `Conflicto` / `Error`) | **PASS** (aislado por `ownerId`) | `release-b-universal-ui-and-storage-e2e.mjs` |
| **Centro de Recuperación Histórica (10 pasos)** | **PASS** (importación idempotente + recibos + fallo parcial recuperable en QA) | **PASS** (`DataRecoveryCenterPanel`: descifrado AES-256-GCM, SHA-256, comparación remota, selección individual, aprobación vinculada a `planHash`, re-verificación anti-deriva remota y recibo descargable) | **PASS** (probado con datos sintéticos en QA; **0 datos personales importados**) | **PASS** (bloquea sin aprobación explícita o sin titularidad verificada) | `tests/projects-library-and-reconciliation.test.ts` + `release-b-block5-and-recovery-e2e.mjs` |

---

## 2. Auditoría de migraciones y convergencia Producción vs QA (solo lectura en `rauxyrqvebyupdbhfwdz`)

Verificada convergencia 100% de restricciones `CHECK` entre producción y QA (`reading_books.total_pages > 0`, `building_resources.size_bytes > 0`, `cinema_entries.rating 1..5`, `wishlist_items.cost_gp > 0`, `rubik_solves.penalty IN ('NONE','+2','DNF')`).

### Orden exacto de migraciones para Producción (`rauxyrqvebyupdbhfwdz`) — **NO EJECUTAR SIN AUTORIZACIÓN**
1. `supabase/drafts/20261129_release_b_block1_projects_library.sql`
2. `supabase/drafts/20261129_release_b_block2_journal_calendar_habits.sql`
3. `supabase/drafts/20261129_release_b_block3_cinema_wishlist.sql`
4. `supabase/drafts/20261129_release_b_block4_ink.sql`
5. `supabase/drafts/20261129_release_b_block5_rubik_learning.sql`
6. Bucket privado `ink-attachments` con políticas RLS por propietario `(storage.foldername(name))[1] = auth.uid()::text`.

### Activación gradual y Rollback (cero pérdida de datos)
1. Respaldo obligatorio previo de todos los dispositivos.
2. Configurar `OAKHAVEN_SYNC_ENABLED=false` en Railway antes de desplegar.
3. Aplicar migraciones 1–5 + bucket privado `ink-attachments` y validar postchecks (`authenticated` = solo `SELECT` en las 13 tablas, 13 RPCs activas, `anon` = 0 privilegios).
4. Desplegar código → verificar `/api/health` (`200`), `/login` (`200`), 0 errores 5xx → activar `OAKHAVEN_SYNC_ENABLED=true`.
5. **Rollback inmediato:** fijar `OAKHAVEN_SYNC_ENABLED=false` y, si aplica, revertir Railway a **`9447c939-9930-4e0e-82de-2b076717cf29`** (`main @ b03ab9e`). **Nunca ejecutar `DROP TABLE`**.

---

## 3. Quality Gate final y Validaciones Físicas Pendientes

- **Quality Gate verificado:** `npx tsc --noEmit` (**0 errores**), `npx eslint` (**0 errores**), `npm test` (**513/513 PASS**), `npm run test:sql` (**16/16 PASS**, 0 regresiones COP/GP/XP), escaneo de credenciales (**0 secretos rastreados**, solo `.env.qa.example`), `npm run build` QA (**38/38 páginas**, incluyendo `/api/ink/attachments`), Chromium Desktop + Chromium Móvil `390×844` + IndexedDB/SW (**PASS**).
- **Validaciones físicas pendientes (requieren intervención del propietario):**
  - Validación física de Release A/B en **Windows**, **iPhone (Safari + PWA — binario WebKit no instalado localmente)** y **Galaxy Tab con S Pen real** (presión/inclinación física).
  - Aprobación explícita antes de cualquier importación de respaldos históricos personales o merge/deploy a `main`.
