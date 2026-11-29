-- QA tklsdqfuzbyyaxqezlab only. Existing Gym table and SELECT policy required.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'gym_workout_sets' AND c.relrowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND tablename = 'gym_workout_sets' AND policyname = 'gym_workout_sets_select_own'
      AND cmd = 'SELECT'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE t.tgrelid = 'public.gym_workout_sets'::regclass
      AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
      AND p.oid = to_regprocedure('public.fn_gym_workout_sets_guard()')
  ) THEN
    RAISE EXCEPTION 'Existing Gym table, owner SELECT policy and version trigger required';
  END IF;
END;
$$;

ALTER TABLE public.gym_workout_sets ADD COLUMN IF NOT EXISTS last_action text;

CREATE INDEX IF NOT EXISTS idx_gym_workout_sets_trash
  ON public.gym_workout_sets (user_id, deleted_at, id)
  WHERE deleted_at IS NOT NULL;

REVOKE ALL ON TABLE public.gym_workout_sets FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.gym_workout_sets TO authenticated, service_role;

DROP POLICY IF EXISTS gym_workout_sets_insert_own ON public.gym_workout_sets;
DROP POLICY IF EXISTS gym_workout_sets_update_own ON public.gym_workout_sets;
DROP POLICY IF EXISTS gym_workout_sets_delete_own ON public.gym_workout_sets;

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
