-- ============================================================================
-- OAKHAVEN RELEASE B — PHASE 1: EXPAND (Zero-Downtime Legacy-Compatible)
-- ============================================================================
-- Adds legacy-compatible atomic SECURITY DEFINER RPCs for the 5 existing
-- tables that still receive writes from /api/resources, /api/cinema,
-- /api/shortcuts/skill-session, onboarding-persistence, and auth workspace seed:
--   1. public.building_resources
--   2. public.cinema_entries
--   3. public.reading_books
--   4. public.wishlist_items
--   5. public.rubik_solves
--
-- Security invariants:
--   - Every RPC is SECURITY DEFINER with SET search_path = pg_catalog, public
--   - Every RPC enforces strict owner isolation: auth.uid() IS NOT NULL AND auth.uid() = p_user_id
--   - Zero service_role bypasses
--   - Zero changes to COP, GP, or XP rules
--   - Does NOT revoke authenticated INSERT/UPDATE/DELETE yet (deferred to 03_contract.sql)
-- ============================================================================

-- 0. Legacy-compatible version guard trigger (used during EXPAND and ROLLBACK on the 5 legacy tables)
CREATE OR REPLACE FUNCTION public.fn_release_b_legacy_compat_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.client_id IS NULL OR btrim(NEW.client_id) = '' THEN
      NEW.client_id := 'legacy-' || NEW.id::text;
    END IF;
    IF NEW.version IS NULL OR NEW.version < 1 THEN
      NEW.version := 1;
    END IF;
    IF NEW.last_action IS NULL THEN
      NEW.last_action := 'create';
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
    IF OLD.client_id IS NOT NULL AND NEW.client_id IS DISTINCT FROM OLD.client_id THEN
      RAISE EXCEPTION 'release_b: client_id is immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.version IS NULL OR NEW.version = OLD.version THEN
      NEW.version := COALESCE(OLD.version, 1) + 1;
    ELSIF NEW.version <> OLD.version + 1 THEN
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

-- Ensure safe defaults on the 5 legacy tables during EXPAND so Release A writes succeed
ALTER TABLE public.building_resources ALTER COLUMN client_id SET DEFAULT ('legacy-' || gen_random_uuid()::text);
ALTER TABLE public.building_resources ALTER COLUMN version SET DEFAULT 1;
ALTER TABLE public.cinema_entries ALTER COLUMN client_id SET DEFAULT ('legacy-' || gen_random_uuid()::text);
ALTER TABLE public.cinema_entries ALTER COLUMN version SET DEFAULT 1;
ALTER TABLE public.reading_books ALTER COLUMN client_id SET DEFAULT ('legacy-' || gen_random_uuid()::text);
ALTER TABLE public.reading_books ALTER COLUMN version SET DEFAULT 1;
ALTER TABLE public.wishlist_items ALTER COLUMN client_id SET DEFAULT ('legacy-' || gen_random_uuid()::text);
ALTER TABLE public.wishlist_items ALTER COLUMN version SET DEFAULT 1;
ALTER TABLE public.rubik_solves ALTER COLUMN client_id SET DEFAULT ('legacy-' || gen_random_uuid()::text);
ALTER TABLE public.rubik_solves ALTER COLUMN version SET DEFAULT 1;

