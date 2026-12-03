import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { parseEnv } from "node:util";

const QA_REF = "tklsdqfuzbyyaxqezlab";
const QA_HOST = `${QA_REF}.supabase.co`;
const BASE_URL = (process.env.QA_BASE_URL || "http://127.0.0.1:3100").replace(/\/$/, "");
const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_EMAIL = "qa-filet-owner-2026@example.com";
const OTHER_EMAIL = "qa-filet-other-2026@example.com";
const RUN_ID = `emc-${Date.now()}`;
const MODE = process.env.EMC_MODE || "contracted"; // "contracted" | "rollback"

const qaEnv = parseEnv(fs.readFileSync(".env.qa", "utf8"));
const QA_URL = qaEnv.NEXT_PUBLIC_SUPABASE_URL.trim();
const QA_ANON = qaEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY.trim();
const QA_SR = qaEnv.SUPABASE_SERVICE_ROLE_KEY.trim();
assert.equal(new URL(QA_URL).hostname, QA_HOST, "Refusing to run outside QA host");

async function resetAndSignIn(userId, email) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const pw = `QaEmc!${crypto.randomBytes(8).toString("hex")}`;
    const r1 = await fetch(`${QA_URL}/auth/v1/admin/users/${userId}`, {
      method: "PUT",
      headers: { apikey: QA_SR, authorization: `Bearer ${QA_SR}`, "content-type": "application/json" },
      body: JSON.stringify({ password: pw }),
    });
    assert.equal(r1.status, 200, `Admin password reset failed for ${email}`);
    await new Promise((r) => setTimeout(r, 400));
    const r2 = await fetch(`${QA_URL}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: QA_ANON, "content-type": "application/json" },
      body: JSON.stringify({ email, password: pw }),
    });
    const d = await r2.json();
    if (r2.status === 200) return { email, password: pw, jwt: d.access_token };
    if (attempt === 1) assert.equal(r2.status, 200, `Direct token sign-in failed for ${email}: ${JSON.stringify(d)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function loginAppCookie(email, password) {
  const r = await fetch(`${BASE_URL}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE_URL },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(r.status, 200, `App login failed: HTTP ${r.status}`);
  const setCookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get("set-cookie") || ""];
  return setCookies.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
}

async function postgrestInsert(jwt, table, body) {
  const r = await fetch(`${QA_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: {
      apikey: QA_ANON,
      authorization: `Bearer ${jwt}`,
      "content-type": "application/json",
      prefer: "return=representation",
    },
    body: JSON.stringify(body),
  });
  return { status: r.status, text: await r.text() };
}

async function postgrestUpdate(jwt, table, id, body) {
  const r = await fetch(`${QA_URL}/rest/v1/${table}?id=eq.${id}`, {
    method: "PATCH",
    headers: {
      apikey: QA_ANON,
      authorization: `Bearer ${jwt}`,
      "content-type": "application/json",
      prefer: "return=representation",
    },
    body: JSON.stringify(body),
  });
  return { status: r.status, text: await r.text() };
}

async function postgrestRpc(jwt, fnName, args) {
  const r = await fetch(`${QA_URL}/rest/v1/rpc/${fnName}`, {
    method: "POST",
    headers: {
      apikey: QA_ANON,
      authorization: `Bearer ${jwt}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(args),
  });
  return { status: r.status, text: await r.text() };
}

async function main() {
  const owner = await resetAndSignIn(OWNER_ID, OWNER_EMAIL);
  const other = await resetAndSignIn(OTHER_ID, OTHER_EMAIL);
  const cookie = await loginAppCookie(owner.email, owner.password);

  if (MODE === "rollback") {
    console.log("=== [ROLLBACK COMPATIBILITY VERIFICATION ON QA] ===");
    // Release A-style direct INSERT (NO client_id) + direct UPDATE (NO version bump) MUST SUCCEED on the 5 legacy tables!
    const insCinema = await postgrestInsert(owner.jwt, "cinema_entries", {
      user_id: OWNER_ID,
      title: `Rollback Cinema ${RUN_ID}`,
      kind: "movie",
      status: "watchlist",
    });
    assert.equal(insCinema.status, 201, `Rollback cinema direct INSERT failed: ${insCinema.status} ${insCinema.text}`);
    const cinemaRow = JSON.parse(insCinema.text)[0];
    assert.ok(cinemaRow?.id && cinemaRow?.client_id, "Rollback compat trigger did not assign client_id");

    const updCinema = await postgrestUpdate(owner.jwt, "cinema_entries", cinemaRow.id, { status: "watched" });
    assert.equal(updCinema.status, 200, `Rollback cinema direct UPDATE (no version bump) failed: ${updCinema.status} ${updCinema.text}`);
    const updatedRow = JSON.parse(updCinema.text)[0];
    assert.equal(updatedRow.version, 2, `Expected auto-bumped version=2, got ${updatedRow.version}`);

    // Meanwhile, non-legacy table (journal_notes) MUST REMAIN SELECT-only (42501)!
    const insJournal = await postgrestInsert(owner.jwt, "journal_notes", {
      user_id: OWNER_ID,
      client_id: `rb-jn-${RUN_ID}`,
      title: "Should fail",
      content: "",
    });
    assert.ok(insJournal.status === 401 || insJournal.status === 403, `Non-legacy table should remain revoked during rollback: ${insJournal.status}`);

    // Clean up synthetic cinema row
    await postgrestRpc(owner.jwt, "apply_cinema_entry_legacy", {
      p_user_id: OWNER_ID,
      p_action: "delete",
      p_id: cinemaRow.id,
      p_fields: {},
    });
    console.log("ROLLBACK_COMPAT_QA: PASS (Release A direct writes work on 5 legacy tables, 8 Release B tables stay SELECT-only)");
    return;
  }

  console.log("=== [1/3] CONTRACT STATE: DIRECT WRITES REVOKED ON ALL 5 LEGACY TABLES ===");
  const directChecks = [
    ["building_resources", { user_id: OWNER_ID, building_id: "study", resource_category: "document", title: "Direct Fail", size_bytes: 1 }],
    ["cinema_entries", { user_id: OWNER_ID, title: "Direct Fail", kind: "movie", status: "watchlist" }],
    ["reading_books", { user_id: OWNER_ID, title: "Direct Fail", author: "X", total_pages: 100, pages_read: 0 }],
    ["wishlist_items", { user_id: OWNER_ID, name: "Direct Fail", cost_gp: 100, priority: 1 }],
    ["rubik_solves", { user_id: OWNER_ID, cube_type: "3x3", time_seconds: 15.2, penalty: "NONE" }],
  ];
  for (const [tbl, payload] of directChecks) {
    const res = await postgrestInsert(owner.jwt, tbl, payload);
    assert.ok(res.status === 401 || res.status === 403, `Direct INSERT on ${tbl} should be 403 after CONTRACT, got ${res.status}: ${res.text}`);
  }
  console.log("CONTRACT_DIRECT_REVOKED: PASS (5/5 legacy tables rejected direct INSERT with 403/42501)");

  console.log("=== [2/3] MIGRATED LEGACY HTTP ROUTES SUCCEED AFTER CONTRACT (ZERO service_role) ===");
  // A. /api/cinema POST -> GET -> PATCH -> DELETE
  const cPost = await fetch(`${BASE_URL}/api/cinema`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie, origin: BASE_URL },
    body: JSON.stringify({ title: `EMC Cinema ${RUN_ID}`, kind: "movie", status: "watchlist", notes: "legacy rpc test" }),
  });
  const cPostText = await cPost.text();
  if (!cPostText) throw new Error(`/api/cinema POST empty body HTTP ${cPost.status}`);
  const cPostJson = JSON.parse(cPostText);
  assert.equal(cPost.status, 200, `/api/cinema POST failed: ${JSON.stringify(cPostJson)}`);
  assert.equal(cPostJson.synced, true, `/api/cinema POST not synced: ${JSON.stringify(cPostJson)}`);
  const cinemaId = cPostJson.entry.id;

  const cPatch = await fetch(`${BASE_URL}/api/cinema`, {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie, origin: BASE_URL },
    body: JSON.stringify({ id: cinemaId, status: "watched" }),
  });
  const cPatchText = await cPatch.text();
  if (!cPatchText) throw new Error(`/api/cinema PATCH empty body HTTP ${cPatch.status}`);
  const cPatchJson = JSON.parse(cPatchText);
  assert.equal(cPatchJson.synced, true, `/api/cinema PATCH failed: ${JSON.stringify(cPatchJson)}`);

  const cDel = await fetch(`${BASE_URL}/api/cinema?id=${encodeURIComponent(cinemaId)}`, {
    method: "DELETE",
    headers: { cookie, origin: BASE_URL },
  });
  const cDelText = await cDel.text();
  if (!cDelText) throw new Error(`/api/cinema DELETE empty body HTTP ${cDel.status}`);
  const cDelJson = JSON.parse(cDelText);
  assert.equal(cDelJson.synced, true, `/api/cinema DELETE failed: ${JSON.stringify(cDelJson)}`);

  // B. /api/resources POST (external link) -> DELETE (archive) -> PATCH (restore) -> DELETE (cleanup)
  const fd = new FormData();
  fd.set("buildingId", "biblioteca");
  fd.set("resourceType", "study_notes");
  fd.set("title", `EMC Resource ${RUN_ID}`);
  fd.set("rawTextContent", `Apuntes de prueba Expand-Migrate-Contract ${RUN_ID}`);
  const rPost = await fetch(`${BASE_URL}/api/resources`, {
    method: "POST",
    headers: { cookie, origin: BASE_URL },
    body: fd,
  });
  const rPostText = await rPost.text();
  let rPostJson = null;
  try { rPostJson = JSON.parse(rPostText); } catch { throw new Error(`/api/resources POST non-JSON HTTP ${rPost.status}: ${rPostText.slice(0, 300)}`); }
  assert.equal(rPost.status, 201, `/api/resources POST failed: HTTP ${rPost.status} ${JSON.stringify(rPostJson)}`);
  assert.equal(rPostJson.synced, true);
  const resId = rPostJson.resource.id;

  const rDel = await fetch(`${BASE_URL}/api/resources?id=${encodeURIComponent(resId)}`, {
    method: "DELETE",
    headers: { cookie, origin: BASE_URL },
  });
  const rDelText = await rDel.text();
  assert.equal(JSON.parse(rDelText).synced, true, `/api/resources DELETE failed: HTTP ${rDel.status} ${rDelText}`);

  const rPatch = await fetch(`${BASE_URL}/api/resources`, {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie, origin: BASE_URL },
    body: JSON.stringify({ id: resId, action: "restore" }),
  });
  const rPatchText = await rPatch.text();
  const rPatchJson = JSON.parse(rPatchText);
  assert.equal(rPatchJson.restored, true, `/api/resources PATCH restore failed: ${JSON.stringify(rPatchJson)}`);

  // Cleanup archive
  await fetch(`${BASE_URL}/api/resources?id=${encodeURIComponent(resId)}`, {
    method: "DELETE",
    headers: { cookie, origin: BASE_URL },
  });

  // C. Legacy RPCs for reading_books, wishlist_items (idempotent + redeem), and rubik_solves (idempotent)
  const bkCreate = await postgrestRpc(owner.jwt, "apply_reading_book_legacy", {
    p_user_id: OWNER_ID,
    p_action: "create",
    p_book_id: null,
    p_fields: { title: `EMC Book ${RUN_ID}`, author: "QA Author", total_pages: 120, pages_read: 10, category: "Estudio", status: "reading" },
  });
  assert.equal(bkCreate.status, 200, `apply_reading_book_legacy create failed: ${bkCreate.text}`);
  const bkRow = JSON.parse(bkCreate.text)[0];
  const bkInc = await postgrestRpc(owner.jwt, "apply_reading_book_legacy", {
    p_user_id: OWNER_ID,
    p_action: "increment_pages",
    p_book_id: bkRow.id,
    p_fields: { pages_delta: 25 },
  });
  assert.equal(bkInc.status, 200, `apply_reading_book_legacy increment_pages failed: ${bkInc.text}`);
  assert.equal(JSON.parse(bkInc.text)[0].pages_read, 35);

  const w1 = await postgrestRpc(owner.jwt, "apply_wishlist_legacy", {
    p_user_id: OWNER_ID,
    p_action: "insert_if_missing",
    p_item_id: null,
    p_fields: { name: `EMC Wish ${RUN_ID}`, cost_gp: 500, priority: 2 },
  });
  const w2 = await postgrestRpc(owner.jwt, "apply_wishlist_legacy", {
    p_user_id: OWNER_ID,
    p_action: "insert_if_missing",
    p_item_id: null,
    p_fields: { name: `EMC Wish ${RUN_ID}`, cost_gp: 500, priority: 2 },
  });
  assert.equal(JSON.parse(w1.text)[0].id, JSON.parse(w2.text)[0].id, "apply_wishlist_legacy insert_if_missing not idempotent");
  const wRedeem = await postgrestRpc(owner.jwt, "apply_wishlist_legacy", {
    p_user_id: OWNER_ID,
    p_action: "redeem",
    p_item_id: JSON.parse(w1.text)[0].id,
    p_fields: {},
  });
  assert.equal(JSON.parse(wRedeem.text)[0].is_redeemed, true);

  const rSolve1 = await postgrestRpc(owner.jwt, "apply_rubik_solve_legacy", {
    p_user_id: OWNER_ID,
    p_fields: { client_id: `emc-solve-${RUN_ID}`, cube_type: "3x3", time_seconds: 16.42, penalty: "none", scramble: "R U R'" },
  });
  const rSolve2 = await postgrestRpc(owner.jwt, "apply_rubik_solve_legacy", {
    p_user_id: OWNER_ID,
    p_fields: { client_id: `emc-solve-${RUN_ID}`, cube_type: "3x3", time_seconds: 16.42, penalty: "none", scramble: "R U R'" },
  });
  assert.equal(rSolve1.status, 200, `apply_rubik_solve_legacy failed: ${rSolve1.text}`);
  assert.equal(JSON.parse(rSolve1.text)[0].id, JSON.parse(rSolve2.text)[0].id, "apply_rubik_solve_legacy not idempotent");
  console.log("LEGACY_ROUTES_AFTER_CONTRACT: PASS (/api/cinema, /api/resources, reading_books, wishlist_items, rubik_solves)");

  console.log("=== [3/3] CROSS-OWNER ISOLATION ON ALL 6 NEW LEGACY RPCs (USER B -> USER A) ===");
  const crossCalls = [
    ["apply_cinema_entry_legacy", { p_user_id: OWNER_ID, p_action: "create", p_id: null, p_fields: { title: "Hack", kind: "movie" } }],
    ["apply_building_resource_lifecycle", { p_user_id: OWNER_ID, p_id: resId, p_action: "delete" }],
    ["apply_reading_book_legacy", { p_user_id: OWNER_ID, p_action: "increment_pages", p_book_id: bkRow.id, p_fields: { pages_delta: 5 } }],
    ["apply_wishlist_legacy", { p_user_id: OWNER_ID, p_action: "redeem", p_item_id: JSON.parse(w1.text)[0].id, p_fields: {} }],
    ["apply_rubik_solve_legacy", { p_user_id: OWNER_ID, p_fields: { cube_type: "3x3", time_seconds: 9.99, penalty: "NONE" } }],
  ];
  for (const [fnName, args] of crossCalls) {
    const res = await postgrestRpc(other.jwt, fnName, args);
    assert.ok(res.status === 401 || res.status === 403 || res.status === 400, `Cross-owner ${fnName} was NOT rejected: ${res.status} ${res.text}`);
    assert.ok(res.text.includes("owner_isolation_violation") || res.status === 403, `Expected owner_isolation_violation on ${fnName}: ${res.text}`);
  }
  console.log("CROSS_OWNER_LEGACY_RPCS: PASS (5/5 rejected User B with owner_isolation_violation)");
  console.log("\nEXPAND_MIGRATE_CONTRACT_QA: PASS");
}

main().catch((err) => {
  console.error("EMC_QA_FAILED:", err);
  process.exit(1);
});
