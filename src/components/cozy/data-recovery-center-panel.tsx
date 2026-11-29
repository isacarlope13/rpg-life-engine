"use client";

import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, FileUp, HardDrive, ShieldCheck } from "lucide-react";
import { CozyButton, CozyNotification } from "@/components/cozy/ui";
import { getOrCreateLocalDeviceId } from "@/lib/sanctuary/filet-guided-store";
import { safeLocalStorage } from "@/lib/storage-safe";
import {
  exportLocalRecoveryBundle,
  inventoryLocalRecoveryData,
  previewRecoveryReconciliation,
  validateAndVerifyRecoveryBundle,
  type OakHavenLocalRecoveryBundle,
  type RecoveryConflictDecision,
  type RecoveryLocalInventory,
} from "@/lib/recovery/data-recovery-center";

function detectPlatform(): "windows" | "ios" | "android" | "other" {
  if (typeof navigator === "undefined") return "other";
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  if (/Android/i.test(ua)) return "android";
  if (/Windows/i.test(ua)) return "windows";
  return "other";
}

export function DataRecoveryCenterPanel() {
  const [inventory, setInventory] = useState<RecoveryLocalInventory | null>(null);
  const [deviceId, setDeviceId] = useState<string>("dev-local");
  const [deviceLabel, setDeviceLabel] = useState<string>("Mi Dispositivo");
  const [loadedBundle, setLoadedBundle] = useState<OakHavenLocalRecoveryBundle | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [resolutions, setResolutions] = useState<Record<string, RecoveryConflictDecision>>({});
  const [notice, setNotice] = useState<{ type: "success" | "warning" | "error"; message: string } | null>(
    null
  );

  const refreshInventory = () => {
    if (typeof window === "undefined" || !window.localStorage) return;
    setInventory(inventoryLocalRecoveryData(window.localStorage));
  };

  useEffect(() => {
    setDeviceId(getOrCreateLocalDeviceId(safeLocalStorage));
    const plat = detectPlatform();
    setDeviceLabel(
      plat === "ios"
        ? "iPhone / iPad"
        : plat === "android"
        ? "Galaxy Tab / Android"
        : plat === "windows"
        ? "PC Windows"
        : "Navegador OakHaven"
    );
    refreshInventory();
  }, []);

  const reconciliationReport = useMemo(() => {
    if (!loadedBundle) return null;
    return previewRecoveryReconciliation({
      bundle: loadedBundle,
      remoteIndex: [],
      resolutions,
    });
  }, [loadedBundle, resolutions]);

  const handleExportLocalBackup = async () => {
    if (typeof window === "undefined" || !window.localStorage) return;
    try {
      const bundle = await exportLocalRecoveryBundle({
        storage: window.localStorage,
        deviceId,
        deviceLabel,
        platform: detectPlatform(),
      });
      const raw = JSON.stringify(bundle, null, 2);
      const blob = new Blob([raw], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `oakhaven-recovery-${bundle.platform}-${bundle.exportedAt.slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice({
        type: "success",
        message: `Respaldo exportado (${bundle.totalRecords} registros, SHA-256: ${bundle.checksumSha256.slice(0, 16)}…). Ninguna clave local fue eliminada.`,
      });
    } catch {
      setNotice({ type: "error", message: "No se pudo generar el respaldo local." });
    }
  };

  const handleImportDryRun = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const result = await validateAndVerifyRecoveryBundle(text);
      if (!result.valid || !result.bundle) {
        setLoadedBundle(null);
        setValidationErrors(result.errors);
        setNotice({ type: "error", message: "El respaldo no superó la validación de esquema o integridad SHA-256." });
        return;
      }
      setValidationErrors([]);
      setLoadedBundle(result.bundle);
      setResolutions({});
      setNotice({
        type: "success",
        message: `Respaldo verificado (SHA-256 válido · origen: ${result.bundle.deviceLabel}). Modo Dry Run activo: no se escribe en producción.`,
      });
    } catch {
      setLoadedBundle(null);
      setValidationErrors(["No se pudo leer el archivo seleccionado."]);
    }
  };

  const handleDownloadReport = () => {
    if (!reconciliationReport) return;
    const blob = new Blob([JSON.stringify(reconciliationReport, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `oakhaven-recovery-report-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4 text-xs text-[#3A2E2B]">
      {notice && (
        <CozyNotification
          variant={notice.type}
          title="Data Recovery Center"
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      )}

      <div className="rounded-2xl border-2 border-[#314C3C]/40 bg-[#F4EEDC] p-3 space-y-1.5">
        <p className="font-black flex items-center gap-1.5 text-[#314C3C]">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          Rescate seguro de datos locales (Solo allowlist funcional · Cero borrado automático)
        </p>
        <p className="text-[11px] text-[#5C381E]">
          Trata estos archivos como <strong>información personal sensible</strong>. Excluye automáticamente tokens,
          sesiones, cookies y credenciales. La importación corre únicamente en <strong>modo Dry Run</strong> hasta que
          autorices la reconciliación remota.
        </p>
      </div>

      {/* Inventario local */}
      <div className="rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h5 className="font-black text-sm flex items-center gap-1.5">
              <HardDrive className="h-4 w-4 text-[#8C6239]" />
              Inventario local en este dispositivo
            </h5>
            <p className="text-[11px] text-[#795548]">
              Origen: <strong>{deviceLabel}</strong> · ID: <code className="font-mono">{deviceId}</code>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <CozyButton type="button" size="sm" variant="wood" onClick={refreshInventory}>
              Actualizar inventario
            </CozyButton>
            <CozyButton type="button" size="sm" variant="forest" onClick={() => void handleExportLocalBackup()}>
              <Download className="h-3.5 w-3.5 mr-1 inline" /> Exportar respaldo JSON (SHA-256)
            </CozyButton>
          </div>
        </div>

        {inventory && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <div className="rounded-xl border border-[#3A2E2B]/25 bg-[#F4EEDC] p-2">
                <span className="block text-[10px] font-bold text-[#795548]">Claves funcionales</span>
                <strong className="text-sm">{inventory.totalAllowedKeys}</strong>
              </div>
              <div className="rounded-xl border border-[#3A2E2B]/25 bg-[#F4EEDC] p-2">
                <span className="block text-[10px] font-bold text-[#795548]">Registros est.</span>
                <strong className="text-sm">{inventory.totalRecords}</strong>
              </div>
              <div className="rounded-xl border border-[#3A2E2B]/25 bg-[#F4EEDC] p-2">
                <span className="block text-[10px] font-bold text-[#795548]">Tamaño total</span>
                <strong className="text-sm">{(inventory.totalBytes / 1024).toFixed(1)} KB</strong>
              </div>
              <div className="rounded-xl border border-[#3A2E2B]/25 bg-[#F4EEDC] p-2">
                <span className="block text-[10px] font-bold text-[#795548]">Claves excluidas</span>
                <strong className="text-sm">{inventory.totalExcludedKeys}</strong>
              </div>
            </div>

            <div className="max-h-48 overflow-y-auto divide-y divide-[#3A2E2B]/15 rounded-xl border border-[#3A2E2B]/20">
              {inventory.modules.map((m) => (
                <div key={m.moduleId} className="flex items-center justify-between px-3 py-1.5 text-[11px]">
                  <span className="font-bold">{m.label}</span>
                  <span className="font-mono text-[#5C381E]">
                    {m.keyCount} claves · {m.recordCount} reg · {(m.bytes / 1024).toFixed(1)} KB
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Importación Dry Run + Vista previa de reconciliación */}
      <div className="rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h5 className="font-black text-sm">Importación y Vista Previa de Reconciliación (Dry Run)</h5>
            <p className="text-[11px] text-[#795548]">
              Valida esquema, verifica SHA-256, detecta duplicados y permite resolver conflictos sin escribir en producción.
            </p>
          </div>
          <label className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#3A2E2B] bg-[#F4EEDC] px-3 py-1.5 font-black cursor-pointer hover:bg-[#E7D69C]/60">
            <FileUp className="h-3.5 w-3.5" />
            Cargar respaldo JSON
            <input type="file" accept="application/json,.json" className="hidden" onChange={(e) => void handleImportDryRun(e)} />
          </label>
        </div>

        {validationErrors.length > 0 && (
          <div className="rounded-xl border-2 border-[#8A3722] bg-[#C88973]/20 p-2.5 space-y-1 text-[#8A3722]">
            <p className="font-black flex items-center gap-1">
              <AlertTriangle className="h-4 w-4" /> Errores de validación / integridad:
            </p>
            {validationErrors.map((err, idx) => (
              <p key={idx} className="text-[11px]">• {err}</p>
            ))}
          </div>
        )}

        {reconciliationReport && (
          <div className="space-y-2.5">
            <div className="rounded-xl border border-[#314C3C]/40 bg-[#314C3C]/10 p-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5 text-[11px]">
                <p className="font-black text-[#314C3C] flex items-center gap-1">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Checksum SHA-256 verificado · Dry Run
                </p>
                <p>
                  Origen: <strong>{reconciliationReport.sourceDeviceLabel}</strong> ({reconciliationReport.sourceExportedAt.slice(0, 19)}) ·{" "}
                  Nuevos: <strong>{reconciliationReport.summary.newCount}</strong> · Duplicados:{" "}
                  <strong>{reconciliationReport.summary.duplicateCount}</strong> · Conflictos:{" "}
                  <strong>{reconciliationReport.summary.conflictCount}</strong>
                </p>
              </div>
              <CozyButton type="button" size="sm" variant="wood" onClick={handleDownloadReport}>
                Descargar informe Dry Run
              </CozyButton>
            </div>

            {reconciliationReport.items.length > 0 && (
              <div className="max-h-48 overflow-y-auto divide-y divide-[#3A2E2B]/15 rounded-xl border border-[#3A2E2B]/20">
                {reconciliationReport.items.map((item) => (
                  <div key={item.storageKey} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11px]">
                    <div>
                      <span className="font-mono font-bold block">{item.storageKey}</span>
                      <span className="text-[#795548]">
                        [{item.status.toUpperCase()}] {item.localRecordCount} reg locales · {item.reason}
                      </span>
                    </div>
                    <select
                      aria-label={`Resolución para ${item.storageKey}`}
                      value={item.decision}
                      onChange={(e) =>
                        setResolutions((prev) => ({
                          ...prev,
                          [item.storageKey]: e.target.value as RecoveryConflictDecision,
                        }))
                      }
                      className="rounded-lg border border-[#3A2E2B] bg-[#F4EEDC] px-2 py-1 font-bold"
                    >
                      <option value="keep_local">Conservar local</option>
                      <option value="keep_remote">Conservar remoto</option>
                      <option value="skip">Omitir</option>
                    </select>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
