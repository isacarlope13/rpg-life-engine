# Certificación QA de OakHaven

El proyecto autorizado es `tklsdqfuzbyyaxqezlab`. El certificador reutiliza las dos cuentas de Filet ya creadas en ese proyecto.

1. Consulta el esquema y aplica solo el parche pendiente según el [runbook SQL](QA_MANUAL_SQL_RUNBOOK.md).
2. Copia `.env.qa.example` a `.env.qa` en la raíz. Añade la clave pública QA y la clave de servidor QA para las escrituras de Filet. Conserva `.env.local`.
3. Instala Chromium con `npx playwright install chromium`.
4. Desde PowerShell, ejecuta `npm.cmd run qa:certify`. Ingresa las dos contraseñas en el prompt enmascarado. Usa el puerto 3100 libre.

El comando registra la configuración del frontend y comprueba el tráfico de autenticación y REST del backend. El E2E prueba la lectura de Supabase desde Chromium con ambas sesiones y compara los resultados de RLS. Los informes locales se guardan en `qa/e2e-results/`. El estado `api-passed` corresponde a las comprobaciones automatizadas de API. Progreso guiado, descarga PDF y cola offline de la interfaz todavía requieren comprobación en QA.
