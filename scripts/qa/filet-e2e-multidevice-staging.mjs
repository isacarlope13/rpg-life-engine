import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import {
  createVersionedPattern,
  DEFAULT_NEW_PATTERN_TRAVERSAL,
  resolveTraversalConfig,
  traverseFiletMatrix,
} from "../../src/lib/sanctuary/filet-crochet-engine.ts";

const origin = "http://127.0.0.1:3100";
const qaRef = "tklsdqfuzbyyaxqezlab";
const qaHost = qaRef + ".supabase.co";
const accounts = [
  [process.env.QA_TEST_EMAIL, process.env.QA_TEST_PASSWORD],
  [process.env.QA_TEST_EMAIL_B, process.env.QA_TEST_PASSWORD_B],
];

if ((process.env.QA_APP_URL || origin) !== origin ||
    accounts[0][0] !== "qa-filet-owner-2026@example.com" ||
    accounts[1][0] !== "qa-filet-other-2026@example.com" ||
    accounts.some(([, password]) => !password)) {
  console.error("BLOCKED: se necesitan las dos cuentas QA existentes y el lanzador local de QA.");
  process.exit(2);
}

const preflight = await fetch(origin + "/login", { redirect: "error" });
assert.equal(preflight.headers.get("x-oakhaven-qa"), qaRef, "Instancia QA aislada requerida antes de enviar credenciales");

const qaConfig = parseEnv(readFileSync(".env.qa", "utf8"));
assert.equal(qaConfig.NEXT_PUBLIC_SUPABASE_URL, "https://" + qaHost);
const publicKey = qaConfig.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
assert.ok(publicKey, "Clave publica QA requerida");

