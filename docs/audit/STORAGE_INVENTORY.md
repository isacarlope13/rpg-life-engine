# OAKHAVEN — STORAGE INVENTORY (READ-ONLY AUDIT)

**Fecha:** 2026-11-28  
**Alcance:** Inventario exhaustivo de almacenamiento cliente (`localStorage`, `safeLocalStorage`, `sessionStorage`) y remoto (Supabase `public.*` — 27 tablas verificadas en producción `rauxyrqvebyupdbhfwdz`) sobre `main @ 948fe61`.  
**Restricciones cumplidas:** Auditoría de solo lectura. No se borró `localStorage`, IndexedDB, caché ni ningún registro remoto; no se ejecutaron migraciones.

---

## 1. Resumen por clasificación

| Clasificación | Cantidad de entidades | Significado |
| :--- | :---: | :--- |
| **`CLOUD_ONLY`** | 9 | Persistencia exclusivamente en Supabase (fuente de verdad única; recuperable en navegador limpio). |
| **`CLOUD_FIRST`** | 6 | Persiste en Supabase con caché/respaldo local (algunas con manejo silencioso de errores). |
| **`OFFLINE_PENDING`** | 3 | Cola local con reintento/confirmación posterior hacia servidor (`offline-sync`, `session-command`, `filet_workspace_sync` outbox). |
| **`BROKEN_SYNC`** | 3 | Existe tabla remota en Supabase (o contrato parcial), pero la UI escribe solo en local o traga errores silenciosamente, provocando pérdida entre dispositivos. |
| **`LOCAL_ONLY`** | 18 | Almacenamiento exclusivo en `localStorage` / `sessionStorage`; **invisible en otros dispositivos** y vulnerable a limpieza de navegador. |
| **`UNKNOWN`** | 1 | `work_project_tasks`: tabla existe en Supabase (`0` filas), sin escritores activos detectados en `src/` vía `.from("work_project_tasks")`. |

> **Nota sobre IndexedDB:** `0` usos de `indexedDB` detectados en `src/`. Toda la persistencia de navegador reside en `localStorage` / `safeLocalStorage` y `sessionStorage`.

---

## 2. Inventario completo por entidad funcional

