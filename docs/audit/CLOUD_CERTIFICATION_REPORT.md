# Estado de certificación Cloud de OakHaven

Ciclo del 29 de noviembre de 2026. Rama de integración `integration/cloud-pilot-validation`, base local `430cb9e`. Proyecto autorizado de staging `tklsdqfuzbyyaxqezlab`.

| Área | Evidencia local | Pendiente en QA |
| --- | --- | --- |
| Gimnasio | CAS por propietario, serie y versión, escritura vía RPC, reintento inmediato, bajas y restauración explícita, aislamiento RLS en PGlite. Pruebas de recarga de la cola y restauración desde un controlador limpio. | Aplicar SQL, comprobar permisos efectivos de PostgREST y ejecutar concurrencia y E2E en staging. |
| Filet | Recorrido en columnas serpenteante desde abajo a la izquierda, conservación de ROW histórico, persistencia de la orientación por versión, regresiones de progreso y exportación PDF. El compositor y exportador leen la orientación guardada. | Escritura y recuperación remotas, progreso guiado, descarga de PDF y sincronización offline desde la interfaz. |
| Papelera y sincronización | La interfaz de Gimnasio muestra sus bajas confirmadas e invoca restauración mediante la cola de Sync Core. El Centro de Sincronización muestra el estado de la cola del piloto y los módulos locales o pendientes. | Validación visual y remota. La vista de bajas usa la ventana de 100 registros devuelta por el piloto. Los demás módulos necesitan integración real. |
| Recuperación histórica | Revisión de varios respaldos en memoria, descifrado AES-GCM, integridad SHA-256, discrepancias de propietario declarado, duplicados, conflictos e informe descargable. Compara con las bajas de Gimnasio que devuelve la consulta cuando está disponible. | Los respaldos históricos sin propietario explícito quedan pendientes de validación. Faltan inventario completo de tombstones y verificación de relaciones y datos financieros. |
| Proyectos y Biblioteca | Pasan las pruebas de los adaptadores existentes y del ciclo de vida. | Integrar persistencia y pantallas reales después de certificar Gimnasio. |

## Dependencias y reversión

- El SQL de Gimnasio debe preceder a la habilitación de sus escrituras. Los reintentos de una versión ya superada quedan en conflicto y requieren revisión. El [runbook SQL](QA_MANUAL_SQL_RUNBOOK.md) contiene la comprobación de permisos y la pausa mediante el kill-switch.
- Filet necesita las migraciones de progreso y workspace, y la clave QA de servidor para la escritura de workspace. Las versiones históricas del compositor sin metadatos de recorrido se interpretan como ROW. El [arranque aislado](QA_ACCOUNT_SETUP.md) conserva la configuración de producción.
- Recovery Center conserva el flujo de exportación, descifra localmente durante la revisión y deja la aprobación de una futura importación en manos del propietario.

## Estado de entrega

El E2E remoto está bloqueado hasta disponer de `.env.qa`, esquema QA y dos cuentas temporales. La prueba automatizada preparada usa contextos Chromium independientes. Falta certificación física en dispositivos. Mantener el conjunto en la rama de integración hasta completar los criterios remotos, el cierre de Proyectos y Biblioteca y la cobertura de los centros.
