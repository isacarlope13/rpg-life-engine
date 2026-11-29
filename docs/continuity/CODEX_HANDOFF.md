# CODEX HANDOFF — OakHaven Cloud QA (2026-11-29)

- Rama publicada `integration/cloud-pilot-validation`. Commit inicial de preservación `be9b800`; QA incremental `0ebe99a`; Papelera y revisión histórica `0f7b89b`. El [PR borrador #16](https://github.com/isacarlope13/rpg-life-engine/pull/16) activa CI. `main` sigue en `f4ccc0e`, el stash y `.env.local` se conservaron. El informe nocturno sin seguimiento ya existía y se dejó local.
- La revisión por patrones de credenciales en líneas añadidas del historial de integración no detectó coincidencias. Los archivos de entorno local se mantienen ignorados.
- Completado en este ciclo: parche transaccional para el piloto ya instalado, inventario SQL, `npm run qa:certify` con cuentas existentes y entrada enmascarada, paginación de la Papelera Gym con búsqueda y orden, y revisión de baja Gym, dependencias y cuentas COP en el dry-run.
- Evidencia actual: 504/504 pruebas en 43 suites, 16/16 SQL de sesiones, 21 pruebas de Gimnasio entre SQL y la integración local. TypeScript sin errores. ESLint 0 errores y 505 advertencias. Build standalone 37/37 con Supabase desactivado. El build QA y el E2E quedaron bloqueados por ausencia de configuración local QA.
- La tabla, trigger, políticas y usuarios de QA existentes se conocen por el reporte del propietario. No hubo consulta al esquema vivo. Usar [inventario y SQL incremental](../audit/QA_MANUAL_SQL_RUNBOOK.md), luego `npm run qa:certify` según [la guía](../audit/QA_ACCOUNT_SETUP.md). Completar los flujos UI de progreso, PDF y cola offline. Una vez certificado Gimnasio, continuar Proyectos y Biblioteca sobre sus adaptadores, y completar revisión de relaciones históricas y centros multiservicio.
- Evidencia y riesgos en [CLOUD_CERTIFICATION_REPORT.md](../audit/CLOUD_CERTIFICATION_REPORT.md). Mantener el PR en borrador hasta completar la certificación.

Cuota oficial disponible antes del cierre, hora de Bogotá. 29 % de la ventana de cinco horas con restablecimiento el 29 de noviembre a las 5:11 a. m.; 89 % de la semanal con restablecimiento el 3 de diciembre a las 7:32 p. m.

El primer Quality CI detecto que una prueba exigia el archivo local ignorado .env.local. La prueba ahora verifica la plantilla versionada .env.example y paso 20/20 en su archivo de suite. Consultar el PR para el estado del CI del commit publicado.