| Entidad funcional | Tabla remota Supabase (filas prod) | Clave(s) local / navegador | Dónde se guarda (`archivo:línea`) | Dónde se consulta (`archivo:línea`) | Recuperable en navegador limpio | Clasificación |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| **Tesorería RPG (GP, XP, Nivel, Racha, Bóveda)** | `player_treasury` (2) | Ninguna | `/api/shortcuts/*`, `/api/onboarding`, RPC `fn_process_activity_reward` | `/api/state` (`src/lib/supabase.ts:80`) | Sí | **`CLOUD_ONLY`** |
| **Bitácora de actividades** | `activity_logs` (15) | Ninguna (solo cola offline si falla red) | Server-only `service_role` tras Migración #5 | `/api/state` | Sí | **`CLOUD_ONLY`** |
| **Perfil de usuario** | `profiles` (2) | Ninguna | `/api/onboarding`, `/api/auth/*` | `src/lib/auth.ts:698`, `/api/state` | Sí | **`CLOUD_ONLY`** |
| **Habilidades activas del usuario** | `user_skills` (14) | Ninguna | `/api/onboarding`, `/api/shortcuts/skill-session` | `/api/state` | Sí | **`CLOUD_ONLY`** |
| **Misiones / Quests** | `quest_catalog` (13) | Ninguna | `/api/state`, `/api/shortcuts/*` | `/api/state` | Sí | **`CLOUD_ONLY`** |
| **Biblioteca de lectura (Libros)** | `reading_books` (3) | Ninguna | `/api/shortcuts/skill-session` | `/api/state` | Sí | **`CLOUD_ONLY`** |
| **Deudas RPG / Costos fijos / Wishlist / Movimientos legacy** | `debt_bosses` (5), `fixed_costs` (7), `wishlist_items` (6), `financial_transactions` (5) | Ninguna | `/api/shortcuts/*` (retenido en producción por `guardian.ts` en PR #8) | `/api/state` | Sí | **`CLOUD_ONLY`** |
| **Cubos Rubik y tiempos** | `rubik_cubes` (0), `rubik_solves` (0) | Ninguna (salvo cuaderno de notas del cubo) | `/api/shortcuts/skill-session` | `/api/state` | Sí | **`CLOUD_ONLY`** |
| **Proyectos de trabajo** | `work_projects` (0) | Ninguna | `/api/shortcuts/skill-session` | `/api/state` | Sí | **`CLOUD_ONLY`** |
| **Tareas de proyectos de trabajo** | `work_project_tasks` (0) | Ninguna | Sin `.from("work_project_tasks")` activo en `src/` | Sin consulta directa en `src/` | No verificado | **`UNKNOWN`** |
| **Proyectos de tejido (Crochet / Filet)** | `knitting_projects` (6) | Borrador de filas `atelier_row_draft_*` (`atelier-building.tsx:277-293`) | `/api/shortcuts/skill-session` + `atelier-building.tsx:291` | `/api/state` | Sí (proyecto); No (borrador sin enviar) | **`CLOUD_FIRST`** |
| **Progreso guiado Filet Crochet** | `filet_guided_progress` (0) + `filet_guided_operation_receipts` (0) | `oakhaven_filet_guided_progress_*`, `oakhaven_filet_device_id` (`filet-guided-store.ts:40-115`) | `/api/filet/progress` + `filet-guided-store.ts:115` | `/api/filet/progress` + `filet-guided-store.ts:74` | Sí (vueltas confirmadas); No (segmentos sin confirmar) | **`CLOUD_FIRST`** |
| **Workspace Filet Studio (patrones, alfabetos, glifos)** | `filet_workspace_sync` (1) + `filet_workspace_sync_receipts` (1) | `oakhaven_filet_studio_*`, outbox `use-filet-workspace-sync.ts:111-185` | `/api/filet/workspace` + `filet-crochet-store.ts:336` | `/api/filet/workspace` + `use-filet-workspace-sync.ts:33,66` | Sí (si outbox sincronizó) | **`OFFLINE_PENDING`** / **`CLOUD_FIRST`** |
| **Recursos / archivos de edificios** | `building_resources` (3) + Storage | `localLibraryKey(owner, buildingId)` (`building-library-panel.tsx:67,109`) | `/api/resources` (`building-library-panel.tsx:161,244`) con `.catch(() => {})` | `/api/resources` (`building-library-panel.tsx:74`) | Sí (salvo error silencioso) | **`CLOUD_FIRST`** |
| **Catálogo de Cine (películas/series)** | `cinema_entries` (2) | `oakhaven_cinema_*` (`cinema-store.ts:52,70`) | `/api/cinema` (`cinema-building.tsx:158-220`) con `.catch(() => {})` | `/api/cinema` (`cinema-building.tsx:91`) + `mayor-readonly-tools.ts:379` (desactualizado) | Parcial (errores tragados silenciosamente) | **`BROKEN_SYNC`** |
| **Series y levantamientos de Gimnasio** | `gym_workout_sets` (**0** en prod) | `oakhaven_gym_sets_v1` (`gym-building.tsx:79,250,264,275`) | **Solo `safeLocalStorage`** (`gym-building.tsx:250,264,275`); jamás llama a Supabase | `gym-building.tsx:79`, `building-specialist-panel.tsx:187` | **NO** | **`BROKEN_SYNC`** |
| **Cuentas bancarias del Banco visual (pre-PR #8)** | Ninguna en `main` (`owner_finance_accounts` pendiente en PR #8) | `oakhaven_bank_accounts_v1` (`bank-engine.ts:18,46,59`) | `bank-engine.ts:59` (`safeLocalStorage`) | `bank-engine.ts:46` | **NO** | **`LOCAL_ONLY`** |
| **Documentos históricos digitalizados (Filet)** | Ninguna (no incluidos en `filet_workspace_sync`) | `historicalDocsStorageKey(owner)` (`filet-crochet-store.ts:753-811`) | `filet-crochet-store.ts:792,797` | `filet-crochet-store.ts:753` | **NO** | **`LOCAL_ONLY`** |
| **Imágenes de patrones del Atelier clásico** | Ninguna | `atelier-patterns-store.ts:70,111` | `atelier-patterns-store.ts:111` | `atelier-patterns-store.ts:70` | **NO** | **`LOCAL_ONLY`** |
| **Cuadernos digitales OakHaven Ink** | Ninguna | `oakhaven_ink_notebook_*` (`oakhaven-ink-pad.tsx:56,85`) | `oakhaven-ink-pad.tsx:85` | `oakhaven-ink-pad.tsx:56` | **NO** | **`LOCAL_ONLY`** |
| **Notas personales por edificio / sesión / cubo Rubik** | Ninguna | `rpg_session_notes_*`, `rpg_cube_notebook_*`, `use-owned-notes.ts:16-46` | `rpg-dashboard.tsx:1502,2276,6611,8398`, `club-puzzles-building.tsx:272`, `use-owned-notes.ts:24` | `rpg-dashboard.tsx:1445,1994,2016`, `club-puzzles-building.tsx:156` | **NO** | **`LOCAL_ONLY`** |
| **Diario personal (`rpg_journal_history`)** | Ninguna | `rpg_journal_history` (`rpg-dashboard.tsx:920,969`) | `rpg-dashboard.tsx:969` | `rpg-dashboard.tsx:920` | **NO** | **`LOCAL_ONLY`** |
| **Bloques y ajustes de calendario diario** | Ninguna | `rpg_calendar_day_overrides`, `rpg_calendar_completed_blocks` (`rpg-dashboard.tsx:589-862,2150`) | `rpg-dashboard.tsx:690-862,2150` | `rpg-dashboard.tsx:589,601` | **NO** | **`LOCAL_ONLY`** |
| **Historial de inteligencia de sesiones** | Ninguna | `rpg_session_intelligence_history` (`rpg-dashboard.tsx:1032,2095`) | `rpg-dashboard.tsx:2095` | `rpg-dashboard.tsx:1032` | **NO** | **`LOCAL_ONLY`** |
| **Preferencias de Mi Mundo (habilidades pausadas/archivadas)** | Ninguna | `oakhaven_world_config_<userId>` (`world-preferences-engine.ts:89-139`) | `world-preferences-engine.ts:138` | `world-preferences-engine.ts:96` | **NO** | **`LOCAL_ONLY`** |
| **Posiciones personalizadas de edificios en la aldea** | Ninguna | `oakhaven_custom_building_positions_v1` (`village-slot-layout.ts:114-148`) | `village-slot-layout.ts:139` | `village-slot-layout.ts:123` | **NO** | **`LOCAL_ONLY`** |
| **Progresión visual de la aldea** | Ninguna | `visual-village-progression.ts:138,185` | `visual-village-progression.ts:185` | `visual-village-progression.ts:138` | **NO** | **`LOCAL_ONLY`** |
| **Diario y ajustes de residentes Cozy** | Ninguna | `cozy-residents-engine.ts:207-273` | `cozy-residents-engine.ts:238,273` | `cozy-residents-engine.ts:207,249` | **NO** | **`LOCAL_ONLY`** |
| **Habilidades de IA desactivadas** | Ninguna | `oakhaven_disabled_ai_skills_v1` (`living-village-engine.ts:368-372`, `building-specialist-panel.tsx:85,152`) | `building-specialist-panel.tsx:152` | `building-specialist-panel.tsx:85` | **NO** | **`LOCAL_ONLY`** |
| **Recursos locales de habilidades (`skill-resources-hub`)** | Ninguna (paralelo a `building_resources`) | `skill-resources-hub.ts:386-455` | `skill-resources-hub.ts:429,455` | `skill-resources-hub.ts:386` | **NO** | **`BROKEN_SYNC`** / **`LOCAL_ONLY`** |
| **Orden Bento Dashboard, Cámara, Clima, Sonido, Modo Cozy** | Ninguna | `oakhaven_bento_layout`, `oakhaven_weather_pref`, `oakhaven_sound_muted_pref`, `cozy_soundscape_*`, `rpg_is_cozy_active`, `rpg_focus_profile_mode` | `bento-daily-dashboard.tsx:123`, `cozy-village-map.tsx:142,161`, `cozy-soundscape.ts:87-125`, `use-village-camera.ts:103` | Mismos archivos | **NO** | **`LOCAL_ONLY`** |
| **Borrador de Onboarding** | Parcial al finalizar (`/api/onboarding`) | `personal-onboarding-engine.ts:441,453` (`localStorage` + `sessionStorage`) | `personal-onboarding-engine.ts:441,453` | `personal-onboarding-engine.ts:478,480` | No (borrador intermedio) | **`LOCAL_ONLY`** |
| **Cola offline y comandos de sesión pendientes** | Se vacía hacia `/api/shortcuts/*` | `offline-sync.ts:76-151`, `session-command.ts:30-97`, `session-storage.ts:18-53`, `live-timer.ts:35-50` | Mismos archivos | Mismos archivos | No hasta reconexión | **`OFFLINE_PENDING`** |
| **Control de recarga por ChunkError** | Ninguna (efímero) | `sessionStorage` (`chunk-error-handler.tsx:19,22`) | `chunk-error-handler.tsx:22` | `chunk-error-handler.tsx:19` | N/A (efímero) | **`LOCAL_ONLY`** |
