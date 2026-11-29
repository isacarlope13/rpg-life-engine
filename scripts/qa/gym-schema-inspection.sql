-- Run read-only in the Dashboard for QA tklsdqfuzbyyaxqezlab.
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'gym_workout_sets'
ORDER BY ordinal_position;

SELECT policyname, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'gym_workout_sets';

SELECT t.tgname, t.tgenabled, pg_get_triggerdef(t.oid), pg_get_functiondef(t.tgfoid)
FROM pg_trigger t
WHERE t.tgrelid = to_regclass('public.gym_workout_sets') AND NOT t.tgisinternal;

SELECT pg_get_functiondef(to_regprocedure('public.apply_gym_workout_set(uuid,text,integer,text,jsonb)'));

SELECT role,
  has_table_privilege(role, 'public.gym_workout_sets', 'SELECT') AS can_read,
  has_table_privilege(role, 'public.gym_workout_sets', 'INSERT, UPDATE, DELETE, TRUNCATE') AS can_write,
  has_any_column_privilege(role, 'public.gym_workout_sets', 'INSERT, UPDATE') AS can_write_columns,
  has_function_privilege(role, to_regprocedure('public.apply_gym_workout_set(uuid,text,integer,text,jsonb)'), 'EXECUTE') AS can_call_rpc
FROM (VALUES ('anon'), ('authenticated'), ('service_role')) AS roles(role);

SELECT c.relrowsecurity
FROM pg_class c WHERE c.oid = to_regclass('public.gym_workout_sets');

SELECT indexname, indexdef
FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'gym_workout_sets';
