import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { parseEnv } from "node:util";

const QA_REF = "tklsdqfuzbyyaxqezlab";
const QA_HOST = `${QA_REF}.supabase.co`;
const BASE_URL = (process.env.QA_BASE_URL || "http://127.0.0.1:3100").replace(/\/$/, "");
const OWNER_EMAIL = "qa-filet-owner-2026@example.com";
const OTHER_EMAIL = "qa-filet-other-2026@example.com";
const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = `emc-${Date.now()}`;

const qaEnv = parseEnv(fs.readFileSync(".env.qa", "utf8"));
const QA_URL = qaEnv.NEXT_PUBLIC_SUPABASE_URL.trim();
const QA_ANON = qaEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY.trim();
const QA_SERVICE = qaEnv.SUPABASE_SERVICE_ROLE_KEY.trim();
assert.equal(new URL(QA_URL).hostname, QA_HOST, "Refusing to run outside QA Supabase host");

async function resetQaUserPassword(userId, password) {
  const r = await fetch(`${QA_URL}/auth/v1/admin/users/${userId}`, {
    method: "PUT",
    headers: { apikey: QA_SERVICE, authorization: `Bearer ${QA_SERVICE}`, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.equal(r.status, 200, `Failed to reset QA password for ${userId}: HTTP ${r.status}`);
}

async function safeFetch(url, init) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fetch(url, init);
    } catch (err) {
      if (attempt === 2) throw err;
      await new Promise((r) => setTimeout(r, 800));
    }
  }
}

