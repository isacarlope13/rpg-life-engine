# OAKHAVEN — CLOUD PERSISTENCE AUDIT (READ-ONLY)

**Fecha:** 2026-11-28  
**Objetivo:** Identificar la causa raíz por la cual parte de la información del propietario no aparece en todos sus dispositivos, clasificar cada hallazgo por severidad y proponer una solución segura y priorizada.

---

## 1. Diagnóstico ejecutivo: por qué falta información entre dispositivos

La auditoría del código fuente y las 27 tablas reales de Supabase producción (`rauxyrqvebyupdbhfwdz`) demuestra que **OakHaven opera hoy en modo híbrido asimétrico**:
- El núcleo RPG (`player_treasury`, `activity_logs`, `knitting_projects`, `reading_books`, `quest_catalog`, `profiles`, `user_skills`, `building_resources`, `filet_workspace_sync`, `filet_guided_progress`) **sí persiste en Supabase**.
- Sin embargo, **21 entidades activas de uso cotidiano** (Gimnasio, Notas personales, Diario, Calendario, OakHaven Ink, Documentos históricos Filet, Patrones del Atelier, Preferencias de Mi Mundo, Disposición de la Aldea y Bento, Residentes, etc.) se guardan **exclusivamente en `localStorage`** o tienen **sincronización rota / errores silenciados**.

---

## 2. Hallazgos detallados (evidencia concreta)

### H-01 [CRÍTICO · `BROKEN_SYNC`] — Gimnasio (`gym_workout_sets`) nunca escribe en Supabase
- **Evidencia:** `src/components/sanctuary/gym-building.tsx:79,250,264,275` y `src/components/sanctuary/building-specialist-panel.tsx:187`.
- **Causa raíz:** La tabla `public.gym_workout_sets` existe en producción (`0` filas), pero el componente `GymBuilding` lee y guarda únicamente en `safeLocalStorage("oakhaven_gym_sets_v1")` dentro de bloques `catch {}` vacíos, sin invocar ningún endpoint `/api/`.
- **Impacto:** Todo registro de series/pesos ingresado en iPhone, iPad o PC desaparece al abrir otro dispositivo o limpiar datos del navegador.
- **Riesgo:** **Alto** (pérdida silenciosa de historial deportivo real).
- **Solución propuesta:** Crear endpoint autenticado `/api/gym/sets` (o acción en `/api/shortcuts/skill-session`) que persista en `public.gym_workout_sets` con RLS de propietario, manteniendo `safeLocalStorage` solo como caché offline con migración no destructiva desde el navegador original.

### H-02 [ALTO · `BROKEN_SYNC`] — Cine (`cinema_entries`) y Bibliotecas (`building_resources`) silencian fallos de red
- **Evidencia:** `src/components/sanctuary/cinema-building.tsx:104,173,199,211,220` (`fetch("/api/cinema"...).catch(() => {})`); `src/components/sanctuary/building-library-panel.tsx:100,215,244` (`.catch(() => {})`); además `src/lib/ai/mayor-readonly-tools.ts:379` aún informa erróneamente que Cine es solo local.
- **Causa raíz:** Las mutaciones optimistas actualizan `localStorage` inmediatamente y descartan silenciosamente errores de red o HTTP `401/500/503` sin reintento ni banner de estado pendiente.
- **Impacto:** El usuario ve su película o recurso guardado en el dispositivo A, pero nunca llegó a Supabase y no aparece en el dispositivo B.
- **Riesgo:** **Alto** (divergencia silenciosa entre dispositivos).
- **Solución propuesta:** Mostrar estado de sincronización explícito (`Sincronizado` / `Pendiente de red` / `Error`), validar `res.ok` antes de confirmar y encolar reintentos idempotentes; actualizar el texto desactualizado de `mayor-readonly-tools.ts:379`.

### H-03 [ALTO · `LOCAL_ONLY`] — Notas personales, Diario y Calendario diario viven solo en `localStorage`
- **Evidencia:**
  - Notas por sesión y generales: `src/components/rpg-dashboard.tsx:1994,2016,2275,2276,6611,8398` (`rpg_session_notes_*`).
  - Cuaderno de cubos Rubik: `src/components/rpg-dashboard.tsx:1445,1502`, `src/components/sanctuary/club-puzzles-building.tsx:156,272` (`rpg_cube_notebook_*`).
  - Notas de edificios: `src/lib/sanctuary/use-owned-notes.ts:16-46`.
  - Diario: `src/components/rpg-dashboard.tsx:920,969` (`rpg_journal_history`).
  - Calendario diario: `src/components/rpg-dashboard.tsx:589-862,2150` (`rpg_calendar_day_overrides`, `rpg_calendar_completed_blocks`).
