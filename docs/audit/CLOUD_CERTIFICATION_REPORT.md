# OakHaven Cloud QA — estado del candidato

Ciclo del 29 de noviembre de 2026. Rama publicada `integration/cloud-pilot-validation`. Base de `main` `f4ccc0e`. [PR borrador para CI](https://github.com/isacarlope13/rpg-life-engine/pull/16).

| Área | Entregado o verificado localmente | Pendiente |
| --- | --- | --- |
| Gimnasio | RPC con CAS, bajas y restauración explícita, reintento inmediato y RLS en PGlite. Parche incremental probado dos veces sobre el esquema del piloto. | Inventario y aplicación del delta en Supabase QA, E2E y permisos efectivos de PostgREST. |
| Filet | Regresiones locales de COLUMN serpenteante desde abajo a la izquierda, ROW histórico, orientación por versión, progreso y PDF. | E2E QA de datos persistidos y verificación de progreso, PDF y cola offline desde las pantallas. |
| Papelera y Sync Center | Páginas remotas de 50 bajas por propietario, búsqueda remota, orden por fecha, filtro de módulo, restauración y referencia a sesión cuando existe. Sync Center usa la cola de Gimnasio. | Verificación en Supabase y cobertura de otras entidades. |
| Recuperación | Dry-run con descifrado, SHA-256, propietario declarado, duplicados, conflictos, lectura paginada de bajas Gym, referencias en respaldos y forma de cuentas COP. | Titularidad de respaldos sin marca, referencias fuera del respaldo, bajas de otras entidades y conciliación con la fuente financiera. |
| Proyectos y Biblioteca | Se preservaron los adaptadores existentes. | Conectar las interfaces y persistencia tras certificar Gimnasio. |

## Evidencia

- 504/504 pruebas en 43 suites y 16/16 pruebas SQL de sesiones. Gimnasio tiene 21 pruebas entre sus suites específicas de integración y SQL. TypeScript sin errores. ESLint con 0 errores y 505 advertencias.
- Build standalone local con 37/37 páginas, con las conexiones Supabase desactivadas.
- `npm run qa:certify` generó un informe `blocked` por ausencia de `.env.qa`. Los usuarios existentes se reutilizan. Todavía no hay evidencia remota de frontend, backend, RLS o E2E.
- El PR borrador activó [Quality CI](https://github.com/isacarlope13/rpg-life-engine/actions/runs/46230659290) y [Filet Validation](https://github.com/isacarlope13/rpg-life-engine/actions/runs/46230659269) para el commit de código `0f7b89b`.

## Reanudación y reversión

Ejecuta el [inventario y delta QA](QA_MANUAL_SQL_RUNBOOK.md) y prepara [la certificación](QA_ACCOUNT_SETUP.md). El SQL conserva las filas existentes. Para detener las escrituras del piloto, fija `OAKHAVEN_SYNC_ENABLED=false`. Mantén en borrador las funciones pendientes de certificación.

El primer Quality CI detecto que una prueba exigia el archivo local ignorado .env.local. La prueba ahora verifica la plantilla versionada .env.example y paso 20/20 en su archivo de suite. Consultar el PR para el estado del CI del commit publicado.

## Confirmación del propietario del 29 de noviembre

El propietario informó que aplicó el delta SQL en QA. La inspección del esquema vivo sigue pendiente. Se preparó .env.qa a partir de la plantilla ignorada. La ejecución de qa:certify detectó una dependencia de CIM no disponible. El preflight local ahora comprueba el puerto en loopback con Node. El segundo intento generó un informe bloqueado porque faltan las claves QA locales.
