-- ============================================================================
-- OAKHAVEN — GYM PILOT: gym_workout_sets ÚNICAMENTE (PROPUESTA VERSIONADA, NO EJECUTADA)
-- ============================================================================
-- Subconjunto exacto de supabase/drafts/20261119_phase8_data_continuity_sync.sql
-- (helper de updated_at + tabla gym_workout_sets), sin work_* ni rubik_*, para minimizar
-- el alcance del piloto. 100% aditiva e idempotente. SIN DELETE físico.
-- Hallazgo: la tabla NO existe en staging QA (tklsdqfuzbyyaxqezlab) a 2026-11-28.
-- NO ejecutar en producción. Requiere aprobación humana explícita.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_phase8_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- 1. PILOTO P0: GYM — Series reales de entrenamiento multidispositivo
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
