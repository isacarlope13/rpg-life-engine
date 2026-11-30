"use client";

import { useMemo, useState } from "react";
import { CozyButton } from "@/components/cozy/ui";
import { RecoveryExportReadOnlyPanel } from "@/components/cozy/recovery-export-readonly-panel";
import {
  buildSelectiveRecoveryPlan,
  executeSelectiveRecoveryImport,
  previewHistoricalBackupReconciliation,
  readHistoricalBackupForReview,
  type ExistingRemoteRecordInput,
  type HistoricalBackupBundleInput,
  type RecoveryImportReceipt,
} from "@/lib/recovery/historical-reconciliation";
import { computePayloadHash } from "@/lib/sync/universal-sync-engine";

type Tombstone = Parameters<typeof previewHistoricalBackupReconciliation>[0]["existingTombstones"][number];

const DISPOSITION_BADGE: Record<string, { label: string; className: string }> = {
  IMPORT_NEW: { label: "Importar (nuevo)", className: "bg-[#E8F5E9] text-[#1B5E20] border-[#2E7D32]" },
  KEEP_EXISTING: { label: "Conservar (en nube)", className: "bg-[#EFEBE9] text-[#4E342E] border-[#8D6E63]" },
  CONFLICT: { label: "Conflicto", className: "bg-[#FFF8E1] text-[#E65100] border-[#F57C00]" },
  REJECTED_TOMBSTONE: { label: "Rechazado (baja)", className: "bg-[#FFEBEE] text-[#B71C1C] border-[#C62828]" },
};

async function fetchAllPaginatedGym(view?: "trash") {
  const records: Array<{ clientId: string; ownerId?: string; deletedAt?: string | null; payload?: Record<string, unknown> }> = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams({ domain: "gym_sets" });
    if (view) params.set("view", view);
    if (cursor) params.set("cursor", cursor);
    const response = await fetch("/api/sync?" + params, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok || data.synced !== true || !Array.isArray(data.records)) {
      throw new Error(view === "trash" ? "Papelera no disponible." : "Registros remotos de Gimnasio no disponibles.");
    }
    records.push(...data.records);
    cursor = data.nextCursor ?? null;
    if (cursor && seen.has(cursor)) throw new Error("Cursor remoto repetido.");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return records;
}

