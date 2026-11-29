import test from "node:test";
import assert from "node:assert/strict";
import {
  exportLocalRecoveryBundle,
  inventoryLocalRecoveryData,
  isForbiddenSecretKey,
  matchAllowlistRule,
  previewRecoveryReconciliation,
  RECOVERY_BUNDLE_FORMAT,
  validateAndVerifyRecoveryBundle,
  type StorageReadLike,
} from "../src/lib/recovery/data-recovery-center.ts";

function makeMemoryStorage(entries: Record<string, string>): StorageReadLike & { map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(entries));
  return {
    map,
    get length() {
      return map.size;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
  };
}

test("Data Recovery Center — 1. Allowlist estricta excluye tokens, sesiones, secretos y claves desconocidas sin borrar nada", () => {
  assert.equal(isForbiddenSecretKey("rpg_access_token"), true);
  assert.equal(isForbiddenSecretKey("sb-xyz-auth-token"), true);
  assert.equal(isForbiddenSecretKey("SUPABASE_SERVICE_ROLE_KEY"), true);
  assert.equal(matchAllowlistRule("oakhaven_gym_sets_v1")?.moduleId, "gym");
  assert.equal(matchAllowlistRule("oakhaven_ink_notebook_1")?.moduleId, "ink_notebooks");
  assert.equal(matchAllowlistRule("rpg_access_token"), null);
  assert.equal(matchAllowlistRule("random_unknown_key"), null);

  const storage = makeMemoryStorage({
    oakhaven_gym_sets_v1: JSON.stringify([{ id: "s1", exercise: "Squat", reps: 8 }]),
    rpg_journal_history: JSON.stringify([{ id: "j1", text: "Buen día" }]),
    oakhaven_ink_notebook_main: JSON.stringify({ pages: [{ id: "p1" }, { id: "p2" }] }),
    rpg_access_token: "secret-jwt-never-export",
    "sb-rauxyrqvebyupdbhfwdz-auth-token": JSON.stringify({ access_token: "abc" }),
    rpg_session_notes_bad: JSON.stringify({ api_key: "leaked" }),
    random_unlisted_key: "ignored",
  });

  const beforeSize = storage.map.size;
  const inv = inventoryLocalRecoveryData(storage, "2026-11-28T22:00:00.000Z");

  assert.equal(inv.totalAllowedKeys, 3);
  assert.equal(inv.totalExcludedKeys, 4);
  assert.equal(inv.totalRecords, 4); // 1 gym + 1 journal + 2 ink pages
  assert.equal(storage.map.size, beforeSize, "Jamás debe borrar claves locales");
});

test("Data Recovery Center — 2. Exportación versionada con SHA-256 real y detección de archivo alterado", async () => {
  const storage = makeMemoryStorage({
    oakhaven_gym_sets_v1: JSON.stringify([{ id: "s1", weightKg: 60 }, { id: "s2", weightKg: 65 }]),
    rpg_calendar_day_overrides: JSON.stringify({ "2026-11-28": { focus: "Deep Work" } }),
    rpg_refresh_token: "never-included",
  });

  const bundle = await exportLocalRecoveryBundle({
    storage,
    deviceId: "dev-iphone-15",
    deviceLabel: "iPhone Pro",
    platform: "ios",
    nowIso: "2026-11-28T22:05:00.000Z",
  });

  assert.equal(bundle.format, RECOVERY_BUNDLE_FORMAT);
  assert.equal(bundle.schemaVersion, 1);
  assert.equal(bundle.sensitivePersonalData, true);
  assert.equal(bundle.deviceId, "dev-iphone-15");
  assert.equal(bundle.totalModulesWithData, 2);
  assert.equal(bundle.totalRecords, 3);
  assert.match(bundle.checksumSha256, /^[a-f0-9]{64}$/);
  assert.equal(bundle.entries.some((e) => e.storageKey.includes("token")), false);

  const rawJson = JSON.stringify(bundle);
  const validRes = await validateAndVerifyRecoveryBundle(rawJson);
  assert.equal(validRes.valid, true);
  assert.equal(validRes.checksumVerified, true);

  // Alterar un solo dato debe romper la verificación SHA-256
  const tampered = JSON.parse(rawJson);
  tampered.entries[0].recordCount = 999;
  const tamperedRes = await validateAndVerifyRecoveryBundle(JSON.stringify(tampered));
  assert.equal(tamperedRes.valid, false);
  assert.equal(tamperedRes.checksumVerified, false);
  assert.ok(tamperedRes.errors.some((e) => /SHA-256/i.test(e)));
});

test("Data Recovery Center — 3. Vista previa Dry Run: nuevos, duplicados exactos, conflictos ambiguos y resolución manual", async () => {
  const storage = makeMemoryStorage({
    oakhaven_gym_sets_v1: JSON.stringify([{ id: "s1" }]),
    rpg_journal_history: JSON.stringify([{ id: "j1" }]),
    oakhaven_bento_layout: JSON.stringify(["rowan", "atelier"]),
  });

  const bundle = await exportLocalRecoveryBundle({
    storage,
    deviceId: "dev-tab-s9",
    deviceLabel: "Galaxy Tab",
    platform: "android",
    nowIso: "2026-11-28T22:10:00.000Z",
  });

  const gymEntry = bundle.entries.find((e) => e.storageKey === "oakhaven_gym_sets_v1")!;
  const journalEntry = bundle.entries.find((e) => e.storageKey === "rpg_journal_history")!;

  const report = previewRecoveryReconciliation({
    bundle,
    remoteIndex: [
      // Duplicado exacto (mismo hash)
      { storageKey: gymEntry.storageKey, contentHash: gymEntry.contentHash, recordCount: 1 },
      // Conflicto ambiguo (misma clave, hash distinto)
      { storageKey: journalEntry.storageKey, contentHash: "f".repeat(64), recordCount: 3 },
      // oakhaven_bento_layout no existe en remoto => nuevo
    ],
    resolutions: {
      rpg_journal_history: "keep_remote",
    },
    nowIso: "2026-11-28T22:11:00.000Z",
  });

  assert.equal(report.dryRun, true);
  assert.equal(report.summary.totalEntries, 3);
  assert.equal(report.summary.newCount, 1);
  assert.equal(report.summary.duplicateCount, 1);
  assert.equal(report.summary.conflictCount, 1);
  assert.equal(report.summary.resolvedKeepLocal, 1);
  assert.equal(report.summary.resolvedKeepRemote, 1);
  assert.equal(report.summary.resolvedSkip, 1);
});
