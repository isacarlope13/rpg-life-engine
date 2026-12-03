-- ============================================================================
-- OAKHAVEN RELEASE B — PHASE 3: CONTRACT (Strict SELECT-only + Strict CAS Guard)
-- ============================================================================
-- Execute ONLY AFTER Release B application code (with migrated legacy routes)
-- is deployed and verified healthy in production.
--
-- Effects:
--   1. Swaps triggers on the 5 legacy tables to strict fn_release_b_version_guard()
--   2. Revokes direct INSERT, UPDATE, DELETE, TRUNCATE on all 13 Release B tables
--      from authenticated and anon
--   3. Preserves SELECT for authenticated under strict owner RLS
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
      'CREATE OR REPLACE TRIGGER %I BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.fn_release_b_version_guard()',
      v_trig, v_tbl
    );
  END LOOP;
END;
$$;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON
  public.work_projects,
  public.work_project_tasks,
  public.reading_books,
  public.journal_notes,
  public.calendar_events,
  public.habit_definitions,
  public.habit_completions,
  public.cinema_entries,
  public.wishlist_items,
  public.ink_notebooks,
  public.ink_pages,
  public.rubik_solves,
  public.building_resources,
  public.knitting_projects
FROM authenticated, anon;

GRANT SELECT ON
  public.work_projects,
  public.work_project_tasks,
  public.reading_books,
  public.journal_notes,
  public.calendar_events,
  public.habit_definitions,
  public.habit_completions,
  public.cinema_entries,
  public.wishlist_items,
  public.ink_notebooks,
  public.ink_pages,
  public.rubik_solves,
  public.building_resources,
  public.knitting_projects
TO authenticated;
