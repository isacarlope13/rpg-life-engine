# Cuentas y entorno QA de OakHaven

Proyecto Supabase exclusivo `tklsdqfuzbyyaxqezlab`. Usa dos cuentas sintéticas con rol `authenticated` y correos confirmados en Authentication → Users. Los correos deben terminar en `@oakhaven.test` y cada cuenta debe usar su propia contraseña. Mantén los datos de ambas cuentas en el entorno local de QA.

1. Aplica el [SQL y las comprobaciones del piloto](QA_MANUAL_SQL_RUNBOOK.md).
2. Copia `../../.env.qa.example` a `.env.qa` en la raíz del repositorio. Añade la clave pública del proyecto QA y la clave de servidor QA que requiere la escritura de Filet. El lanzador lee este archivo, conserva `.env.local`, fija el destino Supabase de navegador y backend y usa `.next-qa`.
3. Arranca el servidor desde la raíz con `node scripts/qa/start-local.cjs`. Usa un perfil de navegador aislado para las pruebas manuales. El único origen local admitido por el protocolo es `http://127.0.0.1:3100`.
4. En otra terminal, instala Chromium con `npx playwright install chromium`. Carga las cuatro variables en memoria desde tu gestor de secretos, o utiliza el prompt enmascarado de PowerShell.

```powershell
$env:QA_TEST_EMAIL = 'qa-owner-a@oakhaven.test'
$env:QA_TEST_EMAIL_B = 'qa-owner-b@oakhaven.test'
$env:QA_TEST_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host 'Clave QA A' -AsSecureString)).Password
$env:QA_TEST_PASSWORD_B = [System.Net.NetworkCredential]::new('', (Read-Host 'Clave QA B' -AsSecureString)).Password
try {
    npm.cmd run qa:e2e
} finally {
    Remove-Item Env:QA_TEST_PASSWORD,Env:QA_TEST_PASSWORD_B
}
```

Comprueba en la terminal de Next.js las rutas registradas por `[QA backend]` para `/auth` y `/rest`. Playwright comprueba el encabezado QA antes del login, bloquea las solicitudes de navegador a otros proyectos Supabase y registra el host si observa tráfico directo. La prueba ejerce las API desde contextos Chromium independientes con registros sintéticos. Incluye reconexión de una consulta, comparación de persistencia de Filet y mutaciones concurrentes y ciclo de vida de Gimnasio. La cola offline desde la interfaz, el progreso guiado y la descarga de PDF se verifican en sus flujos por separado.