- **Causa raíz:** Fueron implementados como estado local de navegador antes de la consolidación cloud y carecen de tablas remotas en Supabase.
- **Impacto:** Cualquier nota, reflexión del diario o bloque reprogramado en el calendario no aparece en otros dispositivos.
- **Riesgo:** **Alto** (datos personales irremplazables atados a un único navegador).
- **Solución propuesta:** Diseñar tabla unificada `public.owner_personal_notes` (o `owner_workspace_documents` por tipo `note | journal | calendar_override | cube_notebook`) con RLS server-only/propietario y sincronización explícita + herramienta de importación desde `localStorage` sin borrado automático.

### H-04 [ALTO · `LOCAL_ONLY`] — Documentos históricos Filet, Patrones del Atelier y OakHaven Ink no suben a la nube
- **Evidencia:**
  - Documentos históricos digitalizados (Filet): `src/lib/sanctuary/filet-crochet-store.ts:753-811` (`historicalDocsStorageKey`).
  - Imágenes de patrones del Atelier: `src/lib/sanctuary/atelier-patterns-store.ts:70-145`.
  - Cuadernos de dibujo/S Pen OakHaven Ink: `src/components/cozy/oakhaven-ink-pad.tsx:56,85`.
- **Causa raíz:** `filet_workspace_sync` sincroniza el workspace JSON de patrones/alfabetos, pero excluye los documentos históricos pesados (`historicalDocs`) y las imágenes base64 del Atelier; OakHaven Ink fue entregado en PR #9 como persistencia local inicial.
- **Impacto:** Al digitalizar una revista vintage en Galaxy Tab o dibujar en Ink, no aparece en PC ni iPhone.
- **Riesgo:** **Medio-Alto** (pérdida de trabajo creativo y superación de cuota de `localStorage` en Safari iOS ~5 MB).
- **Solución propuesta:** Subir binarios/imágenes a Supabase Storage privado (bucket propietario) con metadatos en tabla remota (`building_resources` o `owner_ink_notebooks`), dejando `localStorage` solo como caché temporal.

### H-05 [MEDIO · `LOCAL_ONLY`] — Preferencias de Mi Mundo, Aldea, Bento y Residentes son por dispositivo
- **Evidencia:** `world-preferences-engine.ts:89-139`, `village-slot-layout.ts:114-148`, `bento-daily-dashboard.tsx:110-123`, `cozy-residents-engine.ts:207-273`, `visual-village-progression.ts:138-185`, `living-village-engine.ts:368-372`, `building-specialist-panel.tsx:85,152`.
- **Causa raíz:** Preferencias de UI y configuración personal almacenadas directamente en `safeLocalStorage` sin columna `preferences_jsonb` en `public.profiles`.
- **Impacto:** Pausar una habilidad en "Mi Mundo", reorganizar edificios o desactivar una skill de IA no se refleja en el resto de dispositivos.
- **Riesgo:** **Medio** (fricción de UX multidispositivo, sin pérdida financiera).
- **Solución propuesta:** Persistir preferencias portables en `profiles` (columna `ui_preferences JSONB` o tabla `owner_preferences`) sincronizadas al iniciar sesión, manteniendo en local solo preferencias específicas de hardware (cámara/zoom y volumen de sonido).

### H-06 [MEDIO · `BROKEN_SYNC`] — `skill-resources-hub.ts` duplica almacenamiento local paralelo a `building_resources`
- **Evidencia:** `src/lib/sanctuary/skill-resources-hub.ts:386-455` escribe en `window.localStorage` independientemente de `public.building_resources` (`/api/resources`).
- **Causa raíz:** Módulo legacy anterior a `BuildingLibraryPanel` + `/api/resources`.
- **Impacto:** Recursos guardados por esa vía quedan atrapados en un solo navegador.
- **Riesgo:** **Medio**.
- **Solución propuesta:** Unificar todas las lecturas/escrituras de recursos de habilidades sobre `/api/resources` (`public.building_resources`).

### H-07 [BAJO · `UNKNOWN`] — `work_project_tasks` sin escritor activo en `src/`
- **Evidencia:** La tabla `public.work_project_tasks` existe en producción (`0` filas), pero no existe ninguna llamada `.from("work_project_tasks")` en `src/`.
- **Causa raíz:** Tabla preparada en esquema sin conexión directa en el flujo actual de Office/Work Projects.
- **Impacto:** Bajo (0 datos afectados actualmente).
- **Solución propuesta:** Verificar si se usa mediante `work_projects` JSON o conectar CRUD explícito cuando se active la gestión granular de tareas.
