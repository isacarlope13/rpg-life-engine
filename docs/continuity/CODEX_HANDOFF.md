# CODEX HANDOFF — OakHaven Cloud QA (2026-11-29)

## Git y alcance

- Rama `integration/cloud-pilot-validation`, HEAD `430cb9e`, 32 commits por delante de `origin/main`. Base local de `main` `f4ccc0e`. El cierre de este ciclo está en el árbol de trabajo para revisión, sin crear commits.
- Se conservó `stash@{0}`. `docs/continuity/OVERNIGHT_DEVELOPMENT_REPORT.md` ya estaba sin seguimiento al iniciar. La configuración local `.env.local` se conservó. Trabajo limitado a desarrollo local y preparación para QA.
- El objetivo actual es certificar Gimnasio y Filet en `tklsdqfuzbyyaxqezlab` antes de cerrar las demás integraciones. El estado y las dependencias están en [CLOUD_CERTIFICATION_REPORT.md](../audit/CLOUD_CERTIFICATION_REPORT.md).

## Entregado en el árbol de trabajo

- `supabase/drafts/20261129_gym_workout_sets_pilot.sql`, `src/app/api/sync/route.ts` y `src/lib/sync/server/gym-sync-server.ts` aplican escritura Gym mediante RPC y CAS con políticas de baja y restauración explícita.
- `src/lib/sync/adapters/gym-pilot.ts`, `src/lib/sync/core/` y los paneles de Gimnasio muestran estados reales y permiten restaurar una baja confirmada desde otra sesión con la misma cuenta. La consulta actual del piloto está acotada a 100 registros.
- El compositor y exportador Filet consumen el recorrido guardado con cada versión. Las versiones anteriores sin metadatos conservan ROW.
- Centro de Recuperación vuelve a exponer el exportador de solo lectura y añade revisión histórica en memoria vía `historical-reconciliation.ts`, con descifrado, checksum, titularidad declarada, duplicados, conflictos, comparación parcial de bajas e informe. La comprobación completa de dependencias y datos financieros queda pendiente.
- `scripts/qa/start-local.cjs`, el E2E y los dos runbooks preparan el arranque local QA en el puerto 3100, los permisos SQL y las dos cuentas de prueba.

## Evidencia de este ciclo

- `npm test`: 503/503 en 43 suites, incluidas regresiones económicas, Filet, recuperación, lifecycle y pruebas de Gym con PGlite e IndexedDB.
- `npm run test:sql`: 16/16 pruebas SQL de sesiones. Gym además tiene 20 pruebas entre las dos suites específicas, ejecutadas localmente.
- TypeScript sin errores y 10/10 pruebas focalizadas de Filet en el cierre. ESLint: 0 errores y 505 advertencias. `git diff --check`: limpio.
- El build normal en el sandbox Windows encontró `EPERM`. El build fuera del sandbox produjo salida standalone y generó 37/37 páginas. Supabase se desactivó en el proceso del build.
- E2E remoto: salida `BLOCKED` por falta de cuentas temporales. No existe `.env.qa`. La conexión efectiva del navegador y del backend al proyecto queda pendiente de comprobar en QA.

## Reanudación

Crear las dos cuentas sintéticas, cargar las claves QA localmente y aplicar el SQL con el [runbook de QA](../audit/QA_MANUAL_SQL_RUNBOOK.md). Ejecutar `node scripts/qa/start-local.cjs` desde la raíz y luego `npm run qa:e2e` con las variables de prueba en memoria según [QA_ACCOUNT_SETUP.md](../audit/QA_ACCOUNT_SETUP.md). Confirmar tráfico del navegador y backend, completar progreso guiado, PDF y cola offline desde las pantallas reales. Tras certificar Gimnasio, conectar Proyectos y Biblioteca a persistencia y lifecycle y completar la cobertura de los centros. Mantener el candidato en integración hasta cerrar los criterios de release.

Cuota oficial al cierre, hora de Bogotá. Ventana de cinco horas con 56 % restante, restablece el 29 de noviembre a las 5:11 a. m. Ventana semanal con 93 % restante, restablece el 3 de diciembre a las 7:32 p. m. Puede retomarse al preparar el entorno QA.
