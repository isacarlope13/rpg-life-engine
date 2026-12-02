-- ============================================================================
-- OAKHAVEN RELEASE B — CERTIFIED EMERGENCY ROLLBACK COMPATIBILITY (EMC-99)
-- Use ONLY if Railway must be reverted to Release A (b03ab9e) AFTER Contract
-- (03_contract_revoke_direct_writes.sql) was already applied.
--
-- NEVER runs DROP TABLE, DROP COLUMN, or destructive deletes.
-- Restores authenticated INSERT, UPDATE, DELETE on ONLY the 5 legacy tables
-- written directly by Release A routes, while keeping RLS strictly enforced
-- (user_id = auth.uid()).
-- ============================================================================

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.building_resources,
  public.reading_books,
  public.rubik_solves,
  public.wishlist_items,
  public.cinema_entries
TO authenticated;

-- Confirm RLS remains strictly enabled on all 5 legacy tables
DO $$
DECLARE
  v_rls_off INT;
BEGIN
  SELECT count(*) INTO v_rls_off
  FROM pg_class rel
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname IN ('building_resources','reading_books','rubik_solves','wishlist_items','cinema_entries')
    AND rel.relrowsecurity IS DISTINCT FROM true;

  IF v_rls_off > 0 THEN
    RAISE EXCEPTION 'rollback_safety_failed: RLS disabled on % legacy tables', v_rls_off;
  END IF;
END $$;
