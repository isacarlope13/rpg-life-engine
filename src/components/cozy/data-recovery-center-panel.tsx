"use client";

import { useMemo, useState } from "react";
import { CozyButton } from "@/components/cozy/ui";
import { RecoveryExportReadOnlyPanel } from "@/components/cozy/recovery-export-readonly-panel";
import {
  previewHistoricalBackupReconciliation,
  readHistoricalBackupForReview,
  type HistoricalBackupBundleInput,
} from "@/lib/recovery/historical-reconciliation";

type Tombstone = Parameters<typeof previewHistoricalBackupReconciliation>[0]["existingTombstones"][number];

export function DataRecoveryCenterPanel({ ownerId }: { ownerId?: string }) {
  const [bundles, setBundles] = useState<HistoricalBackupBundleInput[]>([]);
  const [passphrase, setPassphrase] = useState("");
  const [unverified, setUnverified] = useState<string[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [tombstones, setTombstones] = useState<Tombstone[]>([]);
  const [gymChecked, setGymChecked] = useState(false);
  const report = useMemo(() => {
    if (!bundles.length) return null;
    return previewHistoricalBackupReconciliation({ bundles, existingTombstones: tombstones });
  }, [bundles, tombstones]);

  async function review(files: File[]) {
    setBusy(true);
    setPassphrase("");
    setBundles([]);
    setErrors([]);
    setUnverified([]);
    setGymChecked(false);
    setTombstones([]);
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
      if (accepted.length && ownerId) {
        try {
          const response = await fetch("/api/sync?domain=gym_sets", { cache: "no-store" });
          const data = await response.json();
          if (response.ok && data.synced === true && Array.isArray(data.records)) {
            setGymChecked(true);
            setTombstones(data.records.flatMap((record: { ownerId?: string; clientId: string; deletedAt?: string }) =>
              record.ownerId === ownerId && record.deletedAt
                ? [{ clientId: record.clientId, state: "DELETED" as const, deletedAt: record.deletedAt, purgedAt: null, moduleId: "gym" }]
                : []
            ));
          }
        } catch {
          // A failed remote read leaves the review explicitly incomplete.
        }
      }
      setBundles(accepted);
      setErrors(blocked);
      setUnverified(unknown);
    } finally {
      setBusy(false);
    }
  }

  function downloadReport() {
    if (!report) return;
    const content = {
      ...report,
      unverifiedOwnership: unverified,
      validationErrors: errors,
      gymRemoteSampleChecked: gymChecked,
      requiresDependencyAndFinancialReview: true,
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
        <h5 className="text-sm font-black">Revision historica de respaldos</h5>
        <p>Selecciona los respaldos que quieres comparar. La revision solo lee y compara los datos.</p>
        <label className="block">
          Frase secreta para respaldos cifrados
          <input className="mt-1 block w-full rounded border bg-white p-2" type="password"
            value={passphrase} autoComplete="off" onChange={(e) => setPassphrase(e.target.value)} />
        </label>
        <input aria-label="Respaldos para comparar" type="file" multiple accept=".json,application/json" disabled={busy}
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = "";
            if (files.length) void review(files);
          }} />
        {busy && <p role="status">Verificando respaldos...</p>}
        {errors.length > 0 && <ul role="alert">{errors.map((error, i) => <li key={i}>{error}</li>)}</ul>}
        {report && (
          <div className="space-y-2" aria-live="polite">
            <p>SHA-256 verificado para {report.acceptedDevices.length} respaldo(s).</p>
            {unverified.length > 0 && <p>Titularidad pendiente de verificar en {unverified.length} respaldo(s).</p>}
            <p>{report.uniqueReadyToImport.length} registros sin conflicto entre los respaldos,
              {" "}{report.exactDuplicatesCollapsed} duplicados exactos y
              {" "}{report.blockedByTombstone.length} registros bloqueados por bajas.</p>
            <p>{gymChecked ? "Comparacion con las bajas de Gimnasio visibles en la consulta remota." : "Comparacion remota de bajas pendiente."}
              {" "}Pendiente validar dependencias y movimientos financieros.</p>
            {report.conflictsRequiringDecision.length > 0 && (
              <ul className="max-h-40 overflow-y-auto">
                {report.conflictsRequiringDecision.map((conflict) => (
                  <li key={conflict.moduleId + ":" + conflict.clientId}>
                    {conflict.moduleId} / {conflict.clientId} ({conflict.variants.map((v) => v.deviceLabel).join(", ")})
                  </li>
                ))}
              </ul>
            )}
            <CozyButton type="button" size="sm" variant="wood" onClick={downloadReport}>Descargar informe de revision</CozyButton>
          </div>
        )}
      </section>
    </div>
  );
}
