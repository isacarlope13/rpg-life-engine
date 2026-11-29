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
  existingTombstones: Pick<LifecycleRecord, "clientId" | "state" | "deletedAt" | "purgedAt">[];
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
  const guarded = guardBackupImportAgainstTombstones(allItems, params.existingTombstones);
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

  return {
    dryRun: true,
    approvalRequired: true,
    rejectedBundles,
    acceptedDevices,
    uniqueReadyToImport,
    exactDuplicatesCollapsed,
    conflictsRequiringDecision,
    blockedByTombstone,
  };
}
