# Política de Resolución de Conflictos — OakHaven Sync Core

## Principio rector

**Prohibido "último cambio gana" (Last-Write-Wins) silencioso.** Toda divergencia real de contenido sobre un mismo `(ownerId, domain, clientId)` se expone como conflicto explícito (`CONFLICT` / `CONFLICTO_REQUIERE_REVISION`) hasta que el propietario elija una resolución.

## Detección

1. **En el servidor (CAS):** cada actualización envía `expectedVersion`. El SQL ejecuta `UPDATE ... WHERE user_id = $1 AND client_id = $2 AND version = $expected`. Si 0 filas resultan afectadas:
   - Si el registro remoto ya tiene exactamente el mismo contenido y `version >= expected + 1` → **replay idempotente** (timeout tras escritura), se trata como aplicado sin duplicar.
   - Si el contenido difiere → se devuelve conflicto junto con el `remoteRecord` actual.
2. **En inserción concurrente (`23505`):** mismo criterio: contenido idéntico = replay; contenido distinto = conflicto con `remoteRecord`.
3. **En reconciliación local/remota:** `reconcileSyncRecords` compara hashes deterministas (`computePayloadHash`) y `deletedAt`.

## Opciones de resolución (`resolveConflict`)

| Estrategia | Efecto en la cola y datos | Cuándo usar |
|---|---|---|
| `keep_local` | Re-encola el registro local con `version = max(local, remote) + 1` y `expectedVersion = remote.version`. | El cambio del dispositivo actual es el correcto. |
| `keep_remote` | Retira la operación conflictiva de la cola y el módulo aplica `remoteRecord` en su estado local. | El cambio de otro dispositivo es el correcto. |
| `keep_both` | **Primero** encola una copia local nueva con `clientId` único (`version = 1`, inserción) y **después** retira la op en conflicto. El remoto queda intacto. | Ambos registros son válidos y deben conservarse (ej. dos series registradas offline en dos dispositivos). |

## Reglas adicionales

- Mientras existe una operación en `CONFLICT` para un `(domain, clientId)`, ediciones posteriores del mismo registro quedan retenidas (orden causal) hasta resolver el conflicto.
- Política sugerida por entidad:
  - **Gimnasio (`gym_workout_sets`):** `keep_both` recomendado cuando se registraron series distintas; `keep_local` / `keep_remote` si es corrección de peso/reps de la misma serie.
  - **Finanzas / GP / XP:** fuera del Sync Core cliente; siguen siendo inmutables / transaccionales en servidor.