async function loginToApp(email, password) {
  let r;
  for (let i = 0; i < 3; i++) {
    r = await safeFetch(`${BASE_URL}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE_URL },
      body: JSON.stringify({ email, password }),
    });
    if (r.status === 200) break;
    await new Promise((res) => setTimeout(res, 600));
  }
  assert.equal(r.status, 200, `App login failed for ${email}: HTTP ${r.status} ${await r.text().catch(() => "")}`);
  const setCookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get("set-cookie") || ""];
  const cookieHeader = setCookies.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
  assert.ok(cookieHeader.includes("rpg_access_token="), "Missing rpg_access_token cookie");
  const tokenRes = await fetch(`${QA_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: QA_ANON, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const tokenJson = await tokenRes.json();
  assert.equal(tokenRes.status, 200, "Direct QA sign-in failed");
  return { cookieHeader, accessToken: tokenJson.access_token };
}

async function runLegacyRouteSuite(phaseLabel, ownerAuth, otherAuth) {
  console.log(`\n--- [${phaseLabel}] LEGACY ROUTES SUITE ---`);
  const tag = `${phaseLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${RUN_ID}`;

  // 1. /api/cinema POST -> PATCH -> DELETE (via apply_cinema_entry RPC)
  const cPost = await safeFetch(`${BASE_URL}/api/cinema`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE_URL, cookie: ownerAuth.cookieHeader },
    body: JSON.stringify({ title: `EMC Cinema ${tag}`, kind: "movie", status: "watchlist", rating: 5, notes: "EMC test" }),
  });
  const cPostJson = await cPost.json();
  assert.equal(cPost.status, 200, `POST /api/cinema failed: ${JSON.stringify(cPostJson)}`);
  assert.equal(cPostJson.synced, true, `POST /api/cinema not synced: ${JSON.stringify(cPostJson)}`);
  const cinemaId = cPostJson.entry.id;
  assert.ok(cinemaId, "Missing cinema entry id");

  const cPatch = await fetch(`${BASE_URL}/api/cinema`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: BASE_URL, cookie: ownerAuth.cookieHeader },
    body: JSON.stringify({ id: cinemaId, status: "watched" }),
  });
  const cPatchJson = await cPatch.json();
  assert.equal(cPatch.status, 200);
  assert.equal(cPatchJson.synced, true, `PATCH /api/cinema failed: ${JSON.stringify(cPatchJson)}`);

  // Cross-owner isolation: User B cannot PATCH Owner's cinema entry
  const cPatchOther = await fetch(`${BASE_URL}/api/cinema`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: BASE_URL, cookie: otherAuth.cookieHeader },
    body: JSON.stringify({ id: cinemaId, status: "favorite" }),
  });
  const cPatchOtherJson = await cPatchOther.json();
  assert.equal(cPatchOtherJson.synced, false, "User B must not mutate Owner's cinema entry!");

  const cDel = await fetch(`${BASE_URL}/api/cinema?id=${encodeURIComponent(cinemaId)}`, {
    method: "DELETE",
    headers: { origin: BASE_URL, cookie: ownerAuth.cookieHeader },
  });
  const cDelJson = await cDel.json();
  assert.equal(cDel.status, 200);
  assert.equal(cDelJson.synced, true, `DELETE /api/cinema failed: ${JSON.stringify(cDelJson)}`);

  // 2. /api/resources POST -> DELETE (soft-delete) -> PATCH (restore) -> DELETE (cleanup)
  const form = new FormData();
  form.set("buildingId", "biblioteca");
  form.set("resourceType", "study_notes");
  form.set("title", `EMC Resource ${tag}`);
  form.set("description", "Verified via apply_building_resource_file RPC");
  form.set("rawTextContent", "# OakHaven EMC Resource Verification\nContenido sintético QA.");
  const rPost = await fetch(`${BASE_URL}/api/resources`, {
    method: "POST",
    headers: { origin: BASE_URL, cookie: ownerAuth.cookieHeader },
    body: form,
  });
  const rPostJson = await rPost.json();
  assert.equal(rPost.status, 201, `POST /api/resources failed: HTTP ${rPost.status} ${JSON.stringify(rPostJson)}`);
  assert.equal(rPostJson.synced, true);
  const resId = rPostJson.resource?.id;
  assert.ok(resId, "Missing resource id from POST /api/resources");

  // Cross-owner isolation: User B calling apply_building_resource_file for Owner's UUID MUST fail with 42501
  const crossRpc = await fetch(`${QA_URL}/rest/v1/rpc/apply_building_resource_file`, {
    method: "POST",
    headers: {
      apikey: QA_ANON,
      authorization: `Bearer ${otherAuth.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ p_user_id: OWNER_ID, p_action: "delete", p_resource_id: resId, p_payload: {} }),
  });
  assert.ok(crossRpc.status === 401 || crossRpc.status === 403 || crossRpc.status === 400, `Cross-owner RPC should fail, got ${crossRpc.status}`);

  const rDel = await fetch(`${BASE_URL}/api/resources?id=${encodeURIComponent(resId)}`, {
    method: "DELETE",
    headers: { origin: BASE_URL, cookie: ownerAuth.cookieHeader },
  });
  const rDelJson = await rDel.json();
  assert.equal(rDel.status, 200);
  assert.equal(rDelJson.synced, true, `DELETE /api/resources failed: ${JSON.stringify(rDelJson)}`);

  const rRestore = await fetch(`${BASE_URL}/api/resources`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: BASE_URL, cookie: ownerAuth.cookieHeader },
    body: JSON.stringify({ id: resId, action: "restore" }),
  });
  const rRestoreJson = await rRestore.json();
  assert.equal(rRestore.status, 200);
  assert.equal(rRestoreJson.restored, true, `PATCH /api/resources restore failed: ${JSON.stringify(rRestoreJson)}`);

  // Soft-delete cleanup
  await fetch(`${BASE_URL}/api/resources?id=${encodeURIComponent(resId)}`, {
    method: "DELETE",
    headers: { origin: BASE_URL, cookie: ownerAuth.cookieHeader },
  });

  // 3. /api/shortcuts/skill-session: add_book (reading_books via apply_reading_book RPC)
  const bPost = await fetch(`${BASE_URL}/api/shortcuts/skill-session`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE_URL, cookie: ownerAuth.cookieHeader },
    body: JSON.stringify({
      action: "add_book",
      title: `EMC Book ${tag}`,
      author: "QA Author",
      total_pages: 120,
      category: "Estudio",
    }),
  });
  const bPostJson = await bPost.json();
  assert.ok(bPost.status === 200 || bPost.status === 201, `add_book failed: HTTP ${bPost.status} ${JSON.stringify(bPostJson)}`);
  assert.equal(bPostJson.success, true);

  // 4. /api/shortcuts/skill-session: rubik solve (rubik_solves via apply_rubik_solve RPC)
  const sPost = await fetch(`${BASE_URL}/api/shortcuts/skill-session`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE_URL, cookie: ownerAuth.cookieHeader },
    body: JSON.stringify({
      domain: "rubik",
      duration_minutes: 5,
      cube_type: "3x3",
      solve_time_seconds: 16.42,
      penalty: "NONE",
      idempotency_key: `emc-rubik-${tag}`,
    }),
  });
  const sPostRaw = await sPost.text();
  let sPostJson = null;
  try { sPostJson = JSON.parse(sPostRaw); } catch { throw new Error(`rubik skill-session non-JSON HTTP ${sPost.status}: ${sPostRaw.slice(0, 300)}`); }
  assert.ok(sPost.status === 200 || sPost.status === 201, `rubik skill-session failed: HTTP ${sPost.status} ${JSON.stringify(sPostJson)}`);
  assert.equal(sPostJson.success, true);

  console.log(`LEGACY_ROUTES_${phaseLabel}: PASS`);
}

async function verifyDirectPostgrestWritesBlocked(ownerAuth) {
  console.log("\n--- [CONTRACT SECURITY] DIRECT POSTGREST WRITES BLOCKED (42501) ---");
  const tables = [
    { name: "cinema_entries", body: { user_id: OWNER_ID, title: "hack", kind: "movie", status: "watchlist" } },
    { name: "building_resources", body: { user_id: OWNER_ID, building_id: "biblioteca", title: "hack", size_bytes: 1 } },
    { name: "reading_books", body: { user_id: OWNER_ID, title: "hack", author: "x", total_pages: 10, pages_read: 0 } },
    { name: "wishlist_items", body: { user_id: OWNER_ID, name: "hack", cost_gp: 100, priority: 1 } },
    { name: "rubik_solves", body: { user_id: OWNER_ID, cube_type: "3x3", time_seconds: 12.5, penalty: "NONE" } },
  ];
  for (const t of tables) {
    const r = await fetch(`${QA_URL}/rest/v1/${t.name}`, {
      method: "POST",
      headers: {
        apikey: QA_ANON,
        authorization: `Bearer ${ownerAuth.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(t.body),
    });
    assert.ok(r.status === 401 || r.status === 403, `Direct INSERT on ${t.name} MUST be denied after Contract, got HTTP ${r.status}`);
  }
  console.log("CONTRACT_DIRECT_WRITES_BLOCKED: PASS (5/5 legacy tables strictly SELECT-only for authenticated)");
}

async function main() {
  const pwOwner = `QaEmc2026!${crypto.randomBytes(4).toString("hex")}`;
  const pwOther = `QaEmc2026!${crypto.randomBytes(4).toString("hex")}`;
  await resetQaUserPassword(OWNER_ID, pwOwner);
  await resetQaUserPassword(OTHER_ID, pwOther);
  await new Promise((r) => setTimeout(r, 800));
  const ownerAuth = await loginToApp(OWNER_EMAIL, pwOwner);
  const otherAuth = await loginToApp(OTHER_EMAIL, pwOther);

  const mode = process.env.EMC_CERT_PHASE || "AFTER_CONTRACT";
  await runLegacyRouteSuite(mode, ownerAuth, otherAuth);
  if (mode === "AFTER_CONTRACT") {
    await verifyDirectPostgrestWritesBlocked(ownerAuth);
  }
  console.log(`\nEMC_CERTIFICATION_${mode}: PASS`);
}

main().catch((err) => {
  console.error("EMC_CERT_FAILED:", err);
  process.exit(1);
});
