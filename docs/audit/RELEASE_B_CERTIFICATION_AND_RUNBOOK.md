# OAKHAVEN — RELEASE B: MATRIZ DE CERTIFICACIÓN UNIVERSAL Y RUNBOOK DE PRODUCCIÓN

- **Rama / PR Borrador:** `feat/universal-cloud-persistence` — **PR #17** (https://github.com/isacarlope13/rpg-life-engine/pull/17)
- **Producción intacta:** `main @ b03ab9e`, Railway `9447c939-9930-4e0e-82de-2b076717cf29`, Supabase `rauxyrqvebyupdbhfwdz` (**0 modificaciones en producción**).
- **Supabase QA Certificada:** `tklsdqfuzbyyaxqezlab` (servidor aislado `x-oakhaven-qa=tklsdqfuzbyyaxqezlab`).
- **Veredicto honesto:**
  - **`RELEASE_READY (Bloque 1 Full-Stack + Backend/DB Universal Bloques 1–5 + Recuperación Histórica Selectiva): YES`**
  - **`RELEASE_READY (Cutover UI completo de edificios legados Bloques 2–5): NO`** — pendiente conectar los formularios UI dedicados de Diario/Calendario/Hábitos, Cine/Wishlist, Ink y Rubik al `UniversalDomainSyncController` (su infraestructura SQL, RLS, RPC, `/api/sync` y Papelera Global ya está 100% certificada en vivo en QA).

---

## 1. Matriz acumulativa de certificación por módulo (evidencias reales en QA `tklsdqfuzbyyaxqezlab`)

| Bloque | Dominios (`13` tablas / RPCs) | Migración SQL QA | RLS + `SELECT`-only + RPC CAS | Paginación >100 + Aislamiento Cuenta B + Navegador Limpio | Papelera Global (`DeviceHubTrashPanel`) | E2E Interfaz Playwright | Script / Evidencia |
|---|---|---|---|---|---|---|---|
| **Bloque 1** | `work_projects`, `work_project_tasks`, `reading_books` | `20261129_release_b_block1_projects_library.sql` (**PASS**) | **PASS** (3 RPCs, anti-huérfanas, bloqueo baja con tareas activas) | **PASS** (325 libros en 4 páginas) | **PASS** (restauración real) | **PASS** (`OfficeBuilding` online+offline+fechas+prioridad; `LibreriaBuilding` progreso+notas+duplicados sin fusión) | `scripts/qa/release-b-block1-e2e.mjs` (`EXIT: 0`) |
| **Bloque 2** | `journal_notes`, `calendar_events`, `habit_definitions`, `habit_completions` | `20261129_release_b_block2_journal_calendar_habits.sql` (**PASS**) | **PASS** (4 RPCs, `America/Bogota`, recurrencia/excepción, unicidad por `(habit_id, occurrence_date)`, 0 GP/XP) | **PASS** (106 notas en 2 páginas, racha=3) | **PASS** (conectado) | API + Clean Browser **PASS**; UI dedicada pendiente | `scripts/qa/release-b-block2-e2e.mjs` (`EXIT: 0`) |
| **Bloque 3** | `cinema_entries`, `wishlist_items` | `20261129_release_b_block3_cinema_wishlist.sql` (**PASS**) | **PASS** (2 RPCs, rating 1–5, categorías, favoritos, 0 mutación GP) | **PASS** (106 títulos en 2 páginas) | **PASS** (conectado) | API + Clean Browser **PASS**; UI dedicada pendiente | `scripts/qa/release-b-block3-e2e.mjs` (`EXIT: 0`) |
| **Bloque 4** | `ink_notebooks`, `ink_pages` | `20261129_release_b_block4_ink.sql` (**PASS**) | **PASS** (2 RPCs, trazos S Pen `pressure`/`tilt`, CAS anti-sobrescritura, sin IA automática, adjuntos privados) | **PASS** (2 trazos S Pen recuperados intactos) | **PASS** (conectado) | API + Clean Browser **PASS**; UI dedicada pendiente | `scripts/qa/release-b-block4-e2e.mjs` (`EXIT: 0`) |
| **Bloque 5** | `rubik_solves`, `learning_resources` (`building_resources`) | `20261129_release_b_block5_rubik_learning.sql` (**PASS**) | **PASS** (2 RPCs, tiempos/PB/Ao5/Ao12/`NONE`/`+2`/`DNF`, exclusión `is_sensitive_financial`) | **PASS** (16.82s y progreso 100% recuperados) | **PASS** (conectado) | API + Clean Browser **PASS**; UI dedicada pendiente | `scripts/qa/release-b-block5-and-recovery-e2e.mjs` (`EXIT: 0`) |
| **Recuperación Histórica** | 3 dispositivos cifrados (AES-256-GCM + SHA-256) + diff remoto + selección individual + importación idempotente | N/A (usa `/api/sync`) | Exige `explicitOwnerApproval: true` + `ownershipVerified: true` | **PASS** (fallo parcial simulado + recibo 1 + replay idempotente + recibo 2 en QA) | N/A | **PASS** (`DataRecoveryCenterPanel` Dry-Run visual por módulo) | `tests/projects-library-and-reconciliation.test.ts` + `release-b-block5-and-recovery-e2e.mjs` (`EXIT: 0`) |

