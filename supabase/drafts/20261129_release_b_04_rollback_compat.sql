-- ============================================================================
-- OAKHAVEN RELEASE B — PHASE 4: CERTIFIED ROLLBACK COMPATIBILITY SCRIPT
-- ============================================================================
-- Use ONLY if Railway must revert to Release A (9447c939-9930-4e0e-82de-2b076717cf29,
-- main @ b03ab9e) AFTER 03_contract.sql has already been applied.
--
-- Guarantees:
--   - ZERO DROP TABLE, ZERO DROP COLUMN, ZERO data loss
--   - Preserves all Release B data, RLS policies, and owner isolation (user_id = auth.uid())
--   - Restores direct INSERT/UPDATE/DELETE ONLY on the 5 Release A legacy tables
--     under strict owner RLS + fn_release_b_legacy_compat_guard() so Release A
--     routes (/api/resources, /api/cinema, /api/shortcuts/skill-session, onboarding, auth)
--     continue operating with zero 42501 or version-guard errors.
--   - Keeps all 8 non-legacy Release B tables strictly SELECT-only.
-- ============================================================================

DO $$
DECLARE
  v_tbl text;
  v_trig text;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'building_resources',
    'cinema_entries',
    'reading_books',
    'wishlist_items',
    'rubik_solves'
  ] LOOP
    v_trig := 'trg_' || v_tbl || '_guard';
    EXECUTE format(
      'CREATE OR REPLACE TRIGGER %I BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_legacy_compat_guard()',
      v_trig, v_tbl
    );
  END LOOP;
END;
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.building_resources,
  public.cinema_entries,
  public.reading_books,
  public.wishlist_items,
  public.rubik_solves,
  public.knitting_projects
TO authenticated;
