-- ============================================================================
-- OAKHAVEN RELEASE B — MIGRATE PHASE (EMC-02)
-- Idempotent backfill of client_id, version, and updated_at across all 7
-- pre-existing Release B tables, followed by non-destructive integrity checks.
-- Zero modifications to COP, GP, XP, profiles, player_treasury or activity_logs.
-- ============================================================================

UPDATE public.work_projects
SET client_id = id::text, version = GREATEST(1, COALESCE(version, 1)), updated_at = COALESCE(updated_at, created_at, now())
WHERE client_id IS NULL OR version IS NULL OR version < 1;

UPDATE public.work_project_tasks
SET client_id = id::text, version = GREATEST(1, COALESCE(version, 1)), updated_at = COALESCE(updated_at, created_at, now())
WHERE client_id IS NULL OR version IS NULL OR version < 1;

UPDATE public.reading_books
SET client_id = id::text, version = GREATEST(1, COALESCE(version, 1)), updated_at = COALESCE(updated_at, created_at, now())
WHERE client_id IS NULL OR version IS NULL OR version < 1;

UPDATE public.cinema_entries
SET client_id = id::text, version = GREATEST(1, COALESCE(version, 1)), updated_at = COALESCE(updated_at, created_at, now())
WHERE client_id IS NULL OR version IS NULL OR version < 1;

UPDATE public.wishlist_items
SET client_id = id::text, version = GREATEST(1, COALESCE(version, 1)), updated_at = COALESCE(updated_at, created_at, now())
WHERE client_id IS NULL OR version IS NULL OR version < 1;

UPDATE public.rubik_solves
SET client_id = id::text, version = GREATEST(1, COALESCE(version, 1)), updated_at = COALESCE(updated_at, created_at, now())
WHERE client_id IS NULL OR version IS NULL OR version < 1;

UPDATE public.building_resources
SET client_id = id::text, version = GREATEST(1, COALESCE(version, 1)), updated_at = COALESCE(updated_at, created_at, now())
WHERE client_id IS NULL OR version IS NULL OR version < 1;

DO $$
DECLARE
  v_bad INT;
BEGIN
  SELECT
    (SELECT count(*) FROM public.work_projects WHERE client_id IS NULL OR version < 1) +
    (SELECT count(*) FROM public.work_project_tasks WHERE client_id IS NULL OR version < 1) +
    (SELECT count(*) FROM public.reading_books WHERE client_id IS NULL OR version < 1) +
    (SELECT count(*) FROM public.cinema_entries WHERE client_id IS NULL OR version < 1) +
    (SELECT count(*) FROM public.wishlist_items WHERE client_id IS NULL OR version < 1) +
    (SELECT count(*) FROM public.rubik_solves WHERE client_id IS NULL OR version < 1) +
    (SELECT count(*) FROM public.building_resources WHERE client_id IS NULL OR version < 1)
  INTO v_bad;

  IF v_bad > 0 THEN
    RAISE EXCEPTION 'migrate_backfill_incomplete: % rows missing client_id or valid version', v_bad;
  END IF;
END $$;
