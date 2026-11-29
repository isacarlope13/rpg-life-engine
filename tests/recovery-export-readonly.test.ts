import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readHistoricalBackupForReview } from "../src/lib/recovery/historical-reconciliation.ts";
import {
  exportLocalRecoveryBundle,
  inventoryLocalRecoveryData,
  validateAndVerifyRecoveryBundle,
  type StorageReadLike,
} from "../src/lib/recovery/data-recovery-center.ts";
import {
  decryptBackupJson,
  encryptBackupJson,
  isEncryptedBackupEnvelope,
} from "../src/lib/recovery/backup-crypto.ts";

function makeReadOnlyStorage(entries: Record<string, string>): StorageReadLike & { writesAttempted: number } {
  const keys = Object.keys(entries);
  const s = {
    writesAttempted: 0,
    get length() { return keys.length; },
    key: (i: number) => keys[i] ?? null,
    getItem: (k: string) => (k in entries ? entries[k] : null),
    setItem: () => { s.writesAttempted += 1; throw new Error("PROHIBIDO escribir en modo solo lectura"); },
    removeItem: () => { s.writesAttempted += 1; throw new Error("PROHIBIDO borrar en modo solo lectura"); },
  };
  return s;
}

describe("Release prioritario — Exportación de respaldo solo lectura", () => {
  test("inventario y exportación ejecutan 0 escrituras, excluyen secretos y verifican SHA-256", async () => {
    const storage = makeReadOnlyStorage({
      oakhaven_gym_sets_v1: JSON.stringify([{ id: "s1", exerciseName: "Sentadilla", reps: 10, weightKg: 40 }]),
      oakhaven_atelier_filet_studio_v1_u1: JSON.stringify({ projects: [{ id: "p1" }] }),
      oakhaven_atelier_filet_guided_v1_u1: JSON.stringify({ row: 4 }),
      oakhaven_atelier_historical_docs_v1_u1: JSON.stringify([{ id: "doc1" }]),
      cozy_oakhaven_notes_v2_u1: JSON.stringify([{ id: "n1", text: "Nota real" }]),
      oakhaven_private_library_v2_u1: JSON.stringify([{ id: "b1", title: "Libro" }]),
      oakhaven_cinema_local_backup_v1: JSON.stringify([{ id: "c1", title: "Película" }]),
      oakhaven_ink_notebook_v1: JSON.stringify([{ id: "ink1" }]),
      oakhaven_bank_accounts_v1: JSON.stringify([{ id: "acc_nu", name: "Nu", balanceCop: 340000, accountNumberMask: "*3921" }]),
      rpg_offline_queue_v1: JSON.stringify([
        { id: "q1", ownerId: "owner-1", body: { domain: "sports", api_token: "NESTED_SECRET_TOKEN" }, headers: { Authorization: "Bearer NESTED_BEARER" } },
        { id: "q2", ownerId: "owner-other", body: { domain: "sports", note: "AJENO" } },
      ]),
      "sb-rauxyrqvebyupdbhfwdz-auth-token": JSON.stringify({ access_token: "SECRET_JWT" }),
      oakhaven_user_token: "SECRET_TOKEN",
    });

    const inv = inventoryLocalRecoveryData(storage);
    assert.equal(inv.totalAllowedKeys, 10);
    assert.equal(inv.totalExcludedKeys, 2);
    assert.equal(storage.writesAttempted, 0);

    const bundle = await exportLocalRecoveryBundle({
      storage,
      deviceId: "readonly-ios-iphone-pwa",
      deviceLabel: "iPhone PWA",
      platform: "ios",
      expectedOwnerId: "owner-1",
    });
    assert.equal(storage.writesAttempted, 0);
    const json = JSON.stringify(bundle);
    assert.equal(json.includes("SECRET_JWT"), false);
    assert.equal(json.includes("SECRET_TOKEN"), false);
    assert.equal(json.includes("NESTED_SECRET_TOKEN"), false, "secretos anidados en cola offline eliminados");
    assert.equal(json.includes("NESTED_BEARER"), false, "Authorization anidado en cola offline eliminado");
    assert.equal(json.includes("AJENO"), false, "aislamiento por propietario en cola offline");
    assert.equal(json.includes("acc_nu"), true, "cuentas financieras funcionales cubiertas");
    assert.equal(json.includes("Nota real"), true);
    assert.equal(json.includes("oakhaven_atelier_filet_studio_v1_u1"), true);

    const check = await validateAndVerifyRecoveryBundle(json);
    assert.equal(check.valid, true);
    assert.equal(check.checksumVerified, true);
  });

  test("cifrado opcional AES-256-GCM (Web Crypto): roundtrip, frase errónea y alteración detectada", async () => {
    const plain = JSON.stringify({ hello: "OakHaven ñandú 🏋️" });
    const enc = await encryptBackupJson(plain, "FraseSegura2026!");
    assert.equal(isEncryptedBackupEnvelope(enc), true);
    assert.equal(enc.cipher, "AES-256-GCM");
    assert.equal(enc.kdf, "PBKDF2-SHA256");

    const dec = await decryptBackupJson(enc, "FraseSegura2026!");
    assert.equal(dec, plain);

    await assert.rejects(decryptBackupJson(enc, "FraseIncorrecta!"));
    await assert.rejects(encryptBackupJson(plain, "corta"));

    const tampered = { ...enc, ciphertextBase64: "AAAA" + enc.ciphertextBase64.slice(4) };
    await assert.rejects(decryptBackupJson(tampered, "FraseSegura2026!"));
  });

  test("auditoría PWA (public/sw.js): no toca localStorage ni IndexedDB al actualizarse", () => {
    const sw = fs.readFileSync("public/sw.js", "utf8");
    assert.equal(/localStorage|indexedDB|sessionStorage/i.test(sw), false);
  });

  test("el panel solo lectura no contiene llamadas fetch de escritura ni setItem/removeItem", () => {
    const panel = fs.readFileSync("src/components/cozy/recovery-export-readonly-panel.tsx", "utf8");
    assert.equal(/\.setItem\(|\.removeItem\(|\.clear\(|method:\s*["'](POST|PUT|PATCH|DELETE)/i.test(panel), false);
  });
});

test("reviews the encrypted format, validates declared ownership and flags ownerless history", async () => {
  const storage = makeReadOnlyStorage({
    oakhaven_gym_sets_v1: JSON.stringify([{ id: "one", ownerId: "owner-a" }]),
    oakhaven_bank_accounts_v1: JSON.stringify([{ id: "old", balanceCop: 100 }]),
  });
  const bundle = await exportLocalRecoveryBundle({ storage, deviceId: "historical-test" });
  const encrypted = await encryptBackupJson(JSON.stringify(bundle), "fixture-password");
  const raw = JSON.stringify(encrypted);
  const result = await readHistoricalBackupForReview(raw, "fixture-password", "owner-a");
  assert.equal(result.bundle.checksumVerified, true);
  assert.equal(result.ownership, "unverified");
  await assert.rejects(readHistoricalBackupForReview(raw, "fixture-password", "owner-b"));
  await assert.rejects(readHistoricalBackupForReview(raw, "incorrect-password", "owner-a"));
  assert.equal(storage.writesAttempted, 0);
});
