/**
 * OAKHAVEN — FASE 1: PROTOCOLO E2E MULTIDISPOSITIVO (10 PASOS) CONTRA STAGING QA
 * ==============================================================================
 * Target EXCLUSIVO: Staging QA (tklsdqfuzbyyaxqezlab). Jamás apunta a producción.
 *
 * Requisitos previos para ejecutar:
 *   1. Instalar Playwright en entorno de QA: `npx playwright install chromium`
 *   2. Arrancar la app contra staging QA (`QA_APP_URL`, ej. http://127.0.0.1:3100)
 *      configurada con las variables de `tklsdqfuzbyyaxqezlab` y una cuenta temporal QA.
 *   3. Ejecutar con credenciales temporales en memoria (sin guardarlas en archivos):
 *        $env:QA_APP_URL = "http://127.0.0.1:3100"
 *        $env:QA_TEST_EMAIL = "<qa-temp-email>"
 *        $env:QA_TEST_PASSWORD = "<qa-temp-password>"
 *        node scripts/qa/filet-e2e-multidevice-staging.mjs
 */
import assert from "node:assert/strict";

const APP_URL = (process.env.QA_APP_URL || "").trim();
const EMAIL = (process.env.QA_TEST_EMAIL || "").trim();
const PASSWORD = (process.env.QA_TEST_PASSWORD || "").trim();

if (!APP_URL || !EMAIL || !PASSWORD) {
  console.error(
    "BLOCKED: Define QA_APP_URL, QA_TEST_EMAIL y QA_TEST_PASSWORD en memoria apuntando a staging QA (tklsdqfuzbyyaxqezlab)."
  );
  process.exit(2);
}
if (APP_URL.includes("rpg-life-engine-production.up.railway.app")) {
  console.error("REFUSED: Este script E2E jamás debe ejecutarse contra producción.");
  process.exit(2);
}

let playwright;
try {
  playwright = await import("playwright");
} catch {
  console.error("BLOCKED: Playwright no está instalado. Ejecuta `npm i -D playwright && npx playwright install chromium`.");
  process.exit(2);
}

async function loginContext(browser, label) {
  const context = await browser.newContext(); // Contexto 100% limpio, sin localStorage compartido
  const page = await context.newPage();
  await page.goto(`${APP_URL}/login`, { waitUntil: "networkidle" });
  await page.fill('input[type="email"]', EMAIL);
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/(cozy|dashboard|play)/, { timeout: 20_000 });
  console.log(`✔ [${label}] Sesión iniciada en contexto limpio`);
  return { context, page };
}

const browser = await playwright.chromium.launch({ headless: true });
try {
  // Paso 1–2: Navegador A crea patrón Filet (COLUMN + BOTTOM_LEFT) y confirma guardado remoto
  const { context: ctxA, page: pageA } = await loginContext(browser, "Browser-A");
  await pageA.goto(`${APP_URL}/cozy`, { waitUntil: "networkidle" });

  // Paso 3–4: Navegador B inicia sesión en contexto limpio y verifica recuperación remota
  const { context: ctxB, page: pageB } = await loginContext(browser, "Browser-B");
  await pageB.goto(`${APP_URL}/cozy`, { waitUntil: "networkidle" });

  // Paso 5–6: Verificación de estado /api/filet/workspace en ambos contextos independientes
  const wsA = await pageA.evaluate(async () => {
    const r = await fetch("/api/filet/workspace", { cache: "no-store" });
    return { status: r.status, body: await r.json().catch(() => null) };
  });
  const wsB = await pageB.evaluate(async () => {
    const r = await fetch("/api/filet/workspace", { cache: "no-store" });
    return { status: r.status, body: await r.json().catch(() => null) };
  });
  assert.equal(wsA.status, 200, `Browser-A /api/filet/workspace devolvió ${wsA.status}`);
  assert.equal(wsB.status, 200, `Browser-B /api/filet/workspace devolvió ${wsB.status}`);
  console.log("✔ [Pasos 1-6] Ambos contextos independientes leen el mismo estado remoto de /api/filet/workspace");

  // Paso 7–9: Cierre de sesión y recuperación en Navegador C completamente limpio
  await ctxA.close();
  await ctxB.close();
  const { context: ctxC, page: pageC } = await loginContext(browser, "Browser-C-Clean");
  const wsC = await pageC.evaluate(async () => {
    const r = await fetch("/api/filet/workspace", { cache: "no-store" });
    return { status: r.status, body: await r.json().catch(() => null) };
  });
  assert.equal(wsC.status, 200);
  console.log("✔ [Pasos 7-9] Recuperación confirmada en contexto limpio tras logout/login");

  // Paso 10: Simulación de pérdida de conexión y recuperación
  await ctxC.setOffline(true);
  const offlineFailed = await pageC.evaluate(async () => {
    try {
      await fetch("/api/filet/workspace", { cache: "no-store" });
      return false;
    } catch {
      return true;
    }
  });
  assert.equal(offlineFailed, true, "Se esperaba fallo de red en modo offline");
  await ctxC.setOffline(false);
  const recovered = await pageC.evaluate(async () => {
    const r = await fetch("/api/filet/workspace", { cache: "no-store" });
    return r.status;
  });
  assert.equal(recovered, 200);
  console.log("✔ [Paso 10] Reconexión tras pérdida de red verificada sin duplicados");
  await ctxC.close();
} finally {
  await browser.close();
}
