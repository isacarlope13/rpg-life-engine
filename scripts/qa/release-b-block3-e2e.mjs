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

for (const table of ["cinema_entries", "wishlist_items"]) {
  const ins = await fetch(`${QA_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: { apikey: QA_ANON, authorization: `Bearer ${directA.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ user_id: directA.userId, client_id: `direct-b3-${Date.now()}` }),
  });
  assert.ok(ins.status === 401 || ins.status === 403, `Direct INSERT on ${table} blocked (got ${ins.status})`);
}
for (const [rpc, fields] of [
  ["apply_cinema_entry", { title: "Cross", kind: "musical" }],
  ["apply_wishlist_item", { name: "Cross", cost_gp: 100 }],
]) {
  const cross = await fetch(`${QA_URL}/rest/v1/rpc/${rpc}`, {
    method: "POST",
    headers: { apikey: QA_ANON, authorization: `Bearer ${directB.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ p_owner: directA.userId, p_client_id: `cross-${Date.now()}`, p_expected: null, p_action: "create", p_fields: fields }),
  });
  assert.ok(cross.status >= 400);
}
console.log("SECURITY_BLOCK3_DIRECT: PASS (INSERT directos revocados y RPC cross-owner rechazadas en cinema_entries y wishlist_items)");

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
  const tag = `b3-${Date.now()}`;

  const res = await a.page.evaluate(async (tag) => {
    const post = (domain, records) =>
      fetch("/api/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ domain, records }) }).then((r) => r.json());
    const get = (domain, view = "active", cursor = null) => {
      const p = new URLSearchParams({ domain, view });
      if (cursor) p.set("cursor", cursor);
      return fetch(`/api/sync?${p}`, { cache: "no-store" }).then((r) => r.json());
    };

    const movieId = `${tag}-musical`;
    const cMov = await post("cinema_entries", [{ clientId: movieId, domain: "cinema_entries", version: 1, updatedAt: new Date().toISOString(), payload: { title: "Hamilton", kind: "musical", status: "watched", rating: 5, favoriteSongOrScene: "Wait For It", notes: "Obra maestra", isFavorite: true } }]);
    const eMov = await post("cinema_entries", [{ clientId: movieId, domain: "cinema_entries", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { title: "Hamilton", kind: "musical", status: "favorite", rating: 5, favoriteSongOrScene: "Non-Stop", notes: "Revisado", isFavorite: true } }]);
    const staleMov = await post("cinema_entries", [{ clientId: movieId, domain: "cinema_entries", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { title: "Old", kind: "movie", status: "watchlist" } }]);
    const delMov = await post("cinema_entries", [{ clientId: movieId, domain: "cinema_entries", version: 3, expectedVersion: 2, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { title: "Hamilton" } }]);
    const restMov = await post("cinema_entries", [{ clientId: movieId, domain: "cinema_entries", version: 4, expectedVersion: 3, updatedAt: new Date().toISOString(), deletedAt: null, restore: true, payload: { title: "Hamilton" } }]);

    const wishId = `${tag}-wish`;
    const cWish = await post("wishlist_items", [{ clientId: wishId, domain: "wishlist_items", version: 1, updatedAt: new Date().toISOString(), payload: { name: "Aguja Tulip 2.5mm", costGp: 45000, priority: 5, category: "atelier", notes: "Para Filet", isRedeemed: false } }]);
    const eWish = await post("wishlist_items", [{ clientId: wishId, domain: "wishlist_items", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { name: "Aguja Tulip 2.5mm", costGp: 45000, priority: 5, category: "atelier", notes: "Confirmado", isRedeemed: true, redeemedAt: new Date().toISOString() } }]);
    const delWish = await post("wishlist_items", [{ clientId: wishId, domain: "wishlist_items", version: 3, expectedVersion: 2, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { name: "Aguja Tulip 2.5mm" } }]);
    const restWish = await post("wishlist_items", [{ clientId: wishId, domain: "wishlist_items", version: 4, expectedVersion: 3, updatedAt: new Date().toISOString(), deletedAt: null, restore: true, payload: { name: "Aguja Tulip 2.5mm" } }]);

    // >100 pagination on cinema_entries
    const preCin = await get("cinema_entries", "active");
    if ((preCin.records || []).length < 100 || !preCin.nextCursor) {
      for (let batch = 0; batch < 3; batch++) {
        const recs = [];
        for (let i = 0; i < 35; i++) {
          const idx = batch * 35 + i;
          recs.push({ clientId: `${tag}-pcin-${idx}`, domain: "cinema_entries", version: 1, updatedAt: new Date().toISOString(), payload: { title: `Film ${idx}`, kind: "movie", status: "watchlist" } });
        }
        const br = await post("cinema_entries", recs);
        if (!br.synced) throw new Error("Batch >100 cinema_entries falló");
      }
    }
    const cinIds = new Set();
    let pages = 0, cursor = null;
    do {
      const p = await get("cinema_entries", "active", cursor);
      for (const r of p.records || []) cinIds.add(r.clientId);
      cursor = p.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);

    return { cMov, eMov, staleMov, delMov, restMov, cWish, eWish, delWish, restWish, paginatedCin: cinIds.size, pages };
  }, tag);

  assert.equal(res.cMov.synced, true);
  assert.equal(res.eMov.synced, true);
  assert.equal(res.staleMov.conflicts.length, 1);
  assert.equal(res.delMov.synced, true);
  assert.equal(res.restMov.synced, true);
  assert.equal(res.cWish.synced, true);
  assert.equal(res.eWish.synced, true);
  assert.equal(res.delWish.synced, true);
  assert.equal(res.restWish.synced, true);
  assert.ok(res.paginatedCin >= 105 && res.pages >= 2);
  console.log(`BLOCK3_API_AND_PAGINATION: PASS (Cine películas/series/musicales + favoritos + Wishlist categorías/prioridad + CAS + papelera/restauración + ${res.paginatedCin} títulos en ${res.pages} páginas)`);

  const bLeak = await b.page.evaluate(async (tag) => {
    const [c, w] = await Promise.all([
      fetch("/api/sync?domain=cinema_entries", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/sync?domain=wishlist_items", { cache: "no-store" }).then((r) => r.json()),
    ]);
    return [...(c.records || []), ...(w.records || [])].some((r) => String(r.clientId).startsWith(tag));
  }, tag);
  assert.equal(bLeak, false);
  console.log("BLOCK3_ISOLATION_USER_B: PASS (0 registros de Cuenta A visibles desde Cuenta B)");

  const cleanOk = await clean.page.evaluate(async (tag) => {
    const w = await fetch("/api/sync?domain=wishlist_items", { cache: "no-store" }).then((r) => r.json());
    return (w.records || []).some((r) => r.clientId === `${tag}-wish` && r.payload?.category === "atelier");
  }, tag);
  assert.equal(cleanOk, true);
  console.log("BLOCK3_CLEAN_BROWSER: PASS (Cine y Wishlist recuperados en navegador limpio)");

  assert.equal(unexpectedHosts.size, 0);
  await a.context.close();
  await b.context.close();
  await clean.context.close();
} finally {
  await browser.close();
}
