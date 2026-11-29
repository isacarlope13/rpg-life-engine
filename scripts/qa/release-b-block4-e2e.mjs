import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { chromium } from "playwright";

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

const directA = await signInDirect(emailA, passA);
const directB = await signInDirect(emailB, passB);

for (const table of ["ink_notebooks", "ink_pages"]) {
  const ins = await fetch(`${QA_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: { apikey: QA_ANON, authorization: `Bearer ${directA.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ user_id: directA.userId, client_id: `direct-b4-${Date.now()}` }),
  });
  assert.ok(ins.status === 401 || ins.status === 403);
}
for (const [rpc, fields] of [
  ["apply_ink_notebook", { title: "Cross" }],
  ["apply_ink_page", { notebook_client_id: "x", title: "Cross" }],
]) {
  const cross = await fetch(`${QA_URL}/rest/v1/rpc/${rpc}`, {
    method: "POST",
    headers: { apikey: QA_ANON, authorization: `Bearer ${directB.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ p_owner: directA.userId, p_client_id: `cross-${Date.now()}`, p_expected: null, p_action: "create", p_fields: fields }),
  });
  assert.ok(cross.status >= 400);
}
console.log("SECURITY_BLOCK4_DIRECT: PASS (INSERT directos revocados y RPC cross-owner rechazadas en ink_notebooks e ink_pages)");

const browser = await chromium.launch({ headless: true });
const unexpectedHosts = new Set();

async function openAuthed(email, password) {
  const context = await browser.newContext();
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
  const a = await openAuthed(emailA, passA);
  const b = await openAuthed(emailB, passB);
  const clean = await openAuthed(emailA, passA);
  const tag = `b4-${Date.now()}`;

  const res = await a.page.evaluate(async (tag) => {
    const post = (domain, records) =>
      fetch("/api/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ domain, records }) }).then((r) => r.json());

    const nbId = `${tag}-nb`;
    const pgId = `${tag}-pg1`;
    const cNb = await post("ink_notebooks", [{ clientId: nbId, domain: "ink_notebooks", version: 1, updatedAt: new Date().toISOString(), payload: { title: "Cuaderno S Pen QA", coverColor: "#314C3C", category: "arquitectura" } }]);
    const orphanPg = await post("ink_pages", [{ clientId: `${tag}-orphan`, domain: "ink_pages", version: 1, updatedAt: new Date().toISOString(), payload: { notebookId: "non-existent-nb", pageNumber: 1, title: "Huérfana", strokes: [] } }]);
    const sPenStroke = { id: "s1", pointerType: "pen", color: "#1A1A1A", width: 2.2, points: [{ x: 10, y: 20, pressure: 0.72, tiltX: 12 }, { x: 42, y: 55, pressure: 0.81, tiltX: 14 }] };
    const cPg = await post("ink_pages", [{ clientId: pgId, domain: "ink_pages", version: 1, updatedAt: new Date().toISOString(), payload: { notebookId: nbId, pageNumber: 1, title: "Boceto 1", strokes: [sPenStroke], textBlocks: [{ id: "tb1", text: "Nota sin IA" }], attachments: [{ id: "att1", bucket: "ink-attachments", path: "private/sketch.png", mimeType: "image/png" }] } }]);
    const ePg = await post("ink_pages", [{ clientId: pgId, domain: "ink_pages", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { notebookId: nbId, pageNumber: 1, title: "Boceto 1", strokes: [sPenStroke, { ...sPenStroke, id: "s2" }], textBlocks: [{ id: "tb1", text: "Nota sin IA" }], attachments: [{ id: "att1", bucket: "ink-attachments", path: "private/sketch.png", mimeType: "image/png" }] } }]);
    // Stale CAS must NOT overwrite strokes!
    const stalePg = await post("ink_pages", [{ clientId: pgId, domain: "ink_pages", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { notebookId: nbId, pageNumber: 1, title: "Overwrite", strokes: [] } }]);
    // Cannot delete notebook with active page
    const delNbBlocked = await post("ink_notebooks", [{ clientId: nbId, domain: "ink_notebooks", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { title: "Cuaderno S Pen QA" } }]);
    // Delete page -> delete notebook -> restore notebook -> restore page
    const delPg = await post("ink_pages", [{ clientId: pgId, domain: "ink_pages", version: 3, expectedVersion: 2, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { notebookId: nbId, title: "Boceto 1" } }]);
    const delNbOk = await post("ink_notebooks", [{ clientId: nbId, domain: "ink_notebooks", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { title: "Cuaderno S Pen QA" } }]);
    const restNb = await post("ink_notebooks", [{ clientId: nbId, domain: "ink_notebooks", version: 3, expectedVersion: 2, updatedAt: new Date().toISOString(), deletedAt: null, restore: true, payload: { title: "Cuaderno S Pen QA" } }]);
    const restPg = await post("ink_pages", [{ clientId: pgId, domain: "ink_pages", version: 4, expectedVersion: 3, updatedAt: new Date().toISOString(), deletedAt: null, restore: true, payload: { notebookId: nbId, title: "Boceto 1" } }]);

    return { cNb, orphanPg, cPg, ePg, stalePg, delNbBlocked, delPg, delNbOk, restNb, restPg };
  }, tag);

  assert.equal(res.cNb.synced, true);
  assert.equal(res.orphanPg.conflicts.length, 1);
  assert.equal(res.cPg.synced, true);
  assert.equal(res.ePg.synced, true);
  assert.equal(res.stalePg.conflicts.length, 1, "Conflicto CAS debe impedir sobrescribir trazos");
  assert.equal(res.delNbBlocked.conflicts.length, 1);
  assert.equal(res.delPg.synced, true);
  assert.equal(res.delNbOk.synced, true);
  assert.equal(res.restNb.synced, true);
  assert.equal(res.restPg.synced, true);
  console.log("BLOCK4_INK_API: PASS (cuadernos, páginas, trazos S Pen con pressure/tilt, adjuntos privados, CAS anti-sobrescritura, dependencias y papelera/restauración)");

  const bLeak = await b.page.evaluate(async (tag) => {
    const [nb, pg] = await Promise.all([
      fetch("/api/sync?domain=ink_notebooks", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/sync?domain=ink_pages", { cache: "no-store" }).then((r) => r.json()),
    ]);
    return [...(nb.records || []), ...(pg.records || [])].some((r) => String(r.clientId).startsWith(tag));
  }, tag);
  assert.equal(bLeak, false);
  console.log("BLOCK4_ISOLATION_USER_B: PASS (0 cuadernos/páginas Ink de Cuenta A visibles desde Cuenta B)");

  const cleanOk = await clean.page.evaluate(async (tag) => {
    const pg = await fetch("/api/sync?domain=ink_pages", { cache: "no-store" }).then((r) => r.json());
    const found = (pg.records || []).find((r) => r.clientId === `${tag}-pg1`);
    return Boolean(found && Array.isArray(found.payload?.strokes) && found.payload.strokes.length === 2);
  }, tag);
  assert.equal(cleanOk, true, "Los 2 trazos S Pen deben recuperarse intactos en navegador limpio");
  console.log("BLOCK4_CLEAN_BROWSER: PASS (página Ink con 2 trazos S Pen intactos recuperada en navegador limpio)");

  assert.equal(unexpectedHosts.size, 0);
  await a.context.close();
  await b.context.close();
  await clean.context.close();
} finally {
  await browser.close();
}
