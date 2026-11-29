/**
 * SHA-256 síncrono basado en @noble/hashes (biblioteca auditada y mantenida).
 *
 * ¿Por qué síncrono? El motor Fase 8 (`computePayloadHash`, `enqueueOfflineSyncItem`,
 * `reconcileSyncRecords`) es puro y síncrono, y sus pruebas/consumidores dependen de ello.
 * Web Crypto (`crypto.subtle.digest`) es solo asíncrono; adoptarlo cambiaría la firma pública de
 * todo el motor. Este hash NO protege secretos: es una huella de contenido para dedupe/idempotencia.
 *
 * Compatibilidad: salida idéntica a `crypto.createHash("sha256")` de Node (verificado en pruebas con
 * vectores NIST y entradas UTF-8), por lo que los hashes históricos NO cambian.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

export function sha256Hex(input: string): string {
  return bytesToHex(sha256(utf8ToBytes(input)));
}
