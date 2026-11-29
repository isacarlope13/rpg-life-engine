# Plan de Release Prioritario — Exportación Local de Solo Lectura

Rama independiente lista para revisión: **`release/recovery-export-readonly` @ `90b92e3`** (basada en `origin/main` @ `948fe61`).
**Estado:** NO fusionada a `main` ni desplegada en producción. Requiere aprobación explícita del propietario.

## 1. Diff exacto del release (7 archivos, +1180 / -2)
- `src/lib/recovery/data-recovery-center.ts`: inventario por lista blanca de 12 módulos funcionales, exclusión estricta de tokens/sesiones/secretos, exportación con checksum SHA-256 y validador.
- `src/lib/recovery/backup-crypto.ts`: cifrado opcional AES-256-GCM + PBKDF2-HMAC-SHA256 (250 000 iteraciones, salt 16 B, IV 12 B) usando exclusivamente Web Crypto API estándar.
- `src/components/cozy/recovery-export-readonly-panel.tsx`: UI estrictamente de solo lectura (inventario, identificador editable de dispositivo, conteos por módulo, descarga, Web Share API para iPhone/Tablet, copia al portapapeles y validador de respaldos). **0 llamadas `setItem`, `removeItem`, `clear` ni `fetch` de escritura.**
- `src/components/cozy/device-hub-modal.tsx`: agrega pestaña `Respaldo Local (Solo lectura)` (+6 líneas).
- `tests/data-recovery-center.test.ts` + `tests/recovery-export-readonly.test.ts` + `package.json`: 7/7 pruebas PASS (`tsc=0`).

## 2. Auditoría de actualización PWA y compatibilidad por navegador
- **Actualización PWA (`public/sw.js`):** verificado mediante inspección y prueba automatizada que `public/sw.js` solo manipula la Cache API HTTP (`caches.delete`) y **jamás toca `localStorage`, `sessionStorage` ni `IndexedDB`**. Desplegar este release NO borra datos locales existentes.
- **Chrome (Windows / Galaxy Tab):** `<a download>` con Blob UTF-8 descarga directamente el archivo `.json` o `.enc.json`.
- **Safari iOS / PWA instalada (iPhone):** `<a download>` puede tener restricciones en modo standalone; el panel incluye **Web Share API (`navigator.share({ files })`)** para guardar directo en Archivos/iCloud Drive y botón **Copiar JSON** como respaldo universal.

## 3. Evaluación de cifrado de archivos exportados
- **Recomendación:** ofrecer cifrado **opcional** en el cliente (`AES-256-GCM` vía Web Crypto API, frase secreta mínima de 8 caracteres, nunca almacenada).
- **Ventaja:** protege diarios, notas y proyectos al guardar el archivo en iCloud/Google Drive sin depender de claves en servidor ni criptografía propia.
- **Riesgo:** si el propietario pierde la frase secreta, el archivo `.enc.json` es irrecuperable; por ello se incluye el validador integrado para comprobar el archivo inmediatamente después de descargarlo.

## 4. Instrucciones de respaldo por dispositivo (tras aprobar y desplegar este release)
1. **Windows (Chrome/Edge):** abrir OakHaven → `Device Hub` → `Respaldo Local (Solo lectura)` → confirmar etiqueta `Windows (Navegador)` → `Descargar respaldo` → validar archivo y guardar copia externa.
2. **iPhone (Safari normal Y PWA instalada por separado):** iOS aísla el almacenamiento de Safari y de la PWA de pantalla de inicio. Repetir el respaldo en **ambos** contenedores usando `Compartir (iPhone / Tablet)` → Guardar en Archivos (`oakhaven-backup-iphone-navegador-...` y `oakhaven-backup-iphone-pwa-...`).
3. **Galaxy Tab:** repetir en el navegador/PWA utilizado → guardar y validar checksum SHA-256.

## 5. Estrategia de despliegue (pendiente de autorización)
1. Aprobar y abrir PR de `release/recovery-export-readonly` (`90b92e3`) contra `main`.
2. Desplegar únicamente ese release (sin Sync Core, sin migraciones SQL, sin importaciones).
3. Respaldar los 3 dispositivos y validar los 3–4 archivos con el validador integrado antes de autorizar cualquier migración futura.
