"use client";

/**
 * RELEASE PRIORITARIO DE RECUPERACIÓN — EXPORTACIÓN ESTRICTAMENTE DE SOLO LECTURA
 * ================================================================================
 * Alcance exclusivo: inventario local, conteos por módulo, identificación de dispositivo,
 * checksum SHA-256, cifrado opcional AES-256-GCM y validación de respaldo.
 *
 * PROHIBIDO EN ESTE COMPONENTE:
 *  - Escrituras en localStorage / IndexedDB.
 *  - Llamadas de escritura a Supabase o APIs remotas.
 *  - Importaciones o reconciliaciones automáticas.
 */
import React, { useMemo, useState } from "react";
import { ShieldCheck, Download, Share2, FileCheck2, Lock, Copy } from "lucide-react";
import {
  exportLocalRecoveryBundle,
  inventoryLocalRecoveryData,
  validateAndVerifyRecoveryBundle,
  type OakHavenLocalRecoveryBundle,
} from "@/lib/recovery/data-recovery-center";
import {
  decryptBackupJson,
  encryptBackupJson,
  isEncryptedBackupEnvelope,
} from "@/lib/recovery/backup-crypto";

function detectPlatform(): { label: string; platform: "windows" | "ios" | "android" | "other" } {
  if (typeof navigator === "undefined") return { label: "Dispositivo OakHaven", platform: "other" };
  const ua = navigator.userAgent || "";
  const isStandalone =
    typeof window !== "undefined" &&
    (window.matchMedia?.("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true);
  const suffix = isStandalone ? " (PWA)" : " (Navegador)";
  if (/iPhone|iPad/i.test(ua)) return { label: `${/iPad/i.test(ua) ? "iPad" : "iPhone"}${suffix}`, platform: "ios" };
  if (/Android/i.test(ua)) return { label: `Android / Galaxy Tab${suffix}`, platform: "android" };
  if (/Windows/i.test(ua)) return { label: `Windows${suffix}`, platform: "windows" };
  return { label: `Dispositivo${suffix}`, platform: "other" };
}

export function RecoveryExportReadOnlyPanel() {
  const detected = useMemo(() => detectPlatform(), []);
  const [deviceLabel, setDeviceLabel] = useState<string>(detected.label);
  const [useEncryption, setUseEncryption] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [lastChecksum, setLastChecksum] = useState<string | null>(null);
  const [validationReport, setValidationReport] = useState<string | null>(null);
  const [decryptPassphrase, setDecryptPassphrase] = useState("");

  const inventory = useMemo(() => {
    if (typeof window === "undefined") return null;
    return inventoryLocalRecoveryData(window.localStorage);
  }, []);

  const buildPayload = async (): Promise<{ filename: string; text: string; bundle: OakHavenLocalRecoveryBundle }> => {
    if (typeof window === "undefined") throw new Error("Solo disponible en navegador.");
    const label = deviceLabel.trim() || detected.label;
    const safeSlug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "dispositivo";
    const bundle = await exportLocalRecoveryBundle({
      storage: window.localStorage,
      deviceId: `readonly-${detected.platform}-${safeSlug}`,
      deviceLabel: label,
      platform: detected.platform,
    });
    const dateStamp = new Date().toISOString().slice(0, 10);
    const plain = JSON.stringify(bundle, null, 2);

    if (useEncryption) {
      const encrypted = await encryptBackupJson(plain, passphrase);
      return {
        filename: `oakhaven-backup-${safeSlug}-${dateStamp}.enc.json`,
        text: JSON.stringify(encrypted, null, 2),
        bundle,
      };
    }
    return {
      filename: `oakhaven-backup-${safeSlug}-${dateStamp}.json`,
      text: plain,
      bundle,
    };
  };

  const handleDownload = async () => {
    setExportError(null);
    setExportStatus(null);
    try {
      const { filename, text, bundle } = await buildPayload();
      const blob = new Blob([text], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setLastChecksum(bundle.checksumSha256);
      setExportStatus(`Respaldo generado (${filename}). ${bundle.totalRecords} registros en ${bundle.entries.length} claves. Cero cambios locales.`);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "No se pudo exportar el respaldo.");
    }
  };

  const handleShare = async () => {
    setExportError(null);
    setExportStatus(null);
    try {
      const { filename, text, bundle } = await buildPayload();
      const file = new File([text], filename, { type: "application/json" });
      if (typeof navigator !== "undefined" && navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ title: `Respaldo OakHaven (${deviceLabel})`, files: [file] });
        setLastChecksum(bundle.checksumSha256);
        setExportStatus(`Respaldo compartido mediante el sistema (${filename}).`);
        return;
      }
      await handleDownload();
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "No se pudo compartir el respaldo.");
    }
  };

  const handleCopyJson = async () => {
    setExportError(null);
    setExportStatus(null);
    try {
      const { text, bundle } = await buildPayload();
      await navigator.clipboard.writeText(text);
      setLastChecksum(bundle.checksumSha256);
      setExportStatus("Respaldo copiado al portapapeles (alternativa segura para Safari/PWA).");
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "No se pudo copiar al portapapeles.");
    }
  };

  const handleValidateFile = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    setValidationReport(null);
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      let text = await file.text();
      const parsed = JSON.parse(text);
      if (isEncryptedBackupEnvelope(parsed)) {
        if (!decryptPassphrase) {
          setValidationReport("Archivo cifrado detectado: ingresa la frase secreta arriba para validar su checksum SHA-256.");
          return;
        }
        text = await decryptBackupJson(parsed, decryptPassphrase);
      }
      const res = await validateAndVerifyRecoveryBundle(text);
      if (res.valid && res.bundle) {
        setValidationReport(
          `VÁLIDO — Dispositivo: ${res.bundle.deviceLabel || res.bundle.deviceId} | ${res.bundle.entries.length} claves | ${res.bundle.totalRecords} registros | SHA-256 verificado (${res.bundle.checksumSha256.slice(0, 16)}…).`
        );
      } else {
        setValidationReport(`INVÁLIDO — ${res.errors.join(" ")}`);
      }
    } catch (e) {
      setValidationReport(`ERROR — ${e instanceof Error ? e.message : "Archivo no legible."}`);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border-2 border-emerald-700 bg-emerald-50 p-4 space-y-1">
        <div className="flex items-center gap-2 text-emerald-950 font-black text-sm">
          <ShieldCheck className="h-4 w-4" />
          <span>Exportación de Respaldo Local (Solo Lectura)</span>
        </div>
        <p className="text-xs text-emerald-900">
          Lee únicamente los módulos funcionales de este navegador/PWA, excluye sesiones y tokens,
          calcula checksum SHA-256 y <strong>no modifica ni borra</strong> ningún dato local ni remoto.
        </p>
      </div>

      <div className="rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-4 space-y-3">
        <label className="block space-y-1">
          <span className="text-xs font-black text-[#3A2E2B]">Identificador del dispositivo</span>
          <input
            type="text"
            value={deviceLabel}
            onChange={(e) => setDeviceLabel(e.target.value)}
            className="w-full rounded-xl border-2 border-[#3A2E2B] bg-white px-3 py-1.5 text-xs font-bold text-[#3A2E2B]"
            placeholder="Ej: iPhone Safari, iPhone PWA, Windows, Galaxy Tab"
          />
        </label>

        {inventory && (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2 text-[11px] font-black text-[#3A2E2B]">
              <span className="rounded-full bg-[#F3E9D8] px-2.5 py-0.5 border border-[#3A2E2B]/30">
                Claves funcionales: {inventory.totalAllowedKeys}
              </span>
              <span className="rounded-full bg-[#F3E9D8] px-2.5 py-0.5 border border-[#3A2E2B]/30">
                Registros detectados: {inventory.totalRecords}
              </span>
              <span className="rounded-full bg-[#F3E9D8] px-2.5 py-0.5 border border-[#3A2E2B]/30">
                Claves ignoradas (auth/sistema): {inventory.totalExcludedKeys}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto">
              {inventory.modules.map((m) => (
                <div key={m.moduleId} className="flex items-center justify-between rounded-lg border border-[#3A2E2B]/20 bg-[#FAF6EE] px-2.5 py-1 text-[11px]">
                  <span className="font-bold text-[#3A2E2B]">{m.label}</span>
                  <span className="font-mono text-[#6B5A4E]">{m.recordCount} ({m.keyCount} claves)</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="rounded-xl border border-[#3A2E2B]/25 bg-[#FAF6EE] p-3 space-y-2">
          <label className="flex items-center gap-2 text-xs font-black text-[#3A2E2B] cursor-pointer">
            <input type="checkbox" checked={useEncryption} onChange={(e) => setUseEncryption(e.target.checked)} />
            <Lock className="h-3.5 w-3.5" />
            <span>Cifrar respaldo con frase secreta (AES-256-GCM / PBKDF2)</span>
          </label>
          {useEncryption && (
            <input
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder="Frase secreta (mínimo 8 caracteres, no se guarda)"
              className="w-full rounded-lg border border-[#3A2E2B] bg-white px-2.5 py-1.5 text-xs"
            />
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={handleDownload} className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#3A2E2B] bg-[#314C3C] px-3 py-2 text-xs font-black text-white cursor-pointer">
            <Download className="h-3.5 w-3.5" />
            Descargar respaldo
          </button>
          <button type="button" onClick={handleShare} className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#3A2E2B] bg-[#F5EFE6] px-3 py-2 text-xs font-black text-[#3A2E2B] cursor-pointer">
            <Share2 className="h-3.5 w-3.5" />
            Compartir (iPhone / Tablet)
          </button>
          <button type="button" onClick={handleCopyJson} className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#3A2E2B] bg-white px-3 py-2 text-xs font-black text-[#3A2E2B] cursor-pointer">
            <Copy className="h-3.5 w-3.5" />
            Copiar JSON
          </button>
        </div>

        {exportStatus && (
          <div className="rounded-xl border border-emerald-400 bg-emerald-50 p-2.5 text-xs font-bold text-emerald-950 space-y-1">
            <p>{exportStatus}</p>
            {lastChecksum && <p className="font-mono text-[10px] break-all">SHA-256: {lastChecksum}</p>}
          </div>
        )}
        {exportError && (
          <p className="rounded-xl border border-rose-400 bg-rose-50 p-2.5 text-xs font-bold text-rose-900">{exportError}</p>
        )}
      </div>

      <div className="rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-4 space-y-2">
        <div className="flex items-center gap-2 text-xs font-black text-[#3A2E2B]">
          <FileCheck2 className="h-4 w-4" />
          <span>Validar un respaldo existente (Solo lectura, sin importar)</span>
        </div>
        <input
          type="password"
          value={decryptPassphrase}
          onChange={(e) => setDecryptPassphrase(e.target.value)}
          placeholder="Frase secreta (solo si el archivo es .enc.json)"
          className="w-full rounded-lg border border-[#3A2E2B]/40 bg-white px-2.5 py-1 text-xs"
        />
        <input type="file" accept=".json,application/json" onChange={handleValidateFile} className="text-xs font-bold text-[#3A2E2B]" />
        {validationReport && (
          <p className="rounded-xl border border-[#3A2E2B]/30 bg-[#FAF6EE] p-2.5 text-xs font-bold text-[#3A2E2B]">{validationReport}</p>
        )}
      </div>
    </div>
  );
}
