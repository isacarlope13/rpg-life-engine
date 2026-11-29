/**
 * ============================================================================
 * OAKHAVEN — FASE 2: DATA RECOVERY CENTER (MOTOR DETERMINISTA)
 * ============================================================================
 * Herramienta segura para inventariar, exportar (con checksum SHA-256),
 * validar y previsualizar (Dry Run) la reconciliación de datos locales
 * repartidos entre dispositivos (Windows, iPhone, Galaxy Tab).
 *
 * Invariantes absolutas:
 *  1. Lista explícita (allowlist) de claves funcionales; jamás exporta tokens,
 *     sesiones, credenciales ni secretos.
 *  2. JAMÁS borra ni modifica claves locales automáticamente.
 *  3. JAMÁS escribe en producción durante la vista previa / Dry Run.
 *  4. Integridad verificada mediante SHA-256 real (Web Crypto API).
 */

export const RECOVERY_BUNDLE_FORMAT = "oakhaven.local-recovery-bundle" as const;
export const RECOVERY_BUNDLE_SCHEMA_VERSION = 1 as const;
export const RECOVERY_MAX_BUNDLE_BYTES = 10 * 1024 * 1024; // 10 MB límite seguro

export type RecoveryModuleId =
  | "gym"
  | "cinema"
  | "filet_studio"
  | "filet_historical_docs"
  | "filet_guided"
  | "atelier_patterns"
  | "ink_notebooks"
  | "notes_and_journal"
  | "calendar"
  | "world_and_village_prefs"
  | "residents"
  | "skill_resources"
  | "finance_accounts";

export type RecoveryConflictDecision = "keep_local" | "keep_remote" | "skip";

export interface StorageReadLike {
  length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
}

export interface AllowlistRule {
  moduleId: RecoveryModuleId;
  label: string;
  exactKeys?: readonly string[];
  prefixes?: readonly string[];
}

/**
 * Lista explícita (allowlist) de claves de datos funcionales de OakHaven.
 * Cualquier clave fuera de esta lista (sesiones, tokens, auth, cachés efímeros)
 * se ignora completamente.
 */
export const RECOVERY_FUNCTIONAL_ALLOWLIST: readonly AllowlistRule[] = [
  {
    moduleId: "gym",
    label: "Gimnasio (Series y levantamientos)",
    exactKeys: ["oakhaven_gym_sets_v1"],
  },
  {
    moduleId: "cinema",
    label: "Cine y Series",
    prefixes: ["oakhaven_cinema_"],
  },
  {
    moduleId: "filet_studio",
    label: "Filet Crochet Studio (Workspace y Sync)",
    exactKeys: ["oakhaven_crochet_patterns_local_backup_v1"],
    prefixes: [
      "oakhaven_filet_studio_",
      "oakhaven_atelier_filet_studio_v1_",
      "oakhaven_filet_sync_v1_",
      "oakhaven_atelier_row_draft_v1_",
    ],
  },
  {
    moduleId: "filet_historical_docs",
    label: "Filet — Documentos históricos digitalizados",
    prefixes: [
      "oakhaven_filet_historical_docs_",
      "oakhaven_atelier_historical_docs_v1_",
    ],
  },
  {
    moduleId: "filet_guided",
    label: "Filet — Progreso guiado",
    prefixes: [
      "oakhaven_filet_guided_progress_",
      "oakhaven_atelier_filet_guided_v1_",
    ],
  },
  {
    moduleId: "atelier_patterns",
    label: "Atelier — Patrones e imágenes",
    prefixes: ["oakhaven_atelier_patterns_"],
  },
  {
    moduleId: "ink_notebooks",
    label: "OakHaven Ink (Cuadernos S Pen)",
    exactKeys: ["oakhaven_ink_notebook_v1"],
    prefixes: ["oakhaven_ink_notebook_"],
  },
  {
    moduleId: "notes_and_journal",
    label: "Notas personales, Diario, Sesiones y Cubos Rubik",
    exactKeys: [
      "rpg_journal_history",
      "rpg_session_notes_general",
      "rpg_session_intelligence_history",
      "rpg_offline_queue_v1",
    ],
    prefixes: [
      "rpg_session_notes_",
      "rpg_cube_notebook_",
      "oakhaven_notes_",
      "cozy_oakhaven_notes_v2_",
      "rpg_universal_sessions_history_v5_",
      "oakhaven_sync_queue_v1_",
    ],
  },
  {
    moduleId: "calendar",
    label: "Calendario diario (Bloques y ajustes)",
    exactKeys: ["rpg_calendar_day_overrides", "rpg_calendar_completed_blocks"],
  },
  {
    moduleId: "world_and_village_prefs",
    label: "Preferencias de Mi Mundo, Aldea y Bento",
    exactKeys: [
      "oakhaven_custom_building_positions_v1",
      "oakhaven_bento_layout",
      "oakhaven_disabled_ai_skills_v1",
      "oakhaven_village_camera_v4",
      "oakhaven_weather_pref",
      "oakhaven_ambient_motion_v5",
      "oakhaven_sound_muted_pref",
      "cozy_soundscape_preset",
      "cozy_soundscape_vol",
    ],
    prefixes: [
      "oakhaven_world_config_",
      "oakhaven_village_progression_",
      "rpg_village_progression_",
    ],
  },
  {
    moduleId: "residents",
    label: "Residentes Cozy (Diario y ajustes)",
    prefixes: [
      "oakhaven_resident_settings_",
      "oakhaven_resident_journal_",
      "rpg_resident_settings_",
      "rpg_resident_journal_",
    ],
  },
  {
    moduleId: "skill_resources",
    label: "Biblioteca privada y recursos locales de habilidades",
    prefixes: [
      "oakhaven_skill_resources_",
      "oakhaven_building_library_",
      "oakhaven_private_library_v2_",
      "rpg_skill_resources_v4_",
    ],
  },
  {
    moduleId: "finance_accounts",
    label: "Cuentas financieras funcionales (sin credenciales)",
    exactKeys: ["oakhaven_bank_accounts_v1"],
  },
];

