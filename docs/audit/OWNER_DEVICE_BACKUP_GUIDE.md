# Guía de Respaldo Local por Dispositivo — Propietario OakHaven

> [!IMPORTANT]
> Esta guía se ejecuta **únicamente después** de autorizar y desplegar el release independiente `release/recovery-export-readonly` (`c96268c`) en `https://rpg-life-engine-production.up.railway.app`.
> **No compartas jamás el contenido de tus respaldos ni tus contraseñas de cifrado por el chat.**

## 1. Ruta exacta dentro de OakHaven
1. Inicia sesión normalmente en `https://rpg-life-engine-production.up.railway.app/cozy`.
2. Abre **Device Hub** (botón de dispositivos / S Pen / Portabilidad en la barra superior de `/cozy`).
3. Selecciona la pestaña **`Respaldo Local (Solo lectura)`** (icono de escudo verde).

## 2. Cómo verificar el inventario antes de exportar
- En la parte superior verás el campo **Identificador del dispositivo** (autodetectado, editable).
- Comprueba los 3 contadores:
  - **Claves funcionales:** cantidad de claves reales detectadas en este navegador/PWA.
  - **Registros detectados:** total de elementos funcionales (Gimnasio, Filet Studio/Guiado/Documentos, Notas v2, Biblioteca privada, Cine, Ink, Calendario, Residentes, Preferencias y colas offline).
  - **Claves ignoradas (auth/sistema):** tokens de sesión, cookies y cuentas bancarias sensibles que el exportador excluye automáticamente.
- Revisa el listado por módulo y anota brevemente qué módulos tienen registros en cada dispositivo.

## 3. Cómo activar el cifrado (recomendado) y conservar la frase secreta
1. Marca **`Cifrar respaldo con frase secreta (AES-256-GCM / PBKDF2)`**.
2. Escribe una frase secreta de al menos **8 caracteres** (recomendado: 16+ caracteres únicos).
3. **Conserva la frase secreta en tu gestor de contraseñas** (iCloud Keychain / Bitwarden / 1Password) **antes** de descargar. OakHaven nunca guarda ni transmite esta frase; si se pierde, el archivo `.enc.json` no puede descifrarse.

## 4. Instrucciones específicas por dispositivo

### A. Windows (navegador habitual y PWA, si corresponde)
1. Abre OakHaven en tu navegador habitual (Chrome/Edge).
2. Ajusta el identificador a `Windows (Chrome)` (o el navegador usado).
3. Pulsa **`Descargar respaldo`** → se guardará `oakhaven-backup-windows-...json` (o `.enc.json`).
4. Si también instalaste OakHaven como PWA en Windows, repite desde la ventana PWA con identificador `Windows (PWA)`.

### B. iPhone — Safari Y PWA instalada **por separado**
> [!WARNING]
> En iOS, Safari y la PWA instalada en la pantalla de inicio tienen **almacenamientos completamente separados**. Debes respaldar ambos.

1. **Safari (navegador):** abre OakHaven en Safari → `Device Hub` → `Respaldo Local (Solo lectura)` → identificador `iPhone (Safari)` → pulsa **`Compartir (iPhone / Tablet)`** → **`Guardar en Archivos`** (iCloud Drive o En mi iPhone). Si Safari no abre la hoja de compartir, usa **`Copiar JSON`** y pégalo en una nota segura/archivo.
2. **PWA instalada (pantalla de inicio):** abre el icono de OakHaven en tu pantalla de inicio → repite exactamente el mismo proceso con identificador `iPhone (PWA)` → guarda un segundo archivo independiente.

### C. Galaxy Tab (navegador habitual y PWA, si corresponde)
1. Abre OakHaven en Chrome / Samsung Internet (y en la PWA si la usas instalada).
2. Ajusta el identificador a `Galaxy Tab (Navegador)` / `Galaxy Tab (PWA)`.
3. Pulsa **`Descargar respaldo`** (o **`Compartir (iPhone / Tablet)`** para subir a tu carpeta segura).

## 5. Cómo validar cada archivo inmediatamente
1. En la misma pestaña, ve a la sección **`Validar un respaldo existente (Solo lectura, sin importar)`**.
2. Si el archivo es `.enc.json`, escribe la frase secreta en el campo superior.
3. Selecciona el archivo recién descargado.
4. Confirma que aparezca **`VÁLIDO — ... | SHA-256 verificado`**.
5. No se ejecuta ninguna importación ni modificación de datos durante esta validación.
