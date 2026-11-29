# Informe de Certificación Cloud — Piloto Gimnasio y Staging QA

Fecha: 2026-11-28. Target exclusivo QA: `tklsdqfuzbyyaxqezlab` (`oakhaven-filet-qa-tmp`, PostgreSQL 17.12, `ACTIVE_HEALTHY`).
**Producción (`rauxyrqvebyupdbhfwdz`) NO fue consultada ni modificada.**

## 1. Verificación previa de Staging QA (`tklsdqfuzbyyaxqezlab`)
- **Identificador verificado inequívocamente:** `id = tklsdqfuzbyyaxqezlab`, `name = oakhaven-filet-qa-tmp`, `region = us-east-1`, `status = ACTIVE_HEALTHY`.
- **Estado previo del esquema (consulta de solo lectura):** `to_regclass('public.gym_workout_sets') = null`, `public_table_count = 24`.
- **SQL revisado:** `supabase/drafts/20261129_gym_workout_sets_pilot.sql` (70 líneas, 100% aditiva e idempotente, cero operaciones destructivas, `REVOKE ALL FROM PUBLIC, anon`, `REVOKE DELETE FROM authenticated`, `GRANT SELECT, INSERT, UPDATE TO authenticated`, RLS `auth.uid() = user_id`).
- **Procedimiento de rollback en QA (si se necesitara antes de datos reales):**
  ```sql
  BEGIN;
  DROP TRIGGER IF EXISTS trg_gym_workout_sets_updated_at ON public.gym_workout_sets;
  DROP TABLE IF EXISTS public.gym_workout_sets;
  DROP FUNCTION IF EXISTS public.fn_phase8_set_updated_at();
  COMMIT;
  ```

## 2. Bloqueos reales de infraestructura documentados (sin omitir ni simular)
1. **Ejecución DDL en QA vía MCP:** tanto `supabase_mcp:apply_migration` como `supabase_mcp:execute_sql` con DDL fueron cancelados automáticamente (`status: cancelled` en 0.1 s) por el cliente de confirmación interactiva del entorno MCP. **No se ejecutó ningún bypass.**
   - **Acción requerida para desbloquear:** ejecutar manualmente el contenido íntegro de `supabase/drafts/20261129_gym_workout_sets_pilot.sql` en el SQL Editor del proyecto QA `tklsdqfuzbyyaxqezlab` y luego correr la consulta de verificación de solo lectura (tablas, columnas, índices, políticas RLS y privilegios).
2. **E2E remoto en Staging QA (Filet + Gimnasio):** bloqueado por ausencia de cuentas temporales QA en variables de entorno (`QA_APP_URL`, `QA_TEST_EMAIL`, `QA_TEST_PASSWORD` y segunda cuenta para aislamiento). **No se utilizó producción como sustituto ni se declaró certificación física de Windows, iPhone o Galaxy Tab mediante pruebas simuladas.**

## 3. Certificación local verificada (evidencia real ejecutada)
- **SQL / RLS / Idempotencia servidor en PostgreSQL real (PGlite):** `tests/sync-server-idempotency.test.ts` (**6/6 PASS**).
- **Integración local Piloto Gimnasio (15 escenarios, IndexedDB + PGlite RLS):** `tests/gym-sync-pilot.test.ts` (**11/11 tests PASS**).
- **Sync Core endurecido (IndexedDB, localStorage, memoria, Web Locks, jitter, cuota, migración v1, SHA-256 NIST):** `tests/sync-core.test.ts` (**71/71 PASS**).
- **Estado de certificación remota:** **PENDIENTE DE EJECUCIÓN DDL EN QA + CREDENCIALES TEMPORALES QA**. La extensión de persistencia cloud a los demás módulos permanece bloqueada hasta completar esta certificación.
