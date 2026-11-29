/**
 * Cifrado opcional de respaldos locales usando exclusivamente Web Crypto API estándar
 * (PBKDF2-HMAC-SHA256 + AES-256-GCM). Cero criptografía propia.
 *
 * Formato resultante (`oakhaven.encrypted-recovery-bundle` v1): JSON portable y
 * verificable con autenticación integrada (GCM tag de 128 bits).
 */
export const ENCRYPTED_BACKUP_FORMAT = "oakhaven.encrypted-recovery-bundle" as const;
export const ENCRYPTED_BACKUP_VERSION = 1 as const;
const PBKDF2_ITERATIONS = 250_000;

export interface EncryptedRecoveryEnvelope {
  format: typeof ENCRYPTED_BACKUP_FORMAT;
  version: typeof ENCRYPTED_BACKUP_VERSION;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  cipher: "AES-256-GCM";
  saltBase64: string;
  ivBase64: string;
  ciphertextBase64: string;
  createdAt: string;
}

function getWebCrypto(): Crypto {
  if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.subtle) {
    throw new Error("Web Crypto API no disponible en este entorno (se requiere contexto seguro HTTPS/localhost).");
  }
  return globalThis.crypto;
}

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveAesKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const c = getWebCrypto();
  const enc = new TextEncoder();
  const keyMaterial = await c.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return c.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptBackupJson(plaintextJson: string, passphrase: string): Promise<EncryptedRecoveryEnvelope> {
  if (!passphrase || passphrase.trim().length < 8) {
    throw new Error("La frase secreta debe tener al menos 8 caracteres.");
  }
  const c = getWebCrypto();
  const salt = c.getRandomValues(new Uint8Array(16));
  const iv = c.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, PBKDF2_ITERATIONS);
  const encoded = new TextEncoder().encode(plaintextJson);
  const cipherBuf = await c.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, encoded);
  return {
    format: ENCRYPTED_BACKUP_FORMAT,
    version: ENCRYPTED_BACKUP_VERSION,
    kdf: "PBKDF2-SHA256",
    iterations: PBKDF2_ITERATIONS,
    cipher: "AES-256-GCM",
    saltBase64: toBase64(salt),
    ivBase64: toBase64(iv),
    ciphertextBase64: toBase64(new Uint8Array(cipherBuf)),
    createdAt: new Date().toISOString(),
  };
}

export async function decryptBackupJson(envelope: EncryptedRecoveryEnvelope, passphrase: string): Promise<string> {
  if (!envelope || envelope.format !== ENCRYPTED_BACKUP_FORMAT || envelope.version !== ENCRYPTED_BACKUP_VERSION) {
    throw new Error("Formato de respaldo cifrado no reconocido.");
  }
  const c = getWebCrypto();
  const salt = fromBase64(envelope.saltBase64);
  const iv = fromBase64(envelope.ivBase64);
  const ciphertext = fromBase64(envelope.ciphertextBase64);
  const key = await deriveAesKey(passphrase, salt, envelope.iterations || PBKDF2_ITERATIONS);
  try {
    const plainBuf = await c.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, ciphertext as BufferSource);
    return new TextDecoder().decode(plainBuf);
  } catch {
    throw new Error("No se pudo descifrar el respaldo: frase secreta incorrecta o archivo alterado.");
  }
}

export function isEncryptedBackupEnvelope(v: unknown): v is EncryptedRecoveryEnvelope {
  return (
    Boolean(v) &&
    typeof v === "object" &&
    (v as Record<string, unknown>).format === ENCRYPTED_BACKUP_FORMAT &&
    (v as Record<string, unknown>).version === ENCRYPTED_BACKUP_VERSION
  );
}
