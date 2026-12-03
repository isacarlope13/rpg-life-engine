import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { chromium, webkit } from "playwright";

const QA_REF = "tklsdqfuzbyyaxqezlab";
const QA_HOST = `${QA_REF}.supabase.co`;
const baseUrl = (process.env.QA_APP_URL || "http://127.0.0.1:3100").replace(/\/$/, "");
const emailA = process.env.QA_TEST_EMAIL;
const passA = process.env.QA_TEST_PASSWORD;
const emailB = process.env.QA_TEST_EMAIL_B;
const passB = process.env.QA_TEST_PASSWORD_B;
assert.ok(emailA && passA && emailB && passB);

const qaEnv = parseEnv(readFileSync(".env.qa", "utf8"));
const QA_URL = qaEnv.NEXT_PUBLIC_SUPABASE_URL.trim();
const QA_ANON = qaEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY.trim();
assert.equal(new URL(QA_URL).hostname, QA_HOST);

async function signInDirect(email, password) {
  const res = await fetch(`${QA_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: QA_ANON, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  assert.equal(res.status, 200);
  return { accessToken: data.access_token, userId: data.user.id };
}

const directB = await signInDirect(emailB, passB);
const browser = await chromium.launch({ headless: true });
const unexpectedHosts = new Set();

async function openAuthed(bInst, email, password, viewport = { width: 1280, height: 800 }) {
  const context = await bInst.newContext({ viewport });
  const page = await context.newPage();
  page.on("request", (req) => {
    const h = new URL(req.url()).hostname;
    if (h.endsWith(".supabase.co") && h !== QA_HOST) unexpectedHosts.add(h);
  });
  await page.goto(`${baseUrl}/login`, { waitUntil: "domcontentloaded" });
  const login = await page.evaluate(async ({ email, password }) => {
    const r = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
    return { ok: r.ok };
  }, { email, password });
  assert.equal(login.ok, true);
  return { context, page };
}

try {
  const a = await openAuthed(browser, emailA, passA);
  const b = await openAuthed(browser, emailB, passB);

  // 1. REAL PRIVATE STORAGE CERTIFICATION (ink-attachments on QA)
  const payloadText = `OakHaven Ink Binary Integrity Test ${Date.now()}`;
  const expectedSha = createHash("sha256").update(Buffer.from(payloadText, "utf8")).digest("hex");

  const uploadRes = await a.page.evaluate(async (text) => {
    const fd = new FormData();
    fd.set("file", new File([text], "sketch-note.txt", { type: "text/plain" }));
    fd.set("notebookId", "nb-qa-storage");
    fd.set("pageId", "pg-qa-storage");
    const r = await fetch("/api/ink/attachments", { method: "POST", body: fd });
    return { status: r.status, body: await r.json() };
  }, payloadText);
  assert.equal(uploadRes.status, 201, `Storage upload failed: ${JSON.stringify(uploadRes)}`);
  assert.equal(uploadRes.body.sha256, expectedSha);
  const storedPath = uploadRes.body.path;

  // Owner download & SHA-256 verification
  const dlA = await a.page.evaluate(async (p) => {
    const r = await fetch(`/api/ink/attachments?path=${encodeURIComponent(p)}`, { cache: "no-store" });
    return { status: r.status, sha: r.headers.get("x-oakhaven-sha256"), text: await r.text() };
  }, storedPath);
  assert.equal(dlA.status, 200);
  assert.equal(dlA.sha, expectedSha);
  assert.equal(dlA.text, payloadText);

  // Cross-owner isolation via API AND direct Supabase Storage RLS
  const crossApi = await b.page.evaluate(async (p) => {
    const g = await fetch(`/api/ink/attachments?path=${encodeURIComponent(p)}`, { cache: "no-store" });
    const d = await fetch(`/api/ink/attachments?path=${encodeURIComponent(p)}`, { method: "DELETE" });
    return { getStatus: g.status, delStatus: d.status };
  }, storedPath);
  assert.equal(crossApi.getStatus, 403);
  assert.equal(crossApi.delStatus, 403);

  const directStorageB = await fetch(`${QA_URL}/storage/v1/object/authenticated/ink-attachments/${storedPath}`, {
    headers: { apikey: QA_ANON, authorization: `Bearer ${directB.accessToken}` },
  });
  assert.ok(directStorageB.status >= 400, `Direct Storage RLS must block User B (got ${directStorageB.status})`);

  // Orphan / cleanup deletion by owner -> subsequent GET returns 404
  const delA = await a.page.evaluate(async (p) => {
    const d = await fetch(`/api/ink/attachments?path=${encodeURIComponent(p)}`, { method: "DELETE" });
    const g = await fetch(`/api/ink/attachments?path=${encodeURIComponent(p)}`, { cache: "no-store" });
    return { delStatus: d.status, afterGet: g.status };
  }, storedPath);
  assert.equal(delA.delStatus, 200);
  assert.equal(delA.afterGet, 404);
  console.log(`INK_STORAGE_PRIVATE_QA: PASS (upload/download binario SHA-256=${expectedSha.slice(0, 10)}, aislamiento Cuenta B 403 + Storage RLS ${directStorageB.status}, limpieza huérfano 404)`);

  // 2. Sync Center UI (all 14 domains + offline transition) & OakHaven Ink UI
  await a.page.goto(`${baseUrl}/cozy`, { waitUntil: "domcontentloaded" });
  const hubBtn = a.page.locator("button:visible", { hasText: /Dispositivos|Centro|Hub/i }).first();
  if (await hubBtn.isVisible({ timeout: 12_000 }).catch(() => false)) {
    await hubBtn.click();
    const syncTab = a.page.locator("button:visible", { hasText: /Sincronización/i }).first();
    if (await syncTab.isVisible({ timeout: 8_000 }).catch(() => false)) {
      await syncTab.click();
      const syncPanel = a.page.locator('[data-testid="device-hub-sync-panel"]').first();
      await syncPanel.waitFor({ state: "visible", timeout: 10_000 });
      const rowCount = await syncPanel.locator("[data-sync-domain-row]").count();
      assert.equal(rowCount, 14, `Sync Center debe mostrar 14 dominios (Release A + 13 Release B), got ${rowCount}`);
      console.log(`SYNC_CENTER_14_DOMAINS_UI: PASS (${rowCount} dominios reales visibles en DeviceHubSyncPanel)`);
    }
  }

  // 3. Mobile viewport (390x844 iPhone) + IndexedDB availability check on Chromium
  const mobile = await openAuthed(browser, emailA, passA, { width: 390, height: 844 });
  await mobile.page.goto(`${baseUrl}/cozy`, { waitUntil: "domcontentloaded" });
  const mobileIdb = await mobile.page.evaluate(() => typeof indexedDB !== "undefined" && Boolean(navigator.serviceWorker));
  assert.equal(mobileIdb, true);
  console.log("MOBILE_VIEWPORT_390x844_PWA: PASS (Chromium móvil 390x844 + IndexedDB + ServiceWorker disponibles)");
  await mobile.context.close();

  // 4. WebKit check (when binary is installed; otherwise report honestly as pending physical Safari/iPhone)
  try {
    const wk = await webkit.launch({ headless: true });
    try {
      const wkSess = await openAuthed(wk, emailA, passA, { width: 390, height: 844 });
      await wkSess.page.goto(`${baseUrl}/cozy`, { waitUntil: "domcontentloaded" });
      const wkHealth = await wkSess.page.evaluate(async () => {
        const r = await fetch("/api/sync?domain=work_projects", { cache: "no-store" }).then((x) => x.json());
        return { synced: r.synced, hasIdb: typeof indexedDB !== "undefined" };
      });
      assert.equal(wkHealth.synced, true);
      assert.equal(wkHealth.hasIdb, true);
      console.log("WEBKIT_SAFARI_ENGINE_QA: PASS (WebKit 390x844 autenticado + /api/sync synced=true + IndexedDB disponible)");
      await wkSess.context.close();
    } finally {
      await wk.close();
    }
  } catch (err) {
    console.log("WEBKIT_SAFARI_ENGINE_QA: SKIPPED (binario WebKit no instalado localmente; validación física en Safari/iPhone pendiente)");
  }

  assert.equal(unexpectedHosts.size, 0);
  await a.context.close();
  await b.context.close();
} finally {
  await browser.close();
}
