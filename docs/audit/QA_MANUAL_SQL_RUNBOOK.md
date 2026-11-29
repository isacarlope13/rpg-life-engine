# SQL incremental de Gimnasio en Supabase QA

1. Selecciona `tklsdqfuzbyyaxqezlab` en Supabase Dashboard → SQL Editor.
2. Ejecuta el [inventario de solo lectura](../../scripts/qa/gym-schema-inspection.sql). Compara las políticas, el trigger, los privilegios, la columna `last_action` y la RPC. Si ya coinciden con la configuración final y existe el índice de papelera, pasa a la prueba remota.
3. Si está instalado el esquema anterior, copia y pega el [SQL incremental completo](../../supabase/drafts/20261129_gym_workout_sets_qa_incremental.sql). Se ejecuta en una transacción. Conserva la tabla, los registros existentes y la política SELECT. Comprueba que exista su trigger antes de actualizar la función.
4. Repite el inventario. Se espera RLS habilitado, lectura y ejecución RPC para `authenticated` y `service_role`, y escritura directa revocada. `anon` carece de esos permisos. El SQL del [piloto completo](../../supabase/drafts/20261129_gym_workout_sets_pilot.sql) permanece como referencia para instalaciones nuevas.
5. Para Filet, confirma que existen las migraciones de [progreso guiado](../../supabase/migrations/2026112501_filet_guided_progress_atomic.sql) y [workspace](../../supabase/migrations/2026112502_filet_workspace_sync.sql). Continúa con [qa:certify](QA_ACCOUNT_SETUP.md).

El CAS verifica propietario, versión esperada y estado de baja en la actualización. El reintento inmediato coincide con la acción y versión registradas. Si la versión ya avanzó, el cliente recibe conflicto para revisión. Para pausar el piloto, fija `OAKHAVEN_SYNC_ENABLED=false` en la instancia afectada y conserva los datos.
