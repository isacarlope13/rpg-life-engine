-- OakHaven Release B — Block 1: Projects, Tasks & Library (incremental, non-destructive)
-- Target: QA (tklsdqfuzbyyaxqezlab) first; compatible with existing production tables.

CREATE OR REPLACE FUNCTION public.fn_release_b_version_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.version <> 1 THEN
      RAISE EXCEPTION 'release_b: initial version must be 1 (got %)', NEW.version
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.created_at := COALESCE(NEW.created_at, now());
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'release_b: id is immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'release_b: user_id is immutable' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.client_id IS DISTINCT FROM OLD.client_id THEN
      RAISE EXCEPTION 'release_b: client_id is immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'release_b: version must increment monotonically by +1 (expected %, got %)',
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

-- 1. work_projects
CREATE TABLE IF NOT EXISTS public.work_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id text NOT NULL CHECK (char_length(trim(client_id)) > 0 AND char_length(client_id) <= 120),
  name text NOT NULL CHECK (char_length(trim(name)) > 0 AND char_length(name) <= 180),
  description text NOT NULL DEFAULT '',
  methodology text NOT NULL DEFAULT 'kanban',
  current_stage text NOT NULL DEFAULT 'En progreso',
  status text NOT NULL DEFAULT 'active',
  work_scope text NOT NULL DEFAULT 'professional',
  total_minutes_invested integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_projects_user_client_unique UNIQUE (user_id, client_id)
);

ALTER TABLE public.work_projects ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.work_projects ADD COLUMN IF NOT EXISTS due_date text;
ALTER TABLE public.work_projects ADD COLUMN IF NOT EXISTS progress_percent integer NOT NULL DEFAULT 0;
ALTER TABLE public.work_projects ADD COLUMN IF NOT EXISTS last_action text;

CREATE INDEX IF NOT EXISTS idx_work_projects_active
  ON public.work_projects (user_id, updated_at DESC, id DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_work_projects_trash
  ON public.work_projects (user_id, deleted_at DESC, id DESC)
  WHERE deleted_at IS NOT NULL;

ALTER TABLE public.work_projects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.work_projects FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.work_projects TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'work_projects' AND policyname = 'work_projects_select_own'
  ) THEN
    CREATE POLICY "work_projects_select_own"
      ON public.work_projects FOR SELECT
      USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.work_projects'::regclass AND tgname = 'trg_work_projects_guard'
  ) THEN
    CREATE TRIGGER trg_work_projects_guard
      BEFORE INSERT OR UPDATE ON public.work_projects
      FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

-- 2. work_project_tasks (FK prevents orphan tasks)
CREATE TABLE IF NOT EXISTS public.work_project_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.work_projects(id) ON DELETE RESTRICT,
  client_id text NOT NULL CHECK (char_length(trim(client_id)) > 0 AND char_length(client_id) <= 120),
  title text NOT NULL CHECK (char_length(trim(title)) > 0 AND char_length(title) <= 200),
  description text NOT NULL DEFAULT '',
  stage text NOT NULL DEFAULT 'todo',
  priority text NOT NULL DEFAULT 'medium',
  estimated_minutes integer,
  is_completed boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_project_tasks_user_client_unique UNIQUE (user_id, client_id)
);

ALTER TABLE public.work_project_tasks ADD COLUMN IF NOT EXISTS project_client_id text;
ALTER TABLE public.work_project_tasks ADD COLUMN IF NOT EXISTS due_date text;
ALTER TABLE public.work_project_tasks ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.work_project_tasks ADD COLUMN IF NOT EXISTS last_action text;

CREATE INDEX IF NOT EXISTS idx_work_project_tasks_active
  ON public.work_project_tasks (user_id, updated_at DESC, id DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_work_project_tasks_trash
  ON public.work_project_tasks (user_id, deleted_at DESC, id DESC)
  WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_work_project_tasks_by_project
  ON public.work_project_tasks (user_id, project_id)
  WHERE deleted_at IS NULL;

ALTER TABLE public.work_project_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.work_project_tasks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.work_project_tasks TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'work_project_tasks' AND policyname = 'work_project_tasks_select_own'
  ) THEN
    CREATE POLICY "work_project_tasks_select_own"
      ON public.work_project_tasks FOR SELECT
      USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.work_project_tasks'::regclass AND tgname = 'trg_work_project_tasks_guard'
  ) THEN
    CREATE TRIGGER trg_work_project_tasks_guard
      BEFORE INSERT OR UPDATE ON public.work_project_tasks
      FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

-- 3. reading_books (incremental hardening on existing table, preserves historical rows)
ALTER TABLE public.reading_books ADD COLUMN IF NOT EXISTS client_id text;
ALTER TABLE public.reading_books ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
ALTER TABLE public.reading_books ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE public.reading_books ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.reading_books ADD COLUMN IF NOT EXISTS last_action text;
ALTER TABLE public.reading_books ADD COLUMN IF NOT EXISTS reading_notes jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.reading_books ADD COLUMN IF NOT EXISTS quotes jsonb;
ALTER TABLE public.reading_books ADD COLUMN IF NOT EXISTS price_paid numeric;
ALTER TABLE public.reading_books ADD COLUMN IF NOT EXISTS purchase_date text;
ALTER TABLE public.reading_books ADD COLUMN IF NOT EXISTS store_or_source text;

