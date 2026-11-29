/**
 * RECONCILIACIÓN HISTÓRICA MULTIDISPOSITIVO (DRY-RUN / VISTA PREVIA)
 * ===================================================================
 * Diseñado para reconciliar de forma segura los respaldos exportados desde
 * Windows, iPhone (Safari + PWA) y Galaxy Tab ANTES de ejecutar cualquier
 * importación real.
 *
 * Invariantes:
 *  - 100% Dry-Run (cero escrituras locales ni remotas).
 *  - Verifica SHA-256 de cada respaldo antes de aceptarlo.
 *  - Detecta duplicados exactos entre dispositivos (dedupe determinista).
 *  - Detecta conflictos reales cuando dos dispositivos difieren en el mismo ID.
 *  - Protege tombstones: jamás propone resucitar entidades eliminadas/purgadas.
 *  - Exige aprobación explícita del propietario (`approvalRequired: true`).
 */
import { computePayloadHash } from "../sync/universal-sync-engine.ts";
import { guardBackupImportAgainstTombstones, type LifecycleRecord } from "../sync/lifecycle/entity-lifecycle.ts";

import { decryptBackupJson, isEncryptedBackupEnvelope } from "./backup-crypto.ts";
import {
  matchAllowlistRule,
  RECOVERY_MAX_BUNDLE_BYTES,
  validateAndVerifyRecoveryBundle,
} from "./data-recovery-center.ts";

export async function readHistoricalBackupForReview(raw: string, passphrase: string, ownerId?: string) {
  if (new TextEncoder().encode(raw).byteLength > RECOVERY_MAX_BUNDLE_BYTES * 2) {
    throw new Error("El archivo supera el limite de revision.");
  }
  const envelope: unknown = JSON.parse(raw);
  const plain = isEncryptedBackupEnvelope(envelope) ? await decryptBackupJson(envelope, passphrase) : raw;
  const validation = await validateAndVerifyRecoveryBundle(plain);
  if (!validation.bundle || !validation.checksumVerified) throw new Error(validation.errors.join(" "));

  let matchedOwner = false;
  let unknownOwner = false;
  for (const entry of validation.bundle.entries) {
    if (matchAllowlistRule(entry.storageKey)?.moduleId !== entry.moduleId) {
      throw new Error("El modulo declarado no coincide con la clave del respaldo.");
    }
    const records = Array.isArray(entry.payload) ? entry.payload : [entry.payload];
    for (const record of records) {
      if (!ownerId || !record || typeof record !== "object") {
        unknownOwner = true;
        continue;
      }
      const root = record as Record<string, unknown>;
      if (root.ownerId !== ownerId && root.user_id !== ownerId) unknownOwner = true;
      else matchedOwner = true;

      const stack: unknown[] = [root];
      while (stack.length) {
        const node = stack.pop();
        if (!node || typeof node !== "object") continue;
        for (const [key, value] of Object.entries(node)) {
          if ((key === "ownerId" || key === "user_id") && typeof value === "string" && value !== ownerId) {
            throw new Error("El respaldo contiene registros asociados a otra cuenta.");
          }
          if (value && typeof value === "object") stack.push(value);
        }
      }
    }
  }

  return {
    bundle: { ...validation.bundle, checksumVerified: true },
    ownership: matchedOwner && !unknownOwner ? "matching" as const : "unverified" as const,
  };
}

export interface HistoricalBackupEntryInput {
  moduleId: string;
  storageKey: string;
  payload: unknown;
}

export interface HistoricalBackupBundleInput {
  deviceId: string;
  deviceLabel: string;
  exportedAt: string;
  checksumVerified: boolean;
  entries: HistoricalBackupEntryInput[];
}

export interface NormalizedHistoricalItem {
  clientId: string;
  moduleId: string;
  sourceDevice: string;
  exportedAt: string;
  contentHash: string;
  payload: Record<string, unknown>;
}

export interface HistoricalDryRunConflict {
  clientId: string;
  moduleId: string;
  variants: Array<{ deviceLabel: string; exportedAt: string; contentHash: string; payload: Record<string, unknown> }>;
}

export interface HistoricalReconciliationDryRunReport {
  dryRun: true;
  approvalRequired: true;
  rejectedBundles: Array<{ deviceLabel: string; reason: string }>;
  acceptedDevices: string[];
  uniqueReadyToImport: NormalizedHistoricalItem[];
  exactDuplicatesCollapsed: number;
  conflictsRequiringDecision: HistoricalDryRunConflict[];
  dependencyChecks: Array<{ clientId: string; moduleId: string; reference: string; presentInBackup: boolean }>;
  financialChecks: Array<{ clientId: string; validCopBalance: boolean; validAccountType: boolean }>;
  blockedByTombstone: Array<{ clientId: string; moduleId: string; tombstoneState: "DELETED" | "PURGED" }>;
}

