-- ============================================================================
-- OAKHAVEN — FILET STUDIO: PROJECT LIFECYCLE & ALPHABET LIBRARY (QA INCREMENTAL)
-- Non-destructive migration extending public.knitting_projects with:
--   - client_id, version, deleted_at, purged_at, last_action
--   - Owner-scoped atomic RPC: public.apply_knitting_project (create, edit,
--     delete [soft-delete], restore, purge [explicit hard-purge preserving
--     immutable historical receipts and shared library patterns]).
-- Zero changes to COP, GP, XP, activity_logs, or Filet reading/progress engine.
-- ============================================================================

ALTER TABLE public.knitting_projects ADD COLUMN IF NOT EXISTS client_id TEXT;
ALTER TABLE public.knitting_projects ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.knitting_projects ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE public.knitting_projects ADD COLUMN IF NOT EXISTS purged_at TIMESTAMPTZ;
ALTER TABLE public.knitting_projects ADD COLUMN IF NOT EXISTS last_action TEXT;

UPDATE public.knitting_projects
SET client_id = id::text,
    version = GREATEST(1, COALESCE(version, 1)),
    updated_at = COALESCE(updated_at, created_at, now())
WHERE client_id IS NULL OR version IS NULL OR version < 1;

ALTER TABLE public.knitting_projects ALTER COLUMN client_id SET DEFAULT gen_random_uuid()::text;
ALTER TABLE public.knitting_projects ALTER COLUMN client_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS knitting_projects_user_client_unique
  ON public.knitting_projects (user_id, client_id);
CREATE INDEX IF NOT EXISTS idx_knitting_projects_active
  ON public.knitting_projects (user_id, updated_at DESC, id DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_knitting_projects_trash
  ON public.knitting_projects (user_id, deleted_at DESC, id DESC)
  WHERE deleted_at IS NOT NULL AND purged_at IS NULL;

ALTER TABLE public.knitting_projects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.knitting_projects FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.knitting_projects TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'knitting_projects' AND policyname = 'knitting_projects_select_own'
  ) THEN
    CREATE POLICY "knitting_projects_select_own"
      ON public.knitting_projects FOR SELECT
      USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.knitting_projects'::regclass AND tgname = 'trg_knitting_projects_guard'
  ) THEN
    CREATE TRIGGER trg_knitting_projects_guard
      BEFORE INSERT OR UPDATE ON public.knitting_projects
      FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.apply_knitting_project(
  p_owner UUID,
  p_client_id TEXT,
  p_expected INTEGER,
  p_action TEXT,
  p_fields JSONB
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := now();
  v_affected INTEGER := 0;
  v_status TEXT := COALESCE(NULLIF(trim(p_fields->>'status'), ''), 'in_progress');
BEGIN
  IF v_auth_uid IS NULL OR p_owner IS NULL OR v_auth_uid <> p_owner THEN
    RAISE EXCEPTION 'owner_isolation_violation' USING ERRCODE = '42501';
  END IF;

  IF v_status NOT IN ('in_progress', 'paused', 'completed', 'archived') THEN
    v_status := 'in_progress';
  END IF;

  IF p_expected IS NULL THEN
    INSERT INTO public.knitting_projects (
      user_id,
      client_id,
      name,
      technique,
      total_rows_target,
      completed_rows,
      yarn_details,
      status,
      linked_pattern_id,
      linked_pattern_version_id,
      linked_pattern_snapshot,
      version,
      deleted_at,
      purged_at,
      last_action,
      created_at,
      updated_at
    )
    VALUES (
      p_owner,
      p_client_id,
      COALESCE(NULLIF(trim(p_fields->>'name'), ''), 'Proyecto de Tejido'),
      COALESCE(NULLIF(trim(p_fields->>'technique'), ''), 'Crochet'),
      GREATEST(1, COALESCE((p_fields->>'total_rows_target')::integer, 50)),
      GREATEST(0, COALESCE((p_fields->>'completed_rows')::integer, 0)),
      COALESCE(p_fields->>'yarn_details', ''),
      v_status,
      NULLIF(trim(p_fields->>'linked_pattern_id'), ''),
      NULLIF(trim(p_fields->>'linked_pattern_version_id'), ''),
      CASE WHEN p_fields ? 'linked_pattern_snapshot' AND p_fields->'linked_pattern_snapshot' IS NOT NULL AND jsonb_typeof(p_fields->'linked_pattern_snapshot') <> 'null'
           THEN p_fields->'linked_pattern_snapshot' ELSE NULL END,
      1,
      NULLIF(p_fields->>'deleted_at', '')::timestamptz,
      NULL,
      COALESCE(NULLIF(p_action, ''), 'create'),
      v_now,
      v_now
    )
    ON CONFLICT (user_id, client_id) DO NOTHING;

    GET DIAGNOSTICS v_affected = ROW_COUNT;
    RETURN v_affected;
  END IF;

  IF p_action = 'purge' THEN
    -- Explicit hard-purge: only allowed on soft-deleted projects; preserves immutable historical receipts
    -- and never touches library patterns or GP/XP/COP.
    UPDATE public.knitting_projects
    SET
      purged_at = COALESCE(purged_at, v_now),
      deleted_at = COALESCE(deleted_at, v_now),
      version = version + 1,
      last_action = 'purge',
      updated_at = v_now
    WHERE user_id = p_owner
      AND client_id = p_client_id
      AND version = p_expected
      AND deleted_at IS NOT NULL;

    GET DIAGNOSTICS v_affected = ROW_COUNT;
    RETURN v_affected;
  END IF;

  UPDATE public.knitting_projects
  SET
    name = COALESCE(NULLIF(trim(p_fields->>'name'), ''), name),
    technique = COALESCE(NULLIF(trim(p_fields->>'technique'), ''), technique),
    total_rows_target = GREATEST(1, COALESCE((p_fields->>'total_rows_target')::integer, total_rows_target)),
    completed_rows = GREATEST(0, COALESCE((p_fields->>'completed_rows')::integer, completed_rows)),
    yarn_details = COALESCE(p_fields->>'yarn_details', yarn_details),
    status = v_status,
    deleted_at = CASE
      WHEN p_action = 'delete' THEN COALESCE(NULLIF(p_fields->>'deleted_at', '')::timestamptz, v_now)
      WHEN p_action = 'restore' THEN NULL
      ELSE deleted_at
    END,
    version = version + 1,
    last_action = COALESCE(NULLIF(p_action, ''), 'edit'),
    updated_at = v_now
  WHERE user_id = p_owner
    AND client_id = p_client_id
    AND version = p_expected
    AND purged_at IS NULL;

  GET DIAGNOSTICS v_affected = ROW_COUNT;
  RETURN v_affected;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_knitting_project(UUID, TEXT, INTEGER, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_knitting_project(UUID, TEXT, INTEGER, TEXT, JSONB)
  TO authenticated, service_role;
