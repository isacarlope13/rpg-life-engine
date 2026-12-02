-- ============================================================================
-- OAKHAVEN RELEASE B — CONTRACT PHASE (EMC-03)
-- Execute ONLY AFTER PR #17 code (migrated legacy routes) is live on Railway!
-- Revokes direct INSERT, UPDATE, DELETE from `authenticated` across all 13
-- Release B tables so every mutation goes exclusively through owner-scoped
-- atomic SECURITY DEFINER RPCs.
-- ============================================================================

REVOKE ALL ON TABLE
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
  public.building_resources
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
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
  public.building_resources
TO authenticated;

GRANT ALL ON TABLE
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
  public.building_resources
TO service_role;

DO $$
DECLARE
  v_write_grants INT;
BEGIN
  SELECT count(*) INTO v_write_grants
  FROM information_schema.role_table_grants
  WHERE table_schema = 'public'
    AND grantee IN ('anon', 'authenticated')
    AND privilege_type <> 'SELECT'
    AND table_name IN (
      'work_projects','work_project_tasks','reading_books',
      'journal_notes','calendar_events','habit_definitions','habit_completions',
      'cinema_entries','wishlist_items','ink_notebooks','ink_pages',
      'rubik_solves','building_resources'
    );

  IF v_write_grants > 0 THEN
    RAISE EXCEPTION 'contract_verification_failed: % non-SELECT grants remain for anon/authenticated', v_write_grants;
  END IF;
END $$;