-- 1. Atomic RPC: apply_building_resource_upload (for POST /api/resources)
CREATE OR REPLACE FUNCTION public.apply_building_resource_upload(
  p_user_id uuid,
  p_id uuid,
  p_building_id text,
  p_resource_category text,
  p_resource_type text,
  p_project_id uuid,
  p_title text,
  p_description text,
  p_original_filename text,
  p_storage_path text,
  p_mime_type text,
  p_size_bytes integer,
  p_external_url text,
  p_tags text[],
  p_processing_status text,
  p_extraction_status text,
  p_extraction_error text,
  p_extracted_text text,
  p_content_hash text,
  p_is_sensitive_financial boolean
)
RETURNS SETOF public.building_resources
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id uuid := COALESCE(p_id, gen_random_uuid());
  v_client_id text := 'res-' || v_id::text;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'owner_isolation_violation: building_resources upload denied'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Idempotency: if exact (user_id, id) already exists, return it without duplicate insert
  IF EXISTS (SELECT 1 FROM public.building_resources WHERE id = v_id AND user_id = p_user_id) THEN
    RETURN QUERY SELECT * FROM public.building_resources WHERE id = v_id AND user_id = p_user_id;
    RETURN;
  END IF;

  RETURN QUERY
  INSERT INTO public.building_resources (
    id, user_id, client_id, version, last_action,
    building_id, resource_category, resource_type, project_id,
    title, description, original_filename, storage_path, mime_type,
    size_bytes, external_url, tags, processing_status, extraction_status,
    extraction_error, extracted_text, content_hash, is_sensitive_financial,
    deleted_at, created_at, updated_at
  ) VALUES (
    v_id, p_user_id, v_client_id, 1, 'create',
    COALESCE(NULLIF(btrim(p_building_id), ''), 'biblioteca'),
    COALESCE(NULLIF(btrim(p_resource_category), ''), 'document'),
    COALESCE(NULLIF(btrim(p_resource_type), ''), 'document'),
    p_project_id,
    COALESCE(NULLIF(btrim(p_title), ''), 'Recurso'),
    COALESCE(p_description, ''),
    COALESCE(p_original_filename, ''),
    p_storage_path,
    COALESCE(NULLIF(btrim(p_mime_type), ''), 'application/octet-stream'),
    GREATEST(1, COALESCE(p_size_bytes, 1)),
    p_external_url,
    COALESCE(p_tags, ARRAY[]::text[]),
    COALESCE(NULLIF(btrim(p_processing_status), ''), 'ready'),
    COALESCE(NULLIF(btrim(p_extraction_status), ''), 'not_applicable'),
    p_extraction_error,
    p_extracted_text,
    p_content_hash,
    COALESCE(p_is_sensitive_financial, false),
    NULL, now(), now()
  )
  RETURNING *;
END;
$$;

