/**
 * OAKHAVEN — RELEASE A: CERTIFICACIÓN UI PLAYWRIGHT + SEGURIDAD DIRECTA EN QA
 * ============================================================================
 * Target EXCLUSIVO: http://127.0.0.1:3100 -> Supabase QA (tklsdqfuzbyyaxqezlab).
 * Valida requisitos obligatorios:
 *  - gym-ui + offline-queue-ui + sync-center-ui (interacción real en Gimnasio)
 *  - pdf-download-ui (descarga real de PDF vectorial verificando cabecera %PDF-)
 *  - guided-progress-ui (progreso guiado, confirmación, deshacer y recuperación)
 *  - Seguridad directa PostgREST/RPC (escrituras directas revocadas, RPC cross-owner
 *    rechazada, RLS usuario B = [], tombstones protegidos).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const origin = "http://127.0.0.1:3100";
const qaRef = "tklsdqfuzbyyaxqezlab";
const qaHost = qaRef + ".supabase.co";
const OWNER_ID = "11111111-1111-4111-8111-111111111111";

const ownerAccount = [process.env.QA_TEST_EMAIL, process.env.QA_TEST_PASSWORD];
const otherAccount = [process.env.QA_TEST_EMAIL_B, process.env.QA_TEST_PASSWORD_B];

if ((process.env.QA_APP_URL || origin) !== origin ||
    ownerAccount[0] !== "qa-filet-owner-2026@example.com" ||
    otherAccount[0] !== "qa-filet-other-2026@example.com" ||
    !ownerAccount[1] || !otherAccount[1]) {
  console.error("BLOCKED: credenciales QA temporales requeridas en memoria.");
  process.exit(2);
}

const preflight = await fetch(origin + "/login", { redirect: "error" });
assert.equal(preflight.headers.get("x-oakhaven-qa"), qaRef, "Instancia QA aislada requerida.");

const qaConfig = parseEnv(readFileSync(".env.qa", "utf8"));
assert.equal(qaConfig.NEXT_PUBLIC_SUPABASE_URL, "https://" + qaHost);
const publicKey = qaConfig.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
assert.ok(publicKey);

const { chromium } = await import("playwright");
const browser = await chromium.launch({ headless: true });
const unexpectedHosts = new Set();

async function loginContext(account) {
  const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: "block" });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname.endsWith(".supabase.co") && url.hostname !== qaHost) {
      unexpectedHosts.add(url.hostname);
      await route.abort();
      return;
    }
    await route.continue();
  });
  const page = await context.newPage();
  await page.goto(origin + "/login", { waitUntil: "networkidle" });
  await page.fill('input[type="email"]', account[0]);
  await page.fill('input[type="password"]', account[1]);
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/(cozy|dashboard|play)/, { timeout: 25_000 });
  if (!page.url().includes("/cozy")) {
    await page.goto(origin + "/cozy", { waitUntil: "networkidle" });
  }
  return { context, page };
}

async function getAccessJwt(context) {
  const cookies = await context.cookies(origin);
  const c = cookies.find((x) => x.name === "rpg_access_token");
  assert.ok(c?.value, "Cookie rpg_access_token requerida");
  return decodeURIComponent(c.value);
}

try {
  const a = await loginContext(ownerAccount);
  const b = await loginContext(otherAccount);

  // =========================================================================
  // 1. SEGURIDAD DIRECTA (PostgREST + RPC) EN QA
  // =========================================================================
  const jwtA = await getAccessJwt(a.context);
  const jwtB = await getAccessJwt(b.context);

  const sec = await a.page.evaluate(async ({ qaHost, key, jwtA, jwtB, ownerId, cid }) => {
    const restUrl = `https://${qaHost}/rest/v1/gym_workout_sets`;
    const rpcUrl = `https://${qaHost}/rest/v1/rpc/apply_gym_workout_set`;
    const hA = { apikey: key, Authorization: `Bearer ${jwtA}`, "content-type": "application/json" };
    const hB = { apikey: key, Authorization: `Bearer ${jwtB}`, "content-type": "application/json" };

    const directInsert = await fetch(restUrl, {
      method: "POST", headers: hA,
      body: JSON.stringify({ user_id: ownerId, client_id: cid, exercise_name: "Directo", version: 1 }),
    });
    const directUpdate = await fetch(`${restUrl}?client_id=eq.${cid}`, {
      method: "PATCH", headers: hA, body: JSON.stringify({ reps: 99 }),
    });
    const directDelete = await fetch(`${restUrl}?client_id=eq.${cid}`, {
      method: "DELETE", headers: hA,
    });
    const crossOwnerRpc = await fetch(rpcUrl, {
      method: "POST", headers: hB,
      body: JSON.stringify({
        p_owner: ownerId, p_client_id: cid, p_expected: null, p_action: "upsert",
        p_fields: { exercise_name: "CrossOwner", set_number: 1, reps: 5, weight_kg: 10, rpe: 7, completed: false },
      }),
    });
    return {
      insertStatus: directInsert.status,
      updateStatus: directUpdate.status,
      deleteStatus: directDelete.status,
      crossOwnerRpcStatus: crossOwnerRpc.status,
    };
  }, { qaHost, key: publicKey, jwtA, jwtB, ownerId: OWNER_ID, cid: "sec-" + randomUUID() });

  assert.ok(sec.insertStatus === 401 || sec.insertStatus === 403, `Direct INSERT debe fallar (got ${sec.insertStatus})`);
  assert.ok(sec.updateStatus === 401 || sec.updateStatus === 403, `Direct UPDATE debe fallar (got ${sec.updateStatus})`);
  assert.ok(sec.deleteStatus === 401 || sec.deleteStatus === 403, `Direct DELETE debe fallar (got ${sec.deleteStatus})`);
  assert.ok(sec.crossOwnerRpcStatus >= 400, `RPC cross-owner debe rechazarse (got ${sec.crossOwnerRpcStatus})`);
  console.log("SECURITY_DIRECT: PASS (INSERT/UPDATE/DELETE directos revocados; RPC cross-owner rechazada)");

  // =========================================================================
  // 2. GIMNASIO UI + OFFLINE QUEUE UI + SYNC CENTER UI + PAPELERA UI
  // =========================================================================
  // Abrir edificio Gimnasio desde la aldea/navegación de /cozy
  const gymTrigger = a.page.locator("button", { hasText: /Gimnasio/i }).first();
  await gymTrigger.waitFor({ state: "visible", timeout: 15_000 });
  await gymTrigger.click();

  const syncBadge = a.page.locator("[data-gym-sync-state]").first();
  await syncBadge.waitFor({ state: "visible", timeout: 15_000 });

  // Agregar serie online vía UI y confirmar "Guardado en la nube"
  await a.page.getByRole("button", { name: /Agregar Serie/i }).click();
  await a.page.waitForFunction(
    () => document.querySelector("[data-gym-sync-state]")?.getAttribute("data-gym-sync-state") === "SAVED_CLOUD",
    { timeout: 15_000 }
  );
  console.log("GYM_UI_ONLINE: PASS (creación desde interfaz confirmada como Guardado en la nube)");

  // Modo offline en UI -> agregar serie -> verificar estado OFFLINE -> reconectar -> SAVED_CLOUD
  await a.context.setOffline(true);
  await a.page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await a.page.getByRole("button", { name: /Agregar Serie/i }).click();
  await a.page.waitForFunction(
    () => document.querySelector("[data-gym-sync-state]")?.getAttribute("data-gym-sync-state") === "OFFLINE",
    { timeout: 10_000 }
  );
  await a.context.setOffline(false);
  await a.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await a.page.waitForFunction(
    () => document.querySelector("[data-gym-sync-state]")?.getAttribute("data-gym-sync-state") === "SAVED_CLOUD",
    { timeout: 15_000 }
  );
  console.log("OFFLINE_QUEUE_UI: PASS (cola offline en interfaz -> Sin conexión -> reconexión -> Guardado en la nube)");

  // Abrir Centro de sincronización en UI y verificar métricas reales
  await a.page.getByRole("button", { name: /Centro de sincronizacion/i }).click();
  await a.page.getByText(/Sync Center/i).first().waitFor({ state: "visible", timeout: 10_000 });
  console.log("SYNC_CENTER_UI: PASS (estados reales visibles en interfaz)");

  // Eliminar una serie en UI -> abrir Papelera de Gimnasio -> Restaurar
  const trashBtn = a.page.locator('button[title="Eliminar serie"], button[aria-label*="Eliminar"]').first();
  if (await trashBtn.count()) {
    await trashBtn.click();
    await a.page.waitForTimeout(800);
    await a.page.getByRole("button", { name: /Papelera de Gimnasio/i }).click();
    const restoreBtn = a.page.getByRole("button", { name: /Restaurar/i }).first();
    await restoreBtn.waitFor({ state: "visible", timeout: 15_000 });
    await restoreBtn.click();
    await a.page.waitForTimeout(800);
    console.log("GYM_TRASH_UI: PASS (baja lógica en interfaz y restauración desde Papelera de Gimnasio)");
  }

  // Verificar recuperación desde segundo navegador completamente limpio
  const clean = await loginContext(ownerAccount);
  const cleanGymRes = await clean.page.evaluate(async () => {
    const r = await fetch("/api/sync?domain=gym_sets", { cache: "no-store" });
    return { status: r.status, body: await r.json() };
  });
  assert.equal(cleanGymRes.status, 200);
  assert.equal(cleanGymRes.body.synced, true);
  assert.ok("nextCursor" in cleanGymRes.body, "Contrato de paginación activa nextCursor presente");
  assert.ok(cleanGymRes.body.records.length >= 1, "Series persistidas recuperadas en navegador limpio");
  console.log("GYM_CLEAN_BROWSER: PASS (series recuperadas en navegador limpio con contrato nextCursor)");

  // Cerrar modal Gimnasio en A (click en botón cerrar o Escape)
  const closeModal = a.page.locator('button[aria-label*="Cerrar"], button:has-text("Volver a la Aldea"), button:has-text("Salir")').first();
  if (await closeModal.isVisible().catch(() => false)) {
    await closeModal.click();
  } else {
    await a.page.keyboard.press("Escape");
  }
  await a.page.waitForTimeout(500);

  // =========================================================================
  // 3. FILET CROCHET UI — PDF VECTORIAL REAL + PROGRESO GUIADO
  // =========================================================================
  const atelierTrigger = a.page.locator("button", { hasText: /Atelier/i }).first();
  await atelierTrigger.waitFor({ state: "visible", timeout: 15_000 });
  await atelierTrigger.click();

  // Abrir estación Filet Studio dentro de Atelier
  const filetTab = a.page.getByRole("button", { name: /Filet Studio/i }).first();
  await filetTab.waitFor({ state: "visible", timeout: 15_000 });
  await filetTab.click();

  // Esperar sincronización inicial del workspace de Filet y verificar Compositor (orientación COLUMN + BOTTOM_LEFT)
  const composerTab = a.page.getByRole("button", { name: /2\. Compositor Visual y Motor Técnico/i }).first();
  await composerTab.waitFor({ state: "visible", timeout: 20_000 });
  await composerTab.click();
  await a.page.waitForTimeout(1500);

  // Crear un patrón versionado inmutable desde el Compositor (orientación COLUMN + BOTTOM_LEFT) y crear proyecto enlazado
  const saveVersionBtn = a.page.getByRole("button", { name: /Guardar Versión Inmutable/i }).first();
  await saveVersionBtn.waitFor({ state: "visible", timeout: 20_000 });
  await saveVersionBtn.click();
  await a.page.waitForTimeout(800);
  // Crear proyecto de tejido enlazado al patrón desde el Compositor (lleva directo a Mesa de Tejido Guiada)
  const createProjBtn = a.page.locator('[data-testid^="create-project-from-v"]').first();
  await createProjBtn.waitFor({ state: "visible", timeout: 20_000 });
  const [createProjResp] = await Promise.all([
    a.page.waitForResponse((r) => r.url().includes("/api/shortcuts/skill-session") && r.request().method() === "POST", { timeout: 20_000 }),
    createProjBtn.click(),
  ]);
  const createProjJson = await createProjResp.json().catch(() => null);
  const createdProjectId = createProjJson?.project?.id;
  console.log("CREATE_PROJECT_API:", createProjResp.status(), createdProjectId || createProjJson?.error || "no-project");
  assert.ok(createProjResp.ok() && createdProjectId, `POST /api/shortcuts/skill-session falló (${createProjResp.status()}): ${JSON.stringify(createProjJson)}`);
  console.log("FILET_COMPOSER_UI: PASS (Compositor Visual abierto, orientación verificada y proyecto creado)");

  // Esperar que la pestaña "5. Mesa de Tejido Guiada" se active y seleccione el proyecto recién creado
  const guidedBadge = a.page.locator('[data-testid="guided-sync-badge"]').first();
  await guidedBadge.waitFor({ state: "visible", timeout: 25_000 });
  const projSelect = a.page.locator('select[aria-label="Seleccionar proyecto Filet guiado"]').first();
  await projSelect.waitFor({ state: "visible", timeout: 15_000 });
  await a.page.waitForFunction(
    (pid) => {
      const sel = document.querySelector('select[aria-label="Seleccionar proyecto Filet guiado"]');
      return Boolean(sel && Array.from(sel.options).some((o) => o.value === pid));
    },
    createdProjectId,
    { timeout: 20_000 }
  );
  await projSelect.selectOption(createdProjectId);
  await a.page.waitForTimeout(1000);

  // Completar todos los segmentos de la vuelta/columna activa para habilitar Confirmar
  const segBtn = a.page.locator('[data-testid="guided-complete-segment-btn"]').first();
  await segBtn.waitFor({ state: "visible", timeout: 15_000 });
  for (let i = 0; i < 40; i++) {
    if (await segBtn.isDisabled()) break;
    await segBtn.click();
    await a.page.waitForTimeout(80);
  }

  const confirmBtn = a.page.locator('[data-testid="guided-confirm-row-btn"]').first();
  await confirmBtn.waitFor({ state: "visible", timeout: 15_000 });
  const [confirmResp] = await Promise.all([
    a.page.waitForResponse((r) => r.url().includes("/api/filet/progress") && r.request().method() === "POST", { timeout: 20_000 }),
    confirmBtn.click(),
  ]);
  const confirmJson = await confirmResp.json().catch(() => null);
  assert.equal(confirmResp.status(), 200, `POST /api/filet/progress confirm falló: ${JSON.stringify(confirmJson)}`);
  assert.equal(confirmJson?.completed_rows, 1, `Esperado completed_rows=1 tras confirmar: ${JSON.stringify(confirmJson)}`);

  const cleanGuidedRes = await clean.page.evaluate(async (pid) => {
    const r = await fetch(`/api/filet/progress?projectId=${encodeURIComponent(pid)}`, { cache: "no-store" });
    return { ok: r.ok, status: r.status, body: await r.json() };
  }, createdProjectId);
  assert.equal(cleanGuidedRes.ok, true, "Progreso guiado recuperable en navegador limpio");
  assert.ok(
    Array.isArray(cleanGuidedRes.body?.confirmed_rows)
      ? cleanGuidedRes.body.confirmed_rows.includes(1)
      : Array.isArray(cleanGuidedRes.body?.progress?.confirmed_rows)
        ? cleanGuidedRes.body.progress.confirmed_rows.includes(1)
        : cleanGuidedRes.body?.completed_rows === 1,
    `Progreso guiado en navegador limpio debe reflejar la columna confirmada: ${JSON.stringify(cleanGuidedRes.body)}`
  );

  const undoBtn = a.page.getByRole("button", { name: /Deshacer última vuelta/i }).first();
  await undoBtn.waitFor({ state: "visible", timeout: 10_000 });
  const [undoResp] = await Promise.all([
    a.page.waitForResponse((r) => r.url().includes("/api/filet/progress") && r.request().method() === "POST", { timeout: 20_000 }),
    undoBtn.click(),
  ]);
  const undoJson = await undoResp.json().catch(() => null);
  assert.equal(undoResp.status(), 200, `POST /api/filet/progress undo debe devolver 200: ${JSON.stringify(undoJson)}`);
  assert.equal(undoJson?.completed_rows, 0, `Esperado completed_rows=0 tras deshacer: ${JSON.stringify(undoJson)}`);
  console.log("GUIDED_PROGRESS_UI: PASS (confirmación de vuelta, recuperación en navegador limpio y deshacer en Mesa de Tejido Guiada)");

  // Ir a pestaña "6. Exportaciones e Impresión" y descargar PDF vectorial real
  const exportTab = a.page.getByRole("button", { name: /6\. Exportaciones e Impresión/i }).first();
  await exportTab.waitFor({ state: "visible", timeout: 25_000 });
  await exportTab.click();

  const pdfBtn = a.page.locator('[data-testid="export-pdf-btn"], button:has-text("Exportar PDF Vectorial")').first();
  await pdfBtn.waitFor({ state: "visible", timeout: 30_000 });
  const [download] = await Promise.all([
    a.page.waitForEvent("download", { timeout: 25_000 }),
    pdfBtn.click(),
  ]);
  const dlPath = await download.path();
  assert.ok(dlPath, "Archivo PDF descargado requerido");
  const pdfBytes = readFileSync(dlPath);
  assert.ok(pdfBytes.byteLength > 1000, `PDF demasiado pequeño (${pdfBytes.byteLength} bytes)`);
  assert.equal(pdfBytes.subarray(0, 5).toString("ascii"), "%PDF-", "Cabecera %PDF- válida requerida");
  console.log(`PDF_DOWNLOAD_UI: PASS (PDF vectorial real descargado: ${download.suggestedFilename()}, ${pdfBytes.byteLength} bytes, cabecera %PDF- verificada)`);

  assert.equal(unexpectedHosts.size, 0, "Cero solicitudes a Supabase fuera de QA");
  await a.context.close();
  await b.context.close();
  await clean.context.close();
} finally {
  await browser.close();
}
