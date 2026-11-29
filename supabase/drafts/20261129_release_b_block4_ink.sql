-- OakHaven Release B — Block 4: OakHaven Ink (Notebooks, Pages, S Pen Strokes, Attachments)
-- Target: QA (tklsdqfuzbyyaxqezlab). Zero auto-AI transcription; CAS protects strokes from overwrites.

CREATE TABLE IF NOT EXISTS public.ink_notebooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id text NOT NULL CHECK (char_length(trim(client_id)) > 0 AND char_length(client_id) <= 120),
  title text NOT NULL CHECK (char_length(trim(title)) > 0 AND char_length(title) <= 180),
  cover_color text NOT NULL DEFAULT '#3A2E2B',
  category text NOT NULL DEFAULT 'general',
  archived_at timestamptz,
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  last_action text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ink_notebooks_user_client_unique UNIQUE (user_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_ink_notebooks_active ON public.ink_notebooks (user_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_ink_notebooks_trash ON public.ink_notebooks (user_id, deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL;

ALTER TABLE public.ink_notebooks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ink_notebooks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ink_notebooks TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ink_notebooks' AND policyname = 'ink_notebooks_select_own') THEN
    CREATE POLICY "ink_notebooks_select_own" ON public.ink_notebooks FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.ink_notebooks'::regclass AND tgname = 'trg_ink_notebooks_guard') THEN
    CREATE TRIGGER trg_ink_notebooks_guard BEFORE INSERT OR UPDATE ON public.ink_notebooks FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.ink_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  notebook_id uuid NOT NULL REFERENCES public.ink_notebooks(id) ON DELETE RESTRICT,
  notebook_client_id text NOT NULL,
  client_id text NOT NULL CHECK (char_length(trim(client_id)) > 0 AND char_length(client_id) <= 120),
  page_number integer NOT NULL DEFAULT 1 CHECK (page_number >= 1),
  title text NOT NULL DEFAULT 'Página',
  strokes jsonb NOT NULL DEFAULT '[]'::jsonb,
  text_blocks jsonb NOT NULL DEFAULT '[]'::jsonb,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  last_action text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ink_pages_user_client_unique UNIQUE (user_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_ink_pages_active ON public.ink_pages (user_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_ink_pages_trash ON public.ink_pages (user_id, deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ink_pages_by_notebook ON public.ink_pages (user_id, notebook_id) WHERE deleted_at IS NULL;

ALTER TABLE public.ink_pages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ink_pages FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ink_pages TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ink_pages' AND policyname = 'ink_pages_select_own') THEN
    CREATE POLICY "ink_pages_select_own" ON public.ink_pages FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.ink_pages'::regclass AND tgname = 'trg_ink_pages_guard') THEN
    CREATE TRIGGER trg_ink_pages_guard BEFORE INSERT OR UPDATE ON public.ink_pages FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_ink_notebook(
  p_owner uuid, p_client_id text, p_expected integer, p_action text, p_fields jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  affected integer;
  v_active_pages integer;
  v_title text := NULLIF(btrim(COALESCE(p_fields->>'title', '')), '');
  v_color text := COALESCE(NULLIF(p_fields->>'cover_color', ''), '#3A2E2B');
  v_cat text := COALESCE(p_fields->>'category', 'general');
  v_arch timestamptz := (p_fields->>'archived_at')::timestamptz;
  v_del timestamptz := (p_fields->>'deleted_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'ink_notebooks: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_del IS NULL THEN
    INSERT INTO public.ink_notebooks (user_id, client_id, title, cover_color, category, archived_at, deleted_at, last_action)
    VALUES (p_owner, p_client_id, COALESCE(v_title, 'Cuaderno'), v_color, v_cat, v_arch, NULL, 'create')
    ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN RETURN 0; END IF;

  IF p_action = 'edit' AND v_del IS NULL THEN
    UPDATE public.ink_notebooks
    SET title = COALESCE(v_title, title), cover_color = v_color, category = v_cat,
        archived_at = v_arch, version = version + 1, last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND v_del IS NOT NULL THEN
    SELECT count(*) INTO v_active_pages
    FROM public.ink_pages pg
    JOIN public.ink_notebooks nb ON nb.id = pg.notebook_id
    WHERE nb.user_id = p_owner AND nb.client_id = p_client_id AND pg.deleted_at IS NULL;
    IF v_active_pages > 0 THEN
      RAISE EXCEPTION 'ink_notebooks: active pages dependency (% active)', v_active_pages USING ERRCODE = 'foreign_key_violation';
    END IF;
    UPDATE public.ink_notebooks SET deleted_at = v_del, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND v_del IS NULL THEN
    UPDATE public.ink_notebooks SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL;
  ELSE RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_ink_notebook(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_ink_notebook(uuid, text, integer, text, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.apply_ink_page(
  p_owner uuid, p_client_id text, p_expected integer, p_action text, p_fields jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  affected integer;
  v_nb_id uuid;
  v_nb_cid text := NULLIF(btrim(COALESCE(p_fields->>'notebook_client_id', COALESCE(p_fields->>'notebookId', ''))), '');
  v_pnum integer := GREATEST(1, COALESCE((p_fields->>'page_number')::integer, 1));
  v_title text := COALESCE(NULLIF(btrim(COALESCE(p_fields->>'title', '')), ''), 'Página');
  v_strokes jsonb := COALESCE(p_fields->'strokes', '[]'::jsonb);
  v_text jsonb := COALESCE(p_fields->'text_blocks', '[]'::jsonb);
  v_att jsonb := COALESCE(p_fields->'attachments', '[]'::jsonb);
  v_del timestamptz := (p_fields->>'deleted_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'ink_pages: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_del IS NULL THEN
    SELECT id INTO v_nb_id FROM public.ink_notebooks
    WHERE user_id = p_owner AND client_id = v_nb_cid AND deleted_at IS NULL;
    IF v_nb_id IS NULL THEN
      RAISE EXCEPTION 'ink_pages: parent notebook not found or deleted (%)' , COALESCE(v_nb_cid, '') USING ERRCODE = 'foreign_key_violation';
    END IF;
    INSERT INTO public.ink_pages (user_id, notebook_id, notebook_client_id, client_id, page_number, title, strokes, text_blocks, attachments, deleted_at, last_action)
    VALUES (p_owner, v_nb_id, v_nb_cid, p_client_id, v_pnum, v_title, v_strokes, v_text, v_att, NULL, 'create')
    ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN RETURN 0; END IF;

  IF p_action = 'edit' AND v_del IS NULL THEN
    UPDATE public.ink_pages
    SET page_number = v_pnum, title = v_title, strokes = v_strokes, text_blocks = v_text,
        attachments = v_att, version = version + 1, last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND v_del IS NOT NULL THEN
    UPDATE public.ink_pages SET deleted_at = v_del, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND v_del IS NULL THEN
    UPDATE public.ink_pages SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL;
  ELSE RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_ink_page(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_ink_page(uuid, text, integer, text, jsonb) TO authenticated, service_role;
