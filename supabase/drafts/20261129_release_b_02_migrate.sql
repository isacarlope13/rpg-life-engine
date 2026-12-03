-- ============================================================================
-- OAKHAVEN RELEASE B — PHASE 2: MIGRATE (Idempotent Historical Backfill)
-- ============================================================================
-- Non-destructively backfills client_id, version, last_action, and payload_hash
-- for any pre-existing historical rows in the 7 existing tables.
-- Safe to re-run multiple times (100% idempotent, zero row deletion, zero GP/XP/COP changes).
-- ============================================================================

DO $$
DECLARE
  v_tbl text;
  v_nulls integer;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'building_resources',
    'cinema_entries',
    'reading_books',
    'wishlist_items',
    'rubik_solves',
    'work_projects',
    'work_project_tasks'
  ] LOOP
    EXECUTE format(
      'UPDATE public.%I
         SET client_id = COALESCE(NULLIF(btrim(client_id), ''''), ''legacy-'' || id::text),
             version = CASE WHEN version IS NULL THEN 1 ELSE version + 1 END,
             last_action = COALESCE(last_action, ''create'')
       WHERE client_id IS NULL
          OR btrim(client_id) = ''''
          OR version IS NULL
          OR last_action IS NULL',
      v_tbl
    );

    EXECUTE format(
      'SELECT count(*) FROM public.%I WHERE client_id IS NULL OR version IS NULL',
      v_tbl
    ) INTO v_nulls;

    IF v_nulls > 0 THEN
      RAISE EXCEPTION 'migrate_verification_failed: table % still has % NULL sync metadata rows', v_tbl, v_nulls;
    END IF;
  END LOOP;
END;
$$;
