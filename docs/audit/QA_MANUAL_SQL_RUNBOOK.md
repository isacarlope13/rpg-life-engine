# Runbook de Ejecución Manual — Staging QA (`tklsdqfuzbyyaxqezlab`)

> [!CAUTION]
> **PROYECTO EXCLUSIVO:** `tklsdqfuzbyyaxqezlab` (`oakhaven-filet-qa-tmp`).
> **PROHIBIDO** ejecutar este SQL en producción (`rauxyrqvebyupdbhfwdz`).

## 1. Estado real verificado del esquema en QA (2026-11-28, solo lectura)
Confirmado mediante consulta directa en `tklsdqfuzbyyaxqezlab`:
- `to_regclass('public.gym_workout_sets')` = **`null`** (la migración NO fue aplicada tras la cancelación automática del prompt MCP).
- `public_table_count` = **`24`**.

## 2. Verificación previa (ejecutar en Supabase SQL Editor de `tklsdqfuzbyyaxqezlab`)
```sql
SELECT current_database(),
       to_regclass('public.gym_workout_sets') AS gym_table_before,
       count(*) AS public_table_count
FROM information_schema.tables
WHERE table_schema = 'public';
```

## 3. SQL exacto a ejecutar (`supabase/drafts/20261129_gym_workout_sets_pilot.sql`)
Abrir **Supabase Dashboard → Proyecto `tklsdqfuzbyyaxqezlab` → SQL Editor → New query** y ejecutar en bloque transaccional:

```sql
BEGIN;

CREATE OR REPLACE FUNCTION public.fn_phase8_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TABLE IF NOT EXISTS public.gym_workout_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id text NOT NULL,
  session_id text,
  exercise_name text NOT NULL CHECK (char_length(trim(exercise_name)) > 0 AND char_length(exercise_name) <= 160),
  set_number integer NOT NULL DEFAULT 1 CHECK (set_number >= 1 AND set_number <= 100),
  reps integer NOT NULL DEFAULT 0 CHECK (reps >= 0 AND reps <= 1000),
  weight_kg numeric(6,2) NOT NULL DEFAULT 0 CHECK (weight_kg >= 0 AND weight_kg <= 1500),
  rpe numeric(3,1) NOT NULL DEFAULT 7 CHECK (rpe >= 1 AND rpe <= 10),
  completed boolean NOT NULL DEFAULT false,
  performed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gym_workout_sets_user_client_unique UNIQUE (user_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_gym_workout_sets_user_performed
  ON public.gym_workout_sets (user_id, performed_at DESC)
  WHERE deleted_at IS NULL;

ALTER TABLE public.gym_workout_sets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.gym_workout_sets FROM PUBLIC, anon;
REVOKE DELETE ON TABLE public.gym_workout_sets FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.gym_workout_sets TO authenticated;

DROP TRIGGER IF EXISTS trg_gym_workout_sets_updated_at ON public.gym_workout_sets;
CREATE TRIGGER trg_gym_workout_sets_updated_at
  BEFORE UPDATE ON public.gym_workout_sets
  FOR EACH ROW EXECUTE FUNCTION public.fn_phase8_set_updated_at();

DROP POLICY IF EXISTS "gym_workout_sets_select_own" ON public.gym_workout_sets;
CREATE POLICY "gym_workout_sets_select_own"
  ON public.gym_workout_sets FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "gym_workout_sets_insert_own" ON public.gym_workout_sets;
CREATE POLICY "gym_workout_sets_insert_own"
  ON public.gym_workout_sets FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "gym_workout_sets_update_own" ON public.gym_workout_sets;
CREATE POLICY "gym_workout_sets_update_own"
  ON public.gym_workout_sets FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "gym_workout_sets_delete_own" ON public.gym_workout_sets;

COMMIT;
```

## 4. Verificaciones posteriores (solo lectura)
```sql
-- 1) Tabla, RLS y conteo (esperado: rowsecurity = true)
SELECT tablename, rowsecurity FROM pg_tables
WHERE schemaname = 'public' AND tablename = 'gym_workout_sets';

-- 2) Políticas RLS (esperado: 3 políticas: select_own, insert_own, update_own; SIN delete)
SELECT policyname, cmd, qual, with_check FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'gym_workout_sets';

-- 3) Privilegios efectivos (esperado: authenticated solo SELECT/INSERT/UPDATE; anon = 0 filas)
SELECT grantee, privilege_type FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND table_name = 'gym_workout_sets'
  AND grantee IN ('anon', 'authenticated', 'PUBLIC')
ORDER BY grantee, privilege_type;
```

## 5. Procedimiento de rollback seguro en QA
> [!WARNING]
> **NO ejecutar rollback destructivo si existen registros que deban preservarse.** Comprobar primero `SELECT count(*) FROM public.gym_workout_sets;`.

```sql
-- Solo si count(*) = 0 o exclusivamente datos sintéticos descartables de QA:
BEGIN;
DROP TRIGGER IF EXISTS trg_gym_workout_sets_updated_at ON public.gym_workout_sets;
DROP TABLE IF EXISTS public.gym_workout_sets;
DROP FUNCTION IF EXISTS public.fn_phase8_set_updated_at();
COMMIT;
```

## 6. Creación de dos cuentas temporales QA (permisos mínimos, sin contraseñas en chat)
1. En **Supabase QA (`tklsdqfuzbyyaxqezlab`) → Authentication → Users → Add user → Create new user**:
   - **Cuenta A (principal QA):** `qa-owner-a@oakhaven.test` (auto-confirm email activado, contraseña aleatoria fuerte; rol estándar `authenticated`, sin permisos admin).
   - **Cuenta B (aislamiento):** `qa-owner-b@oakhaven.test` (auto-confirm email activado, contraseña aleatoria fuerte distinta).
2. Configura la app local contra staging en `.env.local` (git-ignored) apuntando únicamente a `https://tklsdqfuzbyyaxqezlab.supabase.co` y arranca `npm run dev -- -p 3100`.
3. Exporta las credenciales **solo en memoria** en PowerShell (jamás en el chat ni en git):
   ```powershell
   $env:QA_APP_URL = "http://127.0.0.1:3100"
   $env:QA_TEST_EMAIL = "qa-owner-a@oakhaven.test"
   $env:QA_TEST_PASSWORD = "<tu-password-qa-a>"
   $env:QA_TEST_EMAIL_B = "qa-owner-b@oakhaven.test"
   $env:QA_TEST_PASSWORD_B = "<tu-password-qa-b>"
   npm run qa:e2e
   ```
4. Al terminar la certificación E2E, elimina ambas cuentas temporales en `tklsdqfuzbyyaxqezlab`.