---

## 2. Orden exacto de migraciones incrementales para Producción (`rauxyrqvebyupdbhfwdz`) — **NO EJECUTAR SIN AUTORIZACIÓN**

Todas las migraciones son 100% aditivas, no destructivas y preservan filas históricas existentes:
1. `supabase/drafts/20261129_release_b_block1_projects_library.sql`
2. `supabase/drafts/20261129_release_b_block2_journal_calendar_habits.sql`
3. `supabase/drafts/20261129_release_b_block3_cinema_wishlist.sql`
4. `supabase/drafts/20261129_release_b_block4_ink.sql`
5. `supabase/drafts/20261129_release_b_block5_rubik_learning.sql`

### Activación gradual y Rollback (cero pérdida de datos)
1. **Respaldo obligatorio** de todos los dispositivos con el exportador actual antes de migrar.
2. **Pausa de sincronización previa al despliegue:** fijar `OAKHAVEN_SYNC_ENABLED=false` en Railway.
3. Aplicar las 5 migraciones en orden y verificar postchecks (`authenticated` = solo `SELECT`, 13 RPCs activas, `anon` = 0 privilegios).
4. Desplegar código → verificar `/api/health` (`200`), `/login` (`200`), 0 errores 5xx → activar `OAKHAVEN_SYNC_ENABLED=true`.
5. **Rollback inmediato:** fijar `OAKHAVEN_SYNC_ENABLED=false` y, si aplica, revertir Railway a **`9447c939-9930-4e0e-82de-2b076717cf29`** (`main @ b03ab9e`). **Nunca ejecutar `DROP TABLE`** ni eliminar registros.

---

## 3. Riesgos y pendientes reales antes de fusión a `main`
1. **Validación física de Release A** (Windows, iPhone, Galaxy Tab) pendiente de confirmación del propietario.
2. **Conexión de formularios UI dedicados de Bloques 2–5** (Diario, Calendario, Hábitos, Cine, Wishlist, Ink, Rubik) a `UniversalDomainSyncController` (actualmente el backend `/api/sync`, SQL QA y Papelera Global están certificados, pero solo Bloque 1 tiene los formularios de edificio conectados en la UI).
3. **Bucket privado de Supabase Storage (`ink-attachments`)** para binarios adjuntos de OakHaven Ink: la metadata y políticas por propietario están diseñadas; la creación del bucket en producción debe hacerse solo al aprobar el despliegue de Release B.
4. **Cero importaciones de datos reales ejecutadas:** la importación histórica selectiva solo se probó con datos sintéticos en QA.
