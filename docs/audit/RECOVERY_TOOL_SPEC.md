# OAKHAVEN — DATA RECOVERY CENTER SPECIFICATION (FASE 2)

**Fecha:** 2026-11-28  
**Rama:** `feat/data-recovery-center`  
**Implementación:**
- Motor puro: `src/lib/recovery/data-recovery-center.ts`
- Interfaz (Windows, iPhone, Galaxy Tab): `src/components/cozy/data-recovery-center-panel.tsx` (integrada en `DeviceHubModal` → pestaña **Centro de Recuperación**)
- Pruebas deterministas: `tests/data-recovery-center.test.ts`

---

## 1. Propósito y garantías de seguridad
- Rescatar sin pérdida los datos funcionales almacenados localmente (`localStorage`) en cada dispositivo del propietario antes de ejecutar cualquier remediación cloud (`H-01` a `H-06`).
- **Lista explícita (`RECOVERY_FUNCTIONAL_ALLOWLIST`):** 12 módulos funcionales exactos (`gym`, `cinema`, `filet_studio`, `filet_historical_docs`, `filet_guided`, `atelier_patterns`, `ink_notebooks`, `notes_and_journal`, `calendar`, `world_and_village_prefs`, `residents`, `skill_resources`).
- **Exclusión estricta de secretos (`FORBIDDEN_SECRET_PATTERNS`):** rechaza tanto claves como campos internos que coincidan con `token`, `secret`, `password`, `cookie`, `service_role`, `supabase.auth`, `authorization`, `api_key`, `credential`.
- **Integridad criptográfica:** cada respaldo JSON versionado (`format: "oakhaven.local-recovery-bundle"`, `schemaVersion: 1`, límite `10 MB`) incluye `deviceId`, `deviceLabel`, `platform`, `exportedAt`, conteo de registros y `checksumSha256` calculado con SHA-256 (Web Crypto API). Cualquier alteración de un solo carácter invalida el respaldo.
- **No destructivo:** jamás llama a `removeItem()` ni `clear()` sobre `localStorage`, y opera estrictamente en **modo Dry Run** sin escribir en producción.

## 2. Flujo operativo de rescate
1. En cada dispositivo (Windows, iPhone, Galaxy Tab): abrir **Dispositivos / Configuración → Centro de Recuperación**.
2. Revisar el inventario de claves funcionales, registros y tamaño (KB).
3. Hacer clic en **Exportar respaldo JSON (SHA-256)** y guardar el archivo como dato personal sensible.
4. Cargar el respaldo en **Importación y Vista Previa de Reconciliación (Dry Run)** para validar esquema, verificar `SHA-256`, identificar nuevos/duplicados/conflictos, elegir resolución manual por ítem (`keep_local` / `keep_remote` / `skip`) y descargar el informe JSON.