const FORBIDDEN_SECRET_PATTERNS = [
  /token/i,
  /secret/i,
  /password/i,
  /cookie/i,
  /service_role/i,
  /supabase\.auth/i,
  /sb-.*-auth/i,
  /authorization/i,
  /api[_-]?key/i,
  /credential/i,
  /refresh_token/i,
  /access_token/i,
];

export function isForbiddenSecretKey(key: string): boolean {
  return FORBIDDEN_SECRET_PATTERNS.some((rx) => rx.test(key));
}

/** Elimina recursivamente campos sensibles anidados (p. ej. en colas offline) y filtra ownerId ajeno. */
export function sanitizeExportPayload(value: unknown, expectedOwnerId?: string, depth = 0): unknown {
  if (depth > 12 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value
      .filter((item) => {
        if (!expectedOwnerId || !item || typeof item !== "object") return true;
        const owner = (item as Record<string, unknown>).ownerId;
        return typeof owner !== "string" || owner === expectedOwnerId;
      })
      .map((item) => sanitizeExportPayload(item, expectedOwnerId, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isForbiddenSecretKey(k)) continue;
      out[k] = sanitizeExportPayload(v, expectedOwnerId, depth + 1);
    }
    return out;
  }
  return value;
}

export function matchAllowlistRule(key: string): AllowlistRule | null {
  if (!key || isForbiddenSecretKey(key)) return null;
  for (const rule of RECOVERY_FUNCTIONAL_ALLOWLIST) {
    if (rule.exactKeys?.includes(key)) return rule;
    if (rule.prefixes?.some((p) => key.startsWith(p))) return rule;
  }
  return null;
}

function estimateRecordCount(parsed: unknown): number {
  if (Array.isArray(parsed)) return parsed.length;
  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.entries)) return obj.entries.length;
    if (Array.isArray(obj.patterns)) return obj.patterns.length;
    if (Array.isArray(obj.pages)) return obj.pages.length;
    if (Array.isArray(obj.notes)) return obj.notes.length;
    if (Array.isArray(obj.sets)) return obj.sets.length;
    return Object.keys(obj).length || 1;
  }
  if (typeof parsed === "string" && parsed.trim().length > 0) return 1;
  return 0;
}

function containsForbiddenSecretField(value: unknown, depth = 0): boolean {
  if (depth > 6 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsForbiddenSecretField(item, depth + 1));
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (isForbiddenSecretKey(k)) return true;
    if (containsForbiddenSecretField(v, depth + 1)) return true;
  }
  return false;
}

