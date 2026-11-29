-- OakHaven Gym pilot. Apply only to QA project tklsdqfuzbyyaxqezlab.
BEGIN;

CREATE OR REPLACE FUNCTION public.fn_gym_workout_sets_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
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
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'gym_workout_sets: id is immutable' USING ERRCODE = 'check_violation';
    END IF;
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

ALTER TABLE public.gym_workout_sets ADD COLUMN IF NOT EXISTS last_action text;

CREATE INDEX IF NOT EXISTS idx_gym_workout_sets_user_performed
  ON public.gym_workout_sets (user_id, performed_at DESC)
  WHERE deleted_at IS NULL;

ALTER TABLE public.gym_workout_sets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.gym_workout_sets FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.gym_workout_sets TO authenticated, service_role;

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
DROP POLICY IF EXISTS "gym_workout_sets_update_own" ON public.gym_workout_sets;
DROP POLICY IF EXISTS "gym_workout_sets_delete_own" ON public.gym_workout_sets;

CREATE OR REPLACE FUNCTION public.apply_gym_workout_set(
  p_owner uuid, p_client_id text, p_expected integer, p_action text, p_fields jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  fields public.gym_workout_sets;
  affected integer;
BEGIN
  IF p_owner IS NULL OR (
    auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role'
  ) THEN
    RAISE EXCEPTION 'gym_workout_sets: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  fields := jsonb_populate_record(NULL::public.gym_workout_sets, p_fields);

  IF p_expected IS NULL AND (
    (p_action = 'create' AND fields.deleted_at IS NULL) OR
    (p_action = 'delete' AND fields.deleted_at IS NOT NULL)
  ) THEN
    INSERT INTO public.gym_workout_sets (
      user_id, client_id, session_id, exercise_name, set_number, reps, weight_kg, rpe, completed, deleted_at, last_action
    ) VALUES (
      p_owner, p_client_id, fields.session_id, fields.exercise_name, fields.set_number,
      fields.reps, fields.weight_kg, fields.rpe, fields.completed, fields.deleted_at, p_action
    ) ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN
    RETURN 0;
  END IF;

  IF p_action = 'edit' AND fields.deleted_at IS NULL THEN
    UPDATE public.gym_workout_sets
    SET session_id = fields.session_id, exercise_name = fields.exercise_name,
        set_number = fields.set_number, reps = fields.reps, weight_kg = fields.weight_kg,
        rpe = fields.rpe, completed = fields.completed, version = version + 1, last_action = p_action
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected
      AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND fields.deleted_at IS NOT NULL THEN
    UPDATE public.gym_workout_sets
    SET deleted_at = fields.deleted_at, version = version + 1, last_action = p_action
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected
      AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND fields.deleted_at IS NULL THEN
    UPDATE public.gym_workout_sets
    SET deleted_at = NULL, version = version + 1, last_action = p_action
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected
      AND deleted_at IS NOT NULL;
  ELSE
    RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_gym_workout_set(uuid, text, integer, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_gym_workout_set(uuid, text, integer, text, jsonb)
  TO authenticated, service_role;

COMMIT;
