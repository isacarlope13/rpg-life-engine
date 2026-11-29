# Sync Core — Architecture

Branch `feat/cloud-sync-core`. Builds on the Phase 8 engine (`src/lib/sync/universal-sync-engine.ts`) and `/api/sync`; no new tables, no SQL, no data migration.

```mermaid
flowchart LR
  UI[Module UI] -->|enqueue| Q[DurableSyncQueue]
  Q --> S[(KeyValueStore per owner)]
  Q -->|flush batches| T[SyncTransport -> POST /api/sync]
  T -->|applied / conflicts| Q
  A[EntityAdapter per domain] -.validate.-> Q
```

| Piece | File | Responsibility |
|---|---|---|
| Contracts | `core/types.ts` | `SyncOperation`, states, `EntityAdapter`, `SyncTransport`, `TransportError` |
| Queue | `core/sync-queue.ts` | durable queue, dedupe/merge, retry/backoff, conflicts, status |
| Hash | `sha256.ts` | pure SHA-256 (browser/server identical) so the engine is isomorphic |

## Guarantees
- **Persist before network**; an operation leaves the queue only on server ack, an idempotent replay match, or an explicit `keep_remote` decision.
- **Owner isolation**: storage key per owner; foreign-owner records rejected on enqueue and filtered on load. The server still derives the owner from the session.
- **Idempotency**: key `owner:domain:clientId:vN`. If an ack is lost, the CAS conflict whose remote payload equals the local payload counts as applied.
- **Versioning**: `expectedVersion` carries the CAS base; merges keep the oldest base.
- **States**: `PENDING`, `RETRY_WAIT` (exponential backoff via `computeBackoffMs`), `CONFLICT`, `FAILED_PERMANENT` (manual `retryFailed`). Labels map to `SyncStatusLabel`.
- **No silent loss**: corrupt storage is backed up under `<key>__corrupt`; non-ack responses are retried; no physical deletes (tombstones).
- **Excluded**: demo records and payloads with secret/financial keys.

## Conflict policy
`keep_local` (re-queue at max(version)+1 on the remote base), `keep_remote`, `keep_both` (local copy under a new clientId). Never automatic last-write-wins.

## Not yet done
Adapters beyond the interface (Gym pilot is next), UI status, IndexedDB store (the `KeyValueStore` interface is sync; localStorage via `safeLocalStorage` is the first backend, IndexedDB needs an async variant — documented open item).
