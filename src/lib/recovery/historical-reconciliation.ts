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

export type ReconciliationDisposition =
  | "IMPORT_NEW"
  | "KEEP_EXISTING"
  | "CONFLICT"
  | "REJECTED_TOMBSTONE";

export interface ExistingRemoteRecordInput {
  clientId: string;
  moduleId: string;
  contentHash?: string;
  payload?: Record<string, unknown>;
}

export interface ModuleReconciliationItem {
  key: string;
  clientId: string;
  moduleId: string;
  label: string;
  sourceDevices: string[];
  disposition: ReconciliationDisposition;
  reason: string;
  selectable: boolean;
  payload?: Record<string, unknown>;
}

export interface ModuleReconciliationSummary {
  moduleId: string;
  totalEvaluated: number;
  importNewCount: number;
  keepExistingCount: number;
  conflictCount: number;
  rejectedCount: number;
  items: ModuleReconciliationItem[];
}

export interface SelectiveRecoveryPlan {
  dryRun: true;
  approvalRequired: true;
  toImport: ModuleReconciliationItem[];
  toKeep: ModuleReconciliationItem[];
  toReject: ModuleReconciliationItem[];
}

export interface HistoricalReconciliationDryRunReport {
  dryRun: true;
  approvalRequired: true;
  rejectedBundles: Array<{ deviceLabel: string; reason: string }>;
  acceptedDevices: string[];
  uniqueReadyToImport: NormalizedHistoricalItem[];
  alreadyInRemote: NormalizedHistoricalItem[];
  gymMissingFromRemote: NormalizedHistoricalItem[];
  exactDuplicatesCollapsed: number;
  conflictsRequiringDecision: HistoricalDryRunConflict[];
  dependencyChecks: Array<{ clientId: string; moduleId: string; reference: string; presentInBackup: boolean }>;
  financialChecks: Array<{ clientId: string; validCopBalance: boolean; validAccountType: boolean }>;
  blockedByTombstone: Array<{ clientId: string; moduleId: string; tombstoneState: "DELETED" | "PURGED" }>;
  moduleSummaries: ModuleReconciliationSummary[];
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

function itemDisplayLabel(item: { clientId: string; payload?: Record<string, unknown> }): string {
  const p = item.payload ?? {};
  for (const key of ["exerciseName", "exercise_name", "title", "name", "label"]) {
    const val = p[key];
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
  }
  return item.clientId;
}

export function previewHistoricalBackupReconciliation(params: {
  bundles: HistoricalBackupBundleInput[];
  existingTombstones: Array<Pick<LifecycleRecord, "clientId" | "state" | "deletedAt" | "purgedAt"> & { moduleId?: string }>;
  existingRemoteRecords?: ExistingRemoteRecordInput[];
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

  // Índice de registros ya existentes en Supabase (para detectar faltantes vs ya sincronizados vs conflicto remoto)
  const remoteByKey = new Map<string, ExistingRemoteRecordInput & { resolvedHash?: string }>();
  for (const r of params.existingRemoteRecords ?? []) {
    const resolvedHash = r.contentHash ?? (r.payload ? computePayloadHash(r.payload) : undefined);
    remoteByKey.set(`${r.moduleId}::${r.clientId}`, { ...r, resolvedHash });
  }

  // Agrupar por (moduleId, clientId) para detectar duplicados exactos vs conflictos entre dispositivos
  const byKey = new Map<string, NormalizedHistoricalItem[]>();
  for (const item of guarded.eligible) {
    const k = `${item.moduleId}::${item.clientId}`;
    byKey.set(k, [...(byKey.get(k) ?? []), item]);
  }

  const uniqueReadyToImport: NormalizedHistoricalItem[] = [];
  const alreadyInRemote: NormalizedHistoricalItem[] = [];
  const conflictsRequiringDecision: HistoricalDryRunConflict[] = [];
  const moduleItemsMap = new Map<string, ModuleReconciliationItem[]>();
  let exactDuplicatesCollapsed = 0;

  const pushModuleItem = (entry: ModuleReconciliationItem) => {
    moduleItemsMap.set(entry.moduleId, [...(moduleItemsMap.get(entry.moduleId) ?? []), entry]);
  };

  for (const [k, group] of byKey.entries()) {
    const distinctHashes = new Map<string, NormalizedHistoricalItem>();
    const sourceDevices = [...new Set(group.map((g) => g.sourceDevice))];
    for (const item of group) {
      if (distinctHashes.has(item.contentHash)) {
        exactDuplicatesCollapsed += 1;
      } else {
        distinctHashes.set(item.contentHash, item);
      }
    }
    const remote = remoteByKey.get(k);
    if (distinctHashes.size === 1) {
      const winner = [...distinctHashes.values()][0];
      if (remote) {
        if (!remote.resolvedHash || remote.resolvedHash === winner.contentHash) {
          alreadyInRemote.push(winner);
          pushModuleItem({
            key: k,
            clientId: winner.clientId,
            moduleId: winner.moduleId,
            label: itemDisplayLabel(winner),
            sourceDevices,
            disposition: "KEEP_EXISTING",
            reason: "Ya existe en Supabase con el mismo contenido; se conserva sin duplicar.",
            selectable: false,
            payload: winner.payload,
          });
        } else {
          conflictsRequiringDecision.push({
            clientId: winner.clientId,
            moduleId: winner.moduleId,
            variants: [
              {
                deviceLabel: "Supabase (nube actual)",
                exportedAt: "remote",
                contentHash: remote.resolvedHash,
                payload: remote.payload ?? {},
              },
              {
                deviceLabel: winner.sourceDevice,
                exportedAt: winner.exportedAt,
                contentHash: winner.contentHash,
                payload: winner.payload,
              },
            ],
          });
          pushModuleItem({
            key: k,
            clientId: winner.clientId,
            moduleId: winner.moduleId,
            label: itemDisplayLabel(winner),
            sourceDevices: [...sourceDevices, "Supabase (nube actual)"],
            disposition: "CONFLICT",
            reason: "Difiere del registro actualmente almacenado en Supabase; requiere revisión manual.",
            selectable: false,
            payload: winner.payload,
          });
        }
      } else {
        uniqueReadyToImport.push(winner);
        pushModuleItem({
          key: k,
          clientId: winner.clientId,
          moduleId: winner.moduleId,
          label: itemDisplayLabel(winner),
          sourceDevices,
          disposition: "IMPORT_NEW",
          reason: winner.moduleId === "gym"
            ? "Registro local de Gimnasio ausente en Supabase; listo para importar si lo seleccionas."
            : "Registro ausente en la nube; disponible para selección individual.",
          selectable: true,
          payload: winner.payload,
        });
      }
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
      pushModuleItem({
        key: k,
        clientId: group[0].clientId,
        moduleId: group[0].moduleId,
        label: itemDisplayLabel(group[0]),
        sourceDevices,
        disposition: "CONFLICT",
        reason: "Dos o más dispositivos tienen versiones distintas del mismo ID; requiere decisión manual.",
        selectable: false,
        payload: group[0].payload,
      });
    }
  }

  for (const blocked of blockedByTombstone) {
    pushModuleItem({
      key: `${blocked.moduleId}::${blocked.clientId}`,
      clientId: blocked.clientId,
      moduleId: blocked.moduleId,
      label: blocked.clientId,
      sourceDevices: [],
      disposition: "REJECTED_TOMBSTONE",
      reason: `Bloqueado por baja previa (${blocked.tombstoneState}); no se resucita automáticamente.`,
      selectable: false,
    });
  }

  const gymMissingFromRemote = uniqueReadyToImport.filter((item) => item.moduleId === "gym");

  const moduleSummaries: ModuleReconciliationSummary[] = [...moduleItemsMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([moduleId, items]) => ({
      moduleId,
      totalEvaluated: items.length,
      importNewCount: items.filter((i) => i.disposition === "IMPORT_NEW").length,
      keepExistingCount: items.filter((i) => i.disposition === "KEEP_EXISTING").length,
      conflictCount: items.filter((i) => i.disposition === "CONFLICT").length,
      rejectedCount: items.filter((i) => i.disposition === "REJECTED_TOMBSTONE").length,
      items,
    }));

  const knownIds = new Set([
    ...uniqueReadyToImport.map((item) => item.clientId),
    ...alreadyInRemote.map((item) => item.clientId),
  ]);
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
    alreadyInRemote,
    gymMissingFromRemote,
    exactDuplicatesCollapsed,
    conflictsRequiringDecision,
    blockedByTombstone,
    dependencyChecks,
    financialChecks,
    moduleSummaries,
  };
}

/** Construye el plan selectivo (Dry-Run) distinguiendo exactamente qué se importará, conservará o rechazará. */
export function buildSelectiveRecoveryPlan(
  report: HistoricalReconciliationDryRunReport,
  selectedKeys: Iterable<string>
): SelectiveRecoveryPlan {
  const selected = new Set(selectedKeys);
  const toImport: ModuleReconciliationItem[] = [];
  const toKeep: ModuleReconciliationItem[] = [];
  const toReject: ModuleReconciliationItem[] = [];

  for (const mod of report.moduleSummaries) {
    for (const item of mod.items) {
      if (item.disposition === "IMPORT_NEW") {
        if (selected.has(item.key)) toImport.push(item);
        else toKeep.push({ ...item, reason: "Omitido por el propietario en la selección manual." });
      } else if (item.disposition === "KEEP_EXISTING") {
        toKeep.push(item);
      } else {
        toReject.push(item);
      }
    }
  }

  return {
    dryRun: true,
    approvalRequired: true,
    toImport,
    toKeep,
    toReject,
  };
}

export interface RecoveryImportReceipt {
  receiptId: string;
  executedAt: string;
  ownerId: string;
  imported: string[];
  replayed: string[];
  failed: Array<{ key: string; reason: string }>;
  partialFailure: boolean;
}

/**
 * Ejecuta una importación histórica selectiva e idempotente con recibo trazable y recuperación
 * ante fallos parciales. Exige aprobación explícita (`explicitOwnerApproval === true`) y
 * rechaza registros sin titularidad verificada.
 */
export async function executeSelectiveRecoveryImport(params: {
  ownerId: string;
  plan: SelectiveRecoveryPlan;
  explicitOwnerApproval: boolean;
  ownershipVerified: boolean;
  applyItem: (item: ModuleReconciliationItem) => Promise<{ status: "imported" | "replayed" | "failed"; reason?: string }>;
  nowIso?: () => string;
}): Promise<RecoveryImportReceipt> {
  if (!params.explicitOwnerApproval) {
    throw new Error("Aprobación explícita del propietario requerida antes de importar.");
  }
  if (!params.ownershipVerified) {
    throw new Error("No se pueden importar automáticamente registros sin titularidad verificada.");
  }
  const imported: string[] = [];
  const replayed: string[] = [];
  const failed: Array<{ key: string; reason: string }> = [];

  for (const item of params.plan.toImport) {
    try {
      const outcome = await params.applyItem(item);
      if (outcome.status === "imported") imported.push(item.key);
      else if (outcome.status === "replayed") replayed.push(item.key);
      else failed.push({ key: item.key, reason: outcome.reason ?? "Error no especificado." });
    } catch (err) {
      failed.push({ key: item.key, reason: err instanceof Error ? err.message : "Fallo de red." });
    }
  }

  return {
    receiptId: `rec-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    executedAt: (params.nowIso ?? (() => new Date().toISOString()))(),
    ownerId: params.ownerId,
    imported,
    replayed,
    failed,
    partialFailure: failed.length > 0,
  };
}
