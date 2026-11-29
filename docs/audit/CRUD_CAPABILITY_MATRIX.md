# Matriz Universal de Capacidades CRUD — OakHaven

Auditoría real sobre `src/app/api/**`, `src/components/sanctuary/**` y `supabase/`.
Hallazgo principal: de 24 endpoints API existentes, solo `/api/cinema` y `/api/resources` exponen `PATCH` y `DELETE`; la mayoría de los demás módulos carecen de edición, archivado, baja lógica o restauración remota.

| Prioridad | Módulo / Entidad | Crear | Consultar | Editar | Archivar | Eliminar | Restaurar | Purga | Persistencia remota | RLS | Estado actual y cambios necesarios |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Piloto | Gimnasio (`gym_workout_sets`) | Sí | Sí | Sí | No (no aplica) | Sí (lógica `deleted_at`) | Sí (vía Lifecycle) | Propuesta | `/api/sync` (SQL pendiente en QA) | Sí (`auth.uid() = user_id`, sin DELETE físico) | Piloto implementado; falta aplicar SQL en QA y certificar E2E. |
| 1 | Proyectos (`work_projects`) y Tareas (`work_project_tasks`) | Local / `/api/sync` | Parcial | Incompleto | Incompleto | Solo local | No | No | Borrador Fase 8 (`20261119_phase8_data_continuity_sync.sql`) | Sí en borrador (con FK compuesta por `user_id`) | Conectar a Sync Core + EntityActionMenu + Trash Center; añadir `archived_at` y `purged_at`. |
| 2 | Biblioteca y Libros (`reading_books`) | Sí (`skill-session`) | Sí | Incompleto (sin botón editar completo) | No | No existe botón/API | No | No | Tabla `reading_books` existe | Sí | Añadir endpoint/adaptador CRUD + columnas `archived_at`, `deleted_at`, `version` aditivas. |
| 3 | Cine (`cinema_entries`) y Wishlist (`wishlist_items`) | Sí | Sí | Cine: Sí (`PATCH`) / Wishlist: No | No | Cine: físico (`DELETE`) / Wishlist: No | No | No | Tablas existen | Sí | Migrar DELETE físico de Cine a baja lógica `deleted_at`; añadir CRUD completo a Wishlist. |
| 4 | Filet Crochet (`knitting_projects`, `filet_workspace_sync`) | Sí | Sí | Sí | Parcial | Incompleto / local | No | No | Tablas existen | Sí | Integrar `EntityActionMenu` y baja lógica sin reconstruir el motor Filet ni perder `filet_guided_progress`. |
| 5 | Diario y Notas (`journaling`, `notes`) | Local | Local | Local | No | Solo local | No | No | Pendiente tabla cloud | N/A | Diseñar tabla aditiva con RLS + conectar a Sync Core tras piloto. |
| 6 | Calendario y Hábitos (`activity_logs`, `habit-log`) | Sí | Sí | Parcial | No | No | No | No | Parcial / local | Sí en `activity_logs` | Separar plantillas de hábitos (editables/archivables) del historial de recompensas (inmutable). |
| 7 | OakHaven Ink (`ink_notebooks` / páginas) | Local | Local | Local | No | Solo local | No | No | Pendiente tabla/storage | N/A | Diseñar persistencia cloud + versionado de páginas/trazos + papelera. |
| 8 | Rubik (`rubik_cubes`, `rubik_solves`) y Recursos (`building_resources`) | Sí | Sí | Recursos: `PATCH` / Rubik: parcial | No | Recursos: `DELETE` / Rubik: local | No | No | Tablas existen | Sí | Convertir `DELETE` de `building_resources` a baja lógica; añadir edición/archivado a `rubik_cubes`. |
| Protegido | Finanzas (`financial_transactions`, `fixed_costs`, `debt_bosses`) | Sí | Sí | **Prohibido** (inmutable) | No | **Prohibido** | No | **Prohibido** | Supabase | Sí | Inmutable por política de seguridad financiera; ajustes solo por asientos compensatorios. |
| Protegido | Recompensas (`player_treasury`, XP, GP) | Servidor | Sí | **Prohibido** | No | **Prohibido** | No | **Prohibido** | Supabase | Sí | Nunca alterado por Sync Core ni Entity Lifecycle. |