-- 2. Atomic RPC: apply_building_resource_lifecycle (for PATCH restore & DELETE archive in /api/resources)
CREATE OR REPLACE FUNCTION public.apply_building_resource_lifecycle(
  p_user_id uuid,
  p_id uuid,
  p_action text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_affected integer;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'owner_isolation_violation: building_resources lifecycle denied'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_action = 'restore' THEN
    UPDATE public.building_resources
    SET deleted_at = NULL,
        version = version + 1,
        last_action = 'restore',
        updated_at = now()
    WHERE id = p_id AND user_id = p_user_id;
    GET DIAGNOSTICS v_affected = ROW_COUNT;
    RETURN v_affected > 0;
  ELSIF p_action = 'delete' THEN
    UPDATE public.building_resources
    SET deleted_at = COALESCE(deleted_at, now()),
        version = version + 1,
        last_action = 'delete',
        updated_at = now()
    WHERE id = p_id AND user_id = p_user_id;
    GET DIAGNOSTICS v_affected = ROW_COUNT;
    RETURN v_affected > 0;
  ELSE
    RAISE EXCEPTION 'invalid_action: expected restore or delete' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- 3. Atomic RPC: apply_cinema_entry_legacy (for POST/PATCH/DELETE /api/cinema)
CREATE OR REPLACE FUNCTION public.apply_cinema_entry_legacy(
  p_user_id uuid,
  p_action text,
  p_id uuid,
  p_fields jsonb
)
RETURNS SETOF public.cinema_entries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id uuid := COALESCE(p_id, gen_random_uuid());
  v_title text := COALESCE(NULLIF(btrim(p_fields->>'title'), ''), 'Título');
  v_kind text := CASE WHEN (p_fields->>'kind') IN ('movie','series','musical') THEN p_fields->>'kind' ELSE 'movie' END;
  v_status text := CASE WHEN (p_fields->>'status') IN ('watchlist','watching','watched','favorite') THEN p_fields->>'status' ELSE 'watchlist' END;
  v_rating integer := CASE WHEN p_fields ? 'rating' AND p_fields->>'rating' IS NOT NULL
    THEN GREATEST(1, LEAST(5, (p_fields->>'rating')::integer)) ELSE NULL END;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'owner_isolation_violation: cinema_entries denied'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_action = 'create' THEN
    RETURN QUERY
    INSERT INTO public.cinema_entries (
      id, user_id, client_id, version, last_action,
      title, kind, status, rating, season, episode, favorite_song_or_scene,
      notes, watched_at, is_favorite, deleted_at, created_at, updated_at
    ) VALUES (
      v_id, p_user_id, 'cine-' || v_id::text, 1, 'create',
      v_title, v_kind, v_status, v_rating,
      CASE WHEN v_kind = 'series' THEN COALESCE((p_fields->>'season')::integer, 1) ELSE NULL END,
      CASE WHEN v_kind = 'series' THEN COALESCE((p_fields->>'episode')::integer, 0) ELSE NULL END,
      NULLIF(p_fields->>'favorite_song_or_scene', ''),
      COALESCE(p_fields->>'notes', ''),
      CASE WHEN v_status IN ('watched','favorite') THEN COALESCE((p_fields->>'watched_at')::timestamptz, now()) ELSE NULL END,
      (v_status = 'favorite'),
      NULL, now(), now()
    )
    RETURNING *;
  ELSIF p_action = 'update' THEN
    RETURN QUERY
    UPDATE public.cinema_entries
    SET status = CASE WHEN p_fields ? 'status' AND (p_fields->>'status') IN ('watchlist','watching','watched','favorite')
                      THEN p_fields->>'status' ELSE status END,
        watched_at = CASE WHEN p_fields ? 'status' AND (p_fields->>'status') IN ('watched','favorite')
                          THEN COALESCE(watched_at, now()) ELSE watched_at END,
        is_favorite = CASE WHEN p_fields ? 'status' THEN (p_fields->>'status') = 'favorite' ELSE is_favorite END,
        season = CASE WHEN p_fields ? 'season' AND p_fields->>'season' IS NOT NULL THEN (p_fields->>'season')::integer ELSE season END,
        episode = CASE WHEN p_fields ? 'episode' AND p_fields->>'episode' IS NOT NULL THEN (p_fields->>'episode')::integer ELSE episode END,
        version = version + 1,
        last_action = 'update',
        updated_at = now()
    WHERE id = p_id AND user_id = p_user_id AND deleted_at IS NULL
    RETURNING *;
  ELSIF p_action = 'delete' THEN
    -- Soft-delete tombstone (never hard-deletes historical cinema records)
    RETURN QUERY
    UPDATE public.cinema_entries
    SET deleted_at = COALESCE(deleted_at, now()),
        version = version + 1,
        last_action = 'delete',
        updated_at = now()
    WHERE id = p_id AND user_id = p_user_id
    RETURNING *;
  ELSE
    RAISE EXCEPTION 'invalid_action: cinema_entries' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- 4. Atomic RPC: apply_reading_book_legacy (for /api/shortcuts/skill-session add_book & pages_read + auth seed)
CREATE OR REPLACE FUNCTION public.apply_reading_book_legacy(
  p_user_id uuid,
  p_action text,
  p_book_id uuid,
  p_fields jsonb
)
RETURNS SETOF public.reading_books
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id uuid := COALESCE(p_book_id, gen_random_uuid());
  v_total integer := GREATEST(1, COALESCE((p_fields->>'total_pages')::integer, 1));
  v_pages integer := GREATEST(0, LEAST(v_total, COALESCE((p_fields->>'pages_read')::integer, 0)));
  v_delta integer := GREATEST(1, COALESCE((p_fields->>'pages_delta')::integer, 1));
  v_status text := CASE WHEN (p_fields->>'status') IN ('wishlist','reading','finished','completed','archived')
                        THEN CASE WHEN (p_fields->>'status') = 'completed' THEN 'finished' ELSE p_fields->>'status' END
                        ELSE 'reading' END;
  v_target_id uuid;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'owner_isolation_violation: reading_books denied'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_action = 'seed_if_empty' THEN
    IF EXISTS (SELECT 1 FROM public.reading_books WHERE user_id = p_user_id AND deleted_at IS NULL) THEN
      RETURN QUERY SELECT * FROM public.reading_books WHERE user_id = p_user_id AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1;
      RETURN;
    END IF;
    RETURN QUERY
    INSERT INTO public.reading_books (
      id, user_id, client_id, version, last_action,
      title, author, total_pages, pages_read, category, status,
      deleted_at, created_at, updated_at
    ) VALUES (
      v_id, p_user_id, 'seed-book-' || v_id::text, 1, 'create',
      COALESCE(NULLIF(btrim(p_fields->>'title'), ''), 'Hábitos Atómicos'),
      COALESCE(NULLIF(btrim(p_fields->>'author'), ''), 'James Clear'),
      v_total, v_pages,
      COALESCE(NULLIF(btrim(p_fields->>'category'), ''), 'Productividad & Hábitos'),
      'reading',
      NULL, now(), now()
    )
    RETURNING *;
  ELSIF p_action = 'create' THEN
    RETURN QUERY
    INSERT INTO public.reading_books (
      id, user_id, client_id, version, last_action,
      title, author, total_pages, pages_read, category, status, specs_metadata,
      deleted_at, created_at, updated_at
    ) VALUES (
      v_id, p_user_id, 'book-' || v_id::text, 1, 'create',
      COALESCE(NULLIF(btrim(p_fields->>'title'), ''), 'Libro'),
      COALESCE(p_fields->>'author', ''),
      v_total, v_pages,
      COALESCE(NULLIF(btrim(p_fields->>'category'), ''), 'General'),
      v_status,
      CASE WHEN p_fields ? 'specs_metadata' THEN p_fields->'specs_metadata' ELSE NULL END,
      NULL, now(), now()
    )
    RETURNING *;
  ELSIF p_action = 'increment_pages' THEN
    IF p_book_id IS NOT NULL THEN
      SELECT id INTO v_target_id FROM public.reading_books
      WHERE id = p_book_id AND user_id = p_user_id AND deleted_at IS NULL LIMIT 1;
    END IF;
    IF v_target_id IS NULL THEN
      SELECT id INTO v_target_id FROM public.reading_books
      WHERE user_id = p_user_id AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1;
    END IF;
    IF v_target_id IS NULL THEN
      RETURN;
    END IF;
    RETURN QUERY
    UPDATE public.reading_books
    SET pages_read = LEAST(total_pages, pages_read + v_delta),
        status = CASE WHEN LEAST(total_pages, pages_read + v_delta) >= total_pages THEN 'finished' ELSE 'reading' END,
        version = version + 1,
        last_action = 'update',
        updated_at = now()
    WHERE id = v_target_id AND user_id = p_user_id
    RETURNING *;
  ELSE
    RAISE EXCEPTION 'invalid_action: reading_books' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- 5. Atomic RPC: apply_wishlist_legacy (for /api/shortcuts/skill-session redeem_wishlist, onboarding & auth seed)
CREATE OR REPLACE FUNCTION public.apply_wishlist_legacy(
  p_user_id uuid,
  p_action text,
  p_item_id uuid,
  p_fields jsonb
)
RETURNS SETOF public.wishlist_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id uuid := COALESCE(p_item_id, gen_random_uuid());
  v_name text := COALESCE(NULLIF(btrim(p_fields->>'name'), ''), 'Deseo');
  v_cost integer := GREATEST(1, COALESCE((p_fields->>'cost_gp')::integer, 1));
  v_prio integer := GREATEST(1, LEAST(5, COALESCE((p_fields->>'priority')::integer, 3)));
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'owner_isolation_violation: wishlist_items denied'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_action = 'redeem' THEN
    RETURN QUERY
    UPDATE public.wishlist_items
    SET is_redeemed = true,
        redeemed_at = COALESCE(redeemed_at, now()),
        version = version + 1,
        last_action = 'update',
        updated_at = now()
    WHERE id = p_item_id AND user_id = p_user_id AND deleted_at IS NULL
    RETURNING *;
  ELSIF p_action = 'insert_if_missing' THEN
    -- Idempotent by normalized name for onboarding / workspace seed
    IF EXISTS (
      SELECT 1 FROM public.wishlist_items
      WHERE user_id = p_user_id AND deleted_at IS NULL AND lower(btrim(name)) = lower(v_name)
    ) THEN
      RETURN QUERY
      SELECT * FROM public.wishlist_items
      WHERE user_id = p_user_id AND deleted_at IS NULL AND lower(btrim(name)) = lower(v_name)
      LIMIT 1;
      RETURN;
    END IF;
    RETURN QUERY
    INSERT INTO public.wishlist_items (
      id, user_id, client_id, version, last_action,
      name, cost_gp, priority, category, notes, is_redeemed, redeemed_at,
      deleted_at, created_at, updated_at
    ) VALUES (
      v_id, p_user_id, 'wish-' || v_id::text, 1, 'create',
      v_name, v_cost, v_prio,
      COALESCE(NULLIF(btrim(p_fields->>'category'), ''), 'general'),
      COALESCE(p_fields->>'notes', ''),
      false, NULL, NULL, now(), now()
    )
    RETURNING *;
  ELSE
    RAISE EXCEPTION 'invalid_action: wishlist_items' USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- 6. Atomic RPC: apply_rubik_solve_legacy (for /api/shortcuts/skill-session rubik solve)
CREATE OR REPLACE FUNCTION public.apply_rubik_solve_legacy(
  p_user_id uuid,
  p_fields jsonb
)
RETURNS SETOF public.rubik_solves
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_client_id text := COALESCE(NULLIF(btrim(p_fields->>'client_id'), ''), 'solve-' || v_id::text);
  v_pen text := upper(COALESCE(p_fields->>'penalty', 'NONE'));
  v_time numeric := GREATEST(0.01, COALESCE((p_fields->>'time_seconds')::numeric, 0.01));
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'owner_isolation_violation: rubik_solves denied'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_pen NOT IN ('NONE', '+2', 'DNF') THEN
    v_pen := 'NONE';
  END IF;

  -- Idempotency if client_id already exists
  IF EXISTS (SELECT 1 FROM public.rubik_solves WHERE user_id = p_user_id AND client_id = v_client_id) THEN
    RETURN QUERY SELECT * FROM public.rubik_solves WHERE user_id = p_user_id AND client_id = v_client_id;
    RETURN;
  END IF;

  RETURN QUERY
  INSERT INTO public.rubik_solves (
    id, user_id, client_id, version, last_action,
    cube_type, cube_model, time_seconds, penalty, scramble,
    is_pb, ao5_after, ao12_after, algorithm_practiced,
    deleted_at, created_at, updated_at
  ) VALUES (
    v_id, p_user_id, v_client_id, 1, 'create',
    COALESCE(NULLIF(btrim(p_fields->>'cube_type'), ''), '3x3'),
    NULLIF(p_fields->>'cube_model', ''),
    v_time, v_pen,
    COALESCE(p_fields->>'scramble', ''),
    COALESCE((p_fields->>'is_pb')::boolean, false),
    CASE WHEN p_fields ? 'ao5_after' AND p_fields->>'ao5_after' IS NOT NULL THEN (p_fields->>'ao5_after')::numeric ELSE NULL END,
    CASE WHEN p_fields ? 'ao12_after' AND p_fields->>'ao12_after' IS NOT NULL THEN (p_fields->>'ao12_after')::numeric ELSE NULL END,
    NULLIF(p_fields->>'algorithm_practiced', ''),
    NULL, now(), now()
  )
  RETURNING *;
END;
$$;

-- Grant EXECUTE to authenticated (and REVOKE from anon/public)
REVOKE ALL ON FUNCTION public.apply_building_resource_upload(uuid,uuid,text,text,text,uuid,text,text,text,text,text,integer,text,text[],text,text,text,text,text,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_building_resource_upload(uuid,uuid,text,text,text,uuid,text,text,text,text,text,integer,text,text[],text,text,text,text,text,boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.apply_building_resource_lifecycle(uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_building_resource_lifecycle(uuid,uuid,text) TO authenticated;

REVOKE ALL ON FUNCTION public.apply_cinema_entry_legacy(uuid,text,uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_cinema_entry_legacy(uuid,text,uuid,jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.apply_reading_book_legacy(uuid,text,uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_reading_book_legacy(uuid,text,uuid,jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.apply_wishlist_legacy(uuid,text,uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_wishlist_legacy(uuid,text,uuid,jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.apply_rubik_solve_legacy(uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_rubik_solve_legacy(uuid,jsonb) TO authenticated;
