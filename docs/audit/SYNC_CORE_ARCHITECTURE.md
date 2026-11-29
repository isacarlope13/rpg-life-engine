# OakHaven Sync Core — Arquitectura y Revisión Técnica

Rama: `feat/cloud-sync-core`. Reutiliza el motor Fase 8 (`src/lib/sync/universal-sync-engine.ts`) y `/api/sync` sin duplicar contratos ni crear tablas paralelas.

```mermaid
flowchart LR
  UI[Módulo UI] -->|enqueue / resolve| Q[DurableSyncQueue]
  Q -->|transact atómico| S[(SyncOpStore: IndexedDB > localStorage > Memoria)]
  Q -.tryRun exclusivo.-> L[Web Locks / Memory Lock]
  Q -->|flush por lotes| T[SyncTransport -> POST /api/sync]
  T -->|applied / conflicts + remoteRecord| Q
  A[EntityAdapter] -.validate & maxBatch.-> Q
```

## Componentes

| Archivo | Responsabilidad |
|---|---|
| `src/lib/sync/universal-sync-engine.ts` | Sobres (`SyncRecordEnvelope`), dominios, etiquetas (`SyncStatusLabel`), reconciliación, exclusión de demos y claves sensibles, backoff base. |
| `src/lib/sync/sha256.ts` | SHA-256 síncrono sobre `@noble/hashes` (auditado). Reemplaza implementación propia y `node:crypto` para correr en navegador y servidor con salida 100% idéntica. |
| `src/lib/sync/core/types.ts` | Contratos tipados (`SyncOperation`, `SyncOpState`, `EntityAdapter`, `SyncTransport`, `TransportError`, `SyncStatusSummary`, `FlushReport`). |
| `src/lib/sync/core/storage.ts` | Interfaz asíncrona `SyncOpStore` (`IndexedDbSyncStore`, `LocalStorageSyncStore`, `MemorySyncStore`), selección automática y migración no destructiva desde `v1`. |
| `src/lib/sync/core/locks.ts` | Coordinación entre pestañas vía `navigator.locks` (Web Locks) con degradación a lock en memoria. |
| `src/lib/sync/core/sync-queue.ts` | Cola offline durable única, dedupe/fusión con preservación de `expectedVersion`, concesiones (`IN_FLIGHT` + `leaseUntil`), backoff exponencial con jitter (50%–100%), conflictos explícitos y límites de cuota. |
| `src/lib/sync/server/gym-sync-server.ts` | Lógica de idempotencia en servidor (`UNIQUE(user_id, client_id)` + CAS por `version` + reconocimiento de repeticiones tras timeout). |

## Revisión criptográfica (`sha256.ts`)

- **Por qué síncrono:** `computePayloadHash`, `enqueueOfflineSyncItem` y `reconcileSyncRecords` son funciones puras síncronas consumidas por pruebas y lógica de dominio. Web Crypto (`crypto.subtle.digest`) es exclusivamente asíncrono y exigiría cambiar toda la API del motor.
- **Solución:** `@noble/hashes` (`@noble/hashes/sha2.js`), biblioteca auditada y mantenida; se eliminó la implementación propia anterior.
- **Alcance:** huella de contenido/dedupe (no protege contraseñas ni secretos).
- **Compatibilidad:** verificado en `tests/sync-core.test.ts` contra vectores NIST (incluyendo 1M `'a'`), vacío, ASCII, UTF-8, Unicode, emojis, JSON serializado y entradas >64 KB frente a `node:crypto`. Los hashes históricos no cambian.

## Garantías reales

1. **Persistencia previa a la red:** toda escritura se confirma en `SyncOpStore` antes de enviarse; `flush` marca la op `IN_FLIGHT` con `leaseUntil` antes del `fetch`.
2. **Aislamiento por propietario:** partición por `ownerId` en almacenamiento y rechazo inmediato de registros ajenos (`OWNER_MISMATCH`). En servidor, `user_id` proviene exclusivamente de la sesión autenticada (`requireShortcutUser`).
3. **Recuperación tras interrupciones:** si una pestaña se cierra durante un envío, al vencer `leaseUntil` (60 s por defecto) la op vuelve a `PENDING` y se reenvía de forma idempotente.
4. **Orden causal por registro:** solo la op de menor versión de cada `(domain, clientId)` es elegible para envío; una edición durante un envío en curso se encadena con `expectedVersion = versionEnVuelo`.
5. **Reintentos con backoff + jitter:** `50%–100%` de `computeBackoffMs(attempts)` (inyectable para pruebas deterministas). Errores no recuperables (401/400/403) pasan a `FAILED_PERMANENT` sin borrar la op y se reactivan con `retryFailed()`.
6. **Sin pérdida silenciosa:** datos corruptos se respaldan en `<key>__corrupt`; respuestas sin confirmación del `clientId` se reintentan; bajas son lógicas (`deletedAt`).

## Limitaciones conocidas

- **Web Locks en navegadores antiguos (< Safari 15.4):** degradan a lock en memoria (protege la misma pestaña, no dos pestañas simultáneas); la idempotencia del servidor (UNIQUE + CAS) sigue impidiendo duplicados o sobrescrituras silenciosas.
- **Modo privado estricto / cuota 0:** si IndexedDB y `localStorage` fallan, `MemorySyncStore` solo vive en la pestaña actual (no sobrevive recarga); el usuario recibe estado de error/pendiente y nunca "Guardado en la nube".
- **Sin Background Sync del Service Worker todavía:** el envío ocurre mientras la app está abierta (online/focus/polling manual o automático del módulo).