UPDATE public.reading_books SET client_id = id::text WHERE client_id IS NULL;
ALTER TABLE public.reading_books ALTER COLUMN client_id SET DEFAULT gen_random_uuid()::text;
ALTER TABLE public.reading_books ALTER COLUMN client_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS reading_books_user_client_unique
  ON public.reading_books (user_id, client_id);
CREATE INDEX IF NOT EXISTS idx_reading_books_active
  ON public.reading_books (user_id, updated_at DESC, id DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reading_books_trash
  ON public.reading_books (user_id, deleted_at DESC, id DESC)
  WHERE deleted_at IS NOT NULL;

ALTER TABLE public.reading_books ENABLE ROW LEVEL SECURITY;
-- Expand phase: keep anon blocked; direct authenticated writes revoked in Contract (03_contract_revoke_direct_writes.sql)
REVOKE ALL ON TABLE public.reading_books FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.reading_books TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'reading_books' AND policyname = 'reading_books_select_own'
  ) THEN
    CREATE POLICY "reading_books_select_own"
      ON public.reading_books FOR SELECT
      USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.reading_books'::regclass AND tgname = 'trg_reading_books_guard'
  ) THEN
    CREATE TRIGGER trg_reading_books_guard
      BEFORE INSERT OR UPDATE ON public.reading_books
      FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

