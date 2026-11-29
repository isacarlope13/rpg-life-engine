# Matriz Final de Certificación de Release — OakHaven Release A: Cloud Foundation (PR #16)

- **Veredicto:** **`RELEASE_READY: YES`** (para despliegue controlado de **Release A: Cloud Foundation** tras autorización explícita del propietario y ejecución previa del SQL ordenado en producción).
- **Fecha de certificación:** 2026-11-29.
- **Rama candidata:** `integration/cloud-pilot-validation` (PR #16).
- **Producción intacta:** `main @ f4ccc0e` (Railway deployment `2f23855d-4550-4a9d-99c0-71620bb6087e`, exportador de solo lectura estable).
- **Runbook de migración y despliegue a producción:** [`docs/audit/RELEASE_A_PRODUCTION_RUNBOOK.md`](./RELEASE_A_PRODUCTION_RUNBOOK.md).
- **NO fusionada ni desplegada sin autorización explícita del propietario.**

---

## 1. Certificación remota en vivo contra Staging QA (`tklsdqfuzbyyaxqezlab`)

Ejecutada contra servidor QA aislado (`http://127.0.0.1:3100`, cabecera `x-oakhaven-qa=tklsdqfuzbyyaxqezlab`, tráfico directo verificado exclusivamente contra `tklsdqfuzbyyaxqezlab.supabase.co`, reutilizando `qa-filet-owner-2026@example.com` y `qa-filet-other-2026@example.com` con rotación de contraseñas en memoria sin persistencia ni impresión).

| Suite / Verificación obligatoria | Script / Herramienta | Resultado real |
|---|---|---|
| **API + Multidispositivo + RLS (Filet + Gimnasio)** | `scripts/qa/filet-e2e-multidevice-staging.mjs` | **`EXIT: 0` (PASS)** — Filet (`COLUMN`/`BOTTOM_LEFT`, `ROW` histórico, navegador limpio), Gimnasio (creación, consulta, concurrencia CAS, replay idempotente, aislamiento cuenta B, reconexión offline, baja lógica `view=trash`, restauración), RLS directa (`owner` lee su fila, cuenta B lee `[]`). |
| **Seguridad directa en Supabase QA (`SECURITY_DIRECT`)** | `scripts/qa/release-a-ui-e2e.mjs` | **`PASS`** — PostgREST `INSERT`/`UPDATE`/`DELETE` directos revocados (401/403); `apply_gym_workout_set` rechaza invocación cross-owner. |
| **Gimnasio UI Online (`GYM_UI_ONLINE`)** | `scripts/qa/release-a-ui-e2e.mjs` | **`PASS`** — Creación desde interfaz confirmada como `Guardado en la nube` (`SAVED_CLOUD`). |
| **Cola Offline UI (`offline-queue-ui`)** | `scripts/qa/release-a-ui-e2e.mjs` | **`PASS`** — Interfaz offline → `Sin conexión` (`OFFLINE`) → reconexión → sincronización automática `Guardado en la nube` (`SAVED_CLOUD`). |
| **Centro de Sincronización UI (`SYNC_CENTER_UI`)** | `scripts/qa/release-a-ui-e2e.mjs` | **`PASS`** — Estados reales de sincronización visibles en interfaz (sin verde falso). |
| **Papelera de Gimnasio UI (`GYM_TRASH_UI`)** | `scripts/qa/release-a-ui-e2e.mjs` | **`PASS`** — Baja lógica desde interfaz → entrada en Papelera de Gimnasio → Restauración confirmada. |
| **Recuperación en navegador limpio + paginación (`GYM_CLEAN_BROWSER`)** | `scripts/qa/release-a-ui-e2e.mjs` + `tests/gym-sync-pilot.test.ts` | **`PASS`** — Series recuperadas en contexto limpio con contrato `nextCursor` (>100 registros verificado con 125 series activas). |
| **Filet Compositor UI (`FILET_COMPOSER_UI`)** | `scripts/qa/release-a-ui-e2e.mjs` | **`PASS`** — Compositor Visual abierto, orientación `COLUMN`/`BOTTOM_LEFT` verificada, versión inmutable guardada y proyecto creado (`HTTP 201`). |
| **Mesa de Tejido Guiada UI (`guided-progress-ui`)** | `scripts/qa/release-a-ui-e2e.mjs` | **`PASS`** — Corrección real aplicada en `FiletGuidedSession` (guard defensivo para proyectos heredados sin `matrix`); completar segmentos, confirmar columna (`POST /api/filet/progress` → `200`, `completed_rows: 1`), recuperación verificada en navegador limpio, y deshacer última vuelta (`200`, `completed_rows: 0`). |
| **Exportación PDF Vectorial UI (`pdf-download-ui`)** | `scripts/qa/release-a-ui-e2e.mjs` | **`PASS`** — Descarga real desde interfaz (`filet-bufanda-tradicional-qa-v1.pdf`, `24,988 bytes`, cabecera `%PDF-` verificada). |
| **Quality Gate local + compilación QA** | `tsc`, `eslint`, `npm test`, `npm run test:sql`, `npm run build` | **`PASS`** — `tsc --noEmit` (0 errores), `eslint src` (0 errores), `npm test` (509/509 PASS), `test:sql` (16/16 PASS), `next build` (37/37 páginas). |

---

## 2. Esquema real verificado en Staging QA (`tklsdqfuzbyyaxqezlab`) e Inventario en Producción (`rauxyrqvebyupdbhfwdz`)

- **Staging QA (`tklsdqfuzbyyaxqezlab`):** `public.gym_workout_sets` (16 columnas, incluyendo `last_action`), trigger `fn_gym_workout_sets_guard`, RPC `apply_gym_workout_set` (`SECURITY DEFINER`), RLS `gym_workout_sets_select_own`, privilegios de `authenticated` = **únicamente `SELECT`** (`anon` = 0 privilegios).
- **Producción (`rauxyrqvebyupdbhfwdz`, solo lectura):** 27 tablas existentes, incluyendo las 5 RPCs de Filet Crochet ya instaladas (**0 migraciones de Filet requeridas**). `public.gym_workout_sets` existe con **`row_count = 0`** y esquema anterior (15 columnas sin `last_action`, sin `apply_gym_workout_set`, con escrituras directas aún activas). Requiere aplicar en orden exacto `20261129_gym_workout_sets_pilot.sql` → `20261129_gym_workout_sets_qa_incremental.sql` antes de activar `OAKHAVEN_SYNC_ENABLED=true`.

---

## 3. Matriz honesta de alcance de Release A (disponible hoy vs. fases futuras)

| Módulo / Entidad | Conectado a UI | Persistido en Supabase (Release A) | Paginación / Papelera / Offline | Estado |
|---|---|---|---|---|
| **Gimnasio (`gym_workout_sets`)** | Sí | **Sí** (`/api/sync` + RPC `apply_gym_workout_set`) | Activos paginados (>100), papelera (`view=trash`), cola IndexedDB + CAS | **CERTIFICADO (Release A)** |
| **Filet Crochet Studio (Compositor + Guiado + PDF/SVG)** | Sí | **Sí** (`/api/filet/workspace`, `/api/filet/progress`) | `COLUMN` + `BOTTOM_LEFT`, legacy `ROW` intacto, PDF vectorial, offline | **CERTIFICADO (Release A)** |
| **Centro de Recuperación (Exportador Solo Lectura + Review cifrado)** | Sí | N/A (solo lectura + Dry-Run) | AES-256-GCM + SHA-256; 0 escrituras | **DESPLEGADO (`f4ccc0e`) + CERTIFICADO** |
| **Papelera Global (`TrashCenterPanel` / `DeviceHubTrashPanel`)** | Sí | **Solo Gimnasio conectado a Supabase** | Restaurar/eliminar reales en Gym; purga bloqueada con dependencias y prohibida a IA | **CERTIFICADO para Gym (Release A)** |
| **Centro de Sincronización (`SyncCenterPanel` / `DeviceHubSyncPanel`)** | Sí | Lee cola durable real (`DurableSyncQueue`) | Estados reales sin falsos positivos | **CERTIFICADO (Release A)** |
| **Proyectos/Tareas, Biblioteca, Cine, Wishlist, Diario, Calendario, Ink, Rubik, Recursos** | Parcial / local | **NO migrados en Release A** | Siguen funcionando en almacenamiento existente + respaldables vía Exportador Solo Lectura | **Pendiente (Releases futuras)** |
| **Finanzas y Recompensas (`COP`, `GP`, `XP`)** | Intacto | Intacto | Protegido (0 alteraciones; regresión financiera PASS) | **CERTIFICADO (0 regresiones)** |

---

## 4. Seguridad de entorno y repositorio

- `.gitignore` excluye `*.qa` (conservando `!.env.qa.example`): `.env.qa` y `.env copy.qa` están fuera de Git.
- `.env.local` intacto (nunca modificado); `stash@{0}` (`preserve-continuity-handoffs`) intacto.
- Cero contraseñas, tokens o claves registradas en informes o commits.
