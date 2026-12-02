-- ============================================================================
-- OAKHAVEN RELEASE B — EXPAND PHASE (EMC-01)
-- Atomic SECURITY DEFINER RPC for file-backed building_resources operations
-- (/api/resources POST/PATCH/DELETE) so no legacy route needs direct table
-- INSERT/UPDATE/DELETE grants on public.building_resources.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.apply_building_resource_file(
  p_user_id UUID,
  p_action TEXT,
  p_resource_id UUID,
  p_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := now();
  v_row public.building_resources%ROWTYPE;
BEGIN
  IF v_auth_uid IS NULL OR p_user_id IS NULL OR v_auth_uid <> p_user_id THEN
    RAISE EXCEPTION 'owner_isolation_violation: authenticated user mismatch'
      USING ERRCODE = '42501';
  END IF;

  IF p_resource_id IS NULL THEN
    RAISE EXCEPTION 'resource_id_required' USING ERRCODE = '22023';
  END IF;

  IF p_action = 'create' THEN
    -- Idempotent create by (id, user_id): if already exists for this owner, return committed row
    SELECT * INTO v_row
    FROM public.building_resources
    WHERE id = p_resource_id AND user_id = p_user_id;

    IF FOUND THEN
      RETURN to_jsonb(v_row);
    END IF;

    INSERT INTO public.building_resources (
      id,
      user_id,
      client_id,
      building_id,
      resource_category,
      resource_type,
      project_id,
      title,
      description,
      original_filename,
      storage_path,
      mime_type,
      size_bytes,
      external_url,
      tags,
      processing_status,
      extraction_status,
      extraction_error,
      extracted_text,
      content_hash,
      is_sensitive_financial,
      version,
      last_action,
      deleted_at,
      created_at,
      updated_at
    )
    VALUES (
      p_resource_id,
      p_user_id,
      COALESCE(NULLIF(trim(p_payload->>'client_id'), ''), p_resource_id::text),
      COALESCE(NULLIF(trim(p_payload->>'building_id'), ''), 'biblioteca'),
      COALESCE(NULLIF(trim(p_payload->>'resource_category'), ''), 'document'),
      COALESCE(NULLIF(trim(p_payload->>'resource_type'), ''), 'document'),
      NULLIF(trim(p_payload->>'project_id'), ''),
      COALESCE(NULLIF(trim(p_payload->>'title'), ''), 'Recurso'),
      COALESCE(p_payload->>'description', ''),
      COALESCE(p_payload->>'original_filename', ''),
      NULLIF(p_payload->>'storage_path', ''),
      COALESCE(NULLIF(trim(p_payload->>'mime_type'), ''), 'application/octet-stream'),
      GREATEST(1, COALESCE((p_payload->>'size_bytes')::bigint, 1)),
      NULLIF(p_payload->>'external_url', ''),
      CASE
        WHEN jsonb_typeof(p_payload->'tags') = 'array' THEN
          ARRAY(SELECT jsonb_array_elements_text(p_payload->'tags'))
        ELSE ARRAY[]::text[]
      END,
      COALESCE(NULLIF(trim(p_payload->>'processing_status'), ''), 'ready'),
      COALESCE(NULLIF(trim(p_payload->>'extraction_status'), ''), 'skipped'),
      NULLIF(p_payload->>'extraction_error', ''),
      NULLIF(p_payload->>'extracted_text', ''),
      NULLIF(p_payload->>'content_hash', ''),
      COALESCE((p_payload->>'is_sensitive_financial')::boolean, false),
      1,
      'create',
      NULL,
      v_now,
      v_now
    )
    RETURNING * INTO v_row;

    RETURN to_jsonb(v_row);

  ELSIF p_action = 'restore' THEN
    UPDATE public.building_resources
    SET
      deleted_at = NULL,
      version = COALESCE(version, 1) + 1,
      last_action = 'restore',
      updated_at = v_now
    WHERE id = p_resource_id AND user_id = p_user_id
    RETURNING * INTO v_row;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'resource_not_found' USING ERRCODE = 'P0002';
    END IF;

    RETURN to_jsonb(v_row);

  ELSIF p_action = 'delete' THEN
    UPDATE public.building_resources
    SET
      deleted_at = COALESCE(deleted_at, v_now),
      version = COALESCE(version, 1) + 1,
      last_action = 'delete',
      updated_at = v_now
    WHERE id = p_resource_id AND user_id = p_user_id
    RETURNING * INTO v_row;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'resource_not_found' USING ERRCODE = 'P0002';
    END IF;

    RETURN to_jsonb(v_row);

  ELSE
    RAISE EXCEPTION 'invalid_action: %', p_action USING ERRCODE = '22023';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_building_resource_file(UUID, TEXT, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_building_resource_file(UUID, TEXT, UUID, JSONB)
  TO authenticated, service_role;