export function DataRecoveryCenterPanel({ ownerId }: { ownerId?: string }) {
  const [bundles, setBundles] = useState<HistoricalBackupBundleInput[]>([]);
  const [passphrase, setPassphrase] = useState("");
  const [unverified, setUnverified] = useState<string[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [tombstones, setTombstones] = useState<Tombstone[]>([]);
  const [remoteRecords, setRemoteRecords] = useState<ExistingRemoteRecordInput[]>([]);
  const [gymChecked, setGymChecked] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [approvedPlanHash, setApprovedPlanHash] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importReceipt, setImportReceipt] = useState<RecoveryImportReceipt | null>(null);

  const report = useMemo(() => {
    if (!bundles.length) return null;
    return previewHistoricalBackupReconciliation({
      bundles,
      existingTombstones: tombstones,
      existingRemoteRecords: remoteRecords,
    });
  }, [bundles, tombstones, remoteRecords]);

  const selectivePlan = useMemo(() => {
    if (!report) return null;
    return buildSelectiveRecoveryPlan(report, selectedKeys);
  }, [report, selectedKeys]);

  const currentPlanHash = useMemo(() => {
    if (!selectivePlan || !ownerId) return null;
    return computePayloadHash({
      ownerId,
      keys: selectivePlan.toImport.map((i) => i.key).sort(),
      remoteCount: remoteRecords.length,
      tombstoneCount: tombstones.length,
    });
  }, [selectivePlan, ownerId, remoteRecords.length, tombstones.length]);

  const isApprovalValid = Boolean(
    currentPlanHash && approvedPlanHash === currentPlanHash && unverified.length === 0
  );

  async function executeApprovedImport() {
    if (!selectivePlan || !ownerId || !isApprovalValid) return;
    setImportBusy(true);
    setImportError(null);
    try {
      // Re-verificar nube antes de importar: si cambiaron registros remotos, exigir nueva revisión
      const [freshActive, freshTrash] = await Promise.all([
        fetchAllPaginatedGym(),
        fetchAllPaginatedGym("trash"),
      ]);
      const freshRemoteCount = freshActive.filter((r) => r.ownerId === ownerId).length;
      const freshTrashCount = freshTrash.filter((r) => r.ownerId === ownerId && r.deletedAt).length;
      if (gymChecked && (freshRemoteCount !== remoteRecords.length || freshTrashCount !== tombstones.length)) {
        setApprovedPlanHash(null);
        setImportError("Los datos remotos cambiaron después de aprobar el plan. Vuelve a revisar y aprobar los registros afectados.");
        return;
      }

      const DOMAIN_MAP: Record<string, string> = {
        gym: "gym_sets",
        work_projects: "work_projects",
        work_tasks: "work_tasks",
        reading_books: "reading_books",
        journal_notes: "journal_notes",
        calendar_events: "calendar_events",
        habit_definitions: "habit_definitions",
        habit_completions: "habit_completions",
        cinema_entries: "cinema_entries",
        wishlist_items: "wishlist_items",
        ink_notebooks: "ink_notebooks",
        ink_pages: "ink_pages",
        rubik_solves: "rubik_solves",
        learning_resources: "learning_resources",
      };

      const receipt = await executeSelectiveRecoveryImport({
        ownerId,
        plan: selectivePlan,
        explicitOwnerApproval: true,
        ownershipVerified: unverified.length === 0,
        applyItem: async (item) => {
          const domain = DOMAIN_MAP[item.moduleId];
          if (!domain) return { status: "failed", reason: `Módulo "${item.moduleId}" aún no soporta importación remota.` };
          const res = await fetch("/api/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              domain,
              records: [{
                clientId: item.clientId,
                domain,
                version: 1,
                updatedAt: new Date().toISOString(),
                payload: item.payload ?? {},
              }],
            }),
          });
          const data = await res.json().catch(() => null);
          if (!res.ok || !data?.success) return { status: "failed", reason: data?.error || `HTTP ${res.status}` };
          if (Array.isArray(data.replayedClientIds) && data.replayedClientIds.includes(item.clientId)) return { status: "replayed" };
          if (Array.isArray(data.appliedClientIds) && data.appliedClientIds.includes(item.clientId)) return { status: "imported" };
          return { status: "failed", reason: JSON.stringify(data.conflicts ?? data.notice ?? "Sin confirmación") };
        },
      });
      setImportReceipt(receipt);
      setApprovedPlanHash(null);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "Error ejecutando importación.");
    } finally {
      setImportBusy(false);
    }
  }

  async function review(files: File[]) {
    setBusy(true);
    setPassphrase("");
    setBundles([]);
    setErrors([]);
    setUnverified([]);
    setGymChecked(false);
    setTombstones([]);
    setRemoteRecords([]);
    setSelectedKeys([]);
    try {
      const accepted: HistoricalBackupBundleInput[] = [];
      const blocked: string[] = [];
      const unknown: string[] = [];
      for (const file of files) {
        try {
          const result = await readHistoricalBackupForReview(await file.text(), passphrase, ownerId);
          accepted.push(result.bundle);
          if (result.ownership === "unverified") unknown.push(file.name);
        } catch (error) {
          blocked.push(file.name + " - " + (error instanceof Error ? error.message : "Archivo no legible."));
        }
      }
      let fetchedTombstones: Tombstone[] = [];
      let fetchedRemote: ExistingRemoteRecordInput[] = [];
      if (accepted.length && ownerId) {
        try {
          const [activeGym, trashGym] = await Promise.all([
            fetchAllPaginatedGym(),
            fetchAllPaginatedGym("trash"),
          ]);
          fetchedRemote = activeGym
            .filter((r) => r.ownerId === ownerId)
            .map((r) => ({ clientId: r.clientId, moduleId: "gym", payload: r.payload }));
          fetchedTombstones = trashGym
            .filter((r) => r.ownerId === ownerId && r.deletedAt)
            .map((r) => ({ clientId: r.clientId, state: "DELETED" as const, deletedAt: r.deletedAt!, purgedAt: null, moduleId: "gym" }));
          setGymChecked(true);
          setRemoteRecords(fetchedRemote);
          setTombstones(fetchedTombstones);
        } catch {
          // A failed remote read leaves the review explicitly incomplete.
        }
      }
      setBundles(accepted);
      setErrors(blocked);
      setUnverified(unknown);
      if (accepted.length) {
        const preview = previewHistoricalBackupReconciliation({
          bundles: accepted,
          existingTombstones: fetchedTombstones,
          existingRemoteRecords: fetchedRemote,
        });
        setSelectedKeys(
          preview.moduleSummaries.flatMap((m) => m.items.filter((i) => i.selectable).map((i) => i.key))
        );
      }
    } finally {
      setBusy(false);
    }
  }

  function toggleItem(key: string) {
    setSelectedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  function toggleModule(moduleId: string, selectAll: boolean) {
    if (!report) return;
    const mod = report.moduleSummaries.find((m) => m.moduleId === moduleId);
    if (!mod) return;
    const keys = mod.items.filter((i) => i.selectable).map((i) => i.key);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (selectAll) next.add(k);
        else next.delete(k);
      }
      return [...next];
    });
  }

  function downloadReport() {
    if (!report || !selectivePlan) return;
    const content = {
      ...report,
      selectivePlan,
      unverifiedOwnership: unverified,
      validationErrors: errors,
      gymRemoteCompared: gymChecked,
      requiresExternalDependencyAndFinancialReview: true,
    };
    const blob = new Blob([JSON.stringify(content, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "oakhaven-revision-historica.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  return (
    <div className="space-y-4">
      <RecoveryExportReadOnlyPanel />
      <section className="space-y-3 rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-4 text-xs">
        <h5 className="text-sm font-black">Reconciliacion historica de respaldos (Dry-Run)</h5>
        <p>
          Selecciona los respaldos cifrados o planos de Windows, iPhone y Galaxy Tab. Esta vista solo lee, compara contra
          Supabase y prepara tu seleccion individual sin importar automaticamente.
        </p>
        <label className="block">
          Frase secreta para respaldos cifrados
          <input
            className="mt-1 block w-full rounded border bg-white p-2"
            type="password"
            value={passphrase}
            autoComplete="off"
            onChange={(e) => setPassphrase(e.target.value)}
          />
        </label>
        <input
          aria-label="Respaldos para comparar"
          type="file"
          multiple
          accept=".json,application/json"
          disabled={busy}
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = "";
            if (files.length) void review(files);
          }}
        />
        {busy && <p role="status">Verificando respaldos y comparando con la nube...</p>}
        {errors.length > 0 && (
          <ul role="alert" className="text-[#B71C1C] list-disc pl-4">
            {errors.map((error, i) => (
              <li key={i}>{error}</li>
            ))}
          </ul>
        )}
        {report && selectivePlan && (
          <div className="space-y-3" aria-live="polite">
            <div className="rounded-xl border border-[#3A2E2B]/30 bg-[#F4EEDC] p-3 space-y-1">
              <p className="font-bold">
                SHA-256 verificado para {report.acceptedDevices.length} respaldo(s):{" "}
                {report.acceptedDevices.join(", ")}
              </p>
              {unverified.length > 0 && (
                <p className="text-[#E65100]">Titularidad pendiente de verificar en {unverified.length} respaldo(s).</p>
              )}
              <p>
                <strong>Plan selectivo (solo vista previa):</strong>{" "}
                <span className="text-[#1B5E20] font-bold">{selectivePlan.toImport.length} a importar</span> ·{" "}
                <span className="text-[#4E342E] font-bold">{selectivePlan.toKeep.length} a conservar</span> ·{" "}
                <span className="text-[#B71C1C] font-bold">{selectivePlan.toReject.length} rechazados/conflicto</span> ·{" "}
                {report.exactDuplicatesCollapsed} duplicados exactos colapsados.
              </p>
              <p>
                {gymChecked
                  ? `Gimnasio comparado con Supabase: ${report.gymMissingFromRemote.length} registro(s) locales ausentes en la nube y ${report.alreadyInRemote.length} ya sincronizados.`
                  : "Comparacion remota de Gimnasio pendiente (inicia sesion para contrastar con Supabase)."}
              </p>
              <p>
                {report.dependencyChecks.filter((c) => !c.presentInBackup).length} referencias sin coincidencia ·{" "}
                {report.financialChecks.filter((c) => !c.validCopBalance || !c.validAccountType).length} cuentas COP por
                revisar.
              </p>
            </div>

            <div className="space-y-2">
              {report.moduleSummaries.map((mod) => (
                <div
                  key={mod.moduleId}
                  className="rounded-xl border border-[#3A2E2B]/30 bg-white p-3 space-y-2"
                  data-testid={`recovery-module-${mod.moduleId}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-black uppercase tracking-wide text-[#3A2E2B]">
                      {mod.moduleId} ({mod.totalEvaluated})
                    </span>
                    <div className="flex items-center gap-2 text-[11px]">
                      <span>+{mod.importNewCount} nuevos</span>
                      <span>={mod.keepExistingCount} nube</span>
                      <span>!{mod.conflictCount} conflictos</span>
                      <span>×{mod.rejectedCount} bajas</span>
                      {mod.importNewCount > 0 && (
                        <>
                          <button
                            type="button"
                            className="underline font-bold"
                            onClick={() => toggleModule(mod.moduleId, true)}
                          >
                            Todos
                          </button>
                          <button
                            type="button"
                            className="underline font-bold"
                            onClick={() => toggleModule(mod.moduleId, false)}
                          >
                            Ninguno
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <ul className="max-h-44 overflow-y-auto space-y-1">
                    {mod.items.map((item) => {
                      const badge = DISPOSITION_BADGE[item.disposition] ?? DISPOSITION_BADGE.KEEP_EXISTING;
                      const checked = selectedKeys.includes(item.key);
                      return (
                        <li
                          key={item.key}
                          className="flex items-start justify-between gap-2 rounded border border-[#3A2E2B]/15 px-2 py-1"
                        >
                          <label className="flex items-start gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={!item.selectable}
                              checked={item.selectable && checked}
                              onChange={() => toggleItem(item.key)}
                            />
                            <span>
                              <strong>{item.label}</strong>{" "}
                              <span className="text-[#795548]">({item.clientId})</span>
                              <span className="block text-[10px] text-[#5C381E]">{item.reason}</span>
                            </span>
                          </label>
                          <span
                            className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>

            <div className="rounded-xl border border-[#3A2E2B]/30 bg-[#F4EEDC] p-3 space-y-2">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!currentPlanHash || unverified.length > 0 || selectivePlan.toImport.length === 0}
                  checked={isApprovalValid}
                  onChange={(e) => setApprovedPlanHash(e.target.checked ? currentPlanHash : null)}
                />
                <span>
                  <strong>Aprobación explícita vinculada al plan</strong>{" "}
                  {currentPlanHash ? `(hash ${currentPlanHash.slice(0, 10)})` : ""}: confirmo importar{" "}
                  <strong>{selectivePlan.toImport.length}</strong> registro(s) verificado(s) de mi cuenta.
                </span>
              </label>
              {importError && <p role="alert" className="font-bold text-[#B71C1C]">{importError}</p>}
              {importReceipt && (
                <div role="status" className="rounded-lg border border-[#2E7D32] bg-[#E8F5E9] p-2 text-[#1B5E20] font-bold">
                  Recibo {importReceipt.receiptId}: {importReceipt.imported.length} importados ·{" "}
                  {importReceipt.replayed.length} replayed idempotentes · {importReceipt.failed.length} fallidos.
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <CozyButton type="button" size="sm" variant="wood" onClick={downloadReport}>
                  Descargar plan de revision (Dry-Run)
                </CozyButton>
                <CozyButton
                  type="button"
                  size="sm"
                  variant="forest"
                  disabled={!isApprovalValid || importBusy}
                  onClick={() => void executeApprovedImport()}
                >
                  {importBusy ? "Importando..." : "Ejecutar importación aprobada"}
                </CozyButton>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
