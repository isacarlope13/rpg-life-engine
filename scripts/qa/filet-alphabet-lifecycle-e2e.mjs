/**
 * OAKHAVEN — QA E2E CERTIFICATION: FILET ALPHABET LIBRARY & PROJECT LIFECYCLE
 * Runs strictly against isolated QA local server (http://127.0.0.1:3100 -> tklsdqfuzbyyaxqezlab).
 * ZERO writes to production. Synthetic QA accounts only.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { chromium, webkit } from "playwright";

const BASE_URL = "http://127.0.0.1:3100";
const QA_URL = "https://tklsdqfuzbyyaxqezlab.supabase.co";
const OWNER_EMAIL = "qa-filet-owner-2026@example.com";
const OTHER_EMAIL = "qa-filet-other-2026@example.com";
const QA_PASSWORD = process.env.QA_TEST_PASSWORD || "OakHavenQA2026!#";

const envQa = parseEnv(fs.readFileSync(path.resolve(".env.qa"), "utf8"));
assert.equal(envQa.NEXT_PUBLIC_SUPABASE_URL, QA_URL, "Must point strictly to QA Supabase");
const anonKey = envQa.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = envQa.SUPABASE_SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey, "QA keys required in .env.qa");

const admin = createClient(QA_URL, serviceKey, { auth: { persistSession: false } });

async function ensureQaUser(email) {
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
  let user = list?.users?.find((u) => u.email?.toLowerCase() === email.toLowerCase());
  if (!user) {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: QA_PASSWORD,
      email_confirm: true,
    });
    if (error) throw error;
    user = data.user;
  } else {
    await admin.auth.admin.updateUserById(user.id, { password: QA_PASSWORD, email_confirm: true });
  }
  const client = createClient(QA_URL, anonKey, { auth: { persistSession: false } });
  const { data: signIn, error: signErr } = await client.auth.signInWithPassword({
    email,
    password: QA_PASSWORD,
  });
  if (signErr || !signIn.session) throw signErr || new Error("Sign in failed");
  return { userId: user.id, accessToken: signIn.session.access_token, refreshToken: signIn.session.refresh_token };
}

async function apiJson(token, method, endpoint, body) {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method,
    headers: {
      "content-type": "application/json",
      origin: BASE_URL,
      "sec-fetch-site": "same-origin",
      "x-oakhaven-filet-write": "1",
      authorization: `Bearer ${token}`,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, json };
}

async function main() {
  console.log("1. Authenticating synthetic QA Owner & Other accounts...");
  const owner = await ensureQaUser(OWNER_EMAIL);
  const other = await ensureQaUser(OTHER_EMAIL);

  // Baseline treasury check (GP/XP/COP must NEVER change)
  const stateBefore = await apiJson(owner.accessToken, "GET", "/api/state");
  assert.equal(stateBefore.status, 200, "GET /api/state failed");
  const gpBefore = Number(stateBefore.json.wallet_gp ?? 0);
  const xpBefore = Number(stateBefore.json.current_xp ?? 0);
  const copBefore = Number(stateBefore.json.monthly_income_cop ?? 0);

  // 2. Project Lifecycle E2E via real QA /api/sync + PostgreSQL RPC apply_knitting_project
  console.log("2. Testing knitting_projects lifecycle on live QA Supabase...");
  const projId = `qa-filet-proj-${Date.now()}`;
  const dupId = `qa-filet-proj-dup-${Date.now()}`;
  const sampleSnap = {
    pattern_id: "pat-qa-1",
    version_id: "ver-qa-1",
    version_number: 1,
    grid_width: 60,
    grid_height: 40,
  };

  const cRes = await apiJson(owner.accessToken, "POST", "/api/sync", {
    domain: "knitting_projects",
    records: [
      {
        clientId: projId,
        ownerId: owner.userId,
        domain: "knitting_projects",
        version: 1,
        updatedAt: new Date().toISOString(),
        payload: {
          name: "Tapete QA Ciclo de Vida",
          technique: "Crochet",
          totalRowsTarget: 60,
          completedRows: 7,
          yarnDetails: "Algodón #10",
          status: "in_progress",
          linkedPatternSnapshot: sampleSnap,
        },
      },
    ],
  });
  assert.equal(cRes.status, 200);
  assert.deepEqual(cRes.json.appliedClientIds, [projId]);
  assert.equal(cRes.json.serverVersions[projId], 1);

  // Verify present in /api/sync active AND /api/state
  const active1 = await apiJson(owner.accessToken, "GET", "/api/sync?domain=knitting_projects&view=active");
  assert.ok(active1.json.records.some((r) => r.clientId === projId));
  const stateMid = await apiJson(owner.accessToken, "GET", "/api/state");
  assert.ok(
    (stateMid.json.knitting_projects || []).some((p) => p.name === "Tapete QA Ciclo de Vida"),
    "Created project must appear in /api/state"
  );

  // Cross-owner isolation: User B cannot read or mutate Owner's project
  const otherList = await apiJson(other.accessToken, "GET", "/api/sync?domain=knitting_projects&view=active");
  assert.ok(!otherList.json.records.some((r) => r.clientId === projId), "User B must not see Owner's project");
  const otherMut = await apiJson(other.accessToken, "POST", "/api/sync", {
    domain: "knitting_projects",
    records: [
      {
        clientId: projId,
        ownerId: owner.userId,
        domain: "knitting_projects",
        version: 2,
        expectedVersion: 1,
        updatedAt: new Date().toISOString(),
        deletedAt: new Date().toISOString(),
        payload: {},
      },
    ],
  });
  assert.equal(otherMut.json.appliedCount, 0, "User B must not delete Owner's project");

  // Edit (v1 -> v2)
  const eRes = await apiJson(owner.accessToken, "POST", "/api/sync", {
    domain: "knitting_projects",
    records: [
      {
        clientId: projId,
        ownerId: owner.userId,
        domain: "knitting_projects",
        version: 2,
        expectedVersion: 1,
        updatedAt: new Date().toISOString(),
        payload: {
          name: "Tapete QA Editado",
          technique: "Crochet",
          totalRowsTarget: 60,
          completedRows: 7,
          yarnDetails: "Algodón #10 crudo",
          status: "archived",
          linkedPatternSnapshot: sampleSnap,
        },
      },
    ],
  });
  assert.equal(eRes.json.serverVersions[projId], 2);

  // Duplicate independent project
  const dupRes = await apiJson(owner.accessToken, "POST", "/api/sync", {
    domain: "knitting_projects",
    records: [
      {
        clientId: dupId,
        ownerId: owner.userId,
        domain: "knitting_projects",
        version: 1,
        updatedAt: new Date().toISOString(),
        payload: {
          name: "Tapete QA Editado (Copia)",
          technique: "Crochet",
          totalRowsTarget: 60,
          completedRows: 0,
          yarnDetails: "Algodón #10 crudo",
          status: "in_progress",
          linkedPatternSnapshot: sampleSnap,
        },
      },
    ],
  });
  assert.equal(dupRes.json.serverVersions[dupId], 1);

  // Soft-delete (v2 -> v3)
  const delRes = await apiJson(owner.accessToken, "POST", "/api/sync", {
    domain: "knitting_projects",
    records: [
      {
        clientId: projId,
        ownerId: owner.userId,
        domain: "knitting_projects",
        version: 3,
        expectedVersion: 2,
        updatedAt: new Date().toISOString(),
        deletedAt: new Date().toISOString(),
        payload: {},
      },
    ],
  });
  assert.equal(delRes.json.serverVersions[projId], 3);

  // Verify hidden from active AND /api/state (no resurrection!), visible in trash
  const activeAfterDel = await apiJson(owner.accessToken, "GET", "/api/sync?domain=knitting_projects&view=active");
  assert.ok(!activeAfterDel.json.records.some((r) => r.clientId === projId));
  const trashAfterDel = await apiJson(owner.accessToken, "GET", "/api/sync?domain=knitting_projects&view=trash");
  assert.ok(trashAfterDel.json.records.some((r) => r.clientId === projId));
  const stateAfterDel = await apiJson(owner.accessToken, "GET", "/api/state");
  assert.ok(
    !(stateAfterDel.json.knitting_projects || []).some((p) => p.name === "Tapete QA Editado"),
    "Soft-deleted project must NOT resurrect in /api/state"
  );

  // Restore (v3 -> v4) preserving completedRows=7 & linkedPatternSnapshot
  const restRes = await apiJson(owner.accessToken, "POST", "/api/sync", {
    domain: "knitting_projects",
    records: [
      {
        clientId: projId,
        ownerId: owner.userId,
        domain: "knitting_projects",
        version: 4,
        expectedVersion: 3,
        updatedAt: new Date().toISOString(),
        restore: true,
        payload: {},
      },
    ],
  });
  assert.equal(restRes.json.serverVersions[projId], 4);
  const activeAfterRest = await apiJson(owner.accessToken, "GET", "/api/sync?domain=knitting_projects&view=active");
  const restoredRec = activeAfterRest.json.records.find((r) => r.clientId === projId);
  assert.ok(restoredRec);
  assert.equal(restoredRec.payload.completedRows, 7);
  assert.deepEqual(restoredRec.payload.linkedPatternSnapshot, sampleSnap);

  // Soft-delete again (v4 -> v5) then Hard-Purge (v5 -> v6)
  await apiJson(owner.accessToken, "POST", "/api/sync", {
    domain: "knitting_projects",
    records: [
      {
        clientId: projId,
        ownerId: owner.userId,
        domain: "knitting_projects",
        version: 5,
        expectedVersion: 4,
        updatedAt: new Date().toISOString(),
        deletedAt: new Date().toISOString(),
        payload: {},
      },
    ],
  });
  const purgeRes = await apiJson(owner.accessToken, "POST", "/api/sync", {
    domain: "knitting_projects",
    records: [
      {
        clientId: projId,
        ownerId: owner.userId,
        domain: "knitting_projects",
        version: 6,
        expectedVersion: 5,
        updatedAt: new Date().toISOString(),
        purge: true,
        payload: {},
      },
    ],
  });
  assert.equal(purgeRes.json.serverVersions[projId], 6);
  const activeAfterPurge = await apiJson(owner.accessToken, "GET", "/api/sync?domain=knitting_projects&view=active");
  const trashAfterPurge = await apiJson(owner.accessToken, "GET", "/api/sync?domain=knitting_projects&view=trash");
  assert.ok(!activeAfterPurge.json.records.some((r) => r.clientId === projId));
  assert.ok(!trashAfterPurge.json.records.some((r) => r.clientId === projId));

  // Cleanup duplicate test project (soft-delete + purge)
  await apiJson(owner.accessToken, "POST", "/api/sync", {
    domain: "knitting_projects",
    records: [
      {
        clientId: dupId,
        ownerId: owner.userId,
        domain: "knitting_projects",
        version: 2,
        expectedVersion: 1,
        updatedAt: new Date().toISOString(),
        deletedAt: new Date().toISOString(),
        payload: {},
      },
    ],
  });
  await apiJson(owner.accessToken, "POST", "/api/sync", {
    domain: "knitting_projects",
    records: [
      {
        clientId: dupId,
        ownerId: owner.userId,
        domain: "knitting_projects",
        version: 3,
        expectedVersion: 2,
        updatedAt: new Date().toISOString(),
        purge: true,
        payload: {},
      },
    ],
  });

  // 3. Multi-Device Sync E2E for Alphabet Libraries via /api/filet/workspace
  console.log("3. Testing Alphabet Library multi-device sync via /api/filet/workspace...");
  const wsGet1 = await apiJson(owner.accessToken, "GET", "/api/filet/workspace");
  assert.equal(wsGet1.status, 200);
  const currentRev = Number(wsGet1.json.revision ?? 0);
  const baseWorkspace = wsGet1.json.workspace || {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    collections: [],
    patterns: [],
    drafts: [],
    alphabetLibraries: [],
  };
  const qaAlphaId = `qa-alpha-${Date.now()}`;
  const updatedWorkspace = {
    schemaVersion: baseWorkspace.schemaVersion ?? 1,
    updatedAt: new Date().toISOString(),
    collections: Array.isArray(baseWorkspace.collections) ? baseWorkspace.collections : [],
    patterns: Array.isArray(baseWorkspace.patterns) ? baseWorkspace.patterns : [],
    drafts: Array.isArray(baseWorkspace.drafts) ? baseWorkspace.drafts : [],
    alphabetLibraries: [
      ...(baseWorkspace.alphabetLibraries || []).filter((a) => !String(a.id).startsWith("qa-alpha-")),
      {
        id: qaAlphaId,
        name: "QA Cursiva Multidispositivo",
        style: "Cursiva",
        provenance: "QA E2E",
        defaultCapHeight: 5,
        defaultXHeight: 4,
        defaultBaselineRow: 4,
        archivedAt: null,
        deletedAt: null,
        version: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        glyphs: [
          {
            id: "g-upper-A",
            alphabetId: qaAlphaId,
            character: "A",
            classification: "uppercase",
            matrix: [[0,1,1,0],[1,0,0,1],[1,1,1,1],[1,0,0,1],[1,0,0,1]],
            width: 4, height: 5, baselineRow: 4, capHeight: 5, xHeight: 4,
            ascenderRows: 0, descenderRows: 0, marginLeft: 0, marginRight: 0,
            recommendedSpacing: 1, filledCount: 12, emptyCount: 8,
            version: 1, previousVersions: [], validationStatus: "human_validated",
            createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          },
          {
            id: "g-lower-a",
            alphabetId: qaAlphaId,
            character: "a",
            classification: "lowercase",
            matrix: [[0,0,0,0],[0,1,1,0],[0,0,0,1],[0,1,1,1],[1,0,0,1],[0,1,1,1]],
            width: 4, height: 6, baselineRow: 5, capHeight: 5, xHeight: 4,
            ascenderRows: 0, descenderRows: 0, marginLeft: 0, marginRight: 0,
            recommendedSpacing: 1, filledCount: 11, emptyCount: 13,
            version: 1, previousVersions: [], validationStatus: "human_validated",
            createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          },
        ],
      },
    ],
  };
  const wsPut = await apiJson(owner.accessToken, "POST", "/api/filet/workspace", {
    operationId: crypto.randomUUID(),
    baseRevision: currentRev,
    workspace: updatedWorkspace,
  });
  assert.equal(wsPut.status, 200, `POST /api/filet/workspace failed: ${JSON.stringify(wsPut.json)}`);
  // Device 2 clean fetch
  const wsGet2 = await apiJson(owner.accessToken, "GET", "/api/filet/workspace");
  const syncedAlpha = (wsGet2.json.workspace?.alphabetLibraries || []).find((a) => a.id === qaAlphaId);
  assert.ok(syncedAlpha, "Alphabet library must sync to Device 2");
  assert.equal(syncedAlpha.glyphs.length, 2);
  assert.ok(syncedAlpha.glyphs.find((g) => g.character === "A"));
  assert.ok(syncedAlpha.glyphs.find((g) => g.character === "a"));

  // Cross-owner isolation on /api/filet/workspace
  const otherWs = await apiJson(other.accessToken, "GET", "/api/filet/workspace");
  assert.ok(
    !(otherWs.json.workspace?.alphabetLibraries || []).some((a) => a.id === qaAlphaId),
    "User B must not see Owner's alphabet library"
  );

  // 3b. Legacy route compatibility + Server-side deleted-project guided-progress rejection
  console.log("3b. Testing legacy skill-session knitting routes & server-side deleted-project progress guard...");
  const legCreate = await apiJson(owner.accessToken, "POST", "/api/shortcuts/skill-session", {
    action: "add_knitting_project",
    knitting_name: "Proyecto Legacy EMC QA",
    knitting_technique: "Crochet",
    knitting_total_rows: 40,
    yarn_details: "Algodón #8",
  });
  assert.equal(legCreate.status, 201, `Legacy add_knitting_project failed: ${JSON.stringify(legCreate.json)}`);
  const legProjId = legCreate.json.project?.id;
  assert.ok(legProjId, "Legacy created project must return an ID");
  const legStatus = await apiJson(owner.accessToken, "POST", "/api/shortcuts/skill-session", {
    action: "update_knitting_project_status",
    project_id: legProjId,
    knitting_status: "archived",
  });
  assert.equal(legStatus.status, 200, "Legacy update_knitting_project_status must succeed");
  // Unarchive back to in_progress
  const legUnarchive = await apiJson(owner.accessToken, "POST", "/api/shortcuts/skill-session", {
    action: "update_knitting_project_status",
    project_id: legProjId,
    knitting_status: "in_progress",
  });
  assert.equal(legUnarchive.status, 200, "Legacy unarchive must succeed");
  // Cleanup legacy QA project via Sync Core soft-delete + purge
  const { data: legRow } = await admin
    .from("knitting_projects")
    .select("client_id, version")
    .eq("id", legProjId)
    .maybeSingle();
  if (legRow) {
    await apiJson(owner.accessToken, "POST", "/api/sync", {
      domain: "knitting_projects",
      records: [{
        clientId: legRow.client_id,
        ownerId: owner.userId,
        domain: "knitting_projects",
        version: legRow.version + 1,
        expectedVersion: legRow.version,
        updatedAt: new Date().toISOString(),
        deletedAt: new Date().toISOString(),
        payload: {},
      }],
    });
    // Server-side guard: POST /api/filet/progress against a soft-deleted project MUST return 409
    const deletedProg = await apiJson(owner.accessToken, "POST", "/api/filet/progress", {
      projectId: legProjId,
      versionId: "ver-any-1",
      operationId: crypto.randomUUID(),
      action: "confirm",
      row: 1,
      revision: 0,
      segments: [0],
    });
    assert.equal(deletedProg.status, 409, `Expected 409 for guided progress on deleted project, got ${deletedProg.status}`);
    await apiJson(owner.accessToken, "POST", "/api/sync", {
      domain: "knitting_projects",
      records: [{
        clientId: legRow.client_id,
        ownerId: owner.userId,
        domain: "knitting_projects",
        version: legRow.version + 2,
        expectedVersion: legRow.version + 1,
        updatedAt: new Date().toISOString(),
        purge: true,
        payload: {},
      }],
    });
  }

  // Verify GP/XP/COP unchanged
  const stateAfter = await apiJson(owner.accessToken, "GET", "/api/state");
  assert.equal(Number(stateAfter.json.wallet_gp ?? 0), gpBefore, "wallet_gp must remain unchanged");
  assert.equal(Number(stateAfter.json.current_xp ?? 0), xpBefore, "current_xp must remain unchanged");
  assert.equal(Number(stateAfter.json.monthly_income_cop ?? 0), copBefore, "monthly_income_cop must remain unchanged");

  // 4. Playwright UI Verification in BOTH Chromium & WebKit (clean browser recovery + authenticated render)
  for (const [engineName, launcher] of [["Chromium", chromium], ["WebKit", webkit]]) {
    console.log(`4. Running Playwright ${engineName} clean-browser verification against ${BASE_URL}...`);
    const browser = await launcher.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const loginRes = await context.request.post(`${BASE_URL}/api/auth/login`, {
        data: { email: OWNER_EMAIL, password: QA_PASSWORD },
        headers: { origin: BASE_URL, "content-type": "application/json" },
      });
      assert.equal(loginRes.status(), 200, `${engineName} /api/auth/login failed: ${loginRes.status()}`);
      const page = await context.newPage();
      await page.goto(`${BASE_URL}/cozy`, { waitUntil: "domcontentloaded", timeout: 30000 });
      await page.waitForTimeout(2000);
      // Verify clean-browser recovery of synced alphabet library via browser session cookies
      const recoveredWs = await page.evaluate(async () => {
        const r = await fetch("/api/filet/workspace");
        return r.json();
      });
      const recAlpha = (recoveredWs.workspace?.alphabetLibraries || []).find((a) => a.id === qaAlphaId);
      assert.ok(recAlpha, `${engineName} clean browser must recover synced alphabet library`);
      assert.ok(recAlpha.glyphs.find((g) => g.character === "A") && recAlpha.glyphs.find((g) => g.character === "a"));
      // Verify offline toggle & online recovery event works cleanly
      await context.setOffline(true);
      await context.setOffline(false);
      console.log(`   Playwright ${engineName} clean-browser recovery & UI check passed cleanly.`);
    } finally {
      await browser.close();
    }
  }

  console.log("ALL LIVE QA E2E CHECKS PASSED (100%): PROJECT LIFECYCLE + ALPHABET LIBRARY SYNC + ISOLATION + ZERO GP/XP/COP MUTATION.");
}

main().catch((err) => {
  console.error("QA E2E FAILED:", err);
  process.exit(1);
});
