-- OakHaven Release B — Block 5: Rubik Solves & Learning Resources (incremental, non-destructive)
-- Target: QA (tklsdqfuzbyyaxqezlab). Preserves units (seconds), PB/Ao5/Ao12 metrics and historical dates.

-- 1. rubik_solves
ALTER TABLE public.rubik_solves ADD COLUMN IF NOT EXISTS client_id text;
ALTER TABLE public.rubik_solves ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
ALTER TABLE public.rubik_solves ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE public.rubik_solves ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.rubik_solves ADD COLUMN IF NOT EXISTS last_action text;

UPDATE public.rubik_solves SET client_id = id::text WHERE client_id IS NULL;
ALTER TABLE public.rubik_solves ALTER COLUMN client_id SET DEFAULT gen_random_uuid()::text;
ALTER TABLE public.rubik_solves ALTER COLUMN client_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS rubik_solves_user_client_unique ON public.rubik_solves (user_id, client_id);
CREATE INDEX IF NOT EXISTS idx_rubik_solves_active ON public.rubik_solves (user_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_rubik_solves_trash ON public.rubik_solves (user_id, deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL;

ALTER TABLE public.rubik_solves ENABLE ROW LEVEL SECURITY;
-- Expand phase: keep anon blocked; direct authenticated writes revoked in Contract (03_contract_revoke_direct_writes.sql)
REVOKE ALL ON TABLE public.rubik_solves FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.rubik_solves TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'rubik_solves' AND policyname = 'rubik_solves_select_own') THEN
    CREATE POLICY "rubik_solves_select_own" ON public.rubik_solves FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.rubik_solves'::regclass AND tgname = 'trg_rubik_solves_guard') THEN
    CREATE TRIGGER trg_rubik_solves_guard BEFORE INSERT OR UPDATE ON public.rubik_solves FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

-- 2. building_resources (learning resources & progress; never modifies sensitive financial resources)
ALTER TABLE public.building_resources ADD COLUMN IF NOT EXISTS client_id text;
ALTER TABLE public.building_resources ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
ALTER TABLE public.building_resources ADD COLUMN IF NOT EXISTS progress_percent integer NOT NULL DEFAULT 0;
ALTER TABLE public.building_resources ADD COLUMN IF NOT EXISTS last_action text;

UPDATE public.building_resources SET client_id = id::text WHERE client_id IS NULL;
ALTER TABLE public.building_resources ALTER COLUMN client_id SET DEFAULT gen_random_uuid()::text;
ALTER TABLE public.building_resources ALTER COLUMN client_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS building_resources_user_client_unique ON public.building_resources (user_id, client_id);
CREATE INDEX IF NOT EXISTS idx_building_resources_active ON public.building_resources (user_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_building_resources_trash ON public.building_resources (user_id, deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL;

ALTER TABLE public.building_resources ENABLE ROW LEVEL SECURITY;
-- Expand phase: keep anon blocked; direct authenticated writes revoked in Contract (03_contract_revoke_direct_writes.sql)
REVOKE ALL ON TABLE public.building_resources FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.building_resources TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'building_resources' AND policyname = 'building_resources_select_own') THEN
    CREATE POLICY "building_resources_select_own" ON public.building_resources FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.building_resources'::regclass AND tgname = 'trg_building_resources_guard') THEN
    CREATE TRIGGER trg_building_resources_guard BEFORE INSERT OR UPDATE ON public.building_resources FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

-- 3. RPC: apply_rubik_solve
CREATE OR REPLACE FUNCTION public.apply_rubik_solve(
  p_owner uuid, p_client_id text, p_expected integer, p_action text, p_fields jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  affected integer;
  v_type text := COALESCE(NULLIF(btrim(COALESCE(p_fields->>'cube_type', '')), ''), '3x3');
  v_model text := p_fields->>'cube_model';
  v_time numeric := GREATEST(0.01, COALESCE((p_fields->>'time_seconds')::numeric, 0.01));
  v_pen text := COALESCE(NULLIF(upper(p_fields->>'penalty'), ''), 'NONE');
  v_scr text := COALESCE(p_fields->>'scramble', '');
  v_pb boolean := COALESCE((p_fields->>'is_pb')::boolean, false);
  v_ao5 numeric := (p_fields->>'ao5_after')::numeric;
  v_ao12 numeric := (p_fields->>'ao12_after')::numeric;
  v_alg text := p_fields->>'algorithm_practiced';
  v_del timestamptz := (p_fields->>'deleted_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'rubik_solves: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_del IS NULL THEN
    INSERT INTO public.rubik_solves (
      user_id, client_id, cube_type, cube_model, time_seconds, penalty, scramble, is_pb, ao5_after, ao12_after, algorithm_practiced, deleted_at, version, last_action
    ) VALUES (
      p_owner, p_client_id, v_type, v_model, v_time, v_pen, v_scr, v_pb, v_ao5, v_ao12, v_alg, NULL, 1, 'create'
    ) ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN RETURN 0; END IF;

  IF p_action = 'edit' AND v_del IS NULL THEN
    UPDATE public.rubik_solves
    SET cube_type = v_type, cube_model = v_model, time_seconds = v_time, penalty = v_pen,
        scramble = v_scr, is_pb = v_pb, ao5_after = v_ao5, ao12_after = v_ao12,
        algorithm_practiced = v_alg, version = version + 1, last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND v_del IS NOT NULL THEN
    UPDATE public.rubik_solves SET deleted_at = v_del, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND v_del IS NULL THEN
    UPDATE public.rubik_solves SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL;
  ELSE RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_rubik_solve(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_rubik_solve(uuid, text, integer, text, jsonb) TO authenticated, service_role;

-- 4. RPC: apply_learning_resource
CREATE OR REPLACE FUNCTION public.apply_learning_resource(
  p_owner uuid, p_client_id text, p_expected integer, p_action text, p_fields jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  affected integer;
  v_bld text := COALESCE(NULLIF(p_fields->>'building_id', ''), 'biblioteca');
  v_cat text := COALESCE(NULLIF(p_fields->>'resource_category', ''), 'study');
  v_title text := NULLIF(btrim(COALESCE(p_fields->>'title', '')), '');
  v_desc text := COALESCE(p_fields->>'description', '');
  v_url text := p_fields->>'external_url';
  v_tags text[] := COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_fields->'tags', '[]'::jsonb))), '{}');
  v_prog integer := LEAST(100, GREATEST(0, COALESCE((p_fields->>'progress_percent')::integer, 0)));
  v_del timestamptz := (p_fields->>'deleted_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'building_resources: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_del IS NULL THEN
    INSERT INTO public.building_resources (
      user_id, client_id, building_id, resource_category, title, mime_type, size_bytes, external_url, metadata, description, original_filename, tags, processing_status, extraction_status, is_sensitive_financial, progress_percent, deleted_at, version, last_action
    ) VALUES (
      p_owner, p_client_id, v_bld, v_cat, COALESCE(v_title, 'Recurso'), 'text/plain', 1, v_url, '{}'::jsonb, v_desc, COALESCE(v_title, 'recurso.txt'), v_tags, 'ready', 'none', false, v_prog, NULL, 1, 'create'
    ) ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN RETURN 0; END IF;

  IF p_action = 'edit' AND v_del IS NULL THEN
    UPDATE public.building_resources
    SET title = COALESCE(v_title, title), description = v_desc, external_url = v_url,
        tags = v_tags, progress_percent = v_prog, version = version + 1, last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL AND is_sensitive_financial = false;
  ELSIF p_action = 'delete' AND v_del IS NOT NULL THEN
    UPDATE public.building_resources SET deleted_at = v_del, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL AND is_sensitive_financial = false;
  ELSIF p_action = 'restore' AND v_del IS NULL THEN
    UPDATE public.building_resources SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL AND is_sensitive_financial = false;
  ELSE RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_learning_resource(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_learning_resource(uuid, text, integer, text, jsonb) TO authenticated, service_role;
