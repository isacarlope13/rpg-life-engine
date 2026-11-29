# SQL del piloto de Gimnasio en QA

1. Selecciona `tklsdqfuzbyyaxqezlab` en Supabase Dashboard → SQL Editor. Confirma el identificador en la URL del proyecto.
2. Ejecuta completo el [SQL de Gimnasio](../../supabase/drafts/20261129_gym_workout_sets_pilot.sql). Contiene su propia transacción. Aplica el SQL después de cualquier migración de Fase 8 en QA para que el piloto deje los permisos de escritura en el estado final.
3. Para Filet, verifica que QA ya tiene [progreso guiado](../../supabase/migrations/2026112501_filet_guided_progress_atomic.sql) y [workspace versionado](../../supabase/migrations/2026112502_filet_workspace_sync.sql), con sus dependencias de esquema. Si falta alguno, comprueba las dependencias y aplícalo en ese orden en QA.
4. Ejecuta esta consulta de verificación. Esperado para `authenticated` y `service_role`: lectura sí, escritura directa no, RPC sí. Para `anon`: las tres columnas falsas. La segunda consulta debe indicar RLS activo.

```sql
SELECT role,
  has_table_privilege(role, 'public.gym_workout_sets', 'SELECT') AS can_read,
  has_table_privilege(role, 'public.gym_workout_sets', 'INSERT, UPDATE, DELETE, TRUNCATE')
    OR has_any_column_privilege(role, 'public.gym_workout_sets', 'INSERT, UPDATE') AS can_write_directly,
  has_function_privilege(role, 'public.apply_gym_workout_set(uuid,text,integer,text,jsonb)', 'EXECUTE') AS can_call_rpc
FROM (VALUES ('anon'), ('authenticated'), ('service_role')) AS roles(role);

SELECT rowsecurity FROM pg_tables
WHERE schemaname = 'public' AND tablename = 'gym_workout_sets';
```

El CAS se realiza en la sentencia de actualización con versión esperada, propietario y estado de baja como predicados. El reintento inmediato se reconoce si aún coincide la acción confirmada y su versión. Tras nuevas mutaciones, un reintento obsoleto queda como conflicto para revisión.

Para pausar el piloto, fija `OAKHAVEN_SYNC_ENABLED=false` en la instancia afectada. Conserva la tabla y sus bajas. Una reversión de la aplicación a un cliente que escribe directamente requiere mantener la sincronización pausada hasta contar con un adaptador compatible. Continúa con el [arranque aislado y E2E](QA_ACCOUNT_SETUP.md).
