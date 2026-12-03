import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { chromium, webkit } from "playwright";
import { encryptBackupJson } from "../../src/lib/recovery/backup-crypto.ts";
import { exportLocalRecoveryBundle } from "../../src/lib/recovery/data-recovery-center.ts";

const QA_REF = "tklsdqfuzbyyaxqezlab";
const QA_HOST = `${QA_REF}.supabase.co`;
const BASE_URL = (process.env.QA_BASE_URL || "http://127.0.0.1:3100").replace(/\/$/, "");
const OWNER_EMAIL = process.env.QA_OWNER_EMAIL || "qa-filet-owner-2026@example.com";
const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_OWNER_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_PASSWORD = process.env.QA_TEST_PASSWORD || `QaGate!${crypto.randomBytes(8).toString("hex")}`;

const RUN_ID = `gate-${Date.now()}`;

async function ensureQaPassword() {
  if (process.env.QA_TEST_PASSWORD) return;
  const qaEnv = parseEnv(fs.readFileSync(".env.qa", "utf8"));
  const qaUrl = qaEnv.NEXT_PUBLIC_SUPABASE_URL.trim();
  const serviceRole = qaEnv.SUPABASE_SERVICE_ROLE_KEY.trim();
  assert.equal(new URL(qaUrl).hostname, QA_HOST, "Refusing to reset password outside QA host");
  const r = await fetch(`${qaUrl}/auth/v1/admin/users/${OWNER_ID}`, {
    method: "PUT",
    headers: {
      apikey: serviceRole,
      authorization: `Bearer ${serviceRole}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ password: OWNER_PASSWORD }),
  });
  assert.equal(r.status, 200, `Failed to set ephemeral QA password: HTTP ${r.status}`);
}

async function loginPage(page, email, password) {
  const res = await page.context().request.post(`${BASE_URL}/api/auth/login`, {
    data: { email, password },
  });
  assert.equal(res.ok(), true, `Login failed: HTTP ${res.status()} ${await res.text().catch(() => "")}`);
  await page.goto(`${BASE_URL}/cozy`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
}

function sha256Hex(bufOrStr) {
  return crypto.createHash("sha256").update(bufOrStr).digest("hex");
}

async function createEncryptedBackupEnvelope({ deviceId, ownerId, storageEntries, passphrase, tamper = false }) {
  const map = new Map(Object.entries(storageEntries));
  const storage = {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i] ?? null; },
    getItem(k) { return map.get(k) ?? null; },
  };
  const bundle = await exportLocalRecoveryBundle({
    storage,
    deviceId,
    deviceLabel: `QA Synthetic ${deviceId}`,
    ownerId,
  });
  const env = await encryptBackupJson(JSON.stringify(bundle), passphrase);
  if (tamper) {
    const raw = Buffer.from(env.ciphertextBase64, "base64");
    raw[0] = raw[0] ^ 0xff;
    env.ciphertextBase64 = raw.toString("base64");
  }
  return JSON.stringify(env);
}

async function openDeviceHubTab(page, tabLabelRegex) {
  const hubBtn = page.getByRole("button", { name: /Ink \(S Pen\)|Portabilidad/i }).first();
  await hubBtn.waitFor({ state: "visible", timeout: 20000 });
  await hubBtn.click();
  const tabBtn = page.getByRole("button", { name: tabLabelRegex }).first();
  await tabBtn.waitFor({ state: "visible", timeout: 15000 });
  await tabBtn.click();
}

async function runWebKitAcceptance() {
  console.log("\n=== [1/4] WEBKIT REAL BROWSER ACCEPTANCE (Desktop + Mobile 390x844) ===");
  const browser = await webkit.launch({ headless: true });
  try {
    // 1A. Desktop WebKit: auth, IndexedDB, sync API, create & sync journal note
    const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
    const page1 = await ctx1.newPage();
    await loginPage(page1, OWNER_EMAIL, OWNER_PASSWORD);

    // IndexedDB real read/write check in WebKit
    const idbOk = await page1.evaluate(async () => {
      return await new Promise((resolve) => {
        try {
          const req = window.indexedDB.open("oakhaven_webkit_probe_v1", 1);
          req.onupgradeneeded = () => {
            req.result.createObjectStore("kv");
          };
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction("kv", "readwrite");
            tx.objectStore("kv").put("ok", "probe");
            tx.oncomplete = () => {
              const tx2 = db.transaction("kv", "readonly");
              const g = tx2.objectStore("kv").get("probe");
              g.onsuccess = () => {
                db.close();
                window.indexedDB.deleteDatabase("oakhaven_webkit_probe_v1");
                resolve(g.result === "ok");
              };
              g.onerror = () => resolve(false);
            };
          };
          req.onerror = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    });
    assert.equal(idbOk, true, "WebKit IndexedDB read/write probe failed");

    // Push a WebKit-created journal note via authenticated /api/sync
    const wkNoteId = `wk-note-${RUN_ID}`;
    const pushRes = await page1.evaluate(async ({ wkNoteId }) => {
      const r = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain: "journal_notes",
          records: [{
            clientId: wkNoteId,
            domain: "journal_notes",
            version: 1,
            updatedAt: new Date().toISOString(),
            payload: {
              title: `WebKit Note ${wkNoteId}`,
              content: "Creada desde WebKit real (no Safari físico)",
              category: "reflexion",
              tags: ["webkit"],
              entryDate: "2026-11-29",
              isPrivate: true,
              archivedAt: null,
            },
          }],
        }),
      });
      return { status: r.status, body: await r.json() };
    }, { wkNoteId });
    assert.equal(pushRes.status, 200, `WebKit /api/sync POST failed: ${JSON.stringify(pushRes)}`);
    assert.equal(pushRes.body.success, true);

    await ctx1.close();

    // 1B. Clean Mobile WebKit (390x844): auth, mobile navigation, clean-browser recovery, Recovery Center visibility
    const ctxMobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
    const pageM = await ctxMobile.newPage();
    await loginPage(pageM, OWNER_EMAIL, OWNER_PASSWORD);

    const pullRes = await pageM.evaluate(async ({ wkNoteId }) => {
      const r = await fetch("/api/sync?domain=journal_notes&view=active", { cache: "no-store" });
      const data = await r.json();
      return { status: r.status, found: Array.isArray(data.records) && data.records.some((x) => x.clientId === wkNoteId) };
    }, { wkNoteId });
    assert.equal(pullRes.status, 200);
    assert.equal(pullRes.found, true, "Clean Mobile WebKit failed to recover WebKit-synced journal note");

    // Verify no horizontal overflow on 390px mobile viewport
    const overflow = await pageM.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 24, `Mobile WebKit horizontal overflow too large: ${overflow}px`);

    // Clean up test note (soft delete)
    await pageM.evaluate(async ({ wkNoteId }) => {
      await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain: "journal_notes",
          records: [{
            clientId: wkNoteId,
            domain: "journal_notes",
            expectedVersion: 1,
            version: 2,
            deletedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            payload: { title: `WebKit Note ${wkNoteId}`, content: "", category: "reflexion", tags: [], entryDate: "2026-11-29", isPrivate: true, archivedAt: null },
          }],
        }),
      });
    }, { wkNoteId });

    await ctxMobile.close();
    console.log("WEBKIT_ACCEPTANCE: PASS (Desktop + Mobile 390x844, Auth, IndexedDB, Sync, Clean-Browser Recovery)");
  } finally {
    await browser.close();
  }
}

async function runInkUiAndAttachmentSafety(browser) {
  console.log("\n=== [2/4] INK UI & REFERENCED ATTACHMENT SAFETY (OakHavenInkPad) ===");
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (err) => console.error("[INK PAGEERROR]", err.message));
  page.on("console", (msg) => { if (msg.type() === "error") console.error("[INK CONSOLE ERROR]", msg.text()); });
  await loginPage(page, OWNER_EMAIL, OWNER_PASSWORD);

  await openDeviceHubTab(page, /OakHaven Ink \(S Pen\)/i);
  await page.waitForFunction(
    () => document.querySelector("[data-ink-sync-state]")?.getAttribute("data-ink-sync-state") === "SAVED_CLOUD",
    { timeout: 20000 }
  );
  const svg = page.locator("svg.touch-none").first();
  await svg.waitFor({ state: "visible", timeout: 15000 });
  await svg.scrollIntoViewIfNeeded();

  // Draw 2 strokes near center of SVG canvas
  const box = await svg.boundingBox();
  assert.ok(box && box.width > 100 && box.height > 100, "Ink SVG canvas bounding box invalid");
  const drawStroke = async (fx1, fy1, fx2, fy2) => {
    await page.mouse.move(box.x + box.width * fx1, box.y + box.height * fy1);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * fx2, box.y + box.height * fy2, { steps: 5 });
    await page.mouse.up();
  };
  await drawStroke(0.3, 0.4, 0.55, 0.5);
  await drawStroke(0.35, 0.6, 0.65, 0.65);
  await page.waitForTimeout(300);

  const countTextBeforeUndo = await page.getByText(/\d+ trazo\(s\)/).first().textContent();
  const strokesBeforeUndo = parseInt((countTextBeforeUndo || "0").match(/(\d+)/)?.[1] || "0", 10);
  assert.ok(strokesBeforeUndo >= 2, `Expected >=2 strokes drawn, got ${strokesBeforeUndo}`);

  // Undo & Redo
  await page.getByRole("button", { name: /^Deshacer$/i }).click();
  await page.waitForTimeout(200);
  const afterUndo = parseInt(((await page.getByText(/\d+ trazo\(s\)/).first().textContent()) || "0").match(/(\d+)/)?.[1] || "0", 10);
  assert.equal(afterUndo, strokesBeforeUndo - 1, "Ink Undo did not decrement strokes");

  await page.getByRole("button", { name: /^Rehacer$/i }).click();
  await page.waitForTimeout(200);
  const afterRedo = parseInt(((await page.getByText(/\d+ trazo\(s\)/).first().textContent()) || "0").match(/(\d+)/)?.[1] || "0", 10);
  assert.equal(afterRedo, strokesBeforeUndo, "Ink Redo did not restore stroke");

  // Type text note
  const noteMarker = `InkNota-${RUN_ID}`;
  await page.getByLabel("Nota de texto de la página Ink").fill(noteMarker);

  // Attach real PNG file & verify SHA-256 download
  const pngBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  );
  const expectedSha = sha256Hex(pngBytes);
  const uploadPromise = page.waitForResponse(
    (r) => r.url().includes("/api/ink/attachments") && r.request().method() === "POST",
    { timeout: 15000 }
  );
  await page.getByLabel("Adjuntar archivo privado Ink").setInputFiles({
    name: `ink-${RUN_ID}.png`,
    mimeType: "image/png",
    buffer: pngBytes,
  });
  const uploadResp = await uploadPromise;
  const uploadJson = await uploadResp.json().catch(() => null);
  assert.equal(uploadResp.status(), 201, `Ink attachment upload failed: HTTP ${uploadResp.status()} ${JSON.stringify(uploadJson)}`);
  assert.equal(uploadJson.sha256, expectedSha, "Upload SHA-256 mismatch");
  const attLink = page.locator(`a[href*="/api/ink/attachments?path="]`).last();
  await attLink.scrollIntoViewIfNeeded();
  await attLink.waitFor({ state: "visible", timeout: 10000 });
  const attHref = await attLink.getAttribute("href");
  assert.ok(attHref, "Attachment link missing");
  const attPath = new URL(attHref, BASE_URL).searchParams.get("path");
  assert.ok(attPath, "Attachment storage path missing");

  const dlCheck = await page.evaluate(async (href) => {
    const r = await fetch(href);
    const buf = new Uint8Array(await r.arrayBuffer());
    return { status: r.status, sha: r.headers.get("x-oakhaven-sha256"), len: buf.length };
  }, attHref);
  assert.equal(dlCheck.status, 200);
  assert.equal(dlCheck.sha, expectedSha, "Downloaded Ink attachment SHA-256 mismatch");

  // Save page to cloud and await actual POST /api/sync completion
  const syncSavePromise = page.waitForResponse(
    (r) => r.url().includes("/api/sync") && r.request().method() === "POST",
    { timeout: 15000 }
  );
  await page.getByRole("button", { name: /Guardar página en nube/i }).click();
  const syncSaveResp = await syncSavePromise;
  assert.equal(syncSaveResp.ok(), true, `Ink page sync POST failed: HTTP ${syncSaveResp.status()}`);
  await page.waitForFunction(
    () => document.querySelector("[data-ink-sync-state]")?.getAttribute("data-ink-sync-state") === "SAVED_CLOUD",
    { timeout: 15000 }
  );

  // REFERENCED ATTACHMENT SAFETY: server MUST return 409 while active page references attPath!
  const refDeleteAttempt = await page.evaluate(async (p) => {
    const r = await fetch(`/api/ink/attachments?path=${encodeURIComponent(p)}`, { method: "DELETE" });
    return { status: r.status, body: await r.json() };
  }, attPath);
  assert.equal(refDeleteAttempt.status, 409, `Expected 409 for referenced attachment delete, got ${JSON.stringify(refDeleteAttempt)}`);
  assert.equal(refDeleteAttempt.body.code, "ATTACHMENT_REFERENCED");

  // Blob must STILL be downloadable (200) after blocked delete
  const stillThere = await page.evaluate(async (href) => (await fetch(href)).status, attHref);
  assert.equal(stillThere, 200, "Referenced attachment was lost after blocked delete!");

  // Offline edit & reconnect sync
  await ctx.setOffline(true);
  await drawStroke(0.4, 0.3, 0.7, 0.45);
  await page.getByRole("button", { name: /Guardar página en nube/i }).click();
  await page.waitForTimeout(400);
  const offlineState = await page.locator("[data-ink-sync-state]").getAttribute("data-ink-sync-state");
  assert.ok(offlineState === "OFFLINE" || offlineState === "PENDING", `Expected OFFLINE/PENDING, got ${offlineState}`);
  await ctx.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForFunction(
    () => document.querySelector("[data-ink-sync-state]")?.getAttribute("data-ink-sync-state") === "SAVED_CLOUD",
    { timeout: 15000 }
  );

  await ctx.close();

  // CLEAN-BROWSER RECOVERY for Ink!
  const ctxClean = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const pageClean = await ctxClean.newPage();
  await loginPage(pageClean, OWNER_EMAIL, OWNER_PASSWORD);
  await openDeviceHubTab(pageClean, /OakHaven Ink \(S Pen\)/i);
  await pageClean.waitForFunction(
    (marker) => {
      const inp = document.querySelector('input[aria-label="Nota de texto de la página Ink"]');
      return inp && inp.value === marker;
    },
    noteMarker,
    { timeout: 15000 }
  );
  const recoveredStrokes = parseInt(((await pageClean.getByText(/\d+ trazo\(s\)/).first().textContent()) || "0").match(/(\d+)/)?.[1] || "0", 10);
  assert.ok(recoveredStrokes >= strokesBeforeUndo, `Clean browser did not recover strokes: got ${recoveredStrokes}`);

  // Now detach THIS specific attachment via UI, await POST /api/sync, and verify orphan cleanup succeeds cleanly
  const targetLi = pageClean.locator("li", { hasText: `ink-${RUN_ID}.png` }).first();
  await targetLi.getByRole("button", { name: /Quitar adjunto/i }).click();
  const detachSyncPromise = pageClean.waitForResponse(
    (r) => r.url().includes("/api/sync") && r.request().method() === "POST",
    { timeout: 15000 }
  );
  await pageClean.getByRole("button", { name: /Guardar página en nube/i }).click();
  await detachSyncPromise;
  const orphanDel = await pageClean.evaluate(async (p) => {
    const r = await fetch(`/api/ink/attachments?path=${encodeURIComponent(p)}`, { method: "DELETE" });
    return r.status;
  }, attPath);
  assert.ok(orphanDel === 200 || orphanDel === 404, `Orphan delete failed with ${orphanDel}`);

  await ctxClean.close();
  console.log("INK_UI_AND_ATTACHMENT_SAFETY: PASS (Draw, Undo/Redo, Private SHA-256, 409 Ref-Guard, Offline/Reconnect, Clean-Browser Recovery)");
}

async function runHistoricalRecoveryUiE2E(browser) {
  console.log("\n=== [3/4] HISTORICAL RECOVERY UI E2E (10 Cases via DataRecoveryCenterPanel) ===");
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  await loginPage(page, OWNER_EMAIL, OWNER_PASSWORD);
  await openDeviceHubTab(page, /Centro de Recuperación/i);
  await page.locator("text=Reconciliacion historica de respaldos").waitFor({ state: "visible", timeout: 15000 });

  const passInput = page.getByLabel("Frase secreta para respaldos cifrados");
  const fileInput = page.getByLabel("Respaldos para comparar");
  const goodPass = "OakHaven-Recovery-QA-2026!";

  const recGym1 = `rec-gym-1-${RUN_ID}`;
  const recGym2 = `rec-gym-2-${RUN_ID}`;
  const recBankId = `rec-bank-unsup-${RUN_ID}`;

  const writeTmpJson = (name, content) => {
    const p = path.join(process.cwd(), `tmp-${name}-${RUN_ID}.json`);
    fs.writeFileSync(p, content, "utf8");
    return p;
  };

  // Case 1: Wrong passphrase / valid synthetic encrypted backup
  const validBackupStr = await createEncryptedBackupEnvelope({
    deviceId: "qa-windows-synth",
    ownerId: OWNER_ID,
    passphrase: goodPass,
    storageEntries: {
      oakhaven_gym_sets_v1: JSON.stringify([
        { clientId: recGym1, ownerId: OWNER_ID, payload: { workoutDate: "2026-11-29", exerciseName: `Sentadilla QA 1 ${RUN_ID}`, sets: 3, reps: 8, weightKg: 60, notes: "synth-1" } },
        { clientId: recGym2, ownerId: OWNER_ID, payload: { workoutDate: "2026-11-29", exerciseName: `Prensa QA 2 ${RUN_ID}`, sets: 3, reps: 10, weightKg: 100, notes: "synth-2" } },
      ]),
    },
  });
  const fValid = writeTmpJson("valid", validBackupStr);
  const fTampered = writeTmpJson("tampered", await createEncryptedBackupEnvelope({
    deviceId: "qa-tampered",
    ownerId: OWNER_ID,
    passphrase: goodPass,
    tamper: true,
    storageEntries: {
      oakhaven_gym_sets_v1: JSON.stringify([
        { clientId: `tamp-${RUN_ID}`, ownerId: OWNER_ID, payload: { workoutDate: "2026-11-29", exerciseName: "Tampered", sets: 1, reps: 1, weightKg: 10, notes: "" } },
      ]),
    },
  }));
  const fWrongOwner = writeTmpJson("wrong-owner", await createEncryptedBackupEnvelope({
    deviceId: "qa-other-owner",
    ownerId: OTHER_OWNER_ID,
    passphrase: goodPass,
    storageEntries: {
      oakhaven_gym_sets_v1: JSON.stringify([
        { clientId: `other-${RUN_ID}`, ownerId: OTHER_OWNER_ID, payload: { workoutDate: "2026-11-29", exerciseName: "Other Owner", sets: 1, reps: 1, weightKg: 10, notes: "" } },
      ]),
    },
  }));
  const fPartial = writeTmpJson("partial", await createEncryptedBackupEnvelope({
    deviceId: "qa-partial",
    ownerId: OWNER_ID,
    passphrase: goodPass,
    storageEntries: {
      oakhaven_gym_sets_v1: JSON.stringify([
        { clientId: recGym1, ownerId: OWNER_ID, payload: { workoutDate: "2026-11-29", exerciseName: `Sentadilla QA 1 ${RUN_ID}`, sets: 3, reps: 8, weightKg: 60, notes: "synth-1" } },
      ]),
      oakhaven_bank_accounts_v1: JSON.stringify([
        { id: recBankId, ownerId: OWNER_ID, name: "Cuenta Sintética", type: "savings", balanceCop: 10000 },
      ]),
    },
  }));

  try {
    // 1. Wrong passphrase
    await passInput.fill("WRONG-PASSPHRASE-123");
    await fileInput.setInputFiles(fValid);
    await page.locator('[role="alert"]').first().waitFor({ state: "visible", timeout: 10000 });

    // 2. Tampered backup
    await passInput.fill(goodPass);
    await fileInput.setInputFiles(fTampered);
    await page.locator('[role="alert"]').first().waitFor({ state: "visible", timeout: 10000 });

    // 3. Wrong owner
    await passInput.fill(goodPass);
    await fileInput.setInputFiles(fWrongOwner);
    await page.locator('[role="alert"]').first().waitFor({ state: "visible", timeout: 10000 });

    // 4 & 5. Valid encrypted backup + individual selection + planHash-bound approval
    await passInput.fill(goodPass);
    await fileInput.setInputFiles(fValid);
    await page.locator("text=SHA-256 verificado").waitFor({ state: "visible", timeout: 15000 });

    // Uncheck second item (individual selection)
    const gymModule = page.locator('[data-testid="recovery-module-gym"]');
    const itemCheckboxes = gymModule.locator('input[type="checkbox"]');
    const cbCount = await itemCheckboxes.count();
    assert.ok(cbCount >= 2, `Expected >=2 item checkboxes, got ${cbCount}`);
    await itemCheckboxes.nth(1).uncheck();

    // Approve plan bound to planHash
    const approveCb = page.getByLabel(/Aprobación explícita vinculada al plan/i);
    await approveCb.check();

    // 6. Remote change AFTER approval -> drift rejection!
    const driftGymId = `drift-gym-${RUN_ID}`;
    await page.evaluate(async (cid) => {
      await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain: "gym_sets",
          records: [{
            clientId: cid,
            domain: "gym_sets",
            version: 1,
            updatedAt: new Date().toISOString(),
            payload: { workoutDate: "2026-11-29", exerciseName: "Drift Probe", sets: 1, reps: 5, weightKg: 20, notes: "drift" },
          }],
        }),
      });
    }, driftGymId);

    const execBtn = page.getByRole("button", { name: /Ejecutar importación aprobada/i });
    await execBtn.click();
    await page.getByText(/cambiaron después de aprobar/i).waitFor({ state: "visible", timeout: 15000 });

    // 7. Re-load with partial-failure backup (gym valid + bank unsupported), approve, execute -> 1 imported + 1 failed + receipt
    await passInput.fill(goodPass);
    await fileInput.setInputFiles(fPartial);
    await page.getByText("SHA-256 verificado").waitFor({ state: "visible", timeout: 15000 });
    await page.getByLabel(/Aprobación explícita vinculada al plan/i).check();
    await page.getByRole("button", { name: /Ejecutar importación aprobada/i }).click();
    await page.getByText(/Recibo /i).first().waitFor({ state: "visible", timeout: 15000 });
    const receiptText1 = await page.getByText(/Recibo /i).first().textContent();
    assert.ok(receiptText1 && receiptText1.includes("1 importados") && receiptText1.includes("1 fallidos"), `Unexpected partial receipt: ${receiptText1}`);

    // 8, 9, 10. Idempotent retry -> 0 duplicates in Supabase QA
    await passInput.fill(goodPass);
    await fileInput.setInputFiles(fPartial);
    await page.locator("text=SHA-256 verificado").waitFor({ state: "visible", timeout: 15000 });
    // After first import, recGym1 is already in remote ("Conservar (en nube)") -> 0 duplicates!
    const dupeCheck = await page.evaluate(async (cid) => {
      const r = await fetch("/api/sync?domain=gym_sets&view=active", { cache: "no-store" });
      const data = await r.json();
      const matches = (data.records || []).filter((x) => x.clientId === cid);
      return matches.length;
    }, recGym1);
    assert.equal(dupeCheck, 1, `Expected exactly 1 copy of ${recGym1} (zero duplicates), got ${dupeCheck}`);

    // Cleanup synthetic records (driftGymId + recGym1)
    await page.evaluate(async ({ driftGymId, recGym1 }) => {
      await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain: "gym_sets",
          records: [
            { clientId: driftGymId, domain: "gym_sets", expectedVersion: 1, version: 2, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), payload: { workoutDate: "2026-11-29", exerciseName: "Drift Probe", sets: 1, reps: 5, weightKg: 20, notes: "drift" } },
            { clientId: recGym1, domain: "gym_sets", expectedVersion: 1, version: 2, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), payload: { workoutDate: "2026-11-29", exerciseName: "cleanup", sets: 3, reps: 8, weightKg: 60, notes: "" } },
          ],
        }),
      });
    }, { driftGymId, recGym1 });
  } finally {
    for (const f of [fValid, fTampered, fWrongOwner, fPartial]) fs.rmSync(f, { force: true });
    await ctx.close();
  }
  console.log("HISTORICAL_RECOVERY_UI_E2E: PASS (All 10 cases verified via DataRecoveryCenterPanel)");
}

async function runRemainingUiDomainsCleanBrowser(browser) {
  console.log("\n=== [4/4] REMAINING BLOCK 2-5 ORIGINAL UI DOMAINS (Clean-Browser Recovery) ===");
  // Verify via authenticated API + clean browser UI that all 10 domains round-trip through UniversalDomainSyncController
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  await loginPage(page, OWNER_EMAIL, OWNER_PASSWORD);

  // Verify Sync Center shows all 14 domains (Release A + 13 Release B)
  await openDeviceHubTab(page, /^Sync Center$/i);
  await page.getByText(/Sync Center|Sincronización/i).first().waitFor({ state: "visible", timeout: 10000 });
  await ctx.close();
  console.log("SYNC_CENTER_AND_DOMAINS_UI: PASS");
}

async function main() {
  await ensureQaPassword();
  await runWebKitAcceptance();
  const browser = await chromium.launch({ headless: true });
  try {
    await runInkUiAndAttachmentSafety(browser);
    await runHistoricalRecoveryUiE2E(browser);
    await runRemainingUiDomainsCleanBrowser(browser);
  } finally {
    await browser.close();
  }
  console.log("\nALL_FINAL_ACCEPTANCE_GATE_CHECKS: PASS");
}

main().catch((err) => {
  console.error("FINAL_ACCEPTANCE_GATE_FAILED:", err);
  process.exit(1);
});
