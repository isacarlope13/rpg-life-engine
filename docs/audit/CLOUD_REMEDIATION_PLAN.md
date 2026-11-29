# OAKHAVEN — CLOUD REMEDIATION PLAN (PHASES 0–6)

**Fecha:** 2026-11-28  
**Referencia de hallazgos:** `docs/audit/CLOUD_PERSISTENCE_AUDIT.md` (`H-01` a `H-07`) y `docs/audit/STORAGE_INVENTORY.md`.

---

## Mapa de dependencias entre PRs (sin cambios masivos ni merges automáticos)

| Orden | Rama / PR | Alcance | Dependencia | Estado |
| :---: | :--- | :--- | :--- | :--- |
| **0** | `docs/cloud-persistence-audit` (`e1d52ff`) | Documentos de auditoría de solo lectura (`STORAGE_INVENTORY`, `CLOUD_PERSISTENCE_AUDIT`, `DATA_RECOVERY_PLAN`, `MULTIDEVICE_QA_REPORT`) | `main @ 948fe61` | ✅ Preservada y pusheada |
| **1** | **PR #11** (`feat/filet-column-reading-engine @ 2c802d9`) | Fase 6 Filet `COLUMN` + `BOTTOM_LEFT` (CI verde, 6 patrones PDF/PNG verificados) | Independiente; pendiente certificación E2E en staging QA (`scripts/qa/filet-e2e-multidevice-staging.mjs`) | ⏳ Abierta (sin fusionar) |
| **2** | `feat/data-recovery-center` | Fase 2: Data Recovery Center (allowlist, SHA-256, Dry Run, resolución manual de conflictos, UI multiplataforma) | `docs/cloud-persistence-audit` | 🔄 En validación (este bloque) |
| **3** | `feat/sync-core-and-center` *(siguiente fase tras aprobación)* | Fase 3 (OakHaven Sync Core reutilizando `universal-sync-engine` / `offline-sync` + políticas de conflicto por entidad) y Fase 5 (Sync Center UI con 5 estados obligatorios) | `feat/data-recovery-center` | ⏳ Pendiente aprobación |
| **4a** | `fix/cloud-sync-gym-cinema-library` *(siguiente)* | **H-01** (`gym_workout_sets` CRUD), **H-02** (Cine y Bibliotecas sin `.catch(() => {})` silenciosos), **H-06** (unificar `skill-resources-hub`) | `feat/sync-core-and-center` | ⏳ Pendiente aprobación |
| **4b** | `feat/cloud-sync-notes-journal-calendar` *(siguiente)* | **H-03** (Notas personales, Diario, Cubos Rubik, Calendario diario en tabla remota aditiva + importador no destructivo) | `feat/sync-core-and-center` | ⏳ Pendiente aprobación |
| **4c** | `feat/cloud-sync-filet-docs-ink-prefs` *(siguiente)* | **H-04** (Documentos históricos Filet, Patrones Atelier y OakHaven Ink en Storage/tabla remota) y **H-05** (Preferencias globales vs. hardware-only) | `feat/sync-core-and-center` | ⏳ Pendiente aprobación |

---

## Políticas de conflicto por entidad (sin LWW global)
- **Finanzas (`owner_finance_*`, GP, XP, deudas):** deterministas / inmutables / idempotentes (`fingerprint` SHA-256 + `revision` optimista); jamás LWW.
- **Filet progreso guiado:** unión monotónica de vueltas confirmadas + revisión monotónica + idempotencia por `operation_key`.
- **Filet workspace / Ink / Notas / Diario:** detección de divergencia de revisión con vista previa de conflicto y resolución manual (con copia de recuperación local automática).
- **Gimnasio / Cine / Biblioteca:** unión idempotente por `id` de registro con confirmación explícita de servidor antes de mostrar `SYNCED`.
