import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { chromium } from "playwright";
import {
  buildSelectiveRecoveryPlan,
  executeSelectiveRecoveryImport,
  previewHistoricalBackupReconciliation,
} from "../../src/lib/recovery/historical-reconciliation.ts";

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

for (const table of ["rubik_solves", "building_resources"]) {
  const ins = await fetch(`${QA_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: { apikey: QA_ANON, authorization: `Bearer ${directA.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ user_id: directA.userId, client_id: `direct-b5-${Date.now()}` }),
  });
  assert.ok(ins.status === 401 || ins.status === 403);
}
for (const [rpc, fields] of [
  ["apply_rubik_solve", { cube_type: "3x3", time_seconds: 12.34 }],
  ["apply_learning_resource", { title: "Cross" }],
]) {
  const cross = await fetch(`${QA_URL}/rest/v1/rpc/${rpc}`, {
    method: "POST",
    headers: { apikey: QA_ANON, authorization: `Bearer ${directB.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ p_owner: directA.userId, p_client_id: `cross-${Date.now()}`, p_expected: null, p_action: "create", p_fields: fields }),
  });
  assert.ok(cross.status >= 400);
}
console.log("SECURITY_BLOCK5_DIRECT: PASS (INSERT directos revocados y RPC cross-owner rechazadas en rubik_solves y building_resources)");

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
  const tag = `b5-${Date.now()}`;

  const res = await a.page.evaluate(async (tag) => {
    const post = (domain, records) =>
      fetch("/api/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ domain, records }) }).then((r) => r.json());

    const solveId = `${tag}-solve`;
    const cSolve = await post("rubik_solves", [{ clientId: solveId, domain: "rubik_solves", version: 1, updatedAt: new Date().toISOString(), payload: { cubeType: "3x3", cubeModel: "GAN 14 MagLev", timeSeconds: 14.82, penalty: "NONE", scramble: "R U R' U'", isPb: true, ao5After: 16.4, ao12After: 17.1, algorithmPracticed: "T-Perm" } }]);
    const eSolve = await post("rubik_solves", [{ clientId: solveId, domain: "rubik_solves", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { cubeType: "3x3", cubeModel: "GAN 14 MagLev", timeSeconds: 16.82, penalty: "+2", scramble: "R U R' U'", isPb: false, ao5After: 16.9, ao12After: 17.3, algorithmPracticed: "T-Perm" } }]);
    const staleSolve = await post("rubik_solves", [{ clientId: solveId, domain: "rubik_solves", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { cubeType: "3x3", timeSeconds: 10.0 } }]);
    const delSolve = await post("rubik_solves", [{ clientId: solveId, domain: "rubik_solves", version: 3, expectedVersion: 2, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { cubeType: "3x3", timeSeconds: 16.82 } }]);
    const restSolve = await post("rubik_solves", [{ clientId: solveId, domain: "rubik_solves", version: 4, expectedVersion: 3, updatedAt: new Date().toISOString(), deletedAt: null, restore: true, payload: { cubeType: "3x3", timeSeconds: 16.82 } }]);

    const resId = `${tag}-res`;
    const cRes = await post("learning_resources", [{ clientId: resId, domain: "learning_resources", version: 1, updatedAt: new Date().toISOString(), payload: { buildingId: "biblioteca", resourceCategory: "study", title: "Guía PostgreSQL MVCC", description: "Lectura técnica", externalUrl: "https://www.postgresql.org/docs/", tags: ["postgres", "cas"], progressPercent: 40 } }]);
    const eRes = await post("learning_resources", [{ clientId: resId, domain: "learning_resources", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { buildingId: "biblioteca", resourceCategory: "study", title: "Guía PostgreSQL MVCC", description: "Completado", externalUrl: "https://www.postgresql.org/docs/", tags: ["postgres", "cas"], progressPercent: 100 } }]);
    const delRes = await post("learning_resources", [{ clientId: resId, domain: "learning_resources", version: 3, expectedVersion: 2, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { title: "Guía PostgreSQL MVCC" } }]);
    const restRes = await post("learning_resources", [{ clientId: resId, domain: "learning_resources", version: 4, expectedVersion: 3, updatedAt: new Date().toISOString(), deletedAt: null, restore: true, payload: { title: "Guía PostgreSQL MVCC" } }]);

    return { cSolve, eSolve, staleSolve, delSolve, restSolve, cRes, eRes, delRes, restRes };
  }, tag);

  assert.equal(res.cSolve.synced, true);
  assert.equal(res.eSolve.synced, true);
  assert.equal(res.staleSolve.conflicts.length, 1);
  assert.equal(res.delSolve.synced, true);
  assert.equal(res.restSolve.synced, true);
  assert.equal(res.cRes.synced, true, `cRes failed: ${JSON.stringify(res.cRes)}`);
  assert.equal(res.eRes.synced, true);
  assert.equal(res.delRes.synced, true);
  assert.equal(res.restRes.synced, true);
  console.log("BLOCK5_RUBIK_AND_LEARNING_API: PASS (solves Rubik con tiempos/PB/Ao5/Ao12/penalización + recursos de aprendizaje con progreso + CAS + papelera/restauración)");

  // User B isolation + Clean Browser recovery
  const bLeak = await b.page.evaluate(async (tag) => {
    const [s, r] = await Promise.all([
      fetch("/api/sync?domain=rubik_solves", { cache: "no-store" }).then((x) => x.json()),
      fetch("/api/sync?domain=learning_resources", { cache: "no-store" }).then((x) => x.json()),
    ]);
    return [...(s.records || []), ...(r.records || [])].some((x) => String(x.clientId).startsWith(tag));
  }, tag);
  assert.equal(bLeak, false);
  console.log("BLOCK5_ISOLATION_USER_B: PASS (0 registros Rubik/Aprendizaje de Cuenta A visibles desde Cuenta B)");

  const cleanOk = await clean.page.evaluate(async (tag) => {
    const [s, r] = await Promise.all([
      fetch("/api/sync?domain=rubik_solves", { cache: "no-store" }).then((x) => x.json()),
      fetch("/api/sync?domain=learning_resources", { cache: "no-store" }).then((x) => x.json()),
    ]);
    return {
      hasSolve: (s.records || []).some((x) => x.clientId === `${tag}-solve` && Number(x.payload?.timeSeconds) === 16.82),
      hasRes: (r.records || []).some((x) => x.clientId === `${tag}-res` && Number(x.payload?.progressPercent) === 100),
    };
  }, tag);
  assert.equal(cleanOk.hasSolve, true);
  assert.equal(cleanOk.hasRes, true);
  console.log("BLOCK5_CLEAN_BROWSER: PASS (tiempos Rubik exactos y progreso de aprendizaje recuperados en navegador limpio)");

  // Synthetic Historical Recovery Idempotent Import + Partial Failure Recovery against real QA /api/sync
  const synthReport = previewHistoricalBackupReconciliation({
    bundles: [
      {
        deviceId: "qa-win",
        deviceLabel: "Windows QA Sintético",
        exportedAt: new Date().toISOString(),
        checksumVerified: true,
        entries: [
          {
            moduleId: "journal_notes",
            storageKey: "oakhaven_journal_v1",
            payload: [
              { id: `${tag}-rec-1`, title: "Recuperada 1", content: "Sintética 1", entryDate: "2026-11-29" },
              { id: `${tag}-rec-2`, title: "Recuperada 2", content: "Sintética 2", entryDate: "2026-11-29" },
            ],
          },
        ],
      },
    ],
    existingTombstones: [],
  });
  const plan = buildSelectiveRecoveryPlan(synthReport, [`journal_notes::${tag}-rec-1`, `journal_notes::${tag}-rec-2`]);
  // Verify unapproved / unverified throws
  await assert.rejects(() => executeSelectiveRecoveryImport({ ownerId: directA.userId, plan, explicitOwnerApproval: false, ownershipVerified: true, applyItem: async () => ({ status: "imported" }) }));
  await assert.rejects(() => executeSelectiveRecoveryImport({ ownerId: directA.userId, plan, explicitOwnerApproval: true, ownershipVerified: false, applyItem: async () => ({ status: "imported" }) }));

  // First run: simulate partial failure on item 2, item 1 imports into real QA Supabase
  let simulatedFailOnce = true;
  const runImport = () =>
    executeSelectiveRecoveryImport({
      ownerId: directA.userId,
      plan,
      explicitOwnerApproval: true,
      ownershipVerified: true,
      applyItem: async (item) => {
        if (simulatedFailOnce && item.clientId.endsWith("-rec-2")) {
          simulatedFailOnce = false;
          return { status: "failed", reason: "Fallo temporal simulado" };
        }
        const out = await a.page.evaluate(async (it) => {
          const r = await fetch("/api/sync", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              domain: "journal_notes",
              records: [{ clientId: it.clientId, domain: "journal_notes", version: 1, updatedAt: new Date().toISOString(), payload: it.payload }],
            }),
          }).then((x) => x.json());
          return r;
        }, item);
        if (out.replayedClientIds?.includes(item.clientId)) return { status: "replayed" };
        if (out.appliedClientIds?.includes(item.clientId)) return { status: "imported" };
        return { status: "failed", reason: JSON.stringify(out.conflicts) };
      },
    });

  const receipt1 = await runImport();
  assert.equal(receipt1.partialFailure, true);
  assert.deepEqual(receipt1.imported, [`journal_notes::${tag}-rec-1`]);
  assert.equal(receipt1.failed.length, 1);

  // Second run (retry): item 1 replays idempotently, item 2 imports cleanly -> 0 duplicates!
  const receipt2 = await runImport();
  assert.equal(receipt2.partialFailure, false);
  assert.deepEqual(receipt2.replayed, [`journal_notes::${tag}-rec-1`]);
  assert.deepEqual(receipt2.imported, [`journal_notes::${tag}-rec-2`]);
  console.log(`HISTORICAL_RECOVERY_IDEMPOTENT_QA: PASS (recibo 1 fallo parcial controlado [${receipt1.receiptId}], recibo 2 replay idempotente + recuperación completa [${receipt2.receiptId}])`);

  assert.equal(unexpectedHosts.size, 0);
  await a.context.close();
  await b.context.close();
  await clean.context.close();
} finally {
  await browser.close();
}