export interface RecoveryInventoryModuleSummary {
  moduleId: RecoveryModuleId;
  label: string;
  keyCount: number;
  recordCount: number;
  bytes: number;
  keys: string[];
}

export interface RecoveryLocalInventory {
  scannedAt: string;
  totalAllowedKeys: number;
  totalExcludedKeys: number;
  totalRecords: number;
  totalBytes: number;
  modules: RecoveryInventoryModuleSummary[];
}

export function inventoryLocalRecoveryData(
  storage: StorageReadLike,
  nowIso: string = new Date().toISOString()
): RecoveryLocalInventory {
  const byModule = new Map<RecoveryModuleId, RecoveryInventoryModuleSummary>();
  for (const rule of RECOVERY_FUNCTIONAL_ALLOWLIST) {
    byModule.set(rule.moduleId, {
      moduleId: rule.moduleId,
      label: rule.label,
      keyCount: 0,
      recordCount: 0,
      bytes: 0,
      keys: [],
    });
  }

  let totalAllowedKeys = 0;
  let totalExcludedKeys = 0;
  let totalRecords = 0;
  let totalBytes = 0;

  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key) continue;
    const rule = matchAllowlistRule(key);
    if (!rule) {
      totalExcludedKeys += 1;
      continue;
    }
    const raw = storage.getItem(key);
    if (raw === null) continue;
    const bytes = new TextEncoder().encode(raw).byteLength;
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Texto plano permitido (ej. notas de sesión)
    }
    if (key === "rpg_offline_queue_v1" || key.startsWith("oakhaven_sync_queue_v1_")) {
      parsed = sanitizeExportPayload(parsed);
    }
    if (containsForbiddenSecretField(parsed)) {
      totalExcludedKeys += 1;
      continue;
    }
    const count = estimateRecordCount(parsed);
    const mod = byModule.get(rule.moduleId)!;
    mod.keyCount += 1;
    mod.recordCount += count;
    mod.bytes += bytes;
    mod.keys.push(key);

    totalAllowedKeys += 1;
    totalRecords += count;
    totalBytes += bytes;
  }

  return {
    scannedAt: nowIso,
    totalAllowedKeys,
    totalExcludedKeys,
    totalRecords,
    totalBytes,
    modules: Array.from(byModule.values()),
  };
}

export interface RecoveryBundleEntry {
  moduleId: RecoveryModuleId;
  storageKey: string;
  recordCount: number;
  bytes: number;
  contentHash: string;
  payload: unknown;
}

export interface OakHavenLocalRecoveryBundle {
  format: typeof RECOVERY_BUNDLE_FORMAT;
  schemaVersion: typeof RECOVERY_BUNDLE_SCHEMA_VERSION;
  sensitivePersonalData: true;
  deviceId: string;
  deviceLabel: string;
  platform: "windows" | "ios" | "android" | "other";
  exportedAt: string;
  totalModulesWithData: number;
  totalRecords: number;
  totalBytes: number;
  entries: RecoveryBundleEntry[];
  checksumSha256: string;
}

export async function computeSha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function canonicalizeBundleForChecksum(
  bundle: Omit<OakHavenLocalRecoveryBundle, "checksumSha256">
): string {
  return JSON.stringify({
    format: bundle.format,
    schemaVersion: bundle.schemaVersion,
    sensitivePersonalData: bundle.sensitivePersonalData,
    deviceId: bundle.deviceId,
    deviceLabel: bundle.deviceLabel,
    platform: bundle.platform,
    exportedAt: bundle.exportedAt,
    totalModulesWithData: bundle.totalModulesWithData,
    totalRecords: bundle.totalRecords,
    totalBytes: bundle.totalBytes,
    entries: bundle.entries,
  });
}

