-- OakHaven Release B — Block 2: Journal/Notes, Calendar & Habits (incremental, non-destructive)
-- Target: QA (tklsdqfuzbyyaxqezlab). Reuses public.fn_release_b_version_guard().

-- 1. journal_notes (private by default, never sent to external AI)
CREATE TABLE IF NOT EXISTS public.journal_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id text NOT NULL CHECK (char_length(trim(client_id)) > 0 AND char_length(client_id) <= 120),
  title text NOT NULL CHECK (char_length(trim(title)) > 0 AND char_length(title) <= 200),
  content text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'general',
  tags text[] NOT NULL DEFAULT '{}',
  entry_date text NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD'),
  is_private boolean NOT NULL DEFAULT true,
  archived_at timestamptz,
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  last_action text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT journal_notes_user_client_unique UNIQUE (user_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_journal_notes_active
  ON public.journal_notes (user_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_journal_notes_trash
  ON public.journal_notes (user_id, deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL;

ALTER TABLE public.journal_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.journal_notes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.journal_notes TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'journal_notes' AND policyname = 'journal_notes_select_own') THEN
    CREATE POLICY "journal_notes_select_own" ON public.journal_notes FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.journal_notes'::regclass AND tgname = 'trg_journal_notes_guard') THEN
    CREATE TRIGGER trg_journal_notes_guard BEFORE INSERT OR UPDATE ON public.journal_notes FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

-- 2. calendar_events (America/Bogota default, all_day, recurrence_rule + recurrence_exceptions)
CREATE TABLE IF NOT EXISTS public.calendar_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id text NOT NULL CHECK (char_length(trim(client_id)) > 0 AND char_length(client_id) <= 120),
  title text NOT NULL CHECK (char_length(trim(title)) > 0 AND char_length(title) <= 200),
  description text NOT NULL DEFAULT '',
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  all_day boolean NOT NULL DEFAULT false,
  timezone text NOT NULL DEFAULT 'America/Bogota',
  recurrence_rule text,
  recurrence_exceptions jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'cancelled')),
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  last_action text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT calendar_events_user_client_unique UNIQUE (user_id, client_id),
  CONSTRAINT calendar_events_valid_range CHECK (end_at >= start_at)
);

