# Plan de Release Independiente — Exportación de Solo Lectura en Producción

Objetivo: permitir al propietario respaldar de forma segura y **exclusivamente de solo lectura** los datos locales existentes en **Windows**, **iPhone (Safari/PWA)** y **Galaxy Tab** en el dominio real de OakHaven **antes** de ejecutar cualquier migración o reconciliación real.

> [!IMPORTANT]
> Este plan requiere aprobación explícita del propietario antes de cualquier merge o despliegue. **No se han ejecutado importaciones, reconciliaciones ni despliegues en producción.**

## 1. Alcance estricto del release de solo lectura

- **Fuente:** subconjunto de PR #12 (`feat/data-recovery-center` @ `973f452`), habilitando **únicamente la exportación** del Data Recovery Center en `DeviceHubModal` ("Centro de Recuperación") y dejando deshabilitada o bloqueada cualquier ruta de importación/escritura en producción.
- **Operaciones permitidas:**
  - Lectura de la lista blanca de 12 módulos (`oakhaven_gym_sets_v1`, notas, diario, Filet, Ink, etc.) excluyendo estrictamente tokens, sesiones, credenciales y datos financieros sensibles.
  - Generación de archivo JSON estructurado con metadatos del dispositivo, fecha ISO y checksum SHA-256 verificable.
  - Descarga local (Windows/Galaxy Tab) o hoja de compartir nativa / descarga Safari (iPhone).
- **Operaciones prohibidas en este release:**
  - Cero escrituras en `localStorage` / `IndexedDB` del usuario.
  - Cero eliminaciones de datos locales.
  - Cero migraciones SQL en producción (`rauxyrqvebyupdbhfwdz`).
  - Cero importaciones o reconciliaciones automáticas contra Supabase.

## 2. Procedimiento de respaldo por dispositivo (cuando se apruebe el release)

1. **Windows (navegador principal):** abrir OakHaven → `Device Hub` → `Centro de Recuperación` → `Exportar respaldo (Solo lectura)` → guardar `oakhaven-backup-windows-YYYYMMDD.json` y verificar SHA-256.
2. **iPhone (Safari y/o PWA instalada):** repetir en el navegador y, si se usa PWA instalada en pantalla de inicio, repetir dentro de la PWA (ambos contenedores tienen almacenamiento aislado en iOS) → guardar en Archivos / iCloud Drive como `oakhaven-backup-iphone-safari-...json` y `oakhaven-backup-iphone-pwa-...json`.
3. **Galaxy Tab:** repetir en el navegador/PWA usado → guardar `oakhaven-backup-galaxytab-YYYYMMDD.json`.

## 3. Verificación previa a la aprobación

- Verificar que ningún archivo exportado contenga `token`, `access_token`, `refresh_token`, `supabase.auth`, ni registros financieros sensibles.
- Confirmar 0 mutaciones en `localStorage` antes y después de exportar (comparación de claves y longitudes).
- Conservar copias redundantes de los 3 respaldos fuera del navegador antes de autorizar cualquier importación o migración en fases posteriores.

## 4. Decisión requerida del propietario

- [ ] Aprobar la publicación del release independiente de exportación **solo lectura** (sin Sync Core ni migraciones SQL todavía).
- [ ] Confirmar recepción de los respaldos de Windows, iPhone y Galaxy Tab antes de habilitar cualquier reconciliación.
