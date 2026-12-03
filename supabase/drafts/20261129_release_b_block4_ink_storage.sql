-- ============================================================================
-- OAKHAVEN RELEASE B — BLOCK 4B: PRIVATE STORAGE BUCKET (ink-attachments)
-- Idempotent, non-destructive provisioning of the private Ink attachments
-- bucket and strict owner-scoped storage.objects RLS policies.
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'ink-attachments',
  'ink-attachments',
  false,
  10485760,
  ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 10485760,
  allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain'];

DROP POLICY IF EXISTS ink_attachments_select_own ON storage.objects;
CREATE POLICY ink_attachments_select_own
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'ink-attachments'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS ink_attachments_insert_own ON storage.objects;
CREATE POLICY ink_attachments_insert_own
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'ink-attachments'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS ink_attachments_delete_own ON storage.objects;
CREATE POLICY ink_attachments_delete_own
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'ink-attachments'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