CREATE INDEX IF NOT EXISTS idx_calendar_events_active
  ON public.calendar_events (user_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_calendar_events_trash
  ON public.calendar_events (user_id, deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL;

ALTER TABLE public.calendar_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.calendar_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.calendar_events TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'calendar_events' AND policyname = 'calendar_events_select_own') THEN
    CREATE POLICY "calendar_events_select_own" ON public.calendar_events FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.calendar_events'::regclass AND tgname = 'trg_calendar_events_guard') THEN
    CREATE TRIGGER trg_calendar_events_guard BEFORE INSERT OR UPDATE ON public.calendar_events FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

-- 3. habit_definitions
CREATE TABLE IF NOT EXISTS public.habit_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id text NOT NULL CHECK (char_length(trim(client_id)) > 0 AND char_length(client_id) <= 120),
  name text NOT NULL CHECK (char_length(trim(name)) > 0 AND char_length(name) <= 160),
  frequency text NOT NULL DEFAULT 'daily' CHECK (frequency IN ('daily', 'weekly', 'custom')),
  target_days_per_week integer NOT NULL DEFAULT 7 CHECK (target_days_per_week >= 1 AND target_days_per_week <= 7),
  timezone text NOT NULL DEFAULT 'America/Bogota',
  archived_at timestamptz,
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  last_action text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT habit_definitions_user_client_unique UNIQUE (user_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_habit_definitions_active
  ON public.habit_definitions (user_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_habit_definitions_trash
  ON public.habit_definitions (user_id, deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL;

ALTER TABLE public.habit_definitions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.habit_definitions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.habit_definitions TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'habit_definitions' AND policyname = 'habit_definitions_select_own') THEN
    CREATE POLICY "habit_definitions_select_own" ON public.habit_definitions FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.habit_definitions'::regclass AND tgname = 'trg_habit_definitions_guard') THEN
    CREATE TRIGGER trg_habit_definitions_guard BEFORE INSERT OR UPDATE ON public.habit_definitions FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

-- 4. habit_completions (idempotent per (user_id, habit_id, occurrence_date); zero GP/XP triggers)
CREATE TABLE IF NOT EXISTS public.habit_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  habit_id uuid NOT NULL REFERENCES public.habit_definitions(id) ON DELETE RESTRICT,
  habit_client_id text NOT NULL,
  client_id text NOT NULL CHECK (char_length(trim(client_id)) > 0 AND char_length(client_id) <= 120),
  occurrence_date text NOT NULL CHECK (occurrence_date ~ '^\d{4}-\d{2}-\d{2}$'),
  completed boolean NOT NULL DEFAULT true,
  notes text NOT NULL DEFAULT '',
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  last_action text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT habit_completions_user_client_unique UNIQUE (user_id, client_id),
  CONSTRAINT habit_completions_occurrence_unique UNIQUE (user_id, habit_id, occurrence_date)
);

CREATE INDEX IF NOT EXISTS idx_habit_completions_active
  ON public.habit_completions (user_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_habit_completions_trash
  ON public.habit_completions (user_id, deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL;

ALTER TABLE public.habit_completions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.habit_completions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.habit_completions TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'habit_completions' AND policyname = 'habit_completions_select_own') THEN
    CREATE POLICY "habit_completions_select_own" ON public.habit_completions FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.habit_completions'::regclass AND tgname = 'trg_habit_completions_guard') THEN
    CREATE TRIGGER trg_habit_completions_guard BEFORE INSERT OR UPDATE ON public.habit_completions FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

-- 5. RPC: apply_journal_note
CREATE OR REPLACE FUNCTION public.apply_journal_note(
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
  v_content text := COALESCE(p_fields->>'content', '');
  v_cat text := COALESCE(p_fields->>'category', 'general');
  v_tags text[] := COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_fields->'tags', '[]'::jsonb))), '{}');
  v_date text := COALESCE(NULLIF(p_fields->>'entry_date', ''), to_char(now() AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD'));
  v_priv boolean := COALESCE((p_fields->>'is_private')::boolean, true);
  v_arch timestamptz := (p_fields->>'archived_at')::timestamptz;
  v_del timestamptz := (p_fields->>'deleted_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'journal_notes: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_del IS NULL THEN
    INSERT INTO public.journal_notes (user_id, client_id, title, content, category, tags, entry_date, is_private, archived_at, deleted_at, last_action)
    VALUES (p_owner, p_client_id, COALESCE(v_title, 'Nota'), v_content, v_cat, v_tags, v_date, v_priv, v_arch, NULL, 'create')
    ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN RETURN 0; END IF;

  IF p_action = 'edit' AND v_del IS NULL THEN
    UPDATE public.journal_notes
    SET title = COALESCE(v_title, title), content = v_content, category = v_cat, tags = v_tags,
        entry_date = v_date, is_private = v_priv, archived_at = v_arch, version = version + 1, last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND v_del IS NOT NULL THEN
    UPDATE public.journal_notes SET deleted_at = v_del, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND v_del IS NULL THEN
    UPDATE public.journal_notes SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL;
  ELSE RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_journal_note(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_journal_note(uuid, text, integer, text, jsonb) TO authenticated, service_role;

-- 6. RPC: apply_calendar_event
CREATE OR REPLACE FUNCTION public.apply_calendar_event(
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
  v_desc text := COALESCE(p_fields->>'description', '');
  v_start timestamptz := COALESCE((p_fields->>'start_at')::timestamptz, now());
  v_end timestamptz := COALESCE((p_fields->>'end_at')::timestamptz, v_start);
  v_all_day boolean := COALESCE((p_fields->>'all_day')::boolean, false);
  v_tz text := COALESCE(NULLIF(p_fields->>'timezone', ''), 'America/Bogota');
  v_rrule text := p_fields->>'recurrence_rule';
  v_ex jsonb := COALESCE(p_fields->'recurrence_exceptions', '[]'::jsonb);
  v_status text := COALESCE(p_fields->>'status', 'confirmed');
  v_del timestamptz := (p_fields->>'deleted_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'calendar_events: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_del IS NULL THEN
    INSERT INTO public.calendar_events (user_id, client_id, title, description, start_at, end_at, all_day, timezone, recurrence_rule, recurrence_exceptions, status, deleted_at, last_action)
    VALUES (p_owner, p_client_id, COALESCE(v_title, 'Evento'), v_desc, v_start, v_end, v_all_day, v_tz, v_rrule, v_ex, v_status, NULL, 'create')
    ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN RETURN 0; END IF;

  IF p_action = 'edit' AND v_del IS NULL THEN
    UPDATE public.calendar_events
    SET title = COALESCE(v_title, title), description = v_desc, start_at = v_start, end_at = v_end,
        all_day = v_all_day, timezone = v_tz, recurrence_rule = v_rrule, recurrence_exceptions = v_ex,
        status = v_status, version = version + 1, last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND v_del IS NOT NULL THEN
    UPDATE public.calendar_events SET deleted_at = v_del, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND v_del IS NULL THEN
    UPDATE public.calendar_events SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL;
  ELSE RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_calendar_event(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_calendar_event(uuid, text, integer, text, jsonb) TO authenticated, service_role;

-- 7. RPC: apply_habit_definition
CREATE OR REPLACE FUNCTION public.apply_habit_definition(
  p_owner uuid, p_client_id text, p_expected integer, p_action text, p_fields jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  affected integer;
  v_active_logs integer;
  v_name text := NULLIF(btrim(COALESCE(p_fields->>'name', '')), '');
  v_freq text := COALESCE(p_fields->>'frequency', 'daily');
  v_target integer := LEAST(7, GREATEST(1, COALESCE((p_fields->>'target_days_per_week')::integer, 7)));
  v_tz text := COALESCE(NULLIF(p_fields->>'timezone', ''), 'America/Bogota');
  v_arch timestamptz := (p_fields->>'archived_at')::timestamptz;
  v_del timestamptz := (p_fields->>'deleted_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'habit_definitions: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_del IS NULL THEN
    INSERT INTO public.habit_definitions (user_id, client_id, name, frequency, target_days_per_week, timezone, archived_at, deleted_at, last_action)
    VALUES (p_owner, p_client_id, COALESCE(v_name, 'Hábito'), v_freq, v_target, v_tz, v_arch, NULL, 'create')
    ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN RETURN 0; END IF;

  IF p_action = 'edit' AND v_del IS NULL THEN
    UPDATE public.habit_definitions
    SET name = COALESCE(v_name, name), frequency = v_freq, target_days_per_week = v_target,
        timezone = v_tz, archived_at = v_arch, version = version + 1, last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND v_del IS NOT NULL THEN
    SELECT count(*) INTO v_active_logs
    FROM public.habit_completions c
    JOIN public.habit_definitions h ON h.id = c.habit_id
    WHERE h.user_id = p_owner AND h.client_id = p_client_id AND c.deleted_at IS NULL;
    IF v_active_logs > 0 THEN
      RAISE EXCEPTION 'habit_definitions: active completions dependency (% active)', v_active_logs USING ERRCODE = 'foreign_key_violation';
    END IF;
    UPDATE public.habit_definitions SET deleted_at = v_del, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND v_del IS NULL THEN
    UPDATE public.habit_definitions SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL;
  ELSE RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_habit_definition(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_habit_definition(uuid, text, integer, text, jsonb) TO authenticated, service_role;

-- 8. RPC: apply_habit_completion (idempotent per occurrence_date, prevents orphan logs)
CREATE OR REPLACE FUNCTION public.apply_habit_completion(
  p_owner uuid, p_client_id text, p_expected integer, p_action text, p_fields jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  affected integer;
  v_habit_id uuid;
  v_habit_cid text := NULLIF(btrim(COALESCE(p_fields->>'habit_client_id', COALESCE(p_fields->>'habitId', ''))), '');
  v_occ text := NULLIF(btrim(COALESCE(p_fields->>'occurrence_date', '')), '');
  v_done boolean := COALESCE((p_fields->>'completed')::boolean, true);
  v_notes text := COALESCE(p_fields->>'notes', '');
  v_del timestamptz := (p_fields->>'deleted_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'habit_completions: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_del IS NULL THEN
    SELECT id INTO v_habit_id FROM public.habit_definitions
    WHERE user_id = p_owner AND client_id = v_habit_cid AND deleted_at IS NULL;
    IF v_habit_id IS NULL THEN
      RAISE EXCEPTION 'habit_completions: parent habit not found or deleted (%)' , COALESCE(v_habit_cid, '') USING ERRCODE = 'foreign_key_violation';
    END IF;
    INSERT INTO public.habit_completions (user_id, habit_id, habit_client_id, client_id, occurrence_date, completed, notes, deleted_at, last_action)
    VALUES (p_owner, v_habit_id, v_habit_cid, p_client_id, v_occ, v_done, v_notes, NULL, 'create')
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN RETURN 0; END IF;

  IF p_action = 'edit' AND v_del IS NULL THEN
    UPDATE public.habit_completions
    SET completed = v_done, notes = v_notes, version = version + 1, last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND v_del IS NOT NULL THEN
    UPDATE public.habit_completions SET deleted_at = v_del, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND v_del IS NULL THEN
    UPDATE public.habit_completions SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL;
  ELSE RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_habit_completion(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_habit_completion(uuid, text, integer, text, jsonb) TO authenticated, service_role;
