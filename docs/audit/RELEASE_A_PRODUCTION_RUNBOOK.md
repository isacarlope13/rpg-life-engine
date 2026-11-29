# OAKHAVEN — RELEASE A: PRODUCTION MIGRATION & DEPLOYMENT RUNBOOK

> **Estado:** Documento de preparación controlada. **NO ejecutar en producción sin autorización explícita del propietario.**
> **Rama candidata:** `integration/cloud-pilot-validation` (PR #16)
> **Producción actual:** `main @ f4ccc0e` — Railway deployment `2f23855d-4550-4a9d-99c0-71620bb6087e` (`SUCCESS`)
> **Supabase Producción:** `rauxyrqvebyupdbhfwdz` (lectura auditada; cero escrituras ejecutadas)
> **Supabase QA Certificada:** `tklsdqfuzbyyaxqezlab`

---

## 1. Inventario real de solo lectura en Producción (`rauxyrqvebyupdbhfwdz`)

Auditado en modo `SELECT` puro sobre `information_schema`, `pg_trigger` y `pg_proc` sin modificar ningún objeto:

1. **Tablas existentes (27 en `public`):**
   - `public.gym_workout_sets`: **ya existe**, **`row_count = 0`**, 15 columnas actuales (sin `last_action`), trigger heredado `trg_gym_workout_sets_updated_at` (sin `fn_gym_workout_sets_guard`), privilegios directos `INSERT / UPDATE / TRUNCATE / REFERENCES / TRIGGER` aún otorgados a `authenticated`, y **sin** RPC `apply_gym_workout_set`.
   - Tablas de Filet Crochet y proyectos (`filet_workspace_sync`, `filet_guided_progress`, `filet_guided_operation_receipts`, `filet_workspace_sync_receipts`, `filet_session_operation_aliases`, `work_projects`, `work_project_tasks`): **ya existen en producción**.
2. **RPCs de Filet Crochet y sesiones en producción (5/5 ya instaladas):**
   - `save_filet_workspace_v1`
   - `confirm_filet_row_atomic_v1`
   - `undo_filet_row_atomic_v1`
   - `enforce_filet_project_counter_v1`
   - `record_skill_session_atomic_v1`
   - **Conclusión:** Release A **NO requiere migraciones SQL adicionales para Filet Crochet**. Solo requiere endurecer `public.gym_workout_sets` en dos pasos ordenados e idempotentes.

---

## 2. Respaldo obligatorio antes de cualquier cambio (Dispositivos + DB)

Antes de ejecutar SQL en producción o hacer merge a `main`:

1. **Respaldo de dispositivos físicos (Exportador de solo lectura ya activo en `main @ f4ccc0e`):**
   - Iniciar sesión en producción desde cada dispositivo (**Windows**, **iPhone Safari/PWA**, **Galaxy Tab**).
   - Abrir el exportador de recuperación de solo lectura (`/recovery` o botón de respaldo) y descargar el paquete JSON completo por dispositivo.
   - Conservar los archivos fuera del navegador (nube personal o disco local).
   - **Nunca limpiar `localStorage` ni `IndexedDB`** durante el despliegue.
2. **Respaldo lógico de Supabase Producción:**
   - Verificar que el backup diario automático de Supabase en `rauxyrqvebyupdbhfwdz` está sano (o crear snapshot manual desde el panel de Supabase antes de ejecutar SQL).

---

## 3. Prechecks SQL en Producción (`rauxyrqvebyupdbhfwdz`)

Ejecutar en el **SQL Editor de Producción** (solo lectura) y confirmar los resultados esperados antes de aplicar cambios:

```sql
-- PRECHECK 1: Confirmar conteo actual de gym_workout_sets y ausencia de last_action
SELECT count(*) AS gym_rows FROM public.gym_workout_sets;

SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'gym_workout_sets'
ORDER BY ordinal_position;

-- PRECHECK 2: Confirmar que las 5 RPCs de Filet ya existen en producción
SELECT p.proname
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'save_filet_workspace_v1',
    'confirm_filet_row_atomic_v1',
    'undo_filet_row_atomic_v1',
    'enforce_filet_project_counter_v1',
    'record_skill_session_atomic_v1'
  )
ORDER BY p.proname;
```

**Esperado:** 5 filas en PRECHECK 2; `gym_workout_sets` existente sin `last_action`.

---

## 4. Orden exacto de migraciones SQL para Producción

Ejecutar **exactamente en este orden** en el SQL Editor de `rauxyrqvebyupdbhfwdz`:

### Paso 4.1 — Base endurecida de `gym_workout_sets`
Archivo: [`supabase/drafts/20261129_gym_workout_sets_pilot.sql`](../../supabase/drafts/20261129_gym_workout_sets_pilot.sql)
- Operación 100% aditiva e idempotente (`CREATE TABLE IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION`, `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER`).
- Instala `public.fn_gym_workout_sets_guard()` (control de versiones CAS, protección de tombstones, `updated_at` monótono) sin modificar `fn_phase8_set_updated_at()`.
- Habilita RLS y políticas estrictas `auth.uid() = user_id`.

### Paso 4.2 — Endurecimiento RPC + Papelera + Revocación de escrituras directas
Archivo: [`supabase/drafts/20261129_gym_workout_sets_qa_incremental.sql`](../../supabase/drafts/20261129_gym_workout_sets_qa_incremental.sql)
- Añade `last_action TEXT` (con `CHECK ('upsert', 'delete', 'restore')`) y el índice parcial `idx_gym_workout_sets_trash`.
- Revoca `INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER` a `authenticated` y `anon`, dejando **únicamente `SELECT`** directo en la tabla (protegido por RLS).
- Instala `public.apply_gym_workout_set(...)` (`SECURITY DEFINER`, `SET search_path = public`), que obliga a validar `auth.uid() = p_user_id`, aplica idempotencia por `p_operation_id`, protege tombstones y soporta `upsert` / `delete` / `restore`.

---

## 5. Postchecks SQL en Producción (`rauxyrqvebyupdbhfwdz`)

Ejecutar inmediatamente después del Paso 4.2:

```sql
-- POSTCHECK 1: Columna last_action e índice de papelera presentes
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'gym_workout_sets' AND column_name = 'last_action';

SELECT indexname FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'gym_workout_sets'
ORDER BY indexname;

-- POSTCHECK 2: Privilegios de authenticated deben ser SOLO SELECT
SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND table_name = 'gym_workout_sets'
  AND grantee IN ('anon', 'authenticated')
ORDER BY grantee, privilege_type;

-- POSTCHECK 3: RPC apply_gym_workout_set instalada y ejecutable por authenticated
SELECT p.proname, p.prosecdef, p.proconfig
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'apply_gym_workout_set';

-- POSTCHECK 4: Trigger fn_gym_workout_sets_guard activo
SELECT t.tgname, p.proname AS fn_name
FROM pg_trigger t
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE t.tgrelid = 'public.gym_workout_sets'::regclass AND NOT t.tgisinternal;
```

**Criterio de aprobación:**
- `authenticated` tiene **exclusivamente** `SELECT` (cero filas para `anon`, cero `INSERT`/`UPDATE`/`DELETE`).
- `apply_gym_workout_set` tiene `prosecdef = true` y `search_path=public`.
- `trg_gym_workout_sets_guard` apunta a `fn_gym_workout_sets_guard`.

---

## 6. Activación gradual, compatibilidad histórica y rollback

### 6.1 Compatibilidad de datos históricos
- **Patrones Filet históricos por filas (`ROW`):** preservados intactos; los nuevos patrones nacen en `COLUMN` + `BOTTOM_LEFT`.
- **Finanzas / Economía RPG (`COP`, `GP`, `XP`):** cero cambios en tablas, fórmulas o rutas financieras.
- **Módulos locales no migrados en Release A:** Proyectos, Biblioteca, Diario, Inventario, Calendario y demás dominios continúan operando en su almacenamiento existente sin alteración.

### 6.2 Activación gradual por entorno (`OAKHAVEN_SYNC_ENABLED`)
1. Desplegar el código de Release A con **`OAKHAVEN_SYNC_ENABLED=false`** (modo seguro: solo exportador y app estable).
2. Validar `/api/health` (`200`), `/login` (`200`), acceso autenticado y ausencia de errores en logs de Railway.
3. Activar **`OAKHAVEN_SYNC_ENABLED=true`** en Railway y verificar el flujo real de Gimnasio + Filet + Centro de Sincronización + Papelera.

### 6.3 Procedimiento de rollback (cero pérdida de datos)
- **Rollback instantáneo de sincronización (sin redeploy):** fijar `OAKHAVEN_SYNC_ENABLED=false` en Railway.
- **Rollback completo de aplicación:** redeploy / rollback en Railway al deployment verificado **`2f23855d-4550-4a9d-99c0-71620bb6087e`** (`main @ f4ccc0e`, exportador de solo lectura estable).
- **Rollback de base de datos:** **NUNCA ejecutar `DROP TABLE public.gym_workout_sets`** si ya existen registros reales. La migración es aditiva y segura de mantener en esquema aun si la app vuelve a `f4ccc0e`.

### 6.4 Riesgos residuales conocidos
- Si el propietario tiene cambios locales antiguos en `localStorage` antes de iniciar sesión en Release A, el respaldo JSON previo (Sección 2) garantiza recuperación completa sin pérdida.
- Si `OAKHAVEN_SYNC_ENABLED` se activa antes de ejecutar los Pasos 4.1 y 4.2, `POST /api/sync/gym-sets` fallará al invocar `apply_gym_workout_set`. **Regla estricta:** siempre SQL primero, código después, activación al final.

---

## 7. Checklist de despliegue en Producción

- [ ] Propietario descargó respaldo JSON de todos los dispositivos activos (Windows, iPhone, Galaxy Tab).
- [ ] Propietario autorizó explícitamente el merge de PR #16 (`integration/cloud-pilot-validation` → `main`).
- [ ] Prechecks SQL (Sección 3) ejecutados y verificados en `rauxyrqvebyupdbhfwdz`.
- [ ] Paso 4.1 (`20261129_gym_workout_sets_pilot.sql`) ejecutado sin errores.
- [ ] Paso 4.2 (`20261129_gym_workout_sets_qa_incremental.sql`) ejecutado sin errores.
- [ ] Postchecks SQL (Sección 5) verificados (`authenticated` = solo `SELECT`, RPC + trigger activos).
- [ ] Merge de PR #16 a `main` y deploy en Railway completado en estado `SUCCESS`.
- [ ] `/api/health` responde `200`, `/login` responde `200`, cero errores 5xx en logs de Railway.
- [ ] `OAKHAVEN_SYNC_ENABLED=true` activado y validado.

---

## 8. Checklist de pruebas en dispositivos físicos (Post-despliegue)

### Windows (Chrome / Edge)
- [ ] Iniciar sesión y verificar `/api/health` y estado en Centro de Sincronización.
- [ ] En **Gimnasio**: registrar una serie real, verificar badge `Guardado en la nube`, eliminarla y restaurarla desde la **Papelera**.
- [ ] En **Filet Crochet**: abrir el Compositor Visual, verificar orientación desde esquina inferior izquierda (`COLUMN` + `BOTTOM_LEFT`), crear versión inmutable + proyecto, confirmar 1 columna en Mesa de Tejido Guiada y deshacer.
- [ ] En **Exportaciones**: descargar PDF vectorial y verificar apertura correcta.
- [ ] Comprobar que **COP / GP / XP** y patrones históricos `ROW` permanecen intactos.

### iPhone (Safari + PWA instalada)
- [ ] Abrir la app (PWA o Safari) e iniciar sesión.
- [ ] Confirmar que la serie de Gimnasio creada en Windows aparece automáticamente sin recarga destructiva.
- [ ] Activar **Modo Avión**, registrar una serie de prueba en Gimnasio (debe marcar `Sin conexión` / pendiente en cola), desactivar Modo Avión y comprobar sincronización automática (`Guardado en la nube`).
- [ ] Abrir Mesa de Tejido Guiada y confirmar que el avance refleja el estado del servidor.

### Galaxy Tab (Chrome / PWA)
- [ ] Abrir sesión limpia y confirmar recuperación automática de Gimnasio (incluyendo paginación si hay >100 registros) y progreso guiado de Filet Crochet.
- [ ] Confirmar que el **Centro de Sincronización** muestra estados reales (en línea / sincronizado / pendientes) y que la **Papelera Global** permite restaurar sin purgar datos con dependencias.
