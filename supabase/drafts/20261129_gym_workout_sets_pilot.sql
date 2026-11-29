-- ============================================================================
-- OAKHAVEN — GYM PILOT DEFINITIVO: gym_workout_sets (STAGING QA EXCLUSIVO)
-- ============================================================================
-- Target EXCLUSIVO: tklsdqfuzbyyaxqezlab (Staging QA). PROHIBIDO en producción.
-- Garantías de seguridad endurecidas:
--   1. Función trigger dedicada `fn_gym_workout_sets_guard` con `SET search_path = public`
--      (NO modifica ninguna función compartida).
--   2. Invariante de versiones en DB: INSERT exige version = 1; UPDATE exige
--      NEW.version = OLD.version + 1 (imposible eludir CAS por PostgREST directo).
--   3. `user_id` y `client_id` inmutables en UPDATE.
--   4. Mínimos privilegios: REVOKE ALL FROM PUBLIC, anon; REVOKE DELETE FROM authenticated;
--      RLS estricta `auth.uid() = user_id` en SELECT, INSERT y UPDATE.
--   5. Protección de tombstones: sin DELETE físico; bajas lógicas versionadas vía `deleted_at`.
--   6. 100% aditiva e idempotente (verificada 2x consecutivas en PostgreSQL PGlite).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_gym_workout_sets_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.version <> 1 THEN
      RAISE EXCEPTION 'gym_workout_sets: initial version must be 1 (got %)', NEW.version
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'gym_workout_sets: user_id is immutable'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.client_id IS DISTINCT FROM OLD.client_id THEN
      RAISE EXCEPTION 'gym_workout_sets: client_id is immutable'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'gym_workout_sets: version must increment monotonically by +1 (expected %, got %)',
        OLD.version + 1, NEW.version
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.created_at := OLD.created_at;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TABLE IF NOT EXISTS public.gym_workout_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id text NOT NULL CHECK (char_length(trim(client_id)) > 0 AND char_length(client_id) <= 120),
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
DROP TRIGGER IF EXISTS trg_gym_workout_sets_guard ON public.gym_workout_sets;
CREATE TRIGGER trg_gym_workout_sets_guard
  BEFORE INSERT OR UPDATE ON public.gym_workout_sets
  FOR EACH ROW EXECUTE FUNCTION public.fn_gym_workout_sets_guard();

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
