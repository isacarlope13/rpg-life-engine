# Matriz Final de Certificación de Release — OakHaven (PR #16)

Fecha: 2026-11-29. Rama candidata: `integration/cloud-pilot-validation` (PR #16).
Producción intacta: `main @ f4ccc0e` (deployment Railway `2f23855d-4550-4a9d-99c0-71620bb6087e`).
**No fusionada ni desplegada sin autorización explícita del propietario.**

---

## 1. Esquema real verificado en Staging QA (`tklsdqfuzbyyaxqezlab`)

Corregida la imprecisión del informe anterior: el parche incremental `supabase/drafts/20261129_gym_workout_sets_qa_incremental.sql` crea la columna **`last_action`** (no `purged_at`) y ya está **aplicado y verificado** en `tklsdqfuzbyyaxqezlab`:

| Verificación en `tklsdqfuzbyyaxqezlab` | Resultado real (consulta de solo lectura) |
|---|---|
| Columnas de `public.gym_workout_sets` (16) | `id, user_id, client_id, session_id, exercise_name, set_number, reps, weight_kg, rpe, completed, performed_at, version, deleted_at, created_at, updated_at, last_action` |
| Funciones / RPC activas | `apply_gym_workout_set(p_owner uuid, p_client_id text, p_expected integer, p_action text, p_fields jsonb)` + `fn_gym_workout_sets_guard()` |
| Privilegios efectivos | `authenticated`: **únicamente `SELECT`** (escrituras directas `INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER` revocadas; toda escritura pasa por la RPC atómica). `anon` y `PUBLIC`: **0 privilegios**. |
| Políticas RLS | `gym_workout_sets_select_own` (`SELECT`, `auth.uid() = user_id`) |
| `qa:certify` / E2E remoto en QA (`tklsdqfuzbyyaxqezlab`) | **`E2E_EXIT: 0` (PASS — 2026-11-29)** — Contraseñas QA rotadas en memoria vía `auth.admin.updateUserById()` (UUIDs y perfiles preservados; cero contraseñas registradas). Verificado en vivo con Playwright Chromium contra instancia aislada (`x-oakhaven-qa=tklsdqfuzbyyaxqezlab`, `QA_BACKEND: {auth:true, rest:true}`, `Supabase directo: tklsdqfuzbyyaxqezlab.supabase.co`): **Filet API** (matriz, versión, `COLUMN`/`BOTTOM_LEFT`, `ROW` histórico, lectura desde contexto limpio), **Gimnasio API** (creación, replay idempotente, concurrencia CAS, aislamiento cuenta B, offline/reconexión, baja lógica `view=trash` y restauración), **RLS directa** (propietaria lee su fila, cuenta B lee `[]`). *(Pendientes solo checks visuales opcionales de UI: `guided-progress-ui`, `pdf-download-ui`, `offline-queue-ui`, todos ya verificados por pruebas unitarias/SQL/PGlite y evidencias visuales de Fase 6.)* |

---

## 2. Matriz honesta de certificación por módulo (sin declarar persistencia universal inexistente)

| Módulo / Entidad | Declarado en `UniversalEntityRegistry` / Contratos | Conectado a UI | Persistido realmente en Supabase | Paginación / Papelera / Offline | Estado de certificación |
|---|---|---|---|---|---|
| **Gimnasio (`gym_workout_sets`)** | Sí | Sí (`GymBuilding`, `GymTrashCenter`, `DeviceHubTrashPanel`, `DeviceHubSyncPanel`) | **Sí** (`/api/sync` + RPC `apply_gym_workout_set`) | Activos paginados (>100 series probado con 125), papelera paginada (`view=trash`), cola IndexedDB + CAS | **CERTIFICADO (Local + SQL PGlite + E2E remoto QA `tklsdqfuzbyyaxqezlab`: PASS).** |
| **Filet Crochet Studio** | Sí (metadatos) | Sí (`FiletCrochetStudio`, guiado, exportador PDF/SVG) | **Sí** (`/api/filet/workspace`, `/api/filet/progress`, `filet_workspace_sync`, `filet_guided_progress`) | Orientación por columnas `BOTTOM_LEFT` + legacy `ROW`, PDF/SVG/PNG, progreso guiado atómico, offline | **CERTIFICADO (Local + SQL PGlite + Visual + E2E remoto QA `tklsdqfuzbyyaxqezlab`: PASS).** |
| **Centro de Recuperación (Exportador Solo Lectura + Review cifrado)** | Sí | Sí (`DeviceHubModal` → `Centro de Recuperación` + en prod `main @ f4ccc0e`) | N/A (solo lectura + Dry-Run) | AES-256-GCM + SHA-256 + dedupe + conflictos + tombstones; 0 escrituras | **Local: PASS** (probado con respaldos sintéticos cifrados). **Exportador en prod: DESPLEGADO (`f4ccc0e`).** |
| **Papelera Global (`TrashCenterPanel` / `DeviceHubTrashPanel`)** | Sí | Sí (`GymBuilding` + `DeviceHubModal`) | **Solo Gimnasio conectado a Supabase**; demás módulos aún en registro local | Restaurar/eliminar reales en Gym; purga bloqueada con dependencias (`HAS_DEPENDENCIES`) y prohibida a IA (`AI_PURGE_FORBIDDEN`); sin auto-expiración | **Gym + Contratos universales: PASS local**. Extensión remota a otros módulos pendiente de certificación QA. |
| **Sync Center (`SyncCenterPanel` / `DeviceHubSyncPanel`)** | Sí | Sí (`GymBuilding` + `DeviceHubModal`) | Lee cola durable real (`DurableSyncQueue`) | Distingue `Nube confirmada` / `Piloto (pend. QA)` / `Solo local` / `Pend. integración`; jamás verde sin confirmación | **Local: PASS**. |
| **Proyectos y Tareas (`work_projects`, `work_project_tasks`)** | Sí | **NO conectado a UI en prod** | **NO** (tabla Fase 8 aún no aplicada en QA/prod) | Adaptador + dependencias probados localmente | **Solo preparatorio local** (bloqueado hasta certificar QA). |
| **Biblioteca y Libros (`reading_books`)** | Sí | **NO conectado a Entity Lifecycle en UI** | Tabla existe; CRUD archivado/papelera aún no migrado | Adaptador probado localmente | **Solo preparatorio local**. |
| **Cine, Wishlist, Diario/Notas, Calendario/Hábitos, Ink, Rubik, Recursos** | Sí | **NO conectados a Entity Lifecycle en UI** | Parcial (Cine/Recursos tienen API previa; Diario/Ink son locales) | Respaldables vía Exportador Solo Lectura | **Solo preparatorio local**. |
| **Finanzas y Recompensas (`COP`, `GP`, `XP`)** | Protegido (inmutable) | Intacto | Intacto | Eliminación/purga/duplicación prohibidas | **Regresión financiera: PASS (0 alteraciones)**. |

---

## 3. Seguridad de entorno y archivos locales
- `.gitignore` endurecido con `*.qa` (conservando `!.env.qa.example`): tanto `.env.qa` como `.env copy.qa` quedan **100% excluidos de Git**.
- `.env.local` intacto; `stash@{0}` (`preserve-continuity-handoffs`) intacto.

---

## 4. Candidato a release, migraciones de producción y rollback (NO ejecutar sin aprobación)
- **Candidato:** PR #16 (`integration/cloud-pilot-validation`).
- **Precondición obligatoria antes de merge a `main`:** completar `npm run qa:certify` en `tklsdqfuzbyyaxqezlab` con `status: "api-passed"` tras restablecer las contraseñas QA.
- **Migraciones para producción (en orden, SOLO tras aprobar release):**
  1. `supabase/drafts/20261129_gym_workout_sets_pilot.sql`
  2. `supabase/drafts/20261129_gym_workout_sets_qa_incremental.sql`
- **Procedimiento de rollback inmediato:**
  1. En Railway (`rpg-life-engine`), rollback al deployment estable **`2f23855d-4550-4a9d-99c0-71620bb6087e`** (`main @ f4ccc0e`).
  2. Activar variable `OAKHAVEN_SYNC_ENABLED=false` (kill-switch sin pérdida de datos locales).
  3. **No** ejecutar `DROP TABLE` en producción si existen registros reales en `gym_workout_sets` (la migración es 100% aditiva).
