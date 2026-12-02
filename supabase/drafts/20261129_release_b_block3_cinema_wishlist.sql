-- OakHaven Release B — Block 3: Cinema & Wishlist (incremental, non-destructive on existing tables)
-- Target: QA (tklsdqfuzbyyaxqezlab). Reuses public.fn_release_b_version_guard().

-- 1. cinema_entries (movies, series, musicals, ratings, comments, favorites, history)
ALTER TABLE public.cinema_entries ADD COLUMN IF NOT EXISTS client_id text;
ALTER TABLE public.cinema_entries ADD COLUMN IF NOT EXISTS is_favorite boolean NOT NULL DEFAULT false;
ALTER TABLE public.cinema_entries ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
ALTER TABLE public.cinema_entries ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE public.cinema_entries ADD COLUMN IF NOT EXISTS last_action text;

UPDATE public.cinema_entries SET client_id = id::text WHERE client_id IS NULL;
ALTER TABLE public.cinema_entries ALTER COLUMN client_id SET DEFAULT gen_random_uuid()::text;
ALTER TABLE public.cinema_entries ALTER COLUMN client_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS cinema_entries_user_client_unique ON public.cinema_entries (user_id, client_id);
CREATE INDEX IF NOT EXISTS idx_cinema_entries_active ON public.cinema_entries (user_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_cinema_entries_trash ON public.cinema_entries (user_id, deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL;

ALTER TABLE public.cinema_entries ENABLE ROW LEVEL SECURITY;
-- Expand phase: keep anon blocked; direct authenticated writes revoked in Contract (03_contract_revoke_direct_writes.sql)
REVOKE ALL ON TABLE public.cinema_entries FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.cinema_entries TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'cinema_entries' AND policyname = 'cinema_entries_select_own') THEN
    CREATE POLICY "cinema_entries_select_own" ON public.cinema_entries FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.cinema_entries'::regclass AND tgname = 'trg_cinema_entries_guard') THEN
    CREATE TRIGGER trg_cinema_entries_guard BEFORE INSERT OR UPDATE ON public.cinema_entries FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

-- 2. wishlist_items (preserves categories, priority, cost_gp, redemption state; zero GP mutations)
ALTER TABLE public.wishlist_items ADD COLUMN IF NOT EXISTS client_id text;
ALTER TABLE public.wishlist_items ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'general';
ALTER TABLE public.wishlist_items ADD COLUMN IF NOT EXISTS notes text NOT NULL DEFAULT '';
ALTER TABLE public.wishlist_items ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
ALTER TABLE public.wishlist_items ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE public.wishlist_items ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.wishlist_items ADD COLUMN IF NOT EXISTS last_action text;

UPDATE public.wishlist_items SET client_id = id::text WHERE client_id IS NULL;
ALTER TABLE public.wishlist_items ALTER COLUMN client_id SET DEFAULT gen_random_uuid()::text;
ALTER TABLE public.wishlist_items ALTER COLUMN client_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS wishlist_items_user_client_unique ON public.wishlist_items (user_id, client_id);
CREATE INDEX IF NOT EXISTS idx_wishlist_items_active ON public.wishlist_items (user_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_wishlist_items_trash ON public.wishlist_items (user_id, deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL;

ALTER TABLE public.wishlist_items ENABLE ROW LEVEL SECURITY;
-- Expand phase: keep anon blocked; direct authenticated writes revoked in Contract (03_contract_revoke_direct_writes.sql)
REVOKE ALL ON TABLE public.wishlist_items FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.wishlist_items TO authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'wishlist_items' AND policyname = 'wishlist_items_select_own') THEN
    CREATE POLICY "wishlist_items_select_own" ON public.wishlist_items FOR SELECT USING (auth.uid() = user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.wishlist_items'::regclass AND tgname = 'trg_wishlist_items_guard') THEN
    CREATE TRIGGER trg_wishlist_items_guard BEFORE INSERT OR UPDATE ON public.wishlist_items FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard();
  END IF;
END;
$$;

-- 3. RPC: apply_cinema_entry
CREATE OR REPLACE FUNCTION public.apply_cinema_entry(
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
  v_kind text := COALESCE(p_fields->>'kind', 'movie');
  v_status text := COALESCE(p_fields->>'status', 'watchlist');
  v_rating integer := (p_fields->>'rating')::integer;
  v_season integer := (p_fields->>'season')::integer;
  v_episode integer := (p_fields->>'episode')::integer;
  v_fav_scene text := p_fields->>'favorite_song_or_scene';
  v_notes text := COALESCE(p_fields->>'notes', '');
  v_watched timestamptz := (p_fields->>'watched_at')::timestamptz;
  v_fav boolean := COALESCE((p_fields->>'is_favorite')::boolean, false);
  v_del timestamptz := (p_fields->>'deleted_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'cinema_entries: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_del IS NULL THEN
    INSERT INTO public.cinema_entries (
      user_id, client_id, title, kind, status, rating, season, episode, favorite_song_or_scene, notes, watched_at, is_favorite, deleted_at, version, last_action
    ) VALUES (
      p_owner, p_client_id, COALESCE(v_title, 'Título'), v_kind, v_status, v_rating, v_season, v_episode, v_fav_scene, v_notes, v_watched, v_fav, NULL, 1, 'create'
    ) ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN RETURN 0; END IF;

  IF p_action = 'edit' AND v_del IS NULL THEN
    UPDATE public.cinema_entries
    SET title = COALESCE(v_title, title), kind = v_kind, status = v_status, rating = v_rating,
        season = v_season, episode = v_episode, favorite_song_or_scene = v_fav_scene,
        notes = v_notes, watched_at = v_watched, is_favorite = v_fav,
        version = version + 1, last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND v_del IS NOT NULL THEN
    UPDATE public.cinema_entries SET deleted_at = v_del, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND v_del IS NULL THEN
    UPDATE public.cinema_entries SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL;
  ELSE RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_cinema_entry(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_cinema_entry(uuid, text, integer, text, jsonb) TO authenticated, service_role;

-- 4. RPC: apply_wishlist_item
CREATE OR REPLACE FUNCTION public.apply_wishlist_item(
  p_owner uuid, p_client_id text, p_expected integer, p_action text, p_fields jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  affected integer;
  v_name text := NULLIF(btrim(COALESCE(p_fields->>'name', '')), '');
  v_cost bigint := GREATEST(0, COALESCE((p_fields->>'cost_gp')::bigint, 0));
  v_prio integer := LEAST(5, GREATEST(1, COALESCE((p_fields->>'priority')::integer, 3)));
  v_url text := p_fields->>'url';
  v_cat text := COALESCE(p_fields->>'category', 'general');
  v_notes text := COALESCE(p_fields->>'notes', '');
  v_redeemed boolean := COALESCE((p_fields->>'is_redeemed')::boolean, false);
  v_redeemed_at timestamptz := (p_fields->>'redeemed_at')::timestamptz;
  v_del timestamptz := (p_fields->>'deleted_at')::timestamptz;
BEGIN
  IF p_owner IS NULL OR (auth.uid() IS DISTINCT FROM p_owner AND current_setting('role') <> 'service_role') THEN
    RAISE EXCEPTION 'wishlist_items: owner mismatch' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_expected IS NULL AND p_action = 'create' AND v_del IS NULL THEN
    INSERT INTO public.wishlist_items (
      user_id, client_id, name, cost_gp, priority, url, category, notes, is_redeemed, redeemed_at, deleted_at, version, last_action
    ) VALUES (
      p_owner, p_client_id, COALESCE(v_name, 'Deseo'), v_cost, v_prio, v_url, v_cat, v_notes, v_redeemed, v_redeemed_at, NULL, 1, 'create'
    ) ON CONFLICT (user_id, client_id) DO NOTHING;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
  END IF;

  IF p_expected IS NULL OR p_expected < 1 OR p_expected >= 2147483647 THEN RETURN 0; END IF;

  IF p_action = 'edit' AND v_del IS NULL THEN
    UPDATE public.wishlist_items
    SET name = COALESCE(v_name, name), cost_gp = v_cost, priority = v_prio, url = v_url,
        category = v_cat, notes = v_notes, is_redeemed = v_redeemed, redeemed_at = v_redeemed_at,
        version = version + 1, last_action = 'edit'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'delete' AND v_del IS NOT NULL THEN
    UPDATE public.wishlist_items SET deleted_at = v_del, version = version + 1, last_action = 'delete'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NULL;
  ELSIF p_action = 'restore' AND v_del IS NULL THEN
    UPDATE public.wishlist_items SET deleted_at = NULL, version = version + 1, last_action = 'restore'
    WHERE user_id = p_owner AND client_id = p_client_id AND version = p_expected AND deleted_at IS NOT NULL;
  ELSE RETURN 0;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_wishlist_item(uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_wishlist_item(uuid, text, integer, text, jsonb) TO authenticated, service_role;