function extractItems(entry: HistoricalBackupEntryInput, deviceLabel: string, exportedAt: string): NormalizedHistoricalItem[] {
  const out: NormalizedHistoricalItem[] = [];
  const raw = entry.payload;
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (!it || typeof it !== "object") continue;
    const obj = it as Record<string, unknown>;
    if (obj.isDemo === true || obj.dataOrigin === "demo_template") continue;
    const id = String(obj.clientId ?? obj.id ?? `${entry.storageKey}#${i}`);
    if (id.toLowerCase().startsWith("demo-")) continue;
    out.push({
      clientId: id,
      moduleId: entry.moduleId,
      sourceDevice: deviceLabel,
      exportedAt,
      contentHash: computePayloadHash(obj),
      payload: obj,
    });
  }
  return out;
}

export function previewHistoricalBackupReconciliation(params: {
  bundles: HistoricalBackupBundleInput[];
  existingTombstones: Array<Pick<LifecycleRecord, "clientId" | "state" | "deletedAt" | "purgedAt"> & { moduleId?: string }>;
}): HistoricalReconciliationDryRunReport {
  const rejectedBundles: HistoricalReconciliationDryRunReport["rejectedBundles"] = [];
  const acceptedDevices: string[] = [];
  const allItems: NormalizedHistoricalItem[] = [];

  for (const b of params.bundles) {
    if (!b.checksumVerified) {
      rejectedBundles.push({ deviceLabel: b.deviceLabel, reason: "Checksum SHA-256 no verificado; respaldo rechazado." });
      continue;
    }
    acceptedDevices.push(b.deviceLabel);
    for (const e of b.entries) {
      allItems.push(...extractItems(e, b.deviceLabel, b.exportedAt));
    }
  }

  // Guardia anti-resurrección de tombstones
  const guarded = {
    eligible: [] as NormalizedHistoricalItem[],
    blockedByTombstone: [] as ReturnType<typeof guardBackupImportAgainstTombstones<NormalizedHistoricalItem>>["blockedByTombstone"],
  };
  for (const moduleId of new Set(allItems.map((item) => item.moduleId))) {
    const result = guardBackupImportAgainstTombstones(
      allItems.filter((item) => item.moduleId === moduleId),
      params.existingTombstones.filter((tombstone) => !tombstone.moduleId || tombstone.moduleId === moduleId)
    );
    guarded.eligible.push(...result.eligible);
    guarded.blockedByTombstone.push(...result.blockedByTombstone);
  }
  const blockedByTombstone = guarded.blockedByTombstone.map((b) => ({
    clientId: b.item.clientId,
    moduleId: b.item.moduleId,
    tombstoneState: b.state,
  }));

  // Agrupar por (moduleId, clientId) para detectar duplicados exactos vs conflictos entre dispositivos
  const byKey = new Map<string, NormalizedHistoricalItem[]>();
  for (const item of guarded.eligible) {
    const k = `${item.moduleId}::${item.clientId}`;
    byKey.set(k, [...(byKey.get(k) ?? []), item]);
  }

  const uniqueReadyToImport: NormalizedHistoricalItem[] = [];
  const conflictsRequiringDecision: HistoricalDryRunConflict[] = [];
  let exactDuplicatesCollapsed = 0;

  for (const group of byKey.values()) {
    const distinctHashes = new Map<string, NormalizedHistoricalItem>();
    for (const item of group) {
      if (distinctHashes.has(item.contentHash)) {
        exactDuplicatesCollapsed += 1;
      } else {
        distinctHashes.set(item.contentHash, item);
      }
    }
    if (distinctHashes.size === 1) {
      uniqueReadyToImport.push([...distinctHashes.values()][0]);
    } else {
      conflictsRequiringDecision.push({
        clientId: group[0].clientId,
        moduleId: group[0].moduleId,
        variants: [...distinctHashes.values()].map((v) => ({
          deviceLabel: v.sourceDevice,
          exportedAt: v.exportedAt,
          contentHash: v.contentHash,
          payload: v.payload,
        })),
      });
    }
  }

  const knownIds = new Set(uniqueReadyToImport.map((item) => item.clientId));
  const dependencyChecks = uniqueReadyToImport.flatMap((item) => {
    const references = [item.payload.projectId, item.payload.project_id, item.payload.linkedProjectId,
      item.payload.sessionId, item.payload.session_id].filter((value): value is string => typeof value === "string" && value.length > 0);
    return [...new Set(references)].map((reference) => ({
      clientId: item.clientId, moduleId: item.moduleId, reference,
      presentInBackup: reference !== item.clientId && knownIds.has(reference),
    }));
  });
  const financialChecks = uniqueReadyToImport.filter((item) => item.moduleId === "finance_accounts").map((item) => ({
    clientId: item.clientId,
    validCopBalance: typeof item.payload.balanceCop === "number" && Number.isFinite(item.payload.balanceCop),
    validAccountType: ["checking", "savings", "cash", "credit"].includes(String(item.payload.type)),
  }));

  return {
    dryRun: true,
    approvalRequired: true,
    rejectedBundles,
    acceptedDevices,
    uniqueReadyToImport,
    exactDuplicatesCollapsed,
    conflictsRequiringDecision,
    blockedByTombstone,
    dependencyChecks,
    financialChecks,
  };
}