const { chromium } = await import("playwright");
const browser = await chromium.launch();
const unexpectedHosts = new Set();
const observedHosts = new Set();
async function login(account) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname.endsWith(".supabase.co")) {
      observedHosts.add(url.hostname);
      if (url.hostname !== qaHost) {
        unexpectedHosts.add(url.hostname);
        await route.abort();
        return;
      }
    }
    await route.continue();
  });
  const page = await context.newPage();
  await page.goto(origin + "/login");
  await page.fill('input[type="email"]', account[0]);
  await page.fill('input[type="password"]', account[1]);
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/((cozy|dashboard|play)([/?#]|$))/, { timeout: 20_000 });
  return { context, page };
}

function call(page, path, body, headers = {}) {
  return page.evaluate(async ({ path, body, headers }) => {
    const response = await fetch(path, {
      cache: "no-store",
      ...(body && {
        method: "POST", body: JSON.stringify(body),
        headers: { "content-type": "application/json", ...headers },
      }),
    });
    return { status: response.status, body: await response.json() };
  }, { path, body, headers });
}

const filetPath = "/api/filet/workspace";
const gymPath = "/api/sync?domain=gym_sets";
try {
  const a = await login(accounts[0]);
  const b = await login(accounts[1]);
  const before = await call(a.page, filetPath);
  assert.equal(before.status, 200);
  const now = new Date().toISOString();
  const matrix = [[1, 0], [0, 0], [1, 1]];
  const column = createVersionedPattern({
    id: randomUUID(), title: "QA COLUMN", matrix, traversal: DEFAULT_NEW_PATTERN_TRAVERSAL, nowIso: now,
  });
  const historical = createVersionedPattern({ id: randomUUID(), title: "QA ROW", matrix, nowIso: now });
  const workspace = {
    schemaVersion: 1, collections: [],
    ...before.body.workspace,
    updatedAt: now,
    patterns: [...(before.body.workspace?.patterns || []), column, historical],
  };
  const saved = await call(a.page, filetPath, {
    operationId: randomUUID(), baseRevision: before.body.revision, workspace,
  }, { "x-oakhaven-filet-write": "1" });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.status, "applied");
  const clean = await login(accounts[0]);
  const remote = await call(clean.page, filetPath);
  assert.equal(remote.status, 200);
  assert.equal(remote.body.revision, saved.body.revision);
  const getPattern = (id) => remote.body.workspace.patterns.find((pattern) => pattern.id === id);
  assert.deepEqual(getPattern(column.id), JSON.parse(JSON.stringify(column)));
  const passes = traverseFiletMatrix(matrix, getPattern(column.id).versions[0].traversal);
  assert.deepEqual(passes.map((pass) => pass.readingDirection), ["btt", "ttb"]);
  assert.deepEqual(passes[0].coordinates[0], { row: 2, col: 0 });
  assert.deepEqual(getPattern(historical.id), JSON.parse(JSON.stringify(historical)));
  assert.equal(resolveTraversalConfig(getPattern(historical.id).versions[0].traversal).traversalAxis, "ROW");
  console.log("Filet API: matriz, version, orientacion, ROW historico y lectura desde otro contexto.");

  const set = {
    clientId: randomUUID(), version: 1, updatedAt: now, deletedAt: null,
    payload: { exerciseName: "QA exercise", setNumber: 1, reps: 8, weightKg: 12, rpe: 7, completed: false },
  };
  const send = (page, record) => call(page, "/api/sync", { domain: "gym_sets", records: [record] });
  const find = async (page) => {
    const response = await call(page, gymPath);
    assert.equal(response.status, 200);
    assert.equal(response.body.synced, true);
    return response.body.records.find((record) => record.clientId === set.clientId);
  };
  assert.deepEqual((await send(a.page, set)).body.appliedClientIds, [set.clientId]);
  assert.deepEqual((await send(a.page, set)).body.replayedClientIds, [set.clientId]);
  assert.equal((await find(clean.page)).version, 1);
  assert.equal(await find(b.page), undefined);
  const edit = { ...set, version: 2, expectedVersion: 1, payload: { ...set.payload, reps: 9 } };
  const otherEdit = { ...edit, payload: { ...edit.payload, reps: 10 } };
  const writes = await Promise.all([send(a.page, edit), send(clean.page, otherEdit)]);
  assert.deepEqual(writes.map(({ body }) => body.appliedClientIds.length).sort(), [0, 1]);
  assert.deepEqual(writes.map(({ body }) => body.conflicts.length).sort(), [0, 1]);
  const latest = await find(clean.page);
  const removal = { ...latest, version: 3, expectedVersion: 2, deletedAt: new Date().toISOString() };
  await clean.context.setOffline(true);
  await assert.rejects(find(clean.page));
  await clean.context.setOffline(false);
  assert.deepEqual((await send(clean.page, removal)).body.appliedClientIds, [set.clientId]);
  assert.equal(await find(a.page), undefined);
  const trashRes = await call(a.page, gymPath + "&view=trash");
  assert.equal(trashRes.status, 200);
  assert.ok(trashRes.body.records.find((r) => r.clientId === set.clientId)?.deletedAt);
  const restoration = { ...removal, version: 4, expectedVersion: 3, deletedAt: null, restore: true };
  assert.deepEqual((await send(a.page, restoration)).body.appliedClientIds, [set.clientId]);
  const restored = await find(clean.page);
  assert.equal(restored.version, 4);
  assert.equal(restored.deletedAt, null);
  assert.deepEqual(restored.payload, latest.payload);
  assert.equal(await find(b.page), undefined);
  async function readFromBrowser(session) {
    const cookies = await session.context.cookies(origin);
    const token = cookies.find((cookie) => cookie.name === "rpg_access_token");
    if (!token) throw new Error("No hay sesion QA autenticada para comprobar RLS.");
    const endpoint = new URL("https://" + qaHost + "/rest/v1/gym_workout_sets");
    endpoint.searchParams.set("select", "client_id");
    endpoint.searchParams.set("client_id", "eq." + set.clientId);
    return session.page.evaluate(async ({ url, key, jwt }) => {
      try {
        const response = await fetch(url, {
          headers: { apikey: key, Authorization: "Bearer " + jwt },
          redirect: "error", cache: "no-store",
        });
        if (!response.ok) return { ok: false, ids: [] };
        const rows = await response.json();
        return { ok: true, ids: rows.map((row) => row.client_id) };
      } catch {
        return { ok: false, ids: [] };
      }
    }, { url: endpoint.href, key: publicKey, jwt: decodeURIComponent(token.value) });
  }
  assert.deepEqual(await readFromBrowser(clean), { ok: true, ids: [set.clientId] });
  assert.deepEqual(await readFromBrowser(b), { ok: true, ids: [] });
  console.log("RLS: lectura directa QA autenticada para la cuenta propietaria y la segunda cuenta.");
  assert.equal(unexpectedHosts.size, 0);
  console.log("Gimnasio API: creacion, consulta, concurrencia, reintento, aislamiento, reconexion, baja y restauracion.");
  console.log("Supabase directo desde navegador: " + ([...observedHosts].join(", ") || "sin solicitudes directas observadas"));
} finally {
  await browser.close();
}
