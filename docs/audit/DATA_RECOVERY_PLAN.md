# OAKHAVEN — DATA RECOVERY & MIGRATION PLAN (PRE-IMPLEMENTATION)

**Fecha:** 2026-11-28  
**Principio rector:** **NO borrar** `localStorage`, IndexedDB, cachés ni registros remotos existentes en ningún dispositivo del propietario antes de confirmar la persistencia remota y su verificación en un navegador limpio.

---

## 1. Estrategia de rescate seguro desde los dispositivos actuales

Dado que 21 entidades activas viven hoy en `localStorage` (detalladas en `STORAGE_INVENTORY.md`), el propietario puede tener datos valiosos repartidos entre **PC, iPhone y Galaxy Tab**.

### Fase 0 — Respaldo previo (antes de tocar cualquier dispositivo)
1. En **cada dispositivo** donde se haya usado OakHaven, exportar una instantánea completa de `localStorage` usando la herramienta existente **Device Hub → Portabilidad → Exportar respaldo JSON** (y conservar el archivo por dispositivo: `oakhaven-local-pc.json`, `oakhaven-local-iphone.json`, `oakhaven-local-tab.json`).
2. Confirmar respaldo binario `pg_dump` de Supabase Producción (`rauxyrqvebyupdbhfwdz`) antes de aplicar cualquier migración futura.

### Fase 1 — Corrección de `BROKEN_SYNC` (Prioridad P0)
1. **Gimnasio (`public.gym_workout_sets`):**
   - La tabla ya existe en producción (`0` filas).
   - Conectar `GymBuilding` a `/api/gym/sets` con `upsert` idempotente por `(user_id, client_set_id)`.
   - Al abrir `GymBuilding` en cada dispositivo, ofrecer migración no destructiva ("Subir N series locales a la nube") manteniendo la clave `oakhaven_gym_sets_v1` intacta como caché de lectura hasta confirmar `200 OK`.
2. **Cine (`public.cinema_entries`) y Bibliotecas (`public.building_resources`):**
   - Eliminar `.catch(() => {})` silenciosos en `cinema-building.tsx` y `building-library-panel.tsx`.
   - Agregar indicador visible de estado (`Sincronizado` / `Pendiente de red` / `Error`) + botón de reintento explícito + reconciliación no destructiva entre entradas locales y remotas al reconectar.
   - Retirar el almacenamiento paralelo legacy de `skill-resources-hub.ts` unificándolo sobre `/api/resources`.

### Fase 2 — Migración de datos `LOCAL_ONLY` de alto valor (Prioridad P1)
1. **Notas personales, Diario, Cuaderno de Cubos y Calendario diario:**
   - Crear tabla aditiva `public.owner_personal_documents` (o tablas dedicadas por dominio) con RLS estricto de propietario y `updated_at` / `revision`.
   - Proveer asistente de importación idempotente desde `localStorage` (reutilizando `local-migration-engine.ts` que nunca borra `localStorage` automáticamente).
2. **Documentos históricos Filet, Patrones del Atelier y OakHaven Ink:**
   - Subir imágenes/PDFs/trazos a Supabase Storage privado (bucket de propietario) y referencias en tabla remota.
   - Mantener `localStorage` únicamente como caché LRU acotada (< 2 MB) para prevenir errores `QuotaExceededError` en iOS Safari.

### Fase 3 — Preferencias portables (Prioridad P2)
1. Persistir `world-preferences-engine`, `village-slot-layout`, `bento-daily-dashboard`, `cozy-residents-engine` y `disabled_ai_skills` en columna/tabla de preferencias de usuario en Supabase.
2. Mantener **intencionalmente locales** únicamente preferencias dependientes del hardware: zoom/cámara (`use-village-camera.ts`), volumen de sonido (`cozy-soundscape.ts`) y guard de recarga (`chunk-error-handler.tsx`).

---

## 2. Reglas de no-pérdida y rollback
- **Cero borrado automático:** Ninguna migración desde `localStorage` podrá llamar `localStorage.removeItem()` sobre datos del usuario sin respaldo confirmado por el servidor y acción explícita del propietario.
- **Resolución de conflictos:** Al combinar datos de PC + iPhone + Galaxy Tab, usar `union` por clave determinista (`id` o hash de contenido) y jamás sobrescribir silenciosamente registros más nuevos.
- **Rollback:** Todas las tablas nuevas serán 100 % aditivas (`CREATE TABLE IF NOT EXISTS`), reversibles sin afectar `player_treasury`, `activity_logs`, `knitting_projects` ni ninguna tabla existente.
