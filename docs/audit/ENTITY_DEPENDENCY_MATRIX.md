# Matriz de Dependencias entre Entidades — OakHaven

Regla: **prohibidas las eliminaciones en cascada indiscriminadas** y **prohibido alterar balances COP, GP, XP o recompensas históricas** al archivar, eliminar o purgar una entidad.

| Entidad padre | Entidades / datos dependientes | Política al enviar a papelera (`DELETE`) | Política al eliminar definitivamente (`PURGE`) | Impacto en XP / GP / COP |
|---|---|---|---|---|
| `work_projects` | `work_project_tasks` (FK compuesta `(user_id, project_id)`) | Proyecto pasa a `DELETED`; tareas conservan referencia intacta para permitir `RESTORE`. | **Bloqueado (`HAS_DEPENDENCIES`)** mientras existan tareas activas no archivadas/eliminadas. | Ninguno (0 cambios) |
| `reading_books` | `activity_logs` (sesiones históricas de lectura) | Libro pasa a `DELETED`; `activity_logs` conserva historial inmutable. | Permitido tras confirmación; `activity_logs` históricos permanecen intactos. | Ninguno |
| `knitting_projects` / Filet | `filet_guided_progress`, `filet_workspace_sync`, archivos SVG/PDF exportados | Proyecto pasa a `DELETED`; progreso guiado se conserva para `RESTORE`. | Bloqueado si hay sesión guiada activa; al purgar limpia puntero de progreso asociado sin tocar recompensas. | Ninguno |
| `rubik_cubes` | `rubik_solves` (tiempos históricos por `cube_id`) | Cubo pasa a `DELETED`; `rubik_solves` conserva marcas personales (PB). | Bloqueado si el usuario no confirma explícitamente conservar `rubik_solves` desvinculados (`cube_id` histórico). | Ninguno |
| `gym_workout_sets` | `session_id` (opcional hacia sesión deportiva) | Serie marcada con `deleted_at` (baja lógica). | Permitido tras confirmación; sesiones de entrenamiento y GP ya otorgados no se alteran. | Ninguno |
| `cinema_entries` / `wishlist_items` / `building_resources` | Ninguna FK entrante | Pasa a `DELETED` con tombstone. | Permitido tras confirmación explícita. | Ninguno |
| `financial_transactions` / `player_treasury` | Balances contables y gamificación | **Acción prohibida.** | **Acción prohibida.** | Protegido (inmutable) |