export async function exportLocalRecoveryBundle(params: {
  storage: StorageReadLike;
  deviceId: string;
  deviceLabel?: string;
  platform?: "windows" | "ios" | "android" | "other";
  expectedOwnerId?: string;
  nowIso?: string;
}): Promise<OakHavenLocalRecoveryBundle> {
  const entries: RecoveryBundleEntry[] = [];
  const modulesSet = new Set<RecoveryModuleId>();
  let totalRecords = 0;
  let totalBytes = 0;

  const keys: string[] = [];
  for (let i = 0; i < params.storage.length; i++) {
    const k = params.storage.key(i);
    if (k) keys.push(k);
  }
  keys.sort();

  for (const key of keys) {
    const rule = matchAllowlistRule(key);
    if (!rule) continue;
    const raw = params.storage.getItem(key);
    if (raw === null) continue;
    let payload: unknown = raw;
    try {
      payload = JSON.parse(raw);
    } catch {
      // Texto plano permitido
    }
    const isOfflineQueueKey = key === "rpg_offline_queue_v1" || key.startsWith("oakhaven_sync_queue_v1_");
    if (isOfflineQueueKey) {
      if (params.expectedOwnerId && key.startsWith("oakhaven_sync_queue_v1_") && !key.endsWith(`_${encodeURIComponent(params.expectedOwnerId)}`)) {
        continue;
      }
      payload = sanitizeExportPayload(payload, params.expectedOwnerId);
    }
    if (containsForbiddenSecretField(payload)) continue;
    const bytes = new TextEncoder().encode(raw).byteLength;
    const recordCount = estimateRecordCount(payload);
    const contentHash = await computeSha256Hex(`${key}:${JSON.stringify(payload)}`);
    entries.push({
      moduleId: rule.moduleId,
      storageKey: key,
      recordCount,
      bytes,
      contentHash,
      payload,
    });
    modulesSet.add(rule.moduleId);
    totalRecords += recordCount;
    totalBytes += bytes;
  }

  const unsigned: Omit<OakHavenLocalRecoveryBundle, "checksumSha256"> = {
    format: RECOVERY_BUNDLE_FORMAT,
    schemaVersion: RECOVERY_BUNDLE_SCHEMA_VERSION,
    sensitivePersonalData: true,
    deviceId: params.deviceId.trim() || "unknown-device",
    deviceLabel: (params.deviceLabel || "Dispositivo OakHaven").trim().slice(0, 80),
    platform: params.platform ?? "other",
    exportedAt: params.nowIso || new Date().toISOString(),
    totalModulesWithData: modulesSet.size,
    totalRecords,
    totalBytes,
    entries,
  };

  const checksumSha256 = await computeSha256Hex(canonicalizeBundleForChecksum(unsigned));
  return { ...unsigned, checksumSha256 };
}

export interface RecoveryBundleValidationResult {
  valid: boolean;
  checksumVerified: boolean;
  bundle?: OakHavenLocalRecoveryBundle;
  errors: string[];
}