-- 4. Atomic RPC: apply_work_project
CREATE OR REPLACE FUNCTION public.apply_work_project(
  p_owner uuid, p_client_id text, p_expected integer, p_action text, p_fields jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  affected integer;
  v_active_tasks integer;
  v_name text := NULLIF(btrim(COALESCE(p_fields->>'name', '')), '');
  v_desc text := COALESCE(p_fields->>'description', '');
  v_meth text := COALESCE(p_fields->>'methodology', 'kanban');
  v_stage text := COALESCE(p_fields->>'current_stage', COALESCE(p_fields->>'currentStage', 'En progreso'));
  v_status text := COALESCE(p_fields->>'status', 'active');
  v_scope text := COALESCE(p_fields->>'work_scope', COALESCE(p_fields->>'workScope', 'professional'));
  v_due text := p_fields->>'due_date';
  v_progress integer := LEAST(100, GREATEST(0, COALESCE((p_fields->>'progress_percent')::integer, 0)));
  v_deleted timestamptz := (p_fields->>'deleted_at')::timestamptz;
  v_archived timestamptz := (p_fields->>'archived_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'work_projects: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_deleted IS NULL THEN
    INSERT INTO public.work_projects (
      user_id, client_id, name, description, methodology, current_stage, status, work_scope, due_date, progress_percent, archived_at, deleted_at, last_action
    ) VALUES (
      p_owner, p_client_id, COALESCE(v_name, 'Proyecto'), v_desc, v_meth, v_stage, v_status, v_scope, v_due, v_progress, v_archived, NULL, 'create'
    ) ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN
    RETURN 0;
  END IF;

  IF p_action = 'edit' AND v_deleted IS NULL THEN
    UPDATE public.work_projects
    SET name = COALESCE(v_name, name),
        description = v_desc,
        methodology = v_meth,
        current_stage = v_stage,
        status = v_status,
        work_scope = v_scope,
        due_date = v_due,
        progress_percent = v_progress,
        archived_at = CASE WHEN v_status = 'archived' THEN COALESCE(v_archived, archived_at, now()) ELSE NULL END,
        version = version + 1,
        last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND v_deleted IS NOT NULL THEN
    SELECT count(*) INTO v_active_tasks
    FROM public.work_project_tasks t
    JOIN public.work_projects p ON p.id = t.project_id
    WHERE p.user_id = p_owner AND p.client_id = p_client_id AND t.deleted_at IS NULL;
    IF v_active_tasks > 0 THEN
      RAISE EXCEPTION 'work_projects: active tasks dependency (% active)', v_active_tasks USING ERRCODE = 'foreign_key_violation';
    END IF;
    UPDATE public.work_projects
    SET deleted_at = v_deleted, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND v_deleted IS NULL THEN
    UPDATE public.work_projects
    SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL;
  ELSE
    RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_work_project(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_work_project(uuid, text, integer, text, jsonb) TO authenticated, service_role;

-- 5. Atomic RPC: apply_work_task (prevents orphan tasks)
CREATE OR REPLACE FUNCTION public.apply_work_task(
  p_owner uuid, p_client_id text, p_expected integer, p_action text, p_fields jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  affected integer;
  v_parent_id uuid;
  v_proj_client_id text := NULLIF(btrim(COALESCE(p_fields->>'project_client_id', COALESCE(p_fields->>'projectId', ''))), '');
  v_title text := NULLIF(btrim(COALESCE(p_fields->>'title', '')), '');
  v_desc text := COALESCE(p_fields->>'description', '');
  v_stage text := COALESCE(p_fields->>'stage', COALESCE(p_fields->>'status', 'todo'));
  v_priority text := COALESCE(p_fields->>'priority', 'medium');
  v_due text := p_fields->>'due_date';
  v_done boolean := COALESCE((p_fields->>'is_completed')::boolean, v_stage = 'done');
  v_deleted timestamptz := (p_fields->>'deleted_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'work_project_tasks: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_deleted IS NULL THEN
    SELECT id INTO v_parent_id
    FROM public.work_projects
    WHERE user_id = p_owner AND client_id = v_proj_client_id AND deleted_at IS NULL;
    IF v_parent_id IS NULL THEN
      RAISE EXCEPTION 'work_project_tasks: parent project not found or deleted (%)' , COALESCE(v_proj_client_id, '') USING ERRCODE = 'foreign_key_violation';
    END IF;
    INSERT INTO public.work_project_tasks (
      user_id, project_id, project_client_id, client_id, title, description, stage, priority, due_date, is_completed, deleted_at, last_action
    ) VALUES (
      p_owner, v_parent_id, v_proj_client_id, p_client_id, COALESCE(v_title, 'Tarea'), v_desc, v_stage, v_priority, v_due, v_done, NULL, 'create'
    ) ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN
    RETURN 0;
  END IF;

  IF p_action = 'edit' AND v_deleted IS NULL THEN
    UPDATE public.work_project_tasks
    SET title = COALESCE(v_title, title),
        description = v_desc,
        stage = v_stage,
        priority = v_priority,
        due_date = v_due,
        is_completed = v_done,
        version = version + 1,
        last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND v_deleted IS NOT NULL THEN
    UPDATE public.work_project_tasks
    SET deleted_at = v_deleted, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND v_deleted IS NULL THEN
    SELECT p.id INTO v_parent_id
    FROM public.work_project_tasks t
    JOIN public.work_projects p ON p.id = t.project_id
    WHERE t.user_id = p_owner AND t.client_id = p_client_id AND p.deleted_at IS NULL;
    IF v_parent_id IS NULL THEN
      RAISE EXCEPTION 'work_project_tasks: cannot restore task while parent project is deleted' USING ERRCODE = 'foreign_key_violation';
    END IF;
    UPDATE public.work_project_tasks
    SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL;
  ELSE
    RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_work_task(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_work_task(uuid, text, integer, text, jsonb) TO authenticated, service_role;

-- 6. Atomic RPC: apply_reading_book
CREATE OR REPLACE FUNCTION public.apply_reading_book(
  p_owner uuid, p_client_id text, p_expected integer, p_action text, p_fields jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  affected integer;
  v_title text := NULLIF(btrim(COALESCE(p_fields->>'title', '')), '');
  v_author text := COALESCE(p_fields->>'author', '');
  v_total integer := GREATEST(1, COALESCE((p_fields->>'total_pages')::integer, COALESCE((p_fields->>'totalPages')::integer, 100)));
  v_read integer := LEAST(GREATEST(v_total, 50000), GREATEST(0, COALESCE((p_fields->>'pages_read')::integer, COALESCE((p_fields->>'pagesRead')::integer, 0))));
  v_cat text := COALESCE(p_fields->>'category', 'General');
  v_status text := COALESCE(p_fields->>'status', 'reading');
  v_notes jsonb := COALESCE(p_fields->'reading_notes', COALESCE(p_fields->'readingNotes', '[]'::jsonb));
  v_deleted timestamptz := (p_fields->>'deleted_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'reading_books: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_deleted IS NULL THEN
    INSERT INTO public.reading_books (
      user_id, client_id, title, author, total_pages, pages_read, category, status, reading_notes, archived_at, deleted_at, version, last_action
    ) VALUES (
      p_owner, p_client_id, COALESCE(v_title, 'Libro'), v_author, v_total, v_read, v_cat, v_status, v_notes,
      CASE WHEN v_status = 'archived' THEN now() ELSE NULL END, NULL, 1, 'create'
    ) ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN
    RETURN 0;
  END IF;

  IF p_action = 'edit' AND v_deleted IS NULL THEN
    UPDATE public.reading_books
    SET title = COALESCE(v_title, title),
        author = v_author,
        total_pages = v_total,
        pages_read = v_read,
        category = v_cat,
        status = v_status,
        reading_notes = v_notes,
        archived_at = CASE WHEN v_status = 'archived' THEN COALESCE(archived_at, now()) ELSE NULL END,
        version = version + 1,
        last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND v_deleted IS NOT NULL THEN
    UPDATE public.reading_books
    SET deleted_at = v_deleted, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND v_deleted IS NULL THEN
    UPDATE public.reading_books
    SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL;
  ELSE
    RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_reading_book(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_reading_book(uuid, text, integer, text, jsonb) TO authenticated, service_role;
