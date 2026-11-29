# OAKHAVEN — MULTIDEVICE QA & PERSISTENCE VERIFICATION REPORT

**Fecha:** 2026-11-28  
**Candidato Fase 6:** `feat/filet-column-reading-engine @ 2c802d9d7ff1a39fdbac10ea3b41cdeaac69e09b` · **PR #11** (`https://github.com/isacarlope13/rpg-life-engine/pull/11`)  
**CI GitHub Actions (PR #11):** **`success`** (`Node 22 — npm ci, audit, tsc, unit+SQL tests & build`, `2026-11-29T03:02:43Z`)

---

## 1. Diferenciación explícita de niveles de prueba ejecutados

| Nivel de prueba | Qué se ejecutó realmente | Resultado | Alcance / Limitación |
| :--- | :--- | :---: | :--- |
| **Pruebas unitarias deterministas** | `npm test` (`390 / 390` PASS, `23` suites), incluyendo `tests/filet-column-traversal.test.ts` | ✅ **PASS** | Verifica algoritmo `COLUMN` + `BOTTOM_LEFT`, biyección, reconstrucción exacta, cadena inicial, materiales, PDF/SVG/Editor/Guiado y retrocompatibilidad `ROW` en memoria. |
| **Pruebas de integración SQL (PostgreSQL aislado PGlite)** | `tests/filet-crochet-phase4-sql.test.ts` + `tests/atomic-session-sql.test.ts` | ✅ **PASS** | Ejecuta RPCs reales `confirm_filet_row_atomic_v1` / `undo_filet_row_atomic_v1` sobre PostgreSQL PGlite (idempotencia, concurrencia, revisión). No valida red real ni PostgREST de Supabase. |
| **Validación visual y artefactos PDF / SVG / PNG (6 patrones)** | Generación y verificación visual de: `Letra F`, `Letra L`, `Palabra OAK`, `60×40`, `40×60` y `Legacy ROW` | ✅ **PASS** | Todos los PDFs vectoriales (2–3 páginas), SVGs y PNGs verificados con `auditValid = true`, `firstCell = (H-1, 0)` en `COLUMN`, sin inversión de letras ni deformación visual. |
| **Pruebas multidispositivo contra base remota de staging (2 contextos limpios, 10 pasos)** | **NO EJECUTADA TODAVÍA** | ⏳ **PENDIENTE** | **No se afirma sincronización remota real E2E en staging.** Producción (`rauxyrqvebyupdbhfwdz`) no debe tocarse con datos sintéticos; para ejecutar el protocolo de 10 pasos contra staging QA (`tklsdqfuzbyyaxqezlab`) se requiere arrancar un preview apuntando a QA con credenciales temporales de QA. |

---

## 2. Evidencia de los 6 patrones de prueba (Fase 6)

| Patrón | Dimensiones | Eje / Esquina | Vueltas × Celdas | 1ª Celda | V1 → V2 | Base / Total Cad | PDF (págs / bytes) | Auditoría |
| :--- | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `01-letter-F` | `5×7` | `COLUMN` / `BOTTOM_LEFT` | `5 × 7` | `(6, 0)` | `btt → ttb` | `15 / 18` | `2` / `4,402 B` | ✅ Exacta |
| `02-letter-L` | `5×7` | `COLUMN` / `BOTTOM_LEFT` | `5 × 7` | `(6, 0)` | `btt → ttb` | `15 / 18` | `2` / `4,222 B` | ✅ Exacta |
| `03-word-OAK` | `17×7` | `COLUMN` / `BOTTOM_LEFT` | `17 × 7` | `(6, 0)` | `btt → ttb` | `15 / 19` | `2` / `8,550 B` | ✅ Exacta (inspección PNG visual: sin inversión) |
| `04-rect-60x40` | `60×40` | `COLUMN` / `BOTTOM_LEFT` | `60 × 40` | `(39, 0)` | `btt → ttb` | `81 / 84` | `3` / `32,554 B` | ✅ Exacta (inspección PNG visual: sin deformación) |
| `05-rect-40x60` | `40×60` | `COLUMN` / `BOTTOM_LEFT` | `40 × 60` | `(59, 0)` | `btt → ttb` | `121 / 124` | `3` / `25,535 B` | ✅ Exacta |
| `06-legacy-ROW` | `5×7` | `ROW` / `BOTTOM_RIGHT` | `7 × 5` | `(6, 4)` | `rtl → ltr` | `11 / 15` | `2` / `4,459 B` | ✅ Exacta (compatibilidad intacta) |

---

## 3. Protocolo de 10 pasos para validación multidispositivo en Staging QA (`tklsdqfuzbyyaxqezlab`)

Para cerrar el punto 3 con evidencia real contra base remota aislada (sin tocar producción):
1. Configurar `.env.qa.local` apuntando a `https://tklsdqfuzbyyaxqezlab.supabase.co` con usuario sintético propietario en QA.
2. Abrir **Navegador A** (perfil limpio) y **Navegador B** (perfil limpio, sin almacenamiento compartido).
3. En A: crear patrón Filet (`COLUMN` + `BOTTOM_LEFT`), guardar versión inmutable y crear proyecto de tejido; confirmar `200 OK` en `/api/filet/workspace` y `/api/shortcuts/skill-session`.
4. En B: iniciar sesión, abrir Atelier / Filet Studio y verificar recuperación completa del patrón, eje `COLUMN`, esquina `BOTTOM_LEFT` y `total_rows = W`.
5. En B: completar y confirmar vueltas `1` y `2` (confirmar `200 OK` en `/api/filet/progress`).
6. En A: recargar y verificar que `confirmedRows = [1, 2]` y `activeRowNumber = 3`.
7. Cerrar sesión en A y B; abrir **Navegador C** limpio, iniciar sesión y verificar estado completo intacto.
8. Activar modo offline en A, completar vuelta `3`, verificar badge `Pendiente de sincronización`, reconectar y confirmar sincronización idempotente (`revision` incrementada sin duplicados).