export async function validateAndVerifyRecoveryBundle(
  rawJson: string
): Promise<RecoveryBundleValidationResult> {
  const errors: string[] = [];
  const rawBytes = new TextEncoder().encode(rawJson).byteLength;
  if (rawBytes > RECOVERY_MAX_BUNDLE_BYTES) {
    return {
      valid: false,
      checksumVerified: false,
      errors: ["El respaldo excede el límite seguro de 10 MB."],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      valid: false,
      checksumVerified: false,
      errors: ["El archivo no contiene JSON válido."],
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { valid: false, checksumVerified: false, errors: ["Estructura raíz inválida."] };
  }

  const b = parsed as Partial<OakHavenLocalRecoveryBundle>;
  if (b.format !== RECOVERY_BUNDLE_FORMAT) {
    errors.push(`Formato incompatible: ${String(b.format)}.`);
  }
  if (b.schemaVersion !== RECOVERY_BUNDLE_SCHEMA_VERSION) {
    errors.push(`Versión de esquema incompatible: ${String(b.schemaVersion)}.`);
  }
  if (!b.deviceId || typeof b.deviceId !== "string") {
    errors.push("Falta `deviceId` del dispositivo de origen.");
  }
  if (!b.exportedAt || typeof b.exportedAt !== "string") {
    errors.push("Falta fecha de exportación (`exportedAt`).");
  }
  if (!Array.isArray(b.entries)) {
    errors.push("Falta la lista `entries`.");
  } else {
    for (const entry of b.entries) {
      if (!entry || typeof entry !== "object") {
        errors.push("Entrada corrupta en `entries`.");
        continue;
      }
      if (!matchAllowlistRule(entry.storageKey)) {
        errors.push(`Clave no autorizada en allowlist o prohibida: ${String(entry.storageKey)}`);
      }
      if (containsForbiddenSecretField(entry.payload)) {
        errors.push(`Se detectó un campo sensible/secreto prohibido en ${entry.storageKey}.`);
      }
    }
  }
  if (typeof b.checksumSha256 !== "string" || !/^[a-f0-9]{64}$/.test(b.checksumSha256)) {
    errors.push("Checksum SHA-256 ausente o mal formado.");
  }

  if (errors.length > 0) {
    return { valid: false, checksumVerified: false, errors };
  }

  const full = b as OakHavenLocalRecoveryBundle;
  const { checksumSha256, ...unsigned } = full;
  const expectedChecksum = await computeSha256Hex(canonicalizeBundleForChecksum(unsigned));
  const checksumVerified = expectedChecksum === checksumSha256;
  if (!checksumVerified) {
    return {
      valid: false,
      checksumVerified: false,
      errors: ["Fallo de integridad: el checksum SHA-256 no coincide (archivo alterado o corrupto)."],
    };
  }

  return { valid: true, checksumVerified: true, bundle: full, errors: [] };
}

export interface RemoteComparisonIndexEntry {
  storageKey: string;
  contentHash: string;
  recordCount: number;
  updatedAt?: string;
}

export interface ReconciliationItemPreview {
  moduleId: RecoveryModuleId;
  storageKey: string;
  status: "new" | "duplicate" | "conflict";
  localRecordCount: number;
  remoteRecordCount: number;
  decision: RecoveryConflictDecision;
  reason: string;
}

export interface RecoveryReconciliationReport {
  dryRun: true;
  generatedAt: string;
  sourceDeviceId: string;
  sourceDeviceLabel: string;
  sourceExportedAt: string;
  checksumSha256: string;
  summary: {
    totalEntries: number;
    newCount: number;
    duplicateCount: number;
    conflictCount: number;
    resolvedKeepLocal: number;
    resolvedKeepRemote: number;
    resolvedSkip: number;
  };
  items: ReconciliationItemPreview[];
}

export function previewRecoveryReconciliation(params: {
  bundle: OakHavenLocalRecoveryBundle;
  remoteIndex: readonly RemoteComparisonIndexEntry[];
  resolutions?: Record<string, RecoveryConflictDecision>;
  nowIso?: string;
}): RecoveryReconciliationReport {
  const remoteByKey = new Map(params.remoteIndex.map((r) => [r.storageKey, r]));
  const items: ReconciliationItemPreview[] = [];
  let newCount = 0;
  let duplicateCount = 0;
  let conflictCount = 0;
  let resolvedKeepLocal = 0;
  let resolvedKeepRemote = 0;
  let resolvedSkip = 0;

  for (const entry of params.bundle.entries) {
    const remote = remoteByKey.get(entry.storageKey);
    let status: "new" | "duplicate" | "conflict";
    let defaultDecision: RecoveryConflictDecision;
    let reason: string;

    if (!remote) {
      status = "new";
      newCount += 1;
      defaultDecision = "keep_local";
      reason = "Sin registro remoto equivalente; candidato nuevo para migración.";
    } else if (remote.contentHash === entry.contentHash) {
      status = "duplicate";
      duplicateCount += 1;
      defaultDecision = "skip";
      reason = "Idéntico al registro remoto (mismo hash); se omite para evitar duplicados.";
    } else {
      status = "conflict";
      conflictCount += 1;
      defaultDecision = "skip";
      reason = "Contenido diferente entre respaldo local y registro remoto; requiere decisión manual.";
    }

    const decision = params.resolutions?.[entry.storageKey] ?? defaultDecision;
    if (decision === "keep_local") resolvedKeepLocal += 1;
    else if (decision === "keep_remote") resolvedKeepRemote += 1;
    else resolvedSkip += 1;

    items.push({
      moduleId: entry.moduleId,
      storageKey: entry.storageKey,
      status,
      localRecordCount: entry.recordCount,
      remoteRecordCount: remote?.recordCount ?? 0,
      decision,
      reason,
    });
  }

  return {
    dryRun: true,
    generatedAt: params.nowIso || new Date().toISOString(),
    sourceDeviceId: params.bundle.deviceId,
    sourceDeviceLabel: params.bundle.deviceLabel,
    sourceExportedAt: params.bundle.exportedAt,
    checksumSha256: params.bundle.checksumSha256,
    summary: {
      totalEntries: items.length,
      newCount,
      duplicateCount,
      conflictCount,
      resolvedKeepLocal,
      resolvedKeepRemote,
      resolvedSkip,
    },
    items,
  };
}
