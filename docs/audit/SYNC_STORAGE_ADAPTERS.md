# Adaptadores de Almacenamiento — Sync Core

Archivo: `src/lib/sync/core/storage.ts`. Todos los adaptadores implementan `SyncOpStore` (asíncrono) y comparten el mismo contrato `SyncOperation` (una sola cola lógica; jamás dos colas independientes).

## Adaptadores

| Adaptador | Prioridad | Esquema / Clave | Transaccionalidad | Uso |
|---|---|---|---|---|
| `IndexedDbSyncStore` | 1 (preferente) | DB `oakhaven-sync` v1 (`ops` con `keyPath: idempotencyKey` + índice `by_owner`; `meta`) | Transacción IDB `readwrite` real + mutex por propietario | Chromium, Safari, PWA |
| `LocalStorageSyncStore` | 2 (transición) | `oakhaven_sync_queue_v2_<owner>` (`{ schema: 1, ops }`) | Mutex + Web Lock + verificación por relectura (`VERIFY_FAILED`) | Degradación cuando IDB está bloqueado |
| `MemorySyncStore` | 3 (pruebas / último recurso) | `Map` en RAM | Mutex por propietario | Pruebas deterministas / entorno sin storage |

## Garantías de almacenamiento

- **Versionado de esquema:** `SYNC_STORAGE_SCHEMA_VERSION = 1`. En IndexedDB las futuras versiones se migran en `onupgradeneeded`; en `localStorage` el campo `schema` identifica el formato.
- **Límites y cuota:** `DurableSyncQueue` aplica límites lógicos (`maxOps = 2000`, `maxQueueBytes = 4 MB`) y mapea `QuotaExceededError` (`code 22 / 1014`) a `QUOTA_EXCEEDED` sin borrar ni truncar operaciones ya guardadas.
- **Corrupción:** si `localStorage` contiene JSON inválido, el contenido bruto se copia a `<key>__corrupt` antes de devolver lista vacía.
- **Migración no destructiva desde `v1` (`migrateLegacyQueue`):**
  1. Lee `oakhaven_sync_queue_v1_<owner>` filtrando estrictamente por `ownerId`.
  2. Inserta las operaciones en el `SyncOpStore` destino con prefijo `legacy:` (idempotente).
  3. Relee el destino para verificar que todas las operaciones migradas existen (`verified: true`).
  4. Marca `legacy_v1_migrated` en `meta`. **Nunca elimina la clave legacy.**

## Compatibilidad por plataforma

| Plataforma | IndexedDB | Web Locks | Riesgos y mitigación |
|---|---|---|---|
| **Chromium (Windows/Android)** | Completo | Completo | Cuota compartida por origen; `navigator.storage.estimate()` expuesto en `estimate()`. |
| **Safari / iOS (iPhone)** | Completo (Safari 15.4+) | Completo (Safari 15.4+) | En navegación privada o tras 7 días sin uso (ITP), Safari puede restringir o evictar almacenamiento local. Mitigación: sincronizar apenas haya conexión, mostrar estado real (`Pendiente` / `Sin conexión`) y ofrecer exportación de respaldo. |
| **PWA instalada (iOS / Galaxy Tab)** | Persistente por contenedor PWA | Completo | El almacenamiento de la PWA es independiente del navegador normal; el Sync Core en la nube unifica ambos contextos al iniciar sesión. |
